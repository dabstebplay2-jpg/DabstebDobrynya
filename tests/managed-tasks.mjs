import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {taskStore} from '../src/task-manager.mjs';
import {storedSources} from '../src/evidence.mjs';

const listen=async server=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
};
const send=(res,data,status=200)=>{
  res.writeHead(status,{'Content-Type':'application/json'});
  res.end(JSON.stringify(data));
};
const terminal=events=>events.filter(e=>e.type==='task').at(-1)?.task;
const [source]=storedSources([{url:'https://example.org/archive',title:'Архив',readStatus:'read',
  excerpt:'Расписание содержит 18 событий. На странице перечислены события, условия участия и форматы программы.'}]);

test('taskStore finalizes once, holds the lock while saving and releases it on a storage failure',async()=>{
  const gate=Promise.withResolvers(), entered=Promise.withResolvers(), snapshots=[];
  const store=taskStore([],async tasks=>{
    snapshots.push(structuredClone(tasks));
    if (snapshots.length===1) {entered.resolve(); await gate.promise;}
    if (snapshots.length===3) throw Error('fixture storage failure');
  });
  const first=store.begin({chatId:'chat'},new AbortController());
  const finish=first.finish('completed',null);
  await entered.promise;
  assert.equal(first.finish('failed','provider'),finish);
  assert.equal(store.running('chat'),true);
  assert.equal(store.stop('chat',first.task.id),false);
  assert.throws(()=>store.begin({chatId:'chat'},new AbortController()),{status:409});
  gate.resolve();
  await finish;
  assert.equal(store.running('chat'),false);
  assert.equal(first.task.state,'completed');
  const next=store.begin({chatId:'chat'},new AbortController());
  await first.finish('paused','timeout');
  assert.equal(store.running('chat'),true);
  await next.finish('cancelled','stopped');
  const closeOrdinary=store.enterOrdinary('chat');
  assert.throws(()=>store.begin({chatId:'chat'},new AbortController()),{status:409});
  closeOrdinary();
  const failed=store.begin({chatId:'chat'},new AbortController());
  await assert.rejects(failed.finish('completed',null),/fixture storage failure/);
  assert.equal(failed.task.reason,'storage');
  assert.equal(failed.task.state,'failed');
  assert.equal(store.running('chat'),false);
});

test('one synchronous selection per attempt; unrelated checkpoints preserve the last confirmed row',async()=>{
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  let disk=[], rejectCheckpoint=false;
  const store=taskStore([],async snapshot=>{
    if(rejectCheckpoint){
      rejectCheckpoint=false;
      entered.resolve();
      await release.promise;
      throw Object.assign(Error('fixture terminal storage error'),{code:'EIO'});
    }
    disk=structuredClone(snapshot);
  });
  const controller=new AbortController(), guard=new AbortController();
  const attempt=store.begin({chatId:'first'},controller);
  await attempt.save();
  const original=disk[0], unexpected=()=>assert.fail('The attempt selected a second result');
  rejectCheckpoint=true;
  let concurrent, selected;
  const finishing=attempt.finish(()=>{
    concurrent=attempt.finish(unexpected);
    selected={state:guard.signal.aborted?'cancelled':'completed',reason:null,requestId:'fixture-request'};
    return selected;
  });
  guard.abort();
  await entered.promise;
  assert.equal(concurrent,finishing);
  assert.ok(Object.isFrozen(selected));
  assert.ok(guard.signal.aborted);
  assert.equal(store.stop('first',attempt.task.id),false);
  assert.equal(store.get('first').state,'running');
  assert.equal(attempt.result,undefined);
  const other=store.begin({chatId:'second'},new AbortController());
  const otherFinish=other.finish('completed',null);
  release.resolve();
  await assert.rejects(finishing,{code:'EIO'});
  const result=attempt.result;
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(result,{state:'failed',reason:'storage',requestId:'fixture-request',committed:false,
    checkpoint:{id:original.id,state:'running',reason:null,requestId:undefined}});
  assert.equal(attempt.finish(unexpected),finishing);
  assert.equal(attempt.result,result);
  assert.equal((await otherFinish).state,'completed');
  assert.deepEqual(disk.find(row=>row.chatId==='first'),original);
  assert.equal(store.get('first').committed,false);
});

