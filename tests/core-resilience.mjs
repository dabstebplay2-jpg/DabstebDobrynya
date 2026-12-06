
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {settingsKey} from '../src/model-settings.mjs';

const model='chosen-model';
const auth='fixture-only-token';
const answer='Потоковый ответ.';
const damaged={
  chats:'{"version":1,"records":[',
  projects:'[{"id":"project","chatId":"chat","files":[null]}]',
  tasks:'[{"id":"task","chatId":"chat","actions":[null]}]',
  diagnostics:'[{"component":"agent","severity":"invalid"}]',
  memory:'{"version":1,"entries":null}',
  extensions:'{"builtin":{"web_search":false},"tools":',
  'local-models':'{"version":1,"models":[]}'
};
const packet=(res,delta,reason=null)=>res.write('data: '+JSON.stringify({choices:[{delta,finish_reason:reason}]})+'\n\n');
function finish(res){packet(res,{},'stop');res.end('data: [DONE]\n\n');}

async function fixture(t,{stores={},dirs=[],extraFiles={},config,invalidConfig,preload,upstream}={}){
  const root=await mkdtemp(join(tmpdir(),'dd-core-resilience-'));
  const data=join(root,'data');
  const arrivals=[];
  let app,stderr='';
  const backend=createServer(async(req,res)=>{
    const chunks=await Array.fromAsync(req);
    const input=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):null;
    const record={path:req.url,auth:req.headers.authorization,body:input};
    arrivals.push(record);
    if(await upstream?.(record,res))return;
    if(req.url.startsWith('/search'))return res.writeHead(503).end('offline');
    if(req.url.endsWith('/chat/completions')){
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      packet(res,{content:'Потоковый '});
      packet(res,{content:'ответ.'});
      finish(res);
      return;
    }
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(req.url==='/api/show'?'{"capabilities":["completion"]}':req.url.startsWith('/api/')?'{"models":[]}':'{"id":"chosen-model"}');
  });
  const bind=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;};
  const origin='http://127.0.0.1:'+await bind(backend);
  t.after(async()=>{
    if(app?.exitCode===null&&app.signalCode===null){const exited=once(app,'exit');app.kill();await exited;}
    backend.closeAllConnections();
    await new Promise(resolve=>backend.close(resolve));
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  await Promise.all(['server.mjs','src','prompts'].map(name=>cp(new URL('../'+name,import.meta.url),join(root,name),{recursive:true})));
  await mkdir(data);
  const settings={ollamaUrl:origin,providers:[
    {id:'other',name:'Other fixture',baseUrl:origin+'/other/v1',apiKey:'other-fixture-token',models:['other-model']},
    {id:'selected',name:'Selected fixture',adapter:'openai',baseUrl:origin+'/chosen/v1',apiKey:auth,models:[model],timeoutSeconds:4}
  ],search:{enabled:true,adapter:'searxng',url:origin,readPages:true}};
  Object.assign(settings,config?.(origin));
  for(const name of dirs)await mkdir(join(data,name));
  const stored={config:invalidConfig??JSON.stringify(settings),...stores};
  for(const [name,value] of Object.entries(stored)){
    if(value!==null)await writeFile(join(data,name+'.json'),typeof value==='function'?value(origin):value);
  }
  for(const [name,value] of Object.entries(extraFiles))await writeFile(join(data,name),value);
  if(invalidConfig!==undefined)await writeFile(join(data,'config.json.pending.tmp'),JSON.stringify(settings));
  if(preload)await writeFile(join(root,'fault-fixture.mjs'),preload);
  const reservation=createServer(), port=await bind(reservation);
  await new Promise(resolve=>reservation.close(resolve));
  app=spawn(process.execPath,[...(preload?['--import','./fault-fixture.mjs']:[]),'server.mjs'],
    {cwd:root,env:{...process.env,PORT:String(port)},windowsHide:true,stdio:['ignore','ignore','pipe']});
  app.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-2000);});
  const base='http://127.0.0.1:'+port;
  const diagnosticPath='/api/diagnostics';
  const diagnostics=()=>fetch(base+diagnosticPath,{headers:{'x-dabi-diagnostics':'1'}}).then(res=>res.json());
  for(let n=0;;n++){
    if(await fetch(base+diagnosticPath,{headers:{'x-dabi-diagnostics':'1'}}).then(res=>res.ok,()=>false))break;
    assert.ok(n<140&&app.exitCode===null,'fixture failed to start: '+stderr);
    await delay(25);
  }
  const chat=(options={},signal,headers={})=>fetch(base+'/api/chat',{method:'POST',
    headers:{'content-type':'application/json',...headers},signal,body:JSON.stringify({kind:'api',providerId:'selected',model,
      searchProtocol:4,searchMode:'off',chatId:'chat',messages:[{role:'user',content:'Объясни принцип компиляции.'}],...options})});
  const get=(path,headers)=>fetch(base+path,{headers});
  const write=(path,body,method='PUT',headers={})=>fetch(base+path,{method,headers,body:JSON.stringify(body)});
  return {chat,get,write,diagnostics,arrivals,data,settings,
    modelCalls:()=>arrivals.filter(row=>row.path.endsWith('/chat/completions')||row.path==='/api/chat')};
}

