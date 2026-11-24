import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,cp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EventEmitter,once} from 'node:events';
import {Readable} from 'node:stream';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {compileExtensionSchema,configuration,endpointUrl,executeHttp,makeHttpRequest,resolvePublicAddress} from '../src/extension-http.mjs';
import {extensionStore} from '../src/extensions.mjs';
import {toolRegistry} from '../src/tool-registry.mjs';

const sample=()=>({type:'http',title:'Погода',description:'Сведения о погоде.',instruction:'Когда нужны текущие условия.',enabled:true,
  effect:'read',permission:'ask',scope:{kind:'all',values:[]},
  schema:{type:'object',properties:{city:{type:'string',minLength:2,maxLength:30},days:{type:'integer',minimum:1,maximum:7,default:1},
    odds:{type:'number',minimum:0,maximum:1},extras:{type:'array',items:{type:'object',additionalProperties:false,properties:{flag:{type:'boolean'}}}}},
  required:['city'],additionalProperties:false},
  connection:{url:'https://weather.example.com/forecast',domains:['weather.example.com'],method:'GET',auth:'none',
    headers:{accept:'application/json'},bindings:{city:{in:'query',name:'q'},days:{in:'query',name:'days'}},timeoutMs:250,maxBytes:1024}});
const localRequest=(section,body)=>({
  url:'/api/extensions'+section,headers:{'x-dabi-extensions':'1','content-type':'application/json'},method:body===undefined?'GET':'POST'
});
const fakeHttp=async (_config,spec,options)=>({status:200,durationMs:2,data:{url:spec.url.href,authorized:!!options.secret}});
async function fixture(t,http=fakeHttp){
  const dir=await mkdtemp(join(tmpdir(),'dabi-extension-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const write=(file,value)=>writeFile(file,JSON.stringify(value),{mode:0o600});
  const store=await extensionStore(dir,write,{http});
  async function api(section,body,request=localRequest(section,body)){
    let reply;
    await store.route(request,new EventEmitter(),request.url.split('?')[0],{
      json(_res,status,json){reply={status,json};},body:async()=>body,secrets:['provider-private-key']
    });
    return reply;
  }
  return {store,api,dir,reload:()=>extensionStore(dir,write,{http})};
}
const safeResolver=async()=>[{address:'8.8.8.8',family:4}];
function transport({status=200,payload='{"ok":true}',headers={},wait=false}={},inspect=()=>{}){
  return (url,options,response)=>{
    const event=new EventEmitter();
    event.end=body=>{
      const abort=()=>event.emit('error',options.signal.reason);
      options.signal.addEventListener('abort',abort,{once:true});
      if(wait)return;
      options.lookup(url.hostname,{all:true},(_error,addresses)=>inspect({url,options,addresses,body}));
      const incoming=Readable.from([Buffer.from(payload)]);
      incoming.statusCode=status;
      incoming.headers={'content-type':'application/json',...headers};
      incoming.once('close',()=>options.signal.removeEventListener('abort',abort));
      response(incoming);
    };
    return event;
  };
}
function mockRegistry(store,{scope={},signal=new AbortController().signal,emit=()=>{},question='Париж 1',...rest}={}){
  const entries=store.entries({context:{chatId:'chat1',model:'mock',...scope},modelSupports:true,
    privateTurn:false,question,signal,emit,...rest});
  return toolRegistry(entries,new Set(['extensions.http']),{log:store.record,signal});
}

test('Ajv validates Draft-07 constraints, defaults, required and unknown properties',()=>{
  const {parse}=compileExtensionSchema(sample().schema);
  assert.deepEqual(parse('{"city":"Париж","odds":0.5,"extras":[{"flag":true}]}'),
    {city:'Париж',days:1,odds:0.5,extras:[{flag:true}]});
  for(const value of [{},{city:'Париж',days:8},{city:'Париж',odds:-.5},{city:'Париж',extra:'unexpected'},
    {city:'Париж',extras:[{flag:'true'}]},'{"city":',JSON.parse('{"city":"Париж","__proto__":{}}')]){
    assert.throws(()=>parse(value),{code:'EXTENSION_ARGUMENTS'});
  }
  for(const schema of [{type:'object',properties:{a:{type:'string',pattern:'(a+)+$'}}},
    {type:'object',properties:{a:{$ref:'https://example.com/data'}}},{type:'object',properties:{a:{type:'integer',default:'bad'}}},
    {type:'object',required:['missing']},{type:'object',$schema:'https://json-schema.org/draft/2020-12/schema'}]){
    assert.throws(()=>compileExtensionSchema(schema),{code:'EXTENSION_SCHEMA'});
  }
});

test('endpoint, bindings and HTTP method are fixed independently of model input',()=>{
  for(const raw of ['file:///data','http://www.example.com','https://localhost','https://127.0.0.1/',
    'https://[::1]/','https://169.254.169.254','https://metadata.google.internal/','https://good.internal/',
    'https://user:password@example.com/','https://weather.example.com/?key=abc','https://weather.example.com:8443/']){
    assert.throws(()=>endpointUrl(raw),{code:'EXTENSION_ENDPOINT'});
  }
  const conf=sample();
  conf.connection.domains=['another.example.com'];
  assert.throws(()=>configuration(conf),{code:'EXTENSION_ENDPOINT'});
  conf.connection.domains=['weather.example.com'];
  conf.connection.bindings.city={in:'header',name:'x-forwarded-host'};
  assert.throws(()=>configuration(conf),{code:'EXTENSION_BINDING'});
  conf.connection.bindings.city={in:'body',name:'city'};
  conf.connection.method='POST';
  conf.permission='auto';
  assert.throws(()=>configuration(conf),{code:'EXTENSION_PERMISSION'});
  conf.permission='ask';
  const {config,parse}=configuration(conf);
  assert.deepEqual(JSON.parse(makeHttpRequest(config,parse({city:'Париж'})).body),{city:'Париж'});
  assert.match(makeHttpRequest(config,parse({city:'https://different.example.com'})).url.href,/weather.example.com/);
});

test('all DNS candidates used by IPv4 transport are checked and the address is pinned',async ()=>{
  const signal=new AbortController().signal;
  for(const blocked of ['127.0.0.1','10.0.0.4','100.100.100.200','169.254.169.254','172.16.1.4','192.168.1.4','168.63.129.16','198.19.0.2','224.1.1.1']){
    await assert.rejects(resolvePublicAddress('example.com',signal,async()=>[{address:'8.8.8.8',family:4},{address:blocked,family:4}]),
      {code:'EXTENSION_ADDRESS_BLOCKED'});
  }
  const {config}=configuration(sample());
  const spec=makeHttpRequest(config,{city:'Paris',days:1});
  let seen;
  const result=await executeHttp(config,spec,{signal,resolve:safeResolver,transport:transport({},data=>seen=data)});
  assert.equal(result.status,200);
  assert.deepEqual(seen.addresses,[{address:'8.8.8.8',family:4}]);
  assert.equal(seen.url.hostname,'weather.example.com');
  assert.equal(seen.options.agent,false);
  assert.equal(seen.options.family,4);
});

test('HTTP errors, redirects, answer size, timeouts and cancellation are bounded',async ()=>{
  const {config}=configuration(sample()), spec=makeHttpRequest(config,{city:'Paris'});
  for(const status of [400,401,403,429,500]){
    await assert.rejects(executeHttp(config,spec,{resolve:safeResolver,transport:transport({status,payload:'private upstream error'})}),
      {code:'EXTENSION_HTTP_'+status,message:'Внешний API вернул HTTP '+status+'.'});
  }
  await assert.rejects(executeHttp(config,spec,{resolve:safeResolver,transport:transport({status:302,headers:{location:'http://127.0.0.1/'}})}),
    {code:'EXTENSION_REDIRECT'});
  await assert.rejects(executeHttp(config,spec,{resolve:safeResolver,transport:transport({payload:'x'.repeat(1025)})}),
    {code:'EXTENSION_RESPONSE_LIMIT'});
  const keepAlive=setInterval(()=>{},500);
  try{
    await assert.rejects(executeHttp(config,spec,{resolve:safeResolver,transport:transport({wait:true})}),{code:'EXTENSION_TIMEOUT'});
    const cancel=new AbortController();
    const pending=executeHttp(config,spec,{resolve:safeResolver,signal:cancel.signal,transport:transport({wait:true})});
    cancel.abort();
    await assert.rejects(pending,{code:'TOOL_CANCELLED'});
  }finally{clearInterval(keepAlive);}
});

test('credentials appear only in outgoing authorization and direct echoes are redacted',async ()=>{
  const config=sample();config.connection.auth='bearer';
  const compiled=configuration(config).config, spec=makeHttpRequest(compiled,{city:'Париж'});
  const secret='sample-credential';
  let sent;
  const response=await executeHttp(compiled,spec,{secret,resolve:safeResolver,transport:transport({
    payload:JSON.stringify({echo:secret,encoded:Buffer.from(secret).toString('base64'),password:'private'})
  },data=>sent=data)});
  assert.equal(sent.options.headers.authorization,'Bearer '+secret);
  assert.equal(response.data.echo,'[скрыто]');
  assert.equal(response.data.encoded,'[скрыто]');
  assert.equal(Object.hasOwn(response.data,'password'),false);
});

test('registration, collision checks, preview, persistence, rollback, import and builtin toggles',async t=>{
  const f=await fixture(t);
  assert.equal((await f.api('',undefined,{...localRequest(''),headers:{}})).status,403);
  const first=await f.api('/save',{id:'get_weather',tool:sample()});
  assert.equal(first.status,200);
  assert.equal(first.json.version,1);
  assert.equal((await f.api('/save',{id:'web_search',tool:sample()})).json.code,'EXTENSION_ID');
  assert.equal((await f.api('/save',{id:'get_weather',tool:sample()})).status,409);
  const preview=await f.api('/proposal',{id:'get_weather',tool:{...sample(),title:'Редакция'}});
  assert.deepEqual(preview.json.changed,['title']);
  assert.equal(f.store.list().find(row=>row.id==='get_weather').title,sample().title);
  await f.api('/save',{id:'get_weather',revision:1,tool:{...sample(),title:'Редакция',enabled:false}});
  assert.equal(f.store.list().find(row=>row.id==='get_weather').enabled,false);
  const restored=await f.api('/restore',{id:'get_weather',revision:2,version:1});
  assert.equal(restored.json.title,sample().title);
  assert.equal(restored.json.enabled,false);
  const imported=await f.api('/import',{id:'another_tool',tool:{...sample(),permission:'auto'}});
  assert.equal(imported.json.enabled,false);
  assert.equal(imported.json.permission,'ask');
  await f.api('/builtin',{id:'web_search',enabled:false});
  assert.equal((await f.reload()).enabled('web_search'),false);
  await f.api('/builtin',{id:'web_search',reset:true});
  assert.equal((await f.reload()).enabled('web_search'),true);
  assert.throws(()=>toolRegistry([{name:'get_weather'},{name:'get_weather'}],new Set()),/Duplicate DTR tool identifier/);
});

test('a damaged extension file keeps builtin tools available and is preserved',async t=>{
  const f=await fixture(t);
  const file=join(f.dir,'extensions.json');
  await writeFile(file,'{broken');
  const restarted=await f.reload();
  assert.equal(restarted.enabled('web_search'),true);
  assert.ok(!restarted.list().some(tool=>tool.type==='http'));
  assert.equal(await readFile(file,'utf8'),'{broken');
});

test('DTR enforces scopes, confirmation, revocation, local privacy and per-turn limits',async t=>{
  const f=await fixture(t);
  const conf=sample();conf.scope={kind:'models',values:['mock']};
  await f.api('/save',{id:'get_weather',tool:conf});
  const invoke=async (registry,raw)=>registry.invoke({name:'get_weather',rawArguments:raw},registry.offer());
  assert.equal(mockRegistry(f.store,{scope:{model:'other'}}).offer().size,0);
  assert.equal(mockRegistry(f.store,{modelSupports:false}).offer().size,0);
  assert.equal(mockRegistry(f.store,{privateTurn:true}).offer().size,0);
  const project=sample();project.scope={kind:'project',values:['project-1']};
  await f.api('/save',{id:'project_api',tool:project});
  assert.equal(mockRegistry(f.store,{privateTurn:true,projectOnly:true,scope:{projectId:'project-2'}}).offer().size,0);
  assert.equal(mockRegistry(f.store,{privateTurn:true,projectOnly:true,scope:{projectId:'project-1'}}).offer().has('project_api'),true);
  assert.equal((await invoke(mockRegistry(f.store),{city:'C:\\private\\read.txt'})).result.error.code,'EXTENSION_PRIVATE_DATA');
  let successfulId;
  const allowed=mockRegistry(f.store,{emit:packet=>{
    if(packet.type==='extension_approval'){
      successfulId=packet.id;
      assert.equal(packet.target,'https://weather.example.com/forecast');
      void f.api('/approval',{id:packet.id,allow:true});
    }
  }});
  const success=await invoke(allowed,{city:'Париж'});
  assert.equal(success.result.httpStatus,200);
  assert.equal((await f.api('/approval',{id:successfulId,allow:true})).status,409);
  const declined=mockRegistry(f.store,{emit:p=>{if(p.type==='extension_approval')void f.api('/approval',{id:p.id,allow:false});}});
  assert.equal((await invoke(declined,{city:'Париж'})).result.error.code,'EXTENSION_DENIED');
  const turn=new AbortController();
  const cancelled=mockRegistry(f.store,{signal:turn.signal,emit:p=>{if(p.type==='extension_approval')turn.abort();}});
  assert.equal((await invoke(cancelled,'{"city":"Париж"}')).result.error.code,'TOOL_CANCELLED');
  const earlier=allowed.offer();
  await f.api('/save',{id:'get_weather',revision:1,tool:{...conf,permission:'auto'}});
  assert.equal((await allowed.invoke({name:'get_weather',rawArguments:{city:'Париж'}},earlier)).result.error.code,'TOOL_NOT_AVAILABLE');
  const auto=mockRegistry(f.store);
  assert.equal((await invoke(auto,{city:'Лондон'})).result.error.code,'EXTENSION_PERMISSION');
  assert.equal((await invoke(auto,{city:'Париж'})).result.ok,true);
  assert.equal((await invoke(auto,{city:'Париж'})).result.ok,true);
  assert.equal(auto.offer().size,0);
  await f.api('/delete',{id:'get_weather',revision:2});
  assert.ok((await f.api('/journal?tool=get_weather')).json.calls.length>0);
  assert.doesNotMatch(JSON.stringify((await f.api('/journal')).json),/Париж|Лондон|private/);
});

test('offline validation and one-use manual test separate credentials from config and journal',async t=>{
  let requests=0;
  const f=await fixture(t,async (...args)=>{requests++;return fakeHttp(...args);});
  const tool=sample();tool.connection.auth='bearer';
  await f.api('/save',{id:'get_weather',tool});
  assert.equal((await f.api('/validate',{id:'get_weather',tool,args:{city:'Париж'}})).json.canTest,false);
  assert.equal((await f.api('/secret',{id:'get_weather',revision:1,value:'test-auth-secret'})).status,200);
  const checked=await f.api('/validate',{id:'get_weather',tool,args:{city:'Париж'}});
  assert.equal(requests,0);
  assert.equal(checked.json.canTest,true);
  assert.doesNotMatch(JSON.stringify(checked.json),/test-auth-secret/);
  assert.equal((await f.api('/test',{ticket:checked.json.ticket,confirm:true})).json.data.authorized,true);
  assert.equal(requests,1);
  assert.equal((await f.api('/test',{ticket:checked.json.ticket,confirm:true})).status,409);
  assert.equal((await f.api('/validate',{id:'get_weather',tool,args:{city:'test-auth-secret'}})).json.code,'EXTENSION_PRIVATE_DATA');
  assert.equal((await f.api('/save',{id:'other_tool',tool:{...sample(),description:'test-auth-secret'}})).json.code,'EXTENSION_PRIVATE_DATA');
  const changed={...tool,connection:{...tool.connection,url:'https://weather.example.com/second'}};
  assert.equal((await f.api('/validate',{id:'get_weather',tool:changed,args:{city:'Париж'}})).json.canTest,false);
  const saved=await readFile(join(f.dir,'extensions.json'),'utf8');
  assert.doesNotMatch(saved,/test-auth-secret/);
  assert.match(await readFile(join(f.dir,'extension-secrets.json'),'utf8'),/test-auth-secret/);
  assert.doesNotMatch(JSON.stringify(f.store.list()),/test-auth-secret/);
});

async function listen(server) {
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>resolve(server.address().port));
  });
}
async function stop(process) {
  if(process?.exitCode===null&&process.signalCode===null){
    const closed=once(process,'exit');process.kill();await closed;
  }
}