test('a throwing finalization selector retains ownership until the fallback checkpoint settles',async t=>{
  for(const storageFails of [false,true]){
    await t.test(storageFails?'EIO retains the previous checkpoint':'the internal failure commits',async()=>{
      const entered=Promise.withResolvers(), release=Promise.withResolvers();
      const writeError=Object.assign(Error('fixture write failed'),{code:'EIO'});
      let disk, terminalWrites=0, selections=0;
      const store=taskStore([],async([row])=>{
        if(row.state!=='running'){
          terminalWrites++;
          entered.resolve(row);
          await release.promise;
          if(storageFails)throw writeError;
        }
        disk=structuredClone(row);
      });
      const runner=store.begin({chatId:'selector',requestId:'selector-request'},new AbortController());
      await runner.save();
      const previous=disk;
      const finish=runner.finish(()=>{
        selections++;
        throw Error('selector failed');
      });
      const repeated=()=>runner.finish(()=>{
        selections++;
        return {state:'completed',reason:null};
      });
      try{
        const staged=await Promise.race([entered.promise,finish]);
        assert.deepEqual([staged.state,staged.reason,staged.requestId],['failed','internal','selector-request']);
        assert.equal(repeated(),finish);
        assert.equal(store.running('selector'),true);
        assert.equal(store.get('selector').state,'running');
        assert.equal(store.stop('selector',runner.task.id),false);
        assert.equal(runner.result,undefined);
      }finally{release.resolve();}

      if(storageFails){
        await assert.rejects(finish,error=>error===writeError);
        assert.deepEqual(runner.result.checkpoint,{id:previous.id,state:'running',reason:null,requestId:undefined});
        assert.deepEqual(disk,previous);
      }else{
        assert.equal(await finish,runner.result);
        assert.deepEqual([disk.state,disk.reason,disk.requestId],['failed','internal','selector-request']);
      }
      const result=runner.result;
      assert.ok(Object.isFrozen(result));
      assert.deepEqual([result.state,result.reason,result.committed,result.selectionFailed],
        ['failed',storageFails?'storage':'internal',!storageFails,true]);
      assert.equal(repeated(),finish);
      assert.equal(runner.result,result);
      assert.deepEqual([selections,terminalWrites],[1,1]);
      assert.equal(store.running('selector'),false);
      assert.deepEqual([runner.task.state,runner.task.reason],['failed',result.reason]);
    });
  }
});

