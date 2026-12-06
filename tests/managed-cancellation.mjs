
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,readdir,readFile,realpath,rm,writeFile,watch} from 'node:fs/promises';
import {createServer,request} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {settingsKey} from '../src/model-settings.mjs';

const chatId='disconnect';
const taskInput={userId:'user',replyId:'reply'};
const packet=(res,delta,reason=null)=>res.write('data: '+JSON.stringify({choices:[{delta,finish_reason:reason}]})+'\n\n');
const fixtureCode=String.raw`
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {Server,ServerResponse} from 'node:http';
import {basename} from 'node:path';
const emit=(event,detail={})=>process.send({event,...detail});
const originalEmit=Server.prototype.emit;
Server.prototype.emit=function(name,...args){
  if(name==='request'&&args[0]?.url==='/api/chat')
    args[1].once('close',()=>{if(!args[1].writableEnded)emit('client-closed');});
  const result=originalEmit.call(this,name,...args);
  if(name==='listening'&&this.address()?.port===Number(process.env.PORT))emit('listening');
  return result;
};
const originalTimeout=AbortSignal.timeout;
const deadline=new AbortController();
AbortSignal.timeout=function(ms){return ms===7000?deadline.signal:originalTimeout.call(this,ms);};
let armed, gate, guard, retryFile;
async function holdRename(point,checkpoint){
  armed=null;
  const held=Promise.withResolvers();
  gate={...held,point};
  emit('rename-blocked',{point,state:checkpoint?.state,reason:checkpoint?.reason});
  await held.promise;
  gate=null;
}
function revokeGuard(point){
  if(!guard)throw Error('Missing fixture lease');
  guard.abort(Object.assign(Error('Controlled Resource Guard revocation'),{code:'RESOURCE_GUARD'}));
  emit('guarded',{point});
}
globalThis.ddFixtureLease=lease=>{
  guard=new AbortController();
  lease.signal=AbortSignal.any([guard.signal,...(lease.signal?[lease.signal]:[])]);
  const release=lease.release;
  lease.release=()=>{release();emit('lease-released');};
};
const write=ServerResponse.prototype.write;
ServerResponse.prototype.write=function(chunk,...args){
  if(this.req.url==='/api/chat'){
    const packet=JSON.parse(chunk);
    if(packet.type==='task'&&packet.task.state!=='running'){
      if(armed==='guard-after-commit'){
        armed=null;
        revokeGuard('after-commit');
      }
      emit('terminal-task-packet');
    }
  }
  return write.call(this,chunk,...args);
};
process.on('message',command=>{
  if(command.arm){armed=command.arm;emit('armed',{point:armed});}
  if(command.release&&gate?.point===command.release)gate.resolve();
  if(command.expire){
    deadline.abort(new DOMException('Controlled overall deadline','TimeoutError'));
    emit('expired');
  }
  if(command.guard)revokeGuard(command.guard);
});
const rename=fs.rename;
fs.rename=async(from,to)=>{
  const name=basename(to);
  let point, checkpoint;
  if(name==='tasks.v2.json'){
    const latest=JSON.parse(await fs.readFile(from,'utf8')).tasks.findLast(row=>row.chatId==='disconnect');
    if(latest?.state!=='running')checkpoint=latest;
    if(checkpoint)point='terminal';
  } else if(name==='projects.json')point='workspace';
  if(checkpoint&&armed==='retry-terminal'){
    armed='hold-retry';
    retryFile=from;
    emit('rename-failed',{code:'EPERM',reason:checkpoint.reason});
    throw Object.assign(Error('Synthetic Windows sharing violation'),{code:'EPERM'});
  }
  if(checkpoint&&armed==='hold-retry'){
    if(from!==retryFile)throw Error('The retry must use the same staged checkpoint');
    point='hold-retry';
  }
  if(point&&point===armed)await holdRename(point,checkpoint);
  if(checkpoint&&armed==='reject-terminal'){
    armed=null;
    throw Object.assign(Error('Synthetic permanent storage failure'),{code:'EIO'});
  }
  try {
    await rename(from,to);
    if(checkpoint&&armed==='terminal-after-rename')await holdRename('terminal-after-rename',checkpoint);
    if(checkpoint)emit('rename-committed',{state:checkpoint.state,reason:checkpoint.reason});
  }
  catch(error){
    if(checkpoint)emit('rename-failed',{code:error.code,reason:checkpoint.reason});
    throw error;
  }
};
syncBuiltinESMExports();
`;
const selectorFailureMessage='selector-fixture-private';
async function fixture(t,{ollama=false,selectorFails=false,observeFinalization=false}={}){
  const root=await mkdtemp(join(tmpdir(),'dd-managed-cancel-'));
  const data=join(root,'data'), taskFile=join(data,'tasks.v2.json');
  const held=Promise.withResolvers(), callClosed=Promise.withResolvers();
  let child, base, providerCalls=0;
  const requests=new Set();
  let mode='hold', active;
  const provider=createServer(async(req,res)=>{
    const incoming=await Array.fromAsync(req);
    if(req.url==='/api/show'){
      res.setHeader('content-type','application/json');
      return res.end('{"capabilities":["completion"]}');
    }
    if(req.url==='/api/ps'||req.url==='/api/tags'){
      res.setHeader('content-type','application/json');
      return res.end('{"models":[]}');
    }
    if(req.method==='GET'){
      res.setHeader('content-type','application/json');
      return res.end('{"id":"fixture","context_length":32000,"supported_parameters":["max_tokens","tools"]}');
    }
    const body=JSON.parse(Buffer.concat(incoming).toString());
    ++providerCalls;
    const native=req.url==='/api/chat';
    res.once('close',()=>callClosed.resolve());
    if(mode==='tool'&&providerCalls===1){
      assert.ok(body.tools.some(row=>row.function.name==='workspace_write'));
      res.setHeader('content-type','application/json');
      return res.end(JSON.stringify({choices:[{message:{tool_calls:[{id:'one',type:'function',
        function:{name:'workspace_write',arguments:'{"files":[{"path":"note.txt","content":"written"}]}'}}]},
        finish_reason:'tool_calls'}]}));
    }
    if(mode==='complete'){
      res.setHeader('content-type','application/json');
      return res.end(native?'{"message":{"content":"Готово."},"done":true,"done_reason":"stop"}':
        '{"choices":[{"message":{"content":"Готово."},"finish_reason":"stop"}]}');
    }
    if(mode==='stream'){
      res.writeHead(200,{'content-type':native?'application/x-ndjson':'text/event-stream'});
      if(native)res.write('{"message":{"content":"Доступный фрагмент."},"done":false}\n');
      else packet(res,{content:'Доступный фрагмент.'});
    }
    active=res;
    held.resolve();
  });
  async function bind(server){
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    return server.address().port;
  }
  const upstream='http://127.0.0.1:'+await bind(provider);
  t.after(async()=>{
    for(const outgoing of requests)outgoing.destroy();
    await stop();
    active?.destroy();
    provider.closeAllConnections();
    await new Promise(resolve=>provider.close(resolve));
    if(process.env.DD_KEEP_CANCELLATION_FIXTURES!=='1')await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  await Promise.all(['server.mjs','src','prompts'].map(name=>cp(new URL('../'+name,import.meta.url),join(root,name),{recursive:true})));
  await mkdir(data);
  const serverFile=join(root,'server.mjs');
  let source=await readFile(serverFile,'utf8');
  const anchor='const lease=await localManager?.leaseChat({...input,context:ollamaContext});';
  assert.ok(source.includes(anchor));
  source=source.replace(anchor,anchor+'\n  if(lease)globalThis.ddFixtureLease(lease);');
  if(selectorFails){
    const selector='function selectManagedResult() {';
    assert.ok(source.includes(selector));
    source=source.replace(selector,selector+'\n    throw Error('+JSON.stringify(selectorFailureMessage)+');');
  }
  if(observeFinalization){
    // Observe projections before transport drops them on a disconnected socket.
    const emit='function emit(res, event) {';
    const finalize='if (runner) return await finalizeManaged();';
    assert.ok(source.includes(emit)&&source.includes(finalize));
    source=source.replace(emit,emit+`
      if(res.req.url==='/api/chat' && ['task','metrics','agent_execution','done','error'].includes(event.type) &&
          (event.committed!==undefined || ['done','error'].includes(event.type))){
        process.send({event:'terminal-projection',packet:event});
      }
    `).replace(finalize,`if (runner) {
      await finalizeManaged();
      process.send({event:'managed-finalized',taskId:task.id});
      return;
    }`);
  }
  await writeFile(serverFile,source);
  await writeFile(join(root,'fault-fixture.mjs'),fixtureCode);
  await writeFile(join(data,'chats.json'),JSON.stringify([{id:chatId,messages:[{id:'user',role:'user',content:'Выполни задачу.'}]}]));
  const selection=ollama?{kind:'ollama',model:'fixture'}:{kind:'api',providerId:'fixture',model:'fixture'};
  await writeFile(join(data,'config.json'),JSON.stringify({
    ollamaUrl:upstream,providers:[{id:'fixture',name:'Fixture',baseUrl:upstream+'/v1'}],
    modelSettings:{[settingsKey(selection.kind,selection.providerId,selection.model)]:{active:{taskSeconds:7,taskContext:16000}}}
  }));
  const events=[];
  let wake=Promise.withResolvers();
  async function start(){
    const reserved=createServer(), port=await bind(reserved);
    await new Promise(resolve=>reserved.close(resolve));
    base='http://127.0.0.1:'+port;
    child=spawn(process.execPath,['--import','./fault-fixture.mjs',serverFile],
      {cwd:root,env:{...process.env,PORT:String(port)},windowsHide:true,stdio:['ignore','ignore','pipe','ipc']});
    const remember=entry=>{events.push(entry);wake.resolve();wake=Promise.withResolvers();};
    child.stderr.on('data',()=>{});
    child.on('message',remember);
    child.on('error',error=>remember({event:'child-error',code:error.code}));
    await waitEvent('listening');
  }
  async function stop(){
    if(child?.exitCode===null&&child.signalCode===null){
      const ended=once(child,'exit');
      child.kill();
      await ended;
    }
  }
  async function waitEvent(name,predicate=()=>true){
    let timer;
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Missing event '+name)),6000);});
    try {
      for(;;){
        const index=events.findIndex(entry=>entry.event===name&&predicate(entry));
        if(index!==-1)return events.splice(index,1)[0];
        await Promise.race([wake.promise,deadline]);
      }
    } finally {clearTimeout(timer);}
  }
  function send(command){child.send(command);}
  async function arm(point){
    send({arm:point});
    await waitEvent('armed',entry=>entry.point===point);
  }
  const api=(path,body)=>fetch(base+path,{signal:AbortSignal.timeout(8000),...(body===undefined?{}:
    {method:'POST',headers:{'content-type':'application/json','x-dabi-folder':'1'},body:JSON.stringify(body)})});
  function turn(options={}){
    const parsed=new URL('/api/chat',base);
    const out=request(parsed,{method:'POST',headers:{'content-type':'application/json','x-dabi-folder':'1'}});
    requests.add(out);
    out.once('close',()=>requests.delete(out));
    const response=once(out,'response').then(([res])=>res);
    out.on('error',()=>{});
    out.end(JSON.stringify({...selection,chatId,task:taskInput,searchMode:'off',
      messages:[{role:'user',content:'Выполни задачу.'}],...options}));
    return {out,response};
  }
  const diagnostics=async()=>{
    const response=await fetch(base+'/api/diagnostics',{headers:{'x-dabi-diagnostics':'1'},signal:AbortSignal.timeout(6000)});
    assert.ok(response.ok);
    return response.json();
  };
  const taskStatus=async()=>{
    const response=await api('/api/tasks?chatId='+chatId);
    assert.ok(response.ok);
    return (await response.json()).task;
  };
  const disk=async()=>{
    const row=JSON.parse(await readFile(taskFile,'utf8')).tasks.findLast(row=>row.chatId===chatId);
    if(row)return {...row.progress.inline,id:row.taskId,state:row.state,reason:row.reason};
  };
  async function terminalOnDisk(){
    const stopped=new AbortController();
    const changes=watch(data,{signal:AbortSignal.any([stopped.signal,AbortSignal.timeout(6000)])});
    // Subscribe before reading so a replacement between the check and await is observed.
    let change=changes.next();
    try {
      for(;;){
        try {
          const value=await disk();
          if(value&&value.state!=='running')return value;
        }catch(error){if(error.code!=='ENOENT')throw error;}
        try {await change;}
        catch(error){throw Error('Missing terminal snapshot at '+root+' phases='+JSON.stringify(events),{cause:error});}
        change=changes.next();
      }
    }finally{
      stopped.abort();
      await change.catch(()=>{});
      await changes.return();
    }
  }
  async function stopTask(){
    const {id}=await taskStatus();
    return api('/api/tasks/stop',{chatId,taskId:id});
  }
  await start();
  return {root,data,taskFile,turn,start,stop,api,taskStatus,diagnostics,disk,terminalOnDisk,stopTask,
    waitEvent,events,arm,send,held:held.promise,callClosed:callClosed.promise,
    use:value=>{mode=value;},calls:()=>providerCalls};
}

async function* events(response){
  assert.equal(response.statusCode,200);
  let buffer='';
  response.setEncoding('utf8');
  for await(const text of response){
    buffer+=text;
    const lines=buffer.split('\n');
    buffer=lines.pop();
    for(const line of lines.filter(Boolean))yield JSON.parse(line);
  }
  assert.equal(buffer,'');
}
const terminal=rows=>rows.filter(row=>row.type==='task').at(-1)?.task;

test('disconnect persists interrupted once and releases the chat', {timeout:14000},async t=>{
  const dd=await fixture(t);
  const {out,response}=dd.turn();
  const res=await response;
  res.on('error',()=>{});
  await dd.held;
  assert.equal((await dd.disk()).state,'running');
  out.destroy();
  await dd.waitEvent('client-closed');
  await dd.callClosed;
  const saved=await dd.terminalOnDisk();
  assert.deepEqual([saved.state,saved.reason,saved.steps],['paused','interrupted',1]);
  assert.equal((await dd.taskStatus()).id,saved.id);
  assert.equal(dd.calls(),1);
  dd.use('complete');
  const followup=await Array.fromAsync(events(await dd.turn({task:undefined}).response));
  assert.ok(followup.some(event=>event.type==='done'));
  assert.equal(dd.calls(),2);
});

test('stop during streaming publishes the terminal checkpoint only after commit', {timeout:14000},async t=>{
  const dd=await fixture(t,{ollama:true});
  dd.use('stream');
  await dd.arm('terminal');
  const res=await dd.turn().response;
  const seen=[];
  const firstText=Promise.withResolvers();
  const read=(async()=>{for await(const event of events(res)){
    seen.push(event);
    if(event.type==='delta')firstText.resolve(event.text);
  }})();
  void read.catch(()=>{});
  let blocked;
  try {
    assert.match(await firstText.promise,/Доступный фрагмент/u);
    assert.equal((await dd.stopTask()).status,202);
    await dd.callClosed;
    blocked=await dd.waitEvent('rename-blocked',entry=>entry.point==='terminal');
    assert.equal((await dd.disk()).state,'running');
    assert.equal((await dd.taskStatus()).state,'running');
    assert.equal(dd.events.some(entry=>entry.event==='lease-released'),false);
    assert.equal((await dd.api('/api/tasks/stop',{chatId,taskId:(await dd.taskStatus()).id})).status,404);
  }finally{if(blocked)dd.send({release:'terminal'});}
  await read;
  const saved=await dd.terminalOnDisk();
  assert.deepEqual([terminal(seen).state,saved.state,saved.reason],['cancelled','cancelled','stopped']);
  assert.ok(!seen.some(event=>event.type==='done'));
  assert.ok(saved.partial.includes('Доступный фрагмент.'));
  await dd.waitEvent('lease-released');
  const first=await dd.taskStatus(),second=await dd.taskStatus();
  assert.equal(first.state,'cancelled');
  assert.deepEqual(first,second);
  await assertFinalization(dd,seen,'cancelled','stopped');
  assert.equal((await dd.stopTask()).status,404);
  assert.equal(dd.calls(),1);
});

test('deadline alone settles timeout and closes the upstream without another call', {timeout:14000},async t=>{
  const dd=await fixture(t);
  const response=await dd.turn().response, reading=Array.fromAsync(events(response));
  await dd.held;
  dd.send({expire:true});
  await dd.waitEvent('expired');
  await dd.callClosed;
  const rows=await reading, saved=await dd.terminalOnDisk();
  assert.deepEqual([terminal(rows).state,saved.state,saved.reason,saved.steps],['paused','paused','timeout',1]);
  await assertFinalization(dd,rows,'paused','timeout',{lastType:'error'});
  assert.equal(dd.calls(),1);
});

async function workspaceTurn(dd){
  const created=await dd.api('/api/workspace',{chatId,action:'create',name:'Fixture'});
  assert.equal(created.status,200);
  dd.use('tool');
  await dd.arm('workspace');
  const turn=dd.turn({workspace:{enabled:true},messages:[{role:'user',content:'Создай файл note.txt в проекте.'}]});
  await dd.waitEvent('rename-blocked',event=>event.point==='workspace');
  return turn;
}

test('stop during a running Workspace write waits for its receipt and then releases the lock', {timeout:14000},async t=>{
  const dd=await fixture(t);
  const {response}=await workspaceTurn(dd);
  const reading=Array.fromAsync(events(await response));
  try{
    assert.equal((await dd.stopTask()).status,202);
    assert.equal((await dd.taskStatus()).state,'running');
    const conflicting=await dd.turn({task:undefined}).response;
    assert.equal(conflicting.statusCode,409);
    conflicting.resume();
  }finally{dd.send({release:'workspace'});}
  const rows=await reading, saved=await dd.terminalOnDisk();
  assert.deepEqual([terminal(rows).state,saved.reason,saved.actions.length],['cancelled','stopped',1]);
  assert.equal(saved.mutationStarted,false);
  assert.equal(dd.calls(),1);
});

test('deadline and disconnect before a held Workspace commit settle once as interrupted', {timeout:14000},async t=>{
  const dd=await fixture(t);
  const {out,response}=await workspaceTurn(dd);
  const res=await response;
  res.on('error',()=>{});
  try{
    dd.send({expire:true});
    await dd.waitEvent('expired');
    out.destroy();
    await dd.waitEvent('client-closed');
    assert.equal((await dd.disk()).state,'running');
  }finally{dd.send({release:'workspace'});}
  const saved=await dd.terminalOnDisk();
  assert.deepEqual([saved.state,saved.reason,saved.actions.length],['paused','interrupted',1]);
  assert.equal(dd.calls(),1);
});

test('restart during a blocked terminal checkpoint recovers the committed running task as interrupted', {timeout:14000},async t=>{
  const dd=await fixture(t);
  await dd.arm('terminal');
  const res=await dd.turn().response;
  res.on('error',()=>{});
  await dd.held;
  assert.equal((await dd.stopTask()).status,202);
  await dd.callClosed;
  await dd.waitEvent('rename-blocked',entry=>entry.point==='terminal');
  const pending=(await readdir(dd.data)).find(name=>/^tasks\.v2\.json\..*\.tmp$/.test(name));
  assert.ok(pending);
  assert.equal((await dd.disk()).state,'running');
  await dd.stop();
  await dd.start();
  // Startup compatibility projects the confirmed abandoned attempt without rewriting it.
  const saved=await dd.disk();
  assert.deepEqual([saved.state,saved.reason,saved.steps],['running',null,1]);
  assert.ok((await readdir(dd.data)).includes(pending));
  const recovered=await dd.taskStatus();
  assert.deepEqual(recovered,await dd.taskStatus());
  assert.deepEqual([recovered.id,recovered.state,recovered.recoveryReason],[saved.id,'paused','interrupted']);
  assert.equal(dd.calls(),1);
});

test('Windows sharing violation at the interrupted checkpoint is retried atomically',
  {skip:process.platform!=='win32'&&'Windows-only sharing violation fixture.',timeout:16000},async t=>{
  const dd=await fixture(t);
  const {out,response}=dd.turn();
  const res=await response;
  res.on('error',()=>{});
  await dd.held;
  const lock=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "$file=[IO.File]::Open($env:DD_TEST_LOCK_FILE,'Open','Read','Read'); try { [Console]::WriteLine('locked'); [void][Console]::ReadLine() } finally { $file.Dispose() }"],
    {env:{...process.env,DD_TEST_LOCK_FILE:dd.taskFile},windowsHide:true,stdio:['pipe','pipe','pipe']});
  const exit=once(lock,'exit');
  try{
    const [byte]=await Promise.race([once(lock.stdout,'data'),exit.then(()=>{throw Error('Windows lock helper exited');})]);
    assert.match(byte.toString(),/locked/);
    out.destroy();
    await dd.callClosed;
    const failure=await dd.waitEvent('rename-failed',event=>event.reason==='interrupted');
    assert.ok(['EPERM','EACCES','EBUSY'].includes(failure.code));
    t.diagnostic('Real Windows rename error: '+failure.code+'; last state on disk: '+(await dd.disk()).state);
  }finally{
    if(lock.exitCode===null&&lock.signalCode===null)lock.stdin.end('\n');
    await exit;
  }
  const saved=await dd.terminalOnDisk();
  assert.deepEqual([saved.state,saved.reason,saved.steps],['paused','interrupted',1]);
  assert.equal(dd.calls(),1);
});