async function* packets(response){
  assert.equal(response.status,200,response.ok?'':await response.text());
  let buffer='';
  assert.match(response.headers.get('content-type'),/^application\/x-ndjson/);
  for await(const part of response.body.pipeThrough(new TextDecoderStream())){
    buffer+=part;
    const lines=buffer.split('\n');
    buffer=lines.pop();
    for(const line of lines.filter(Boolean))yield JSON.parse(line);
  }
  assert.equal(buffer,'','NDJSON must end at a packet boundary');
}
const collect=async pending=>Array.fromAsync(packets(await pending));
const content=events=>events.filter(event=>event.type==='delta').map(event=>event.text).join('');
const warnings=events=>events.filter(event=>event.type==='warning').map(event=>event.text).join(' ');
function completed(events,{partial=false,text=answer}={}){
  assert.equal(content(events),text);
  assert.equal(events.at(-1)?.type,'done');
  assert.equal(Boolean(events.at(-1).partial),partial);
  assert.equal(events.filter(row=>row.type==='done').length,1);
  assert.ok(!events.some(row=>row.type==='error'));
  assert.equal(events.findLast(row=>row.type==='metrics')?.status,partial?'partial':'completed');
}
function selectedRequest(dd,{minimal=false}={}){
  const [request]=dd.modelCalls();
  assert.equal(dd.modelCalls().length,1);
  assert.equal(request.path,'/chosen/v1/chat/completions');
  assert.equal(request.auth,'Bearer '+auth);
  assert.equal(request.body.model,model);
  assert.equal(request.body.stream,true);
  if(minimal){
    assert.equal(request.body.tools,undefined);
    assert.equal(request.body.tool_choice,undefined);
    assert.ok(request.body.messages.every(row=>['system','user','assistant','developer'].includes(row.role)&&typeof row.content==='string'));
    assert.equal(dd.arrivals.some(row=>row.path.startsWith('/search')),false);
  }
  return request.body;
}
const assertStored=async(dd,name,value)=>assert.equal(await readFile(join(dd.data,name+'.json'),'utf8'),value);
const unavailable=async(dd,name)=>{
  const events=(await dd.diagnostics()).history;
  const entry=events.find(event=>event.operation===name+'_load');
  assert.equal(entry?.severity,'unavailable',name);
  assert.ok(entry?.code,name);
};
const routes={
  chats:dd=>dd.write('/api/chats',{},'PATCH'),
  projects:dd=>dd.get('/api/workspace?chatId=chat'),
  tasks:dd=>dd.get('/api/tasks?chatId=chat'),
  memory:dd=>dd.get('/api/memory'),
  extensions:dd=>dd.get('/api/extensions',{'x-dabi-extensions':'1'}),
  'local-models':dd=>dd.get('/api/local-models',{'x-dabi-local-manager':'1'})
};
const labels={chats:/История/u,projects:/Workspace/u,tasks:/задач/u,diagnostics:/диагностики/u,
  memory:/Память/u,extensions:/расширений/u,'local-models':/Каталог локальных моделей/u};