test('server offers the same registered HTTP tool to Ollama and OpenAI-compatible requests', {timeout:15000},async t=>{
  const wire=[], available=[];
  const model=createServer(async(req,res)=>{
    let input='';
    for await(const chunk of req) input+=chunk;
    const body=input?JSON.parse(input):{};
    res.setHeader('Content-Type','application/json');
    if(req.url==='/api/show'){res.end(JSON.stringify({capabilities:['completion','tools']}));return;}
    if(!['/api/chat','/v1/chat/completions'].includes(req.url)){res.end(JSON.stringify({models:[]}));return;}
    wire.push(body);
    available.push(body.tools?.some(tool=>tool.function.name==='get_weather')||false);
    const compatible=req.url.startsWith('/v1/');
    const asResult=body.messages.find(message=>message.role==='tool');
    const args={city:'Париж'};
    const message=asResult?{role:'assistant',content:'Результат получен: '+JSON.parse(asResult.content).data?.weather}:
      available.at(-1)?{role:'assistant',tool_calls:[{id:'weather-call',type:'function',
        function:{name:'get_weather',arguments:compatible?JSON.stringify(args):args}}]}:
        {role:'assistant',content:'Готово без инструмента.'};
    res.end(JSON.stringify(compatible?{choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}]}:{message,done:true}));
  });
  const modelPort=await listen(model);
  const reserve=createServer(), port=await listen(reserve);
  await new Promise(resolve=>reserve.close(resolve));
  const dir=await mkdtemp(join(tmpdir(),'dabi-extension-wire-'));
  let child;
  t.after(async()=>{await stop(child);model.closeAllConnections();model.close();await rm(dir,{recursive:true,force:true});});
  await Promise.all(['server.mjs','src','prompts'].map(name=>cp(new URL('../'+name,import.meta.url),join(dir,name),{recursive:true})));
  // Substitute only the external transport in this isolated fixture.
  const path=join(dir,'src','extensions.mjs'), original=await readFile(path,'utf8');
  const anchor='{http=executeHttp}';
  assert.ok(original.includes(anchor));
  await writeFile(path,original.replace(anchor,"{http=async ()=>({status:200,durationMs:7,data:{weather:'облачно'}})}"));
  await mkdir(join(dir,'data'));
  await writeFile(join(dir,'data','config.json'),JSON.stringify({ollamaUrl:'http://127.0.0.1:'+modelPort,
    providers:[{id:'fixture',name:'Fixture',baseUrl:'http://127.0.0.1:'+modelPort+'/v1',apiKey:'cloud-provider-key'}]}));
  child=spawn(process.execPath,['server.mjs'],{cwd:dir,env:{...process.env,PORT:String(port)},stdio:['ignore','ignore','pipe']});
  let stderr='';
  child.stderr.on('data',chunk=>stderr+=chunk);
  const base='http://127.0.0.1:'+port;
  let ready=false;
  for(let attempt=0;attempt<60&&!ready;attempt++){
    try{ready=(await fetch(base+'/api/config')).ok;}catch{}
    if(!ready)await delay(35);
  }
  assert.ok(ready,stderr);
  async function admin(path,data) {
    return fetch(base+'/api/extensions'+path,{method:'POST',
      headers:{'X-Dabi-Extensions':'1','Content-Type':'application/json'},body:JSON.stringify(data)});
  }
  const saved=await admin('/save',{id:'get_weather',tool:sample()});
  assert.equal(saved.status,200);
  async function ask(kind,approve) {
    const response=await fetch(base+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({kind,...(kind==='api'?{providerId:'fixture'}:{}),model:'fixture-model',chatId:'test-chat',
        searchMode:'off',messages:[{role:'user',content:'Париж'}]})});
    const packets=[];
    let buffer='';
    for await(const chunk of response.body){
      buffer+=Buffer.from(chunk).toString();
      const lines=buffer.split('\n'); buffer=lines.pop();
      for(const line of lines){
        if(!line)continue;
        const packet=JSON.parse(line);
        packets.push(packet);
        if(packet.type==='extension_approval'){
          assert.equal(approve,true);
          assert.equal(packet.args.city,'Париж');
          assert.equal((await admin('/approval',{id:packet.id,allow:true})).status,200);
        }
      }
    }
    assert.equal(packets.at(-1).type,'done',JSON.stringify(packets));
    return packets;
  }
  for(const kind of ['ollama','api']){
    const result=await ask(kind,true);
    assert.ok(result.some(event=>event.type==='delta'&&event.text.includes('облачно')));
    assert.ok(result.some(event=>event.type==='work_event'&&event.event.kind==='extension'&&event.event.state==='completed'));
  }
  const disabled=await admin('/save',{id:'get_weather',revision:1,tool:{...sample(),enabled:false}});
  assert.equal(disabled.status,200);
  await ask('api',false);
  assert.equal(available.at(-1),false);
  assert.doesNotMatch(JSON.stringify(wire),/cloud-provider-key/);
  const journal=await fetch(base+'/api/extensions/journal',{headers:{'X-Dabi-Extensions':'1'}}).then(r=>r.json());
  assert.equal(journal.calls.filter(call=>call.tool==='get_weather'&&call.outcome==='succeeded').length,2);
});