test('disconnect retains the real Ollama lease while the interrupted checkpoint is outstanding',{timeout:14000},async t=>{
  const dd=await fixture(t,{ollama:true});
  await dd.arm('terminal');
  const {out,response}=dd.turn();
  (await response).on('error',()=>{});
  await dd.held;
  out.destroy();
  await dd.callClosed;
  await dd.waitEvent('rename-blocked',entry=>entry.point==='terminal');
  try{
    assert.equal(dd.events.some(entry=>entry.event==='lease-released'),false);
    assert.equal((await dd.disk()).state,'running');
  }finally{dd.send({release:'terminal'});}
  await dd.waitEvent('lease-released');
  assert.equal((await dd.terminalOnDisk()).reason,'interrupted');
});


test('permanent final checkpoint failure is visible and preserves the last committed snapshot',{timeout:14000},async t=>{
  const dd=await fixture(t);
  await dd.arm('reject-terminal');
  const reading=Array.fromAsync(events(await dd.turn().response));
  await dd.held;
  assert.equal((await dd.stopTask()).status,202);
  await dd.callClosed;
  const rows=await reading;
  const disk=await dd.disk();
  assert.equal(disk.state,'running');
  assert.equal((await dd.taskStatus()).state,'failed');
  assert.deepEqual([terminal(rows).state,terminal(rows).reason],['failed','storage']);
  assert.ok(rows.some(row=>row.type==='error'&&row.reason==='storage'));
  assert.ok(!rows.some(row=>row.type==='done'));
  const {history}=await dd.diagnostics();
  assert.ok(history.some(row=>row.operation==='tasks_checkpoint'&&row.code==='EIO'&&row.severity==='error'));
});