test('startup isolates each damaged store, reports it and keeps a chosen streaming connection',async t=>{
  for(const [name,damage] of Object.entries(damaged))await t.test(name,async sub=>{
    const dd=await fixture(sub,{stores:{[name]:damage}});
    const minimal=['chats','projects','extensions'].includes(name);
    const options=name==='projects'?{workspace:{enabled:true},messages:[{role:'user',content:'Подготовь проект.'}]}:{};
    const events=await collect(dd.chat(options));
    completed(events,{partial:minimal});
    assert.match(warnings(events),labels[name]);
    selectedRequest(dd,{minimal});
    if(name==='chats'){
      const body=await dd.get('/api/chats').then(res=>res.json());
      assert.equal(body.canImportLegacy,false);
      assert.match(body.storageWarning,labels.chats);
    }else{
      const history=await dd.get('/api/chats').then(res=>res.json());
      assert.equal(history.canImportLegacy,true);
    }
    if(routes[name]){
      const response=await routes[name](dd);
      assert.equal(response.status,503);
      assert.equal(typeof (await response.json()).code,'string');
    }
    if(name==='extensions'){
      const image=await dd.chat({imageAction:{kind:'generate',approved:true,prompt:'fixture'}});
      assert.equal(image.status,403);
      assert.match((await image.json()).error,/отключён/u);
      assert.equal(dd.modelCalls().length,1);
    }
    if(name!=='projects'){
      const response=await dd.write('/api/workspace',{chatId:'chat',action:'create',name:'Изолированный проект'},'POST');
      assert.equal(response.status,200);
    }
    await unavailable(dd,name);
    await assertStored(dd,name,damage);
  });
});

test('unreadable diagnostics and memory paths stay intact while independent writes and chat work',async t=>{
  const dd=await fixture(t,{dirs:['diagnostics.json','memory.json']});
  const events=await collect(dd.chat());
  completed(events);
  assert.match(warnings(events),/Память.*диагностики/u);
  selectedRequest(dd);
  for(const name of ['diagnostics','memory']){
    assert.ok((await stat(join(dd.data,name+'.json'))).isDirectory());
    await unavailable(dd,name);
  }
  const response=await dd.write('/api/chats',{operations:[{id:'fresh',baseRevision:null,operationId:'create',chat:{id:'fresh'}}]},'PATCH');
  assert.equal(response.status,200);
  assert.equal((await dd.get('/api/memory')).status,503);
});

test('diagnostics switches to an in-memory journal when an atomic replacement fails',async t=>{
  const existing='[]';
  const dd=await fixture(t,{stores:{diagnostics:existing,projects:damaged.projects},preload:
    "import fs from 'node:fs/promises'; import {basename} from 'node:path'; import {syncBuiltinESMExports} from 'node:module';"+
    "const rename=fs.rename; fs.rename=(from,to)=>basename(to)==='diagnostics.json'?Promise.reject(Object.assign(Error('fixture'),{code:'EACCES'})):rename(from,to);"+
    "syncBuiltinESMExports();"});
  await unavailable(dd,'diagnostics');
  const events=await collect(dd.chat({workspace:{enabled:true}}));
  completed(events,{partial:true});
  assert.match(warnings(events),/диагностики/u);
  await assertStored(dd,'diagnostics',existing);
});