async function fixture(t) {
  const histories=new Map(), held=new Map(), mutation=Promise.withResolvers();
  const mock=createServer(async(req,res)=>{
    if (req.url==='/hold-project-write') {
      mutation.resolve(()=>send(res,{}));
      return;
    }
    if (req.url.startsWith('/search')) return send(res,{results:[]});
    if (req.method==='GET') return send(res,{id:req.url.split('/').at(-1),context_length:32000,
      supported_parameters:['max_tokens','tools']});
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    const list=histories.get(body.model)||[];
    histories.set(body.model,list);
    list.push(body);
    const value=list.length;
    const usage={prompt_tokens:100+value,completion_tokens:10+value,completion_tokens_details:{reasoning_tokens:value}};
    const reply=(message,finish_reason='stop')=>send(res,{choices:[{message,finish_reason}],usage});
    const call=(name,args)=>reply({tool_calls:[{id:'call-'+value,type:'function',
      function:{name,arguments:JSON.stringify(args)}}]},'tool_calls');
    const plan=body.messages[0].content.includes('Нативного поиска');
    const verify=body.messages[0].content.startsWith('Проверь утверждения');
    if ((['deadline','disconnect'].includes(body.model)&&value===1)||(body.model==='stop-plan'&&plan)) {
      const closed=Promise.withResolvers();
      res.once('close',()=>closed.resolve());
      held.get(body.model)?.resolve({closed:closed.promise});
      return;
    }
    if (body.model==='provider') return send(res,{error:{message:'fixture provider error'}},503);
    if (body.model==='empty') return reply({content:''});
    if (body.model==='length') return reply({content:'Часть ответа'},'length');
    if (body.model==='retry'&&body.tools?.length&&value===1) return send(res,{error:{message:'tools not supported'}},400);
    if (plan) return reply({content:'{"search":false}'});
    if (verify) return reply({content:JSON.stringify({claims:[{text:'Расписание содержит 18 событий',status:'supported',
      sources:[{reference:source.reference,quote:'Расписание содержит 18 событий'}],state:'fact'}]})});
    if (['verify','verify-limit'].includes(body.model)) return reply({content:'Расписание содержит 18 событий ['+source.reference+'].'});
    if (body.model==='rounds'&&value===1) return call('workspace_list',{});
    if (body.model==='mutation'&&value===1) return call('workspace_write',{files:[{path:'note.txt',content:'saved once'}]});
    if (body.model==='tool'&&value===1) return call('workspace_patch',{path:'missing.txt',oldText:'before',newText:'after'});
    if (body.model==='workspace-plan'&&!body.stream) {
      const {operation}=JSON.parse(body.messages.at(-1).content);
      return reply({content:JSON.stringify(operation.name==='workspace_read'?{path:'existing.txt'}:
        {files:[{path:'existing.txt',content:'recovered'}]})});
    }
    return reply({content:'Готово.'});
  });
  const backendPort=await listen(mock);
  const wherePort=createServer();
  const port=await listen(wherePort);
  await new Promise(resolve=>wherePort.close(resolve));
  const dir=await mkdtemp(join(tmpdir(),'dabi-managed-'));
  let child;
  t.after(async()=>{
    mock.closeAllConnections();
    mock.close();
    if (child?.exitCode===null&&child.signalCode===null) {
      const exited=once(child,'exit');
      child.kill();
      await exited;
    }
    await rm(dir,{recursive:true,force:true});
  });
  await Promise.all(['server.mjs','src','prompts'].map(name=>
    cp(new URL('../'+name,import.meta.url),join(dir,name),{recursive:true})));
  const serverPath=join(dir,'server.mjs');
  const server=await readFile(serverPath,'utf8');
  const save='await atomicWrite(PROJECTS_FILE,next);';
  const prepare='const chatProjects = chatId ?';
  assert.ok(server.includes(save)&&server.includes(prepare));
  await writeFile(serverPath,server.replace(save,
    `if (next.some(project=>project.files.some(file=>file.content==='saved once'))) await fetch('http://127.0.0.1:${backendPort}/hold-project-write');\n    ${save}`)
    .replace(prepare,`if (input.model==='setup-failure') throw Error('fixture setup failure');\n  ${prepare}`));
  await mkdir(join(dir,'data'));
  const profiles={
    'verify-limit':{taskMaxSteps:1},deadline:{taskSeconds:5},length:{taskOutput:16},
    budget:{taskBudget:0.001,inputPrice:1,outputPrice:1},
    priced:{taskBudget:0.1,inputPrice:1,outputPrice:2}
  };
  const models=['plain','rounds','planner','verify','verify-limit','retry','budget','priced','length','deadline',
    'provider','empty','setup-failure','stop-plan','disconnect','mutation','tool','workspace-plan'];
  const modelSettings=Object.fromEntries(models.map(model=>[JSON.stringify(['api','fixture',model]),
    {active:{taskContext:16000,taskOutput:256,...profiles[model]}}]));
  await writeFile(join(dir,'data','config.json'),JSON.stringify({
    providers:[{id:'fixture',adapter:'openai',name:'Fixture',baseUrl:'http://127.0.0.1:'+backendPort+'/v1',timeoutSeconds:30}],
    search:{enabled:true,readPages:false,url:'http://127.0.0.1:'+backendPort,adapter:'searxng',maxQueries:1},
    modelSettings
  }));
  const legacyTasks=[
    {id:'legacy-task',chatId:'legacy-resume',state:'paused',reason:'interrupted'},
    ...[false,true].map(mutationStarted=>({
      id:mutationStarted?'legacy-unknown':'legacy-safe',chatId:mutationStarted?'legacy-unknown':'legacy-safe',
      userId:'user-1',replyId:'reply-1',state:'paused',reason:'interrupted',mutationStarted
    }))
  ];
  await writeFile(join(dir,'data','chats.json'),JSON.stringify([...models,'legacy-safe','legacy-unknown']
    .map(id=>({id,messages:[{id:'user-1',role:'user',content:'Execute the task.'}]}))));
  await writeFile(join(dir,'data','tasks.json'),JSON.stringify(legacyTasks));
  const base='http://127.0.0.1:'+port;
  child=spawn(process.execPath,['server.mjs'],{cwd:dir,env:{...process.env,PORT:String(port)},stdio:['ignore','ignore','pipe']});
  let stderr='';
  child.stderr.on('data',chunk=>{stderr+=chunk;});
  let ready=false;
  for (let i=0;i<70;i++) {
    try {if ((await fetch(base+'/api/config')).ok) {ready=true;break;}} catch {}
    await delay(40);
  }
  assert.ok(ready,stderr);
  const post=(path,data,signal)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(data),signal:signal||AbortSignal.timeout(12000)});
  const ask=(model,{managed=true,chatId=model,searchMode='off',signal,workspace,question='Execute the task.',messages,resumeTaskId,
    replyId='reply-1',commandId}={})=>
    post('/api/chat',{kind:'api',providerId:'fixture',model,chatId,searchMode,workspace,
      messages:messages||[{role:'user',content:question}],...(managed?{task:{userId:'user-1',replyId,commandId}}:{}),resumeTaskId},signal);
  async function events(response) {
    assert.equal(response.status,200);
    return (await response.text()).trim().split('\n').map(JSON.parse);
  }
  const persisted=async chatId=>{
    for (let i=0;i<100;i++) {
      try {
        const snapshot=JSON.parse(await readFile(join(dir,'data','tasks.v2.json'),'utf8'));
        const row=snapshot.tasks.findLast(row=>row.chatId===chatId);
        const task=row&&{...row.progress.inline,id:row.taskId,state:row.state,reason:row.reason,source:row.source,
          attempt:snapshot.attempts.find(attempt=>attempt.attemptId===row.lastAttemptId)};
        if (task&&task.state!=='running') return task;
      } catch (error) {if (error.code!=='ENOENT') throw error;}
      await delay(20);
    }
    assert.fail('Task stayed running: '+chatId);
  };
  const whenHeld=model=>{
    const latch=Promise.withResolvers();
    held.set(model,latch);
    return latch.promise;
  };
  const rounds=model=>histories.get(model)||[];
  const apiJson=async(path,body)=>{
    const response=await fetch(base+path,body===undefined?undefined:{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body)});
    assert.ok(response.ok);
    return response.json();
  };
  return {ask,post,events,persisted,whenHeld,rounds,apiJson,mutation:mutation.promise};
}