async function assertFinalization(dd,rows,status,reason,{committed=true,lastType}={}){
  const taskPackets=rows.filter(row=>row.type==='task'&&row.task.state!=='running');
  const execution=rows.filter(row=>row.type==='agent_execution'&&
    ['completed','cancelled','failed','partial','limited'].includes(row.state));
  const metrics=rows.filter(row=>row.type==='metrics'&&row.status!=='running');
  const endings=rows.filter(row=>['done','error'].includes(row.type));
  assert.deepEqual([taskPackets.length,execution.length,metrics.length,endings.length],[1,1,1,lastType?1:0]);
  const [taskPacket]=taskPackets;
  const {requestId}=taskPacket;
  assert.match(requestId,/^[\da-f-]{36}$/u);
  const onDisk=await dd.disk(), apiTask=await dd.taskStatus();
  for(const row of [taskPacket.task,apiTask,...(committed?[onDisk]:[])]){
    assert.deepEqual([row.id,row.state,row.reason],[taskPacket.task.id,status,reason]);
  }
  assert.deepEqual([apiTask.requestId,apiTask.committed],[requestId,committed]);
  if(committed)assert.equal(onDisk.requestId,requestId);
  else assert.deepEqual(apiTask.checkpoint,{id:onDisk.id,state:onDisk.state,reason:onDisk.reason});
  const outcome=[requestId,status,reason,committed];
  assert.equal(taskPacket.committed,committed);
  for(const row of [...execution,...metrics])assert.deepEqual([row.requestId,row.status,row.reason,row.committed],outcome);
  for(const row of endings){
    assert.equal(row.type,lastType);
    assert.deepEqual([row.requestId,row.taskStatus??row.status,row.reason,row.committed],outcome);
  }
  const {history,components}=await dd.diagnostics();
  const diagnostic=history.find(row=>row.operation==='request'&&row.requestId===requestId)||
    components.find(component=>component.id==='agent').event;
  assert.deepEqual([diagnostic.requestId,diagnostic.status,diagnostic.reason,diagnostic.committed],outcome);
}