test('all auxiliary stores down: an authorized toolless stream excludes old history and attachments',async t=>{
  let sendRemainder;
  const remainder=new Promise(resolve=>{sendRemainder=resolve;});
  t.after(sendRemainder);
  const dd=await fixture(t,{stores:damaged,config:()=>({execution:{enabled:true}}),upstream:async(record,res)=>{
    if(!record.path.endsWith('/chat/completions'))return false;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    packet(res,{content:'Потоковый '});
    await remainder;
    packet(res,{tool_calls:[{index:0,id:'forged',type:'function',function:{name:'workspace_write',arguments:'{}'}}]});
    packet(res,{content:'ответ.'});
    finish(res);
    return true;
  }});
  const events=[];
  const iterator=packets(await dd.chat({searchMode:'on',task:{userId:'saved-user',replyId:'reply'},
    workspace:{enabled:true,projectId:'private-project'},messages:[
      {role:'user',content:'OLDER_CLIENT_TEXT'},
      {role:'assistant',content:'PREVIOUS_PRIVATE_FOLDER_OUTPUT',localFolderAnswer:true},
      {role:'user',content:'Текущий текст.',attachments:[{name:'fixture-private.txt',data:'data:text/plain;base64,QUxM'}]}
    ]},AbortSignal.timeout(6000)));
  try {
    for await(const event of iterator){
      events.push(event);
      if(event.type==='delta')sendRemainder();
    }
  }finally{sendRemainder();}
  completed(events,{partial:true});
  assert.match(warnings(events),/История.*задач.*Workspace.*Память.*расширений.*диагностики.*Каталог.*Вложения/u);
  assert.ok(!events.some(row=>['task','sources','work_event','project','artifact','extension_approval','folder_consent'].includes(row.type)));
  const request=selectedRequest(dd,{minimal:true});
  assert.deepEqual(request.messages.filter(row=>row.role!=='system'),[{role:'user',content:'Текущий текст.'}]);
  assert.match(request.messages[0].content,/Не утверждай, что выполнил действия, прочитал файлы или проверил источники/u);
  const log=(await dd.diagnostics()).history;
  assert.ok(log.some(row=>row.code==='AGENT_MINIMAL_MODE'&&row.requestId));
  assert.ok(log.some(row=>row.code==='AGENT_EVIDENCE_PARTIAL'));
  assert.ok(!JSON.stringify(log).includes(auth));
  for(const [name,value] of Object.entries(damaged))await assertStored(dd,name,value);
});

test('known-only search failure permits an explicit no-tool text answer using the same model',async t=>{
  const dd=await fixture(t);
  const search=await dd.get('/api/search-test').then(res=>res.json());
  assert.equal(search.status,'failed');
  const searched=dd.arrivals.filter(row=>row.path.startsWith('/search')).length;
  assert.ok(searched>0);
  const events=await collect(dd.chat({searchMode:'on'}));
  completed(events,{partial:true});
  assert.match(warnings(events),/веб-поиск временно недоступен/u);
  assert.equal(dd.arrivals.filter(row=>row.path.startsWith('/search')).length,searched);
  assert.equal(dd.modelCalls()[0].body.tools,undefined);
});

test('a pre-model optional catalog I/O failure enters minimal mode once',async t=>{
  const dd=await fixture(t,{dirs:['skills'],config:()=>({skills:{grants:{fixture:{enabled:true}}}}),preload:
    "import fs from 'node:fs/promises'; import {basename} from 'node:path'; import {syncBuiltinESMExports} from 'node:module';"+
    "const read=fs.readdir; fs.readdir=(path,...args)=>basename(path)==='skills'?Promise.reject(Object.assign(Error('fixture'),{code:'EIO'})):read(path,...args);"+
    "syncBuiltinESMExports();"});
  const events=await collect(dd.chat());
  completed(events,{partial:true});
  assert.match(warnings(events),/каталог навыков/u);
  selectedRequest(dd,{minimal:true});
  const eventsLog=(await dd.diagnostics()).history;
  assert.ok(eventsLog.some(row=>row.operation==='skills'&&row.code==='OPTIONAL_PREPARATION_UNAVAILABLE'));
});

