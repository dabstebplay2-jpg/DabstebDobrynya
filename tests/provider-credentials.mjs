import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {headersFor,providerBaseUrl,providerBoundary} from '../src/providers.mjs';
import {createEngineRuntime} from '../src/local-engines.mjs';

const originalKey='synthetic-provider-original';
const replacementKey='synthetic-provider-replacement';
const bind=async server=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
};
const close=async server=>{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
};

test('provider boundaries follow the effective gateway URL, adapter and authorization scheme',()=>{
  const boundary=(input,adapter='openai')=>providerBoundary({baseUrl:providerBaseUrl(input,adapter),adapter});
  const first='https://gateway.invalid/proxy/v1';
  assert.equal(boundary(first),boundary(' HTTPS://Gateway.Invalid:443/proxy/./v1/#view '));
  assert.equal(boundary('http://[0:0:0:0:0:0:0:1]:80/v1'),boundary('http://[::1]/v1'));
  assert.equal(boundary('http://127.0.0.1/proxy','llamacpp'),boundary('http://127.0.0.1/proxy/v1/','llamacpp'));
  for(const changed of ['https://other.invalid/proxy/v1','https://gateway.invalid:444/proxy/v1',
    'http://gateway.invalid/proxy/v1','https://gateway.invalid/other/v1','https://gateway.invalid/proxy/v1//',
    'https://gateway.invalid/proxy/v1?tenant=another'])assert.notEqual(boundary(first),boundary(changed),changed);
  for(const adapter of ['polza','anthropic','gemini','ollama','llamacpp'])
    assert.notEqual(boundary(first),boundary(first,adapter),adapter);
  assert.equal(providerBaseUrl(first+'/?route=tenant/'),first+'?route=tenant/');
  assert.throws(()=>providerBaseUrl('https://user:pass@gateway.invalid/v1'),/HTTP/);
  assert.throws(()=>headersFor({adapter:'openai',apiKey:originalKey+'\ninvalid'}),/недопустимые символы/);
  assert.deepEqual(['openai','anthropic','gemini'].map(adapter=>Object.keys(headersFor({adapter,apiKey:originalKey})).at(-1)),
    ['Authorization','x-api-key','x-goog-api-key']);
});

test('local discovery keeps a cached credential scoped to its exact probe and current provider record',async()=>{
  const origin='http://127.0.0.1:49185';
  let providers=[{adapter:'llamacpp',baseUrl:origin+'/proxy/v1',apiKey:originalKey}];
  const calls=[];
  const runtime=createEngineRuntime({
    settings:()=>({host:'127.0.0.1',port:49185}),
    app:()=>({providers}),
    fetcher:async(url,{headers,redirect})=>{
      assert.equal(redirect,'error');
      calls.push(headers.Authorization);
      if(String(url).endsWith('/health'))return Response.json({status:'ok'});
      if(String(url).endsWith('/props'))return Response.json({build_info:'fixture'});
      return Response.json({data:[{id:'fixture'}]});
    }
  });
  assert.equal((await runtime.status('llama')).owner,'external');
  assert.ok(calls.length>0&&calls.every(header=>header===undefined));
  providers=[{adapter:'llamacpp',baseUrl:origin+'/v1',apiKey:originalKey}];
  await runtime.status('llama');
  assert.ok(runtime.connected('llama')?.apiKey===originalKey);
  providers=[{...providers[0],apiKey:replacementKey}];
  assert.equal(runtime.connected('llama'),null);
  calls.length=0;
  await runtime.status('llama');
  assert.ok(calls.length>0&&calls.every(header=>header==='Bearer '+replacementKey));
  assert.ok(runtime.connected('llama')?.apiKey===replacementKey);
});