test('Stage 09.1 regression: Guard during a held successful commit cannot cancel its terminal events',{timeout:14000},async t=>{
  const dd=await fixture(t,{ollama:true});
  dd.use('complete');
  await dd.arm('terminal');
  const reading=Array.fromAsync(events(await dd.turn().response));
  await dd.waitEvent('rename-blocked',event=>event.point==='terminal');
  try{
    assert.equal((await dd.disk()).state,'running');
    assert.equal((await dd.taskStatus()).state,'running');
    dd.send({guard:'during-commit'});
    await dd.waitEvent('guarded',event=>event.point==='during-commit');
    assert.equal((await dd.stopTask()).status,404);
    assert.ok(!dd.events.some(event=>['lease-released','terminal-task-packet','rename-committed'].includes(event.event)));
  }finally{dd.send({release:'terminal'});}
  const rows=await reading;
  await dd.waitEvent('lease-released');
  const published=dd.events.findIndex(event=>event.event==='terminal-task-packet');
  const written=dd.events.findIndex(event=>event.event==='rename-committed');
  assert.ok(written>=0&&written<published);
  // These existing fields diverged in Stage 09.1 even though disk, task and done agreed.
  assert.deepEqual([(await dd.disk()).state,terminal(rows).state,
    rows.findLast(row=>row.type==='agent_execution').state,
    rows.findLast(row=>row.type==='metrics').status,rows.at(-1).type],
    ['completed','completed','completed','completed','done']);
  await assertFinalization(dd,rows,'completed',null,{lastType:'done'});
  await dd.arm('observe');
  assert.equal(dd.events.filter(event=>event.event==='lease-released').length,0);
  assert.equal(dd.calls(),1);
});

