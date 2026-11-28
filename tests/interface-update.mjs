import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {cleanWorkEvent,publicFolderQueries,workJournal} from '../src/work-events.mjs';
import {keepWorkEvent,settleWork} from '../src/chat-presentation.mjs';
import {toolRegistry} from '../src/tool-registry.mjs';

test('only public terms from the latest user message can be sent by a folder turn',()=>{
  assert.deepEqual(publicFolderQueries(['Node streams','privateEndpoint','C:\\Project\\secret.js',
    'private.js','other vendor','token ABC123'],String.raw`Сверь Node streams с C:\Project\secret.js и private.js`),['Node streams']);
});

test('work journal reports overlap and distinct terminal states without leaking raw arguments',async ()=>{
  const sent = [], controller = new AbortController();
  const journal = workJournal(event=>sent.push(event),value=>String(value).replace('SECRET','[скрыто]'),controller.signal);
  const a=journal.run('read_pages',async()=>{await delay(4); return [];},{items:['Документация']});
  const b=journal.run('verify',async()=>({error:{message:'SECRET',code:'CHECK_ERROR'}}));
  await Promise.all([a,b]);
  assert.deepEqual(sent.map(event=>event.state),['running','running','error','completed']);
  assert.match(sent[2].error,/\[скрыто\]/u);
  const message={};
  for(const event of sent) keepWorkEvent(message,event);
  assert.equal(message.work.length,2);
  keepWorkEvent(message,{id:'later',kind:'answer',state:'running'});
  message.completion='stopped';
  settleWork(message);
  assert.equal(message.work.at(-1).state,'cancelled');
  assert.equal(cleanWorkEvent({id:'bad-id',kind:'tool',state:'unknown'}),null);
});

test('DTR observer distinguishes rejected, successful and failed operations',async ()=>{
  const observed = [];
  const registry=toolRegistry([{name:'folder_read',permission:'read',available:()=>true,describe:()=>({
    type:'function',function:{name:'folder_read',parameters:{type:'object',properties:{path:{type:'string'}},required:['path']}}
  }),run:({path})=>path==='good.js'?{text:'fixture'}:{ok:false,error:{code:'FOLDER_PATH_BLOCKED',message:'Путь закрыт'}}}],
  new Set(['read']),{observe:event=>observed.push(event)});
  const offered=registry.offer();
  for(const args of [{},{path:'good.js'},{path:'other.js'}]) {
    await registry.invoke({name:'folder_read',rawArguments:args},offered);
  }
  assert.deepEqual(observed.map(event=>event.phase),['error','running','completed','running','error']);
  assert.equal(observed[1].id,observed[2].id);
  assert.equal(observed[3].id,observed[4].id);
});

test('HTTP emits real search actions, streams text, preserves journal and honours off',async t=>{
  const root=await mkdtemp(join(tmpdir(),'dabi-interface-'));
  let provider, child, exited;
  t.after(async()=>{
    if (child) { child.kill(); await exited; }
    if (provider?.listening) await new Promise(resolve=>provider.close(resolve));
    await rm(root,{recursive:true,force:true,maxRetries:3});
  });
  for(const path of ['server.mjs','src','prompts','app.js','index.html','interface.css']) {
    await cp(new URL('../'+path,import.meta.url),join(root,path),{recursive:true});
  }
  await mkdir(join(root,'data'));
  let webRequests=0;
  provider=createServer(async(req,res)=>{
    if(req.url?.startsWith('/search')) {
      webRequests++;
      await delay(15);
      res.setHeader('Content-Type','application/json');
      return res.end(JSON.stringify({results:[{url:'https://nodejs.org/en/learn/modules',title:'Node.js modules',content:'Node.js modules documentation'}]}));
    }
    const buffers=[];
    for await (const chunk of req) buffers.push(chunk);
    const body=JSON.parse(Buffer.concat(buffers));
    if(req.url==='/api/show') {
      res.setHeader('Content-Type','application/json');
      return res.end(JSON.stringify({capabilities:['completion','tools']}));
    }
    const packet=value=>JSON.stringify(value)+'\n';
    res.setHeader('Content-Type','application/x-ndjson');
    if(body.tools?.some(tool=>tool.function.name==='web_search') && !body.messages.some(message=>message.role==='tool')) {
      res.write(packet({message:{tool_calls:[{function:{name:'web_search',arguments:{queries:['Node.js modules']}}}]}}));
    } else {
      res.write(packet({message:{content:'**Node.js** '}}));
      await delay(10);
      res.write(packet({message:{content:'поддерживает модули.'}}));
    }
    res.end(packet({done:true,done_reason:'stop'}));
  });
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  const endpoint='http://127.0.0.1:'+provider.address().port;
  const portProbe=createServer().listen(0,'127.0.0.1');
  await once(portProbe,'listening');
  const {port}=portProbe.address();
  await new Promise(resolve=>portProbe.close(resolve));
  await writeFile(join(root,'data','config.json'),JSON.stringify({ollamaUrl:endpoint,providers:[],
    search:{enabled:true,adapter:'searxng',url:endpoint,readPages:false,maxQueries:3}}));
  child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:String(port)},stdio:'ignore'});
  exited=once(child,'exit');
  const base='http://127.0.0.1:'+port;
  const get=path=>fetch(base+path);
  for(let attempt=0;;attempt++) {
    try { if((await get('/api/config')).ok) break; } catch {}
    if(attempt>=60) assert.fail('Local server unavailable');
    await delay(40);
  }
  const html=await (await get('/')).text();
  assert.match(html,/id="sidebarResize"/u);
  assert.match(html,/id="webSwitch"/u);
  assert.equal((await get('/interface.css')).status,200);
  const json=(method,data)=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  async function ask(searchMode) {
    const response=await fetch(base+'/api/chat',json('POST',{kind:'ollama',model:'fixture',chatId:'test',
      searchMode,messages:[{role:'user',content:'Поясни Node.js modules'}]}));
    assert.equal(response.status,200);
    const packets=(await response.text()).trim().split('\n').map(JSON.parse);
    assert.equal(packets.at(-1).type,'done');
    return packets;
  }
  const on=await ask('auto');
  const state=on.filter(packet=>packet.type==='work_event').map(packet=>packet.event);
  assert.ok(state.some(event=>event.kind==='search_batch'&&event.state==='running'));
  assert.ok(state.some(event=>event.kind==='search_batch'&&event.state==='completed'));
  assert.ok(state.some(event=>event.kind==='answer'&&event.state==='completed'));
  assert.ok(on.some(event=>event.type==='validated_output'||event.type==='delta'));
  const count=webRequests;
  assert.ok(count>0);
  const off=await ask('off');
  assert.equal(webRequests,count);
  assert.ok(off.filter(packet=>packet.type==='delta').length>=2);
  const message={id:'msg',role:'assistant',content:'Ответ',work:[]};
  for(const event of state) keepWorkEvent(message,event);
  const put=await fetch(base+'/api/chats',json('PUT',{chats:[{id:'test',title:'История',searchMode:'off',messages:[message]}]}));
  assert.ok(put.ok);
  const saved=(await (await get('/api/chats')).json()).chats[0];
  assert.equal(saved.searchMode,'off');
  assert.deepEqual(saved.messages[0].work,message.work);
});