test('corrupt config is recoverable offline and does not use a stale temp or default provider',async t=>{
  for(const invalidConfig of ['{"providers":[', '{"providers":[null]}'])await t.test(invalidConfig,async sub=>{
    const dd=await fixture(sub,{invalidConfig});
    for(const response of [await dd.chat(),await dd.chat({kind:'ollama'}),await dd.get('/api/config'),
      await dd.get('/api/models?kind=ollama'),await dd.write('/api/preferences',{systemPrompt:'test'}),
      await dd.write('/api/providers',{name:'new provider'},'POST')]){
      assert.equal(response.status,503);
      const packet=await response.json();
      assert.equal(packet.code,'CONFIG_STORAGE_UNAVAILABLE');
      assert.match(packet.error,/Восстановите.*config|config\.json.*Восстановите/u);
    }
    await unavailable(dd,'config');
    await assertStored(dd,'config',invalidConfig);
    assert.equal(await readFile(join(dd.data,'config.json.pending.tmp'),'utf8'),JSON.stringify(dd.settings));
    assert.equal(dd.arrivals.length,0);
    const response=await dd.write('/api/chats',{operations:[{id:'saved',baseRevision:null,operationId:'save',chat:{id:'saved'}}]},'PATCH');
    assert.equal(response.status,200);
    assert.equal((await dd.get('/api/chats').then(res=>res.json())).chats.length,1);
  });
});

test('preflight enforces shape, folder consent and local selection when fallback would otherwise apply',async t=>{
  const dd=await fixture(t,{stores:{projects:damaged.projects,'local-models':damaged['local-models']}});
  const malformed=await dd.chat({model:{name:model},workspace:{enabled:true}});
  assert.equal(malformed.status,400);
  const malformedTask=await dd.chat({task:{userId:'invalid'},workspace:{enabled:true}});
  assert.equal(malformedTask.status,400);
  const denied=await dd.chat({localFolderId:'unauthorized',workspace:{enabled:true}});
  assert.equal(denied.status,403);
  const unconnected=await dd.chat({localFolderId:'unauthorized',workspace:{enabled:true}},undefined,{'x-dabi-folder':'1'});
  assert.equal(unconnected.status,409);
  assert.match((await unconnected.json()).error,/папк/u);
  assert.equal((await dd.chat({providerId:'missing',workspace:{enabled:true}})).status,404);
  const localModel='local-00000000-0000-0000-0000-000000000000';
  for(const request of [{providerId:localModel,model:localModel},{kind:'ollama'}]){
    const response=await dd.chat(request);
    assert.equal(response.status,503);
    assert.equal((await response.json()).code,'ENGINE_CATALOG_FAILED');
  }
  assert.equal(dd.arrivals.length,0);
});

test('a managed budget cannot be dropped during a degradation',async t=>{
  const dd=await fixture(t,{stores:{tasks:damaged.tasks,chats:JSON.stringify([{id:'chat',messages:[
    {id:'saved-user',role:'user',content:'Выполни задачу.'}
  ]}])},config:()=>({modelSettings:{[settingsKey('api','selected',model)]:{active:{taskBudget:1}}}})});
  const response=await dd.chat({task:{userId:'saved-user',replyId:'reply'}});
  assert.equal(response.status,503);
  assert.match((await response.json()).detail,/бюджетом/u);
  assert.equal(dd.modelCalls().length,0);
  const resume=await dd.chat({resumeTaskId:'previous'});
  assert.equal(resume.status,503);
  await assertStored(dd,'tasks',damaged.tasks);
});