test('Guard before selection cancels; Guard after commit leaves success intact',{timeout:14000},async t=>{
  await t.test('Guard while the model is running',async t=>{
    const dd=await fixture(t,{ollama:true});
    const reading=Array.fromAsync(events(await dd.turn().response));
    await dd.held;
    dd.send({guard:'model'});
    await dd.waitEvent('guarded');
    await dd.callClosed;
    const rows=await reading;
    assert.equal(rows.at(-1).category,'resources');
    assert.equal(rows.at(-1).code,'RESOURCE_GUARD');
    await assertFinalization(dd,rows,'cancelled','stopped',{lastType:'error'});
    await dd.waitEvent('lease-released');
  });
  await t.test('Guard during publication of the committed task',async t=>{
    const dd=await fixture(t,{ollama:true});
    dd.use('complete');
    await dd.arm('guard-after-commit');
    const rows=await Array.fromAsync(events(await dd.turn().response));
    await dd.waitEvent('lease-released');
    const written=dd.events.findIndex(event=>event.event==='rename-committed');
    const guarded=dd.events.findIndex(event=>event.event==='guarded');
    assert.ok(written>=0&&written<guarded);
    await assertFinalization(dd,rows,'completed',null,{lastType:'done'});
  });
});

test('disconnect after selection leaves the completed attempt and diagnostics intact',{timeout:14000},async t=>{
  const dd=await fixture(t,{ollama:true});
  dd.use('complete');
  await dd.arm('terminal');
  const {out,response}=dd.turn();
  (await response).on('error',()=>{});
  await dd.waitEvent('rename-blocked');
  try{
    out.destroy();
    await dd.waitEvent('client-closed');
    assert.equal((await dd.taskStatus()).state,'running');
  }finally{dd.send({release:'terminal'});}
  await dd.waitEvent('lease-released');
  const saved=await dd.disk(), apiTask=await dd.taskStatus();
  assert.deepEqual([saved.state,saved.reason,apiTask.state,apiTask.reason],['completed',null,'completed',null]);
  assert.equal(saved.requestId,apiTask.requestId);
  assert.ok(!dd.events.some(row=>row.event==='terminal-task-packet'));
  const {components,history}=await dd.diagnostics();
  const agent=components.find(row=>row.id==='agent').event;
  assert.deepEqual([agent.code,agent.status,agent.requestId],['AGENT_COMPLETED','completed',saved.requestId]);
  assert.ok(!history.some(row=>row.code==='AGENT_CANCELLED'));
});