test('provider configuration, catalog, generation and errors honor credential binding', {timeout:20000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dd-provider-credentials-'));
  let child, exited, logs='';
  const backends=[];
  t.after(async()=>{
    if(child?.exitCode===null&&child.signalCode===null)child.kill();
    if(exited)await exited;
    await Promise.all(backends.map(close));
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120});
  });
  const requests=[];
  let failGeneration=false, redirectRequests=false, catalogBarrier, paginationLink;
  function fixture(label) {
    const server=createServer((req,res)=>{
      const {pathname}=new URL(req.url,'http://fixture.invalid');
      requests.push({label,pathname,bearer:req.headers.authorization,anthropic:req.headers['x-api-key'],gemini:req.headers['x-goog-api-key']});
      if(redirectRequests&&label==='new') {
        res.writeHead(307,{Location:oldOrigin+'/unapproved'}).end();
        return;
      }
      if(pathname.endsWith('/chat/completions')){
        if(failGeneration){
          res.writeHead(500,{'Content-Type':'application/json'});
          res.end(JSON.stringify({error:{message:'x'.repeat(540)+replacementKey}}));
          return;
        }
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        res.end('data: {"choices":[{"delta":{"content":"fixture answer"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        return;
      }
      const reply=()=>{
        res.writeHead(200,{'Content-Type':'application/json',...(paginationLink?{Link:paginationLink}:{})});
        res.end(JSON.stringify(pathname.endsWith('/models/fixture')?{id:'fixture',display_name:label}:
          {data:[{id:'fixture',name:'models/fixture'}]}));
      };
      if(catalogBarrier&&label==='new'&&pathname.endsWith('/models')){
        const barrier=catalogBarrier;catalogBarrier=null;barrier.arrived.resolve();
        void barrier.release.promise.then(reply);
      } else reply();
    });
    backends.push(server);
    return bind(server);
  }
  const oldOrigin=await fixture('old'), newOrigin=await fixture('new');
  const probe=createServer();
  const appOrigin=await bind(probe);await close(probe);
  for(const name of ['server.mjs','src','prompts','vendor'])
    await cp(new URL('../'+name,import.meta.url),join(dir,name),{recursive:true});
  await mkdir(join(dir,'data'));
  await writeFile(join(dir,'data','config.json'),JSON.stringify({providers:[],search:{enabled:false}}));
  child=spawn(process.execPath,['server.mjs'],{cwd:dir,env:{...process.env,PORT:new URL(appOrigin).port},stdio:['ignore','pipe','pipe']});
  exited=once(child,'close');
  child.stdout.on('data',part=>{logs+=part;});
  child.stderr.on('data',part=>{logs+=part;});
  const request=(route,body,method=body?'POST':'GET')=>fetch(appOrigin+route,{method,
    headers:{'content-type':'application/json','x-dabi-diagnostics':'1'},body:body?JSON.stringify(body):undefined,
    signal:AbortSignal.timeout(6000)});
  async function ready(){
    for(let i=0;i<100;i++){
      if(await request('/api/config').then(r=>r.ok,()=>false))return;
      if(child.exitCode!==null)break;
      await delay(35);
    }
    assert.fail('DD fixture did not become ready');
  }
  await ready();
  const json=async pending=>{const response=await pending;assert.ok(response.ok,'HTTP '+response.status);return response.json();};
  const save=body=>json(request('/api/providers',body));
  const original={name:'Fixture',baseUrl:oldOrigin+'/v1',adapter:'openai',models:['fixture'],apiKey:originalKey};
  for(const change of [
    {baseUrl:oldOrigin.replace('127.0.0.1','localhost')+'/v1'},
    {baseUrl:newOrigin+'/v1'}, {baseUrl:oldOrigin.replace('http:','https:')+'/v1'},
    {baseUrl:oldOrigin+'/other/v1'}, {adapter:'anthropic'}, {adapter:'gemini'}
  ]){
    const id=(await save(original)).providers.at(-1).id;
    const config=await save({...original,id,...change,apiKey:''});
    assert.equal(config.credentialCleared,true);
    assert.equal(config.providers.find(provider=>provider.id===id).hasKey,false);
    assert.ok((await request('/api/providers/'+id,undefined,'DELETE')).ok);
  }

  const id=(await save(original)).providers.at(-1).id;
  const route='/api/providers/'+id;
  const catalog=()=>request(route+'/catalog',{},'PUT');
  const check=()=>request(route+'/check');
  const metadata=()=>json(request('/api/model-info?kind=api&id='+id+'&model=fixture'));
  await json(catalog());
  await metadata();
  assert.ok(requests.findLast(item=>item.label==='old')?.bearer==='Bearer '+originalKey);
  const cosmetic=await save({...original,id,apiKey:'',name:'Renamed fixture',timeoutSeconds:40,baseUrl:oldOrigin+'/v1/'});
  assert.equal(cosmetic.credentialCleared,false);
  assert.equal(cosmetic.providerAccessChanged,false);
  assert.equal(cosmetic.providers.at(-1).hasKey,true);
  assert.equal(cosmetic.providers.at(-1).catalog.length,1);

  const moved={...original,id,baseUrl:newOrigin+'/v1'};
  const silenced=await save({...moved,apiKey:''});
  assert.equal(silenced.credentialCleared,true);
  assert.equal(silenced.providerAccessChanged,true);
  assert.equal(silenced.providers.at(-1).hasKey,false);
  assert.equal(silenced.providers.at(-1).catalog.length,0);
  assert.equal(silenced.providers.at(-1).catalogUpdatedAt,null);
  const chat=async()=>await (await request('/api/chat',{kind:'api',providerId:id,model:'fixture',searchMode:'off',
    messages:[{role:'user',content:'Ответь кратко'}]})).text();
  await json(check());await json(catalog());await metadata();
  assert.match(await chat(),/fixture answer/);
  assert.ok(requests.filter(item=>item.label==='new').length>=4);
  assert.ok(requests.filter(item=>item.label==='new').every(item=>!item.bearer&&!item.anthropic&&!item.gemini));

  const barrier={arrived:Promise.withResolvers(),release:Promise.withResolvers()};
  catalogBarrier=barrier;
  const stale=catalog();
  try{
    await Promise.race([barrier.arrived.promise,stale.then(()=>assert.fail('Catalog did not wait for fixture'))]);
    const rotated=await save({...moved,apiKey:replacementKey});
    assert.equal(rotated.providers.at(-1).hasKey,true);
    assert.equal(rotated.providers.at(-1).catalog.length,0);
  }finally{barrier.release.resolve();}
  assert.equal((await stale).status,409);
  requests.length=0;
  await json(check());await json(catalog());await metadata();
  assert.match(await chat(),/fixture answer/);
  const allowed=['/v1/models','/v1/models/fixture','/v1/chat/completions'];
  assert.ok(allowed.every(pathname=>requests.some(item=>item.pathname===pathname&&item.bearer==='Bearer '+replacementKey)));

  redirectRequests=true;requests.length=0;
  assert.equal((await check()).ok,false);
  assert.equal((await catalog()).ok,false);
  assert.match(await chat(),/"type":"error"/);
  assert.ok(requests.length>=3&&requests.every(item=>item.label==='new'));
  redirectRequests=false;
  paginationLink='<'+oldOrigin+'/v1/models?page=2>; rel="next"';
  requests.length=0;
  assert.equal((await catalog()).ok,false);
  assert.deepEqual(requests.map(item=>item.label),['new']);
  paginationLink=undefined;
  failGeneration=true;
  const errorPackets=await chat();
  assert.match(errorPackets,/"type":"error"/);
  const diagnostics=await (await request('/api/diagnostics')).text();
  const publicConfig=await (await request('/api/config')).text();
  for(const adapter of ['anthropic','gemini']){
    await save({...moved,adapter,apiKey:replacementKey});
    requests.length=0;
    await json(check());
    assert.ok(requests.some(item=>item[adapter]===replacementKey&&!item.bearer));
  }
  const cleared=await save({...moved,adapter:'gemini',apiKey:replacementKey,clearApiKey:true});
  assert.equal(cleared.credentialCleared,false);
  assert.equal(cleared.providerAccessChanged,true);
  assert.equal(cleared.providers.at(-1).hasKey,false);
  assert.equal(cleared.providers.at(-1).catalog.length,0);
  const disk=JSON.parse(await readFile(join(dir,'data','config.json'),'utf8'));
  assert.equal(disk.providers.at(-1).apiKey,'');
  child.kill();
  await exited;
  assert.ok([errorPackets,diagnostics,publicConfig,logs].every(value=>!value.includes(originalKey)&&!value.includes(replacementKey.slice(0,16))),
    'provider keys must be absent from API errors, diagnostics, public config and logs');
});