test('the real Resource Guard preflight refusal is not bypassed by minimal mode',async t=>{
  const dd=await fixture(t,{stores:{projects:damaged.projects,'local-models':origin=>{
    const address=new URL(origin);
    return JSON.stringify({version:1,directories:[],engines:{ollama:{host:'127.0.0.1',port:Number(address.port),hash:'fixture'}},
      models:{},ollamaFailures:{},guard:{enabled:true,ramReserve:512}});
  }},preload:
    "import os from 'node:os'; import {syncBuiltinESMExports} from 'node:module'; os.freemem=()=>1; syncBuiltinESMExports();"});
  const response=await dd.chat({kind:'ollama',workspace:{enabled:true}});
  assert.equal(response.status,409);
  const error=await response.json();
  assert.equal(error.code,'RESOURCE_GUARD');
  assert.equal(error.category,'resources');
  assert.equal(dd.modelCalls().length,0);
  assert.ok(dd.arrivals.some(row=>row.path==='/api/ps'));
  assert.ok((await dd.diagnostics()).history.some(row=>row.code==='RESOURCE_GUARD'));
});

test('metadata I/O failure uses known capabilities, while metadata authorization denial stops the request',async t=>{
  for(const status of [503,401,403])await t.test('HTTP '+status,async sub=>{
    const dd=await fixture(sub,{stores:{projects:damaged.projects},upstream:(record,res)=>{
      if(!record.path.includes('/models/'))return false;
      res.writeHead(status).end();
      return true;
    }});
    const response=await dd.chat({workspace:{enabled:true},reasoningChoice:null});
    if(status===503){
      const events=await collect(response);
      completed(events,{partial:true});
      assert.match(warnings(events),/возможностях модели/u);
      selectedRequest(dd,{minimal:true});
      assert.ok((await dd.diagnostics()).history.some(row=>row.code==='MODEL_CAPABILITY_DISCOVERY_FAILED'));
    }else{
      assert.equal(response.status,status);
      assert.equal((await response.json()).category,'provider');
      assert.equal(dd.modelCalls().length,0);
    }
  });
});

test('chosen provider failures and missing models are terminal in minimal mode',async t=>{
  for(const status of [401,403,404,429])await t.test('HTTP '+status,async sub=>{
    const dd=await fixture(sub,{stores:{chats:damaged.chats},upstream:(record,res)=>{
      if(!record.path.endsWith('/chat/completions'))return false;
      res.writeHead(status,{'Content-Type':'application/json'}).end('{"error":"fixture model refused"}');
      return true;
    }});
    const events=await collect(dd.chat());
    assert.equal(events.find(row=>row.type==='error')?.status,status);
    assert.equal(events.findLast(row=>row.type==='metrics')?.status,'failed');
    assert.ok(!events.some(row=>row.type==='done'||row.type==='delta'));
    selectedRequest(dd,{minimal:true});
  });
});

test('minimal mode cancels the real upstream stream and never starts another provider call',async t=>{
  let upstreamClosed;
  const closed=new Promise(resolve=>{upstreamClosed=resolve;});
  const dd=await fixture(t,{stores:{chats:damaged.chats},upstream:(record,res)=>{
    if(!record.path.endsWith('/chat/completions'))return false;
    res.on('close',upstreamClosed);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    packet(res,{content:'Открытый поток.'});
    return true;
  }});
  const controller=new AbortController();
  await assert.rejects(async()=>{
    for await(const event of packets(await dd.chat({},controller.signal))){
      if(event.type==='delta')controller.abort();
      assert.notEqual(event.type,'done');
    }
  },{name:'AbortError'});
  await Promise.race([closed,delay(2500,undefined,{ref:false}).then(()=>assert.fail('provider stream stayed open'))]);
  for(let i=0;;i++){
    if((await dd.diagnostics()).history.some(row=>row.code==='AGENT_CANCELLED'))break;
    assert.ok(i<30,'missing cancellation diagnostic');
    await delay(30);
  }
  selectedRequest(dd,{minimal:true});
});