test('Stop wins over deadline and disconnect while a Workspace receipt is outstanding',{timeout:14000},async t=>{
  const dd=await fixture(t,{observeFinalization:true});
  const {out,response}=await workspaceTurn(dd);
  (await response).on('error',()=>{});
  try{
    dd.send({expire:true});
    await dd.waitEvent('expired');
    assert.equal((await dd.stopTask()).status,202);
    assert.equal((await dd.stopTask()).status,202);
    out.destroy();
    await dd.waitEvent('client-closed');
    assert.equal((await dd.taskStatus()).state,'running');
    await dd.arm('terminal-after-rename');
  }finally{dd.send({release:'workspace'});}
  await dd.waitEvent('rename-blocked',event=>event.point==='terminal-after-rename');
  try{
    const visible=await dd.disk();
    assert.deepEqual([visible.state,visible.reason,visible.actions.length],['cancelled','stopped',1]);
    assert.equal((await dd.taskStatus()).state,'running');
    assert.ok(!dd.events.some(event=>['terminal-projection','managed-finalized'].includes(event.event)));
  }finally{dd.send({release:'terminal-after-rename'});}
  const finalized=await dd.waitEvent('managed-finalized');
  const saved=await dd.disk();
  const result=await dd.taskStatus();
  assert.deepEqual([saved.state,saved.reason,saved.actions.length,result.state,result.reason],
    ['cancelled','stopped',1,'cancelled','stopped']);
  assert.equal(finalized.taskId,saved.id);
  const projected=dd.events.filter(event=>event.event==='terminal-projection').map(event=>event.packet);
  await assertFinalization(dd,projected,'cancelled','stopped');
  assert.ok(!dd.events.some(event=>event.event==='terminal-task-packet'));
  assert.equal(dd.calls(),1);
  assert.equal((await dd.stopTask()).status,404);
});

