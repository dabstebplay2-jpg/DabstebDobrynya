import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {compactViewport} from '../src/chat-presentation.mjs';
import {cleanAgentEvent,workJournal} from '../src/work-events.mjs';

test('mobile viewport reflows only for a substantial, unzoomed visual occlusion',()=>{
  assert.equal(compactViewport(844,{height:437.8,scale:1}),437);
  assert.equal(compactViewport(844,{height:805,scale:1}),null);
  assert.equal(compactViewport(844,{height:412,scale:2}),null);
  assert.equal(compactViewport(844,undefined),null);
});

test('work records measured duration and retains only the typed Agent Harness fields', async () => {
  const records=[];
  const journal=workJournal(event=>records.push(event),String,new AbortController().signal);
  await journal.run('folder_read',()=>delay(12),{items:['README.md']});
  assert.deepEqual(records.map(event=>event.state),['running','completed']);
  assert.equal(records[0].elapsedMs,undefined);
  assert.ok(records[1].elapsedMs>=0);
  assert.equal(records[1].items[0],'README.md');
  const raw={type:'agent_execution',version:1,state:'partial',sequence:7,tool:'folder_read',
    operation:'tool',reason:'tool_budget',callId:'fixture-credential',progressed:false,
    rawArguments:{path:'README.md'},budget:{remaining:0,attempted:12,noise:4}};
  const expected={version:1,state:'partial',sequence:7,tool:'folder_read',operation:'tool',reason:'tool_budget',
    progressed:false,budget:{attempted:12,remaining:0}};
  assert.deepEqual(cleanAgentEvent(raw,value=>value==='fixture-credential'?'[скрыто]':value),expected);
  assert.equal(cleanAgentEvent({...raw,version:2}),null);
  assert.equal(cleanAgentEvent({...raw,state:'unexpected'}),null);
});

test('Obsidian assets are limited to explicit routes and chat reload retains typed activity', async t => {
  const root=await mkdtemp(join(tmpdir(),'dd-obsidian-'));
  let stop=async()=>{};
  t.after(async()=>{await stop();await rm(root,{recursive:true,force:true,maxRetries:3});});
  for (const item of ['server.mjs','src','prompts','index.html','obsidian.css','assets/obsidian','assets/mascot/animations.json']) {
    await cp(new URL('../'+item,import.meta.url),join(root,item),{recursive:true});
  }
  await mkdir(join(root,'data'));
  await writeFile(join(root,'data','inaccessible.txt'),'private fixture');
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const {port}=probe.address();
  await new Promise(resolve=>probe.close(resolve));
  const app='http://127.0.0.1:'+port;
  async function start() {
    const child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:String(port)},stdio:'ignore'});
    const exited=once(child,'exit');
    stop=async()=>{if(child.exitCode===null){child.kill();await exited;}};
    for (let i=0;i<80;i++) {
      if (await fetch(app+'/api/config').then(response=>response.ok,()=>false)) return;
      await delay(35);
    }
    assert.fail('App unavailable');
  }
  await start();
  const manifest=await fetch(app+'/assets/obsidian/animations.json').then(response=>response.json());
  assert.equal(Object.keys(manifest.animations).length,8);
  for (const name of Object.keys(manifest.animations)) {
    const response=await fetch(app+'/assets/obsidian/'+name+'.webp');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'image/webp');
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    assert.match(response.headers.get('content-security-policy'),/object-src 'none'/u);
    assert.equal(Buffer.from(await response.arrayBuffer()).toString('ascii',8,12),'WEBP');
  }
  for (const file of ['/data/inaccessible.txt','/assets/mascot/animations.json','/assets/obsidian/another.webp']) {
    assert.equal((await fetch(app+file)).status,404);
  }
  const partial={id:'new-result',role:'assistant',content:'Один результат',completion:'partial',
    agentTrace:[{version:1,sequence:1,state:'partial',tool:'folder_read',reason:'tool_budget',rawArguments:'exclude',
      budget:{attempted:12,successful:12,remaining:0}}],
    work:[{id:'step-1',kind:'folder_read',state:'completed',elapsedMs:28,items:['README.md']}]};
  const old={id:'old-result',role:'assistant',content:'Старый ответ'};
  const result=await fetch(app+'/api/chats',{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({chats:[{id:'legacy-chat',title:'Fixture',messages:[old,partial]}]})});
  assert.equal(result.status,200);
  await stop();
  await start();
  const history=await fetch(app+'/api/chats').then(response=>response.json());
  const [previous,saved]=history.chats[0].messages;
  assert.equal(previous.content,old.content);
  assert.equal(previous.agentTrace,undefined);
  assert.equal(saved.completion,'partial');
  assert.deepEqual(saved.agentTrace,[cleanAgentEvent(partial.agentTrace[0])]);
  assert.deepEqual(saved.work,partial.work);
  await stop();
});