test('managed chat accounts for every model call and always settles its task',{timeout:30000},async t=>{
  const f=await fixture(t);
  const followUp=async chatId=>{
    const response=await f.ask('follow-up',{managed:false,chatId});
    assert.equal(response.status,200);
    assert.equal((await f.events(response)).at(-1).type,'done');
  };
  async function check(model,options,{state='completed',reason=null,steps=1,measured=true}={}) {
    const packets=await f.events(await f.ask(model,options));
    const task=terminal(packets);
    assert.ok(task,JSON.stringify(packets));
    assert.deepEqual([task.state,task.reason,task.steps],[state,reason,steps],model);
    const stats=packets.filter(packet=>packet.type==='metrics').at(-1);
    assert.equal(stats.status,state,model);
    assert.equal(stats.reason,reason,model);
    const [execution]=packets.filter(packet=>packet.type==='agent_execution'&&packet.committed!==undefined);
    assert.deepEqual([execution.status,execution.reason,execution.requestId,execution.committed],[state,reason,stats.requestId,true],model);
    assert.equal(stats.calls.length,steps,model);
    if (state==='completed') assert.ok(Number.isFinite(stats.firstProviderMs));
    const done=packets.findIndex(e=>e.type==='done');
    if (state==='completed') assert.ok(done>packets.findLastIndex(e=>e.type==='task'),model);
    else assert.equal(done,-1,model);
    const saved=await f.persisted(options?.chatId||model);
    assert.deepEqual([saved.state,saved.reason,saved.steps],[state,reason,steps]);
    const {task:current}=await f.apiJson('/api/tasks?chatId='+encodeURIComponent(options?.chatId||model));
    assert.deepEqual([current.state,current.reason,current.requestId,current.committed],[state,reason,saved.requestId,true]);
    assert.equal(stats.requestId,saved.requestId);
    const ending=packets.filter(packet=>['done','error'].includes(packet.type));
    if(['completed','failed'].includes(state)){
      assert.equal(ending.length,1,model);
      assert.deepEqual([ending[0].type,ending[0].taskStatus??ending[0].status,ending[0].reason,ending[0].requestId],
        [state==='completed'?'done':'error',state,reason,saved.requestId]);
    }
    assert.equal(f.rounds(model).length,steps);
    if (measured) {
      const series=steps*(steps+1)/2;
      assert.deepEqual(task.usage,{input:100*steps+series,output:10*steps+series,
        reasoning:steps?series:null,inputEstimated:false,outputEstimated:false});
    }
    await followUp(options?.chatId||model);
    return {task,packets};
  }
  const history=[{role:'user',content:'Найди расписание.'},{role:'assistant',content:'Найден архив.',sources:[source]},
    {role:'user',content:'Проверь расписание по архиву.'}];

  await t.test('success, sequential calls, search planning and verification count exactly once',async()=>{
    const first=await check('plain');
    const second=terminal(await f.events(await f.ask('plain',{replyId:'reply-2'})));
    assert.equal(second.state,'completed');
    assert.equal(second.steps,1);
    assert.notEqual(second.id,first.task.id);
    assert.ok((await f.post('/api/workspace',{chatId:'rounds',action:'create',name:'Fixture'})).ok);
    await check('rounds',{workspace:{enabled:true}},{steps:2});
    await check('planner',{searchMode:'on'},{steps:2});
    assert.equal(f.rounds('planner')[0].stream,false);
    const verified=await check('verify',{messages:history},{steps:2});
    assert.ok(verified.packets.some(e=>e.event?.kind==='verify'&&e.event.state==='completed'));
    assert.deepEqual(verified.packets.filter(e=>e.type==='metrics').at(-1).calls.map(call=>call.role),['answer','verify']);
    assert.equal(f.rounds('verify')[1].stream,false);
    for (const model of ['plain','planner','verify']) {
      assert.ok(f.rounds(model).every(body=>body.max_tokens===256),model);
    }
  });

  await t.test('concurrent command replay returns one task and preserves completed history',async()=>{
    const previous=f.rounds('plain').length;
    const options={replyId:'idempotent-reply',commandId:'idempotent-command'};
    const responses=await Promise.all([f.ask('plain',options),f.ask('plain',options)]);
    const stream=responses.find(response=>response.headers.get('content-type').includes('ndjson'));
    const replay=responses.find(response=>response!==stream);
    assert.ok([200,202].includes(replay.status));
    const replayed=await replay.json();
    const completed=terminal(await f.events(stream));
    assert.equal(replayed.duplicate,true);
    assert.equal(replayed.task.id,completed.id);
    assert.equal(f.rounds('plain').length,previous+1);
    const conflict=await f.ask('plain',{...options,question:'Different command'});
    assert.equal(conflict.status,409);
    assert.equal((await conflict.json()).code,'TASK_COMMAND_CONFLICT');
    const next=terminal(await f.events(await f.ask('plain',{replyId:'new-reply'})));
    assert.notEqual(next.id,completed.id);
    const historical=await (await f.ask('plain',options)).json();
    assert.deepEqual([historical.task.id,historical.task.state],[completed.id,'completed']);
    assert.equal(f.rounds('plain').length,previous+2);
  });

  await t.test('legacy tasks with matching message IDs require verified sources to resume',async()=>{
    const {chats}=await f.apiJson('/api/chats');
    const calls=f.rounds('plain').length;
    for(const [chatId,mutationStarted] of [['legacy-safe',false],['legacy-unknown',true]]){
      assert.equal(chats.find(chat=>chat.id===chatId).messages[0].id,'user-1');
      const {task}=await f.apiJson('/api/tasks?chatId='+chatId);
      assert.deepEqual([task.state,task.recoveryReason,task.resumable],['paused','source_unverified',false]);
      const saved=await f.persisted(chatId);
      assert.deepEqual([saved.source.messageId,saved.source.hash,saved.mutationStarted],['user-1',null,mutationStarted]);
      const refused=await f.ask('plain',{managed:false,chatId,resumeTaskId:task.id});
      assert.equal(refused.status,409);
      assert.equal((await refused.json()).code,'TASK_SOURCE_UNVERIFIED');
      assert.deepEqual((await f.apiJson('/api/tasks?chatId='+chatId)).task,task);
    }
    assert.equal(f.rounds('plain').length,calls);
  });

  await t.test('retry, provider failure, empty model output and unresolved tool failure',async()=>{
    const retried=await check('retry',{workspace:{enabled:true}},{steps:2,measured:false});
    assert.deepEqual(retried.packets.filter(e=>e.type==='metrics').at(-1).calls.map(call=>[call.status,call.retry]),
      [['failed',false],['completed',true]]);
    assert.equal(retried.task.usage.inputEstimated,true);
    assert.equal(retried.task.usage.output,12);
    await check('provider',{}, {state:'failed',reason:'provider',measured:false});
    await check('empty',{}, {state:'failed',reason:'internal'});
    await check('setup-failure',{}, {state:'failed',reason:'internal',steps:0});
    // Open a project so the existing Workspace edit/recovery goal applies.
    assert.ok((await f.post('/api/workspace',{chatId:'tool',action:'create',name:'Fixture'})).ok);
    await check('tool',{question:'Измени файл missing.txt.'},{state:'failed',reason:'tool',steps:2});
    const created=await f.post('/api/workspace',{chatId:'workspace-plan',action:'create',name:'Fixture',
      files:[{path:'existing.txt',content:'before'}]});
    assert.ok(created.ok);
    await check('workspace-plan',{question:'Измени файл existing.txt.'},{steps:4});
    assert.deepEqual(f.rounds('workspace-plan').map(body=>body.stream),[true,false,false,true]);
  });

  await t.test('step, spending and output limits pause and release the dialog',async()=>{
    const stopped=await check('verify-limit',{messages:history},{state:'paused',reason:'steps'});
    assert.ok(stopped.packets.some(e=>e.type==='error'&&e.reason==='steps'));
    await check('budget',{}, {state:'paused',reason:'budget',steps:0});
    assert.equal((await check('priced')).task.cost,0.000123);
    const {attempt}=await f.persisted('priced');
    assert.equal(attempt.actualCost,0.000123);
    assert.equal(attempt.reservation,0);
    const limited=await check('length',{}, {state:'paused',reason:'length'});
    assert.equal(f.rounds('length')[0].max_tokens,16);
    const {source}=await f.persisted('verify-limit');
    assert.match(source.hash,/^[a-f0-9]{64}$/u);
    const resumed=await f.events(await f.ask('verify-limit',{resumeTaskId:stopped.task.id,managed:false}));
    assert.equal(terminal(resumed).state,'completed');
    assert.equal(terminal(resumed).steps,2);
    assert.equal(terminal(resumed).id,stopped.task.id);
    assert.notEqual(terminal(resumed).attemptId,stopped.task.attemptId);
    assert.deepEqual((await f.persisted('verify-limit')).source,source);
    const {chats,revisions}=await f.apiJson('/api/chats');
    const edited=chats.find(chat=>chat.id==='length');
    edited.messages[0].content='Edited confirmed source';
    await f.apiJson('/api/chats',{chats:[edited],revisions:{length:revisions.length}});
    const stale=await f.ask('length',{resumeTaskId:limited.task.id,managed:false});
    assert.equal(stale.status,409);
    assert.match((await stale.json()).error,/исходное сообщение задачи изменилось/iu);
    assert.equal((await f.ask('legacy-resume',{resumeTaskId:'legacy-task',managed:false})).status,409);
    await followUp('legacy-resume');
  });

  await t.test('overall deadline and disconnected client release only after cancellation',async()=>{
    const timed=f.whenHeld('deadline');
    await check('deadline',{}, {state:'paused',reason:'timeout',measured:false});
    await (await timed).closed;
    const disconnected=f.whenHeld('disconnect'), controller=new AbortController();
    const response=await f.ask('disconnect',{signal:controller.signal});
    assert.equal(response.status,200);
    const pending=await disconnected;
    controller.abort();
    await pending.closed;
    const saved=await f.persisted('disconnect');
    assert.equal(saved.state,'paused');
    assert.equal(saved.reason,'interrupted');
    assert.equal(saved.steps,1);
    await followUp('disconnect');
  });

  async function taskIdWhileRunning(response) {
    const reader=response.body.getReader();
    const decoder=new TextDecoder();
    let buf='';
    try {
      for (;;) {
        const {value,done}=await reader.read();
        if (done) assert.fail('Missing running task');
        buf+=decoder.decode(value,{stream:true});
        const cut=buf.lastIndexOf('\n');
        if (cut<0) continue;
        const found=buf.slice(0,cut).split('\n').map(JSON.parse).find(e=>e.type==='task');
        if (found) return found.task.id;
        buf=buf.slice(cut+1);
      }
    } finally { reader.releaseLock(); }
  }

  await t.test('cancel an auxiliary call and reject concurrent requests with HTTP 409',async()=>{
    const held=f.whenHeld('stop-plan');
    const response=await f.ask('stop-plan',{searchMode:'on'});
    const [head,tail]=response.body.tee();
    const id=await taskIdWhileRunning({body:head});
    const body=new Response(tail,{status:response.status});
    const pending=await held;
    assert.equal((await f.ask('follow-up',{managed:false,chatId:'stop-plan'})).status,409);
    assert.equal((await f.post('/api/tasks/stop',{chatId:'stop-plan',taskId:id})).status,202);
    await pending.closed;
    const events=await f.events(body);
    assert.deepEqual([terminal(events).state,terminal(events).reason,terminal(events).steps],['cancelled','stopped',1]);
    assert.ok(!events.some(e=>e.type==='done'));
    assert.equal(events.filter(e=>e.type==='metrics').at(-1).status,'cancelled');
    assert.equal(f.rounds('stop-plan').length,1);
    assert.equal((await f.persisted('stop-plan')).state,'cancelled');
    await followUp('stop-plan');
  });

  await t.test('stop during a non-cancellable Workspace save keeps the chat locked',async()=>{
    assert.ok((await f.post('/api/workspace',{chatId:'mutation',action:'create',name:'Fixture'})).ok);
    const response=await f.ask('mutation',{question:'Создай файл note.txt.'});
    const [head,tail]=response.body.tee();
    const id=await taskIdWhileRunning({body:head});
    const release=await f.mutation;
    try {
      assert.equal((await f.post('/api/tasks/stop',{chatId:'mutation',taskId:id})).status,202);
      assert.equal((await f.ask('follow-up',{managed:false,chatId:'mutation'})).status,409);
    } finally { release(); }
    const events=await f.events(new Response(tail,{status:response.status}));
    assert.equal(terminal(events).state,'cancelled');
    assert.ok(!events.some(e=>e.type==='done'));
    const saved=await f.persisted('mutation');
    assert.equal(saved.mutationStarted,false);
    assert.equal(saved.actions.length,1);
    assert.equal(terminal(events).resumable,true);
    assert.equal(f.rounds('mutation').length,1);
    const resumed=await f.events(await f.ask('mutation',{resumeTaskId:id,managed:false}));
    assert.equal(terminal(resumed).state,'completed');
    assert.equal((await f.persisted('mutation')).actions.length,1);
    await followUp('mutation');
  });

  await t.test('history and preferences round-trip typed statistics without adding fields to old replies',async()=>{
    assert.equal((await f.apiJson('/api/config')).generationStatsMode,'compact');
    for (const modes of ['hidden','detailed','compact']) {
      await f.apiJson('/api/preferences',{generationStatsMode:modes});
      assert.equal((await f.apiJson('/api/config')).generationStatsMode,modes);
    }
    const stats={version:1,status:'cancelled',reason:'stopped',clientTotalMs:8500,firstVisibleMs:850,
      calls:[{role:'answer',status:'cancelled',usage:{input:14},payload:'do not store'}],privateData:'do not store'};
    await f.apiJson('/api/chats',{chats:[{id:'history',messages:[
      {id:'old',role:'assistant',content:'Old history'},
      {id:'new',role:'assistant',content:'New reply',generationStats:stats}
    ]}]});
    const {chats}=await f.apiJson('/api/chats');
    const [oldReply,newReply]=chats.find(chat=>chat.id==='history').messages;
    assert.ok(chats.some(chat=>chat.id==='disconnect'));
    assert.equal(oldReply.generationStats,undefined);
    assert.equal(newReply.generationStats.clientTotalMs,8500);
    assert.equal(newReply.generationStats.calls[0].usage.output,undefined);
    assert.doesNotMatch(JSON.stringify(newReply.generationStats),/do not store/);
  });
});