test('folder access revocation before selection settles the managed attempt as cancelled',{timeout:14000},async t=>{
  const dd=await fixture(t);
  const parent=await realpath(fileURLToPath(new URL('..',import.meta.url)));
  const path=await mkdtemp(join(parent,'dd-p01-folder-'));
  t.after(async()=>{
    const resolved=await realpath(path);
    assert.equal(resolved,path);
    assert.equal(dirname(resolved),parent);
    await rm(path,{recursive:true});
  });
  const attached=await dd.api('/api/local-folder',{action:'attach',chatId,path});
  const {result,error}=await attached.json();
  assert.equal(attached.status,200,error);
  const {id}=result;
  const reading=Array.fromAsync(events(await dd.turn({localFolderId:id}).response));
  await dd.held;
  const revoked=await dd.api('/api/local-folder',{action:'access',chatId,id,allow:false});
  assert.equal(revoked.status,200);
  await dd.callClosed;
  await assertFinalization(dd,await reading,'cancelled','folder_revoked',{lastType:'error'});
});

test('a transient terminal write retries the same completed result after a late Guard signal',
  {skip:process.platform!=='win32'&&'Windows-only terminal checkpoint retry fixture.',timeout:14000},async t=>{
  const dd=await fixture(t,{ollama:true});
  dd.use('complete');
  await dd.arm('retry-terminal');
  const reading=Array.fromAsync(events(await dd.turn().response));
  assert.equal((await dd.waitEvent('rename-failed')).code,'EPERM');
  await dd.waitEvent('rename-blocked',event=>event.point==='hold-retry');
  try{
    dd.send({guard:'retry'});
    await dd.waitEvent('guarded');
    assert.equal((await dd.disk()).state,'running');
    assert.ok(!dd.events.some(event=>['lease-released','terminal-task-packet'].includes(event.event)));
  }finally{dd.send({release:'hold-retry'});}
  await assertFinalization(dd,await reading,'completed',null,{lastType:'done'});
  await dd.waitEvent('lease-released');
  assert.equal(dd.events.filter(event=>event.event==='rename-committed').length,1);
});