test('abort during metadata discovery prevents generation and aborts the upstream metadata request',async t=>{
  let entered, disconnected;
  const enteredMetadata=new Promise(resolve=>{entered=resolve;});
  const closed=new Promise(resolve=>{disconnected=resolve;});
  const dd=await fixture(t,{upstream:(record,res)=>{
    if(!record.path.includes('/models/'))return false;
    res.on('close',disconnected);
    entered();
    return true;
  }});
  const controller=new AbortController();
  const response=dd.chat({reasoningChoice:null},controller.signal).catch(error=>error);
  await enteredMetadata;
  controller.abort();
  assert.equal((await response).name,'AbortError');
  await Promise.race([closed,delay(2500,undefined,{ref:false}).then(()=>assert.fail('metadata request stayed open'))]);
  assert.equal(dd.modelCalls().length,0);
});

test('healthy startup preserves ordinary chat and does not consume uncommitted chat snapshots',async t=>{
  const uncommitted=JSON.stringify([{id:'not-committed'}]);
  const dd=await fixture(t,{extraFiles:{'chats.json.uncommitted.tmp':uncommitted}});
  const events=await collect(dd.chat());
  completed(events);
  selectedRequest(dd);
  assert.equal(warnings(events),'');
  assert.equal((await dd.get('/api/chats').then(res=>res.json())).chats.length,0);
  assert.equal(await readFile(join(dd.data,'chats.json.uncommitted.tmp'),'utf8'),uncommitted);
});


test('unreadable configuration leaves independent storage available',async t=>{
  const dd=await fixture(t,{dirs:['config.json'],stores:{config:null}});
  const response=await dd.chat();
  assert.equal(response.status,503);
  assert.equal((await response.json()).code,'CONFIG_STORAGE_UNAVAILABLE');
  assert.equal((await dd.get('/api/workspace?chatId=chat')).status,200);
  assert.equal((await dd.get('/api/local-models')).status,403);
  assert.equal((await dd.write('/api/context-window',{},'POST')).status,403);
  assert.equal((await dd.write('/api/extensions',{},'POST')).status,403);
  assert.ok((await stat(join(dd.data,'config.json'))).isDirectory());
  assert.equal(dd.arrivals.length,0);
});

test('minimal mode respects the history protection for local folder output',async t=>{
  const dd=await fixture(t,{stores:{projects:damaged.projects,chats:JSON.stringify([{id:'chat',messages:[
    {role:'assistant',content:'PROTECTED_FOLDER_OUTPUT',localFolderAnswer:true}
  ]}])}});
  const events=await collect(dd.chat({workspace:{enabled:true},messages:[
    {role:'user',content:'Разрешённый контекст.'},
    {role:'assistant',content:'PROTECTED_FOLDER_OUTPUT'},
    {role:'user',content:'Продолжи текстом.'}
  ]}));
  completed(events,{partial:true});
  const body=selectedRequest(dd,{minimal:true});
  assert.deepEqual(body.messages.filter(row=>row.role!=='system').map(row=>row.content),
    ['Разрешённый контекст.','Продолжи текстом.']);
});

test('interrupted minimal stream preserves emitted text and terminates with an error',async t=>{
  const dd=await fixture(t,{stores:{projects:damaged.projects},upstream:(record,res)=>{
    if(!record.path.endsWith('/chat/completions'))return false;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    packet(res,{content:'Доступный фрагмент.'});
    res.end();
    return true;
  }});
  const events=await collect(dd.chat({workspace:{enabled:true}}));
  assert.equal(content(events),'Доступный фрагмент.');
  assert.equal(events.at(-1)?.type,'error');
  assert.equal(events.at(-1)?.category,'interrupted');
  assert.equal(events.findLast(row=>row.type==='metrics')?.status,'partial');
  assert.ok(!events.some(row=>row.type==='done'));
  selectedRequest(dd,{minimal:true});
});