test('permanent final write failure after successful model output delivers one uncommitted storage error',{timeout:14000},async t=>{
  const dd=await fixture(t,{ollama:true});
  dd.use('complete');
  await dd.arm('terminal');
  const reading=Array.fromAsync(events(await dd.turn().response));
  await dd.waitEvent('rename-blocked');
  try{
    await dd.arm('reject-terminal');
    dd.send({guard:'before-storage-error'});
    await dd.waitEvent('guarded');
    assert.ok(!dd.events.some(event=>['lease-released','terminal-task-packet'].includes(event.event)));
  }finally{dd.send({release:'terminal'});}
  const rows=await reading;
  assert.ok(rows.some(row=>row.type==='delta'&&row.text==='Готово.'));
  assert.equal((await dd.disk()).state,'running');
  await assertFinalization(dd,rows,'failed','storage',{committed:false,lastType:'error'});
  await dd.waitEvent('lease-released');
  assert.ok(!dd.events.some(event=>event.event==='rename-committed'));
  const {history}=await dd.diagnostics();
  const error=history.find(row=>row.operation==='tasks_checkpoint');
  assert.deepEqual([error.code,error.status,error.reason,error.committed],['EIO','failed','storage',false]);
});

test('a selector exception produces one sanitized terminal error across the managed stream',{timeout:14000},async t=>{
  for(const storageFails of [false,true]){
    await t.test(storageFails?'the terminal write fails with EIO':'the internal error commits',async t=>{
      const dd=await fixture(t,{ollama:true,selectorFails:true});
      dd.use('complete');
      await dd.arm('terminal');
      const reading=Array.fromAsync(events(await dd.turn().response));
      const blocked=await dd.waitEvent('rename-blocked',event=>event.point==='terminal');
      let previous;
      try{
        assert.deepEqual([blocked.state,blocked.reason],['failed','internal']);
        previous=await dd.disk();
        assert.equal(previous.state,'running');
        assert.equal((await dd.taskStatus()).state,'running');
        assert.equal((await dd.stopTask()).status,404);
        const competing=await dd.turn({task:undefined}).response;
        competing.resume();
        assert.equal(competing.statusCode,409);
        assert.ok(!dd.events.some(event=>['lease-released','terminal-task-packet'].includes(event.event)));
        if(storageFails)await dd.arm('reject-terminal');
      }finally{dd.send({release:'terminal'});}

      const rows=await reading;
      await dd.waitEvent('lease-released');
      const reason=storageFails?'storage':'internal';
      await assertFinalization(dd,rows,'failed',reason,{committed:!storageFails,lastType:'error'});
      assert.equal(rows.at(-1).category,'task');
      assert.ok(rows.some(row=>row.type==='delta'&&row.text==='Готово.'));
      const status=await dd.taskStatus();
      const {history}=await dd.diagnostics();
      const agent=history.filter(row=>row.operation==='request'&&row.requestId===status.requestId);
      assert.deepEqual(agent.map(row=>[row.code,row.status,row.reason,row.committed]),
        [['TASK_RESULT_SELECTION_FAILED','failed',reason,!storageFails]]);
      const storage=history.filter(row=>row.operation==='tasks_checkpoint'&&row.requestId===status.requestId);
      assert.deepEqual(storage.map(row=>[row.code,row.reason,row.committed]),storageFails?[['EIO','storage',false]]:[]);
      assert.ok(!JSON.stringify({rows,status,history}).includes(selectorFailureMessage));
      if(storageFails)assert.deepEqual(await dd.disk(),previous);
      else assert.equal(dd.events.filter(event=>event.event==='rename-committed').length,1);
      await dd.arm('observe');
      assert.ok(!dd.events.some(event=>event.event==='lease-released'));
      assert.equal((await dd.stopTask()).status,404);
      const followUp=await Array.fromAsync(events(await dd.turn({task:undefined}).response));
      assert.equal(followUp.at(-1).type,'done');
    });
  }
});
