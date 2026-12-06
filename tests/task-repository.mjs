import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {claimChatWriter} from '../src/chat-storage.mjs';
import {executionSandbox} from '../src/execution-sandbox.mjs';
import {openTaskRepository,taskFingerprint,taskProjectionLimit,taskSnapshotLimit,taskSourceHash} from '../src/task-repository.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const platformWithOwner=process.platform==='win32'||process.platform==='linux';
const fixtureSource={id:'user',role:'user',content:'Synthetic message'};
const task=(id,chatId=id)=>{
  const row={id,chatId,userId:'user',replyId:'reply-'+id,state:'running',reason:null,stage:'prepare',partial:'',
    source:{messageId:'user',hash:taskSourceHash(fixtureSource)},selection:{kind:'api',providerId:'fixture',model:'test'},
    steps:0,usage:{input:0,output:0,reasoning:null},cost:0,reservation:0,limits:{seconds:30},mutationStarted:false};
  return {row,command:{commandId:'command-'+id,chatId,replyId:row.replyId,fingerprint:taskFingerprint(['command',id])}};
};
const identity=result=>({taskId:result.task.taskId,revision:result.task.revision,attemptId:result.attempt.attemptId,
  ownerEpoch:result.attempt.ownerEpoch});
const create=(repo,{row,command})=>repo.create(command,row);
const ownerOnly=(name,fn)=>test(name,{skip:!platformWithOwner,timeout:25000},fn);
async function fixture(t) {
  const parent=await fs.realpath(tmpdir());
  const directory=await fs.mkdtemp(join(parent,'dd-tasks-v2-'));
  let claim;
  t.after(async()=>{
    await claim?.close();
    const resolved=await fs.realpath(directory);
    assert.equal(dirname(resolved),parent);
    assert.equal(resolved,directory);
    await fs.rm(directory,{recursive:true,maxRetries:5,retryDelay:50});
  });
  const path=join(directory,'tasks.v2.json'), legacy=join(directory,'tasks.json');
  const artifacts=executionSandbox(join(directory,'execution-results')).taskArtifacts;
  const options={artifacts,secrets:()=>['synthetic-secret']};
  return {directory,path,legacy,artifacts,
    async open(overrides){
      claim=await claimChatWriter(directory);
      assert.ok(claim);
      return openTaskRepository(directory,{...options,...overrides,claim});
    },
    readonly:()=>openTaskRepository(directory,options),
    close:async()=>{await claim?.close();claim=undefined;},
    disk:async()=>JSON.parse(await fs.readFile(path,'utf8'))
  };
}

ownerOnly('v2 creation, version, canonical checksum, and immutable snapshots',async t=>{
  const f=await fixture(t), repo=await f.open();
  const initial=repo.read(),{contentHash,...content}=initial;
  assert.deepEqual([initial.schemaVersion,initial.checkpointSeq,initial.migration.from],[2,1,'fresh']);
  assert.equal(contentHash,taskFingerprint(content));
  assert.deepEqual([initial.tasks,initial.attempts,initial.commands],[[],[],[]]);
  assert.deepEqual(await f.disk(),initial);
  const one=task('one'), result=await create(repo,one);
  assert.equal(result.task.revision,1);
  assert.deepEqual([repo.read().checkpointSeq,result.attempt.phase,result.attempt.eventSeq],[2,'prepare',0]);
  assert.ok(result.attempt.deadline>=result.attempt.startedAt);
  initial.tasks.push({taskId:'forged'});
  result.task.revision=50;
  assert.equal(repo.get('one').revision,1);
  assert.equal(repo.get('forged'),null);
  assert.deepEqual(repo.read(),await f.disk());
});

for(const name of ['malformed','bad-hash','duplicate-tasks','duplicate-attempts','duplicate-commands','oversized']){
  ownerOnly('v2 validation rejects '+name+' even when v1 is available',async t=>{
    const f=await fixture(t), repo=await f.open();
    await create(repo,task('one'));
    await f.close();
    const source=Buffer.from('[]');
    await fs.writeFile(f.legacy,source);
    if(name==='oversized')await fs.truncate(f.path,taskSnapshotLimit+1);
    else if(name==='malformed')await fs.writeFile(f.path,'{');
    else {
      const {contentHash,...payload}=await f.disk();
      const duplicates={ 'duplicate-tasks':'tasks','duplicate-attempts':'attempts','duplicate-commands':'commands'};
      const collection=duplicates[name];
      if(collection)payload[collection].push(payload[collection][0]);
      else payload.checkpointSeq++;
      await fs.writeFile(f.path,JSON.stringify({...payload,contentHash:collection?taskFingerprint(payload):contentHash}));
    }
    const before=(await fs.stat(f.path)).size;
    await assert.rejects(f.open(),{code:name==='oversized'?'TASK_STORAGE_LIMIT':'TASK_STORAGE_INVALID'});
    assert.equal((await fs.stat(f.path)).size,before);
    assert.deepEqual(await fs.readFile(f.legacy),source);
  });
}

ownerOnly('concurrent creates and commits protect sequence, command identity and revisions',async t=>{
  const f=await fixture(t), repo=await f.open(), a=task('a'), b=task('b');
  const [first,duplicate,other]=await Promise.all([create(repo,a),create(repo,a),create(repo,b)]);
  assert.equal(duplicate.duplicate,true);
  assert.equal(duplicate.task.taskId,first.task.taskId);
  assert.equal(repo.read().checkpointSeq,3);
  const before=repo.read();
  await assert.rejects(create(repo,{...a,command:{...a.command,fingerprint:b.command.fingerprint}}),{code:'TASK_COMMAND_CONFLICT'});
  await assert.rejects(create(repo,task('busy',a.row.chatId)),{code:'TASK_REVISION_CONFLICT'});
  assert.deepEqual(repo.read(),before);
  const [ok,conflicting,unrelated]=await Promise.allSettled([
    repo.commit(identity(first),{...a.row,partial:'first'}),
    repo.commit(identity(first),{...a.row,partial:'stale'}),
    repo.commit(identity(other),{...b.row,partial:'other'})
  ]);
  assert.equal(ok.value.task.revision,2);
  assert.equal(conflicting.reason.code,'TASK_REVISION_CONFLICT');
  assert.equal(unrelated.value.task.revision,2);
  assert.equal(repo.read().checkpointSeq,5);
  await assert.rejects(repo.commit({...identity(ok.value),ownerEpoch:'old'},a.row),{code:'TASK_REVISION_CONFLICT'});
  assert.equal((await repo.readProgress(repo.get('a'))).partial,'first');
  assert.equal((await repo.readProgress(repo.get('b'))).partial,'other');
  assert.deepEqual(repo.read(),await f.disk());
});

ownerOnly('Resume keeps task ID and immutable terminal attempt and fences off the previous epoch',async t=>{
  const f=await fixture(t), repo=await f.open(), a=task('a');
  const first=await create(repo,a);
  const finished=await repo.finishAttempt(identity(first),{...a.row,partial:'saved',state:'paused',reason:'timeout'});
  const saved=repo.read().attempts[0];
  assert.equal(saved.result.state,'paused');
  await assert.rejects(repo.commit(identity(finished),a.row),{code:'TASK_REVISION_CONFLICT'});
  const resumed=await repo.beginAttempt(identity(finished),{...a.row,partial:'saved'});
  assert.equal(resumed.task.taskId,finished.task.taskId);
  assert.equal(resumed.task.source.hash,taskSourceHash(fixtureSource));
  assert.notEqual(resumed.attempt.attemptId,saved.attemptId);
  assert.notEqual(resumed.attempt.ownerEpoch,saved.ownerEpoch);
  assert.deepEqual(repo.read().attempts[0],saved);
  await assert.rejects(repo.finishAttempt({...identity(resumed),ownerEpoch:saved.ownerEpoch},
    {...a.row,state:'completed'}),{code:'TASK_REVISION_CONFLICT'});
});

ownerOnly('restart reads an abandoned attempt and fences its old identity until explicit Resume',async t=>{
  const f=await fixture(t), repo=await f.open(), a=task('a');
  const first=await create(repo,a);
  await f.close();
  const next=await f.open();
  const [visible]=await next.latest();
  assert.deepEqual([visible.state,visible.reason,visible.recoveryReason],['paused','interrupted','interrupted']);
  assert.equal(next.get('a').state,'running');
  await assert.rejects(next.commit(identity(first),a.row),{code:'TASK_REVISION_CONFLICT'});
  const resumed=await next.beginAttempt(identity(first),a.row);
  assert.equal(resumed.task.revision,2);
  assert.equal(next.read().attempts[0].result.reason,'interrupted');
});

ownerOnly('migration preserves historical records, incomplete IDs and the original v1 bytes',async t=>{
  const f=await fixture(t);
  const legacy=[
    {...task('complete').row,state:'completed'},
    {...task('failed').row,state:'failed',reason:'tool'},
    {...task('cancelled').row,state:'cancelled',reason:'stopped'},
    {...task('running').row,state:'running',cost:2,reservation:3},
    {...task('mutation').row,state:'stopping',mutationStarted:true,pendingWorkspaceKey:'receipt'},
    {id:'legacy-missing',chatId:'missing',state:'paused',reason:'interrupted'}
  ];
  await fs.writeFile(f.legacy,JSON.stringify(legacy,null,2));
  const digest=hash(await fs.readFile(f.legacy));
  const repo=await f.open(), migrated=repo.read(), latest=await repo.latest();
  assert.deepEqual(migrated.tasks.map(row=>row.taskId),legacy.map(row=>row.id));
  assert.deepEqual(migrated.tasks.map(row=>row.state),['completed','failed','cancelled','paused','paused','paused']);
  assert.equal(migrated.migration.sourceHash,digest);
  assert.equal(migrated.migration.count,6);
  assert.ok(migrated.tasks.every(row=>row.commandId===null&&row.lastAttemptId===null&&
    row.source.hash===null&&row.recoveryReason==='source_unverified'));
  assert.deepEqual([latest[3].reason,latest[3].cost,latest[3].reservation],['interrupted',5,0]);
  assert.deepEqual([latest[3].recoveryReason,latest[3].mutationStarted],['source_unverified',false]);
  assert.deepEqual([latest[4].recoveryReason,latest[4].mutationStarted],['source_unverified',true]);
  assert.deepEqual([latest[5].recoveryReason,latest[5].userId,latest[5].replyId],['source_unverified',null,null]);
  for(const row of [latest[3],latest[4]]){
    await assert.rejects(repo.beginAttempt({taskId:row.id,revision:row.revision,attemptId:null,ownerEpoch:null},row),
      {code:'TASK_SOURCE_UNVERIFIED',status:409});
  }
  assert.deepEqual(await f.disk(),migrated);
  assert.equal(hash(await fs.readFile(f.legacy)),digest);
  await f.close();
  assert.deepEqual((await f.open()).read(),migrated);
  assert.equal(hash(await fs.readFile(f.legacy)),digest);
  await f.close();
  await fs.writeFile(f.legacy,'[');
  assert.deepEqual((await f.open()).read(),migrated);
  assert.equal(await fs.readFile(f.legacy,'utf8'),'[');
});

ownerOnly('v2 snapshots migrated by 02A expose unverified sources without a rewrite',async t=>{
  const f=await fixture(t);
  await fs.writeFile(f.legacy,JSON.stringify([
    {...task('safe').row,state:'paused',reason:'interrupted',mutationStarted:false},
    {...task('unknown').row,state:'cancelled',reason:'stopped',mutationStarted:true}
  ]));
  await f.open();
  await f.close();
  const {contentHash,...old}=await f.disk();
  old.tasks[0].recoveryReason=null;
  old.tasks[1].recoveryReason='operation_unverified';
  const bytes=Buffer.from(JSON.stringify({...old,contentHash:taskFingerprint(old)}));
  await fs.writeFile(f.path,bytes);
  const reopened=await f.open();
  const latest=await reopened.latest();
  assert.deepEqual(latest.map(row=>[row.source.hash,row.recoveryReason,row.mutationStarted]),
    [[null,'source_unverified',false],[null,'source_unverified',true]]);
  assert.deepEqual(await fs.readFile(f.path),bytes);
});

ownerOnly('empty legacy is migrated once and corrupted or oversized legacy is retained',async t=>{
  for(const entry of ['empty','corrupt','oversized','duplicate']){
    await t.test(entry,async t=>{
      const f=await fixture(t);
      const data=entry==='empty'?'[]':entry==='duplicate'?JSON.stringify([task('a').row,task('a').row]):'[';
      await fs.writeFile(f.legacy,data);
      if(entry==='oversized')await fs.truncate(f.legacy,taskSnapshotLimit+1);
      const before=hash(await fs.readFile(f.legacy));
      if(entry==='empty'){
        const repo=await f.open();
        assert.deepEqual([repo.read().migration.from,repo.read().migration.count],['v1',0]);
      }else{
        await assert.rejects(f.open());
        await assert.rejects(fs.stat(f.path),{code:'ENOENT'});
      }
      assert.equal(hash(await fs.readFile(f.legacy)),before);
    });
  }
});

ownerOnly('projection overflow uses checked existing artifact storage and omits credentials',async t=>{
  const f=await fixture(t), repo=await f.open(), a=task('a');
  const body='О'.repeat(taskProjectionLimit);
  a.row.partial=body+' Bearer synthetic-secret Authorization: synthetic-auth';
  a.row.selection.apiKey='fixture-key-outside-projection';
  a.row.context={input:12,headers:{Authorization:'fixture-header'}};
  const result=await create(repo,a), ref=result.task.progress.artifact;
  const snapshot=JSON.stringify(await f.disk()), bytes=await f.artifacts.read(ref);
  assert.ok(ref.size>taskProjectionLimit);
  assert.equal(hash(bytes),ref.sha256);
  assert.match((await repo.readProgress(result.task)).partial,/\[скрыто\]/u);
  assert.ok((await repo.readProgress(result.task)).partial.startsWith(body));
  assert.doesNotMatch(snapshot+bytes.toString(),/synthetic-secret|synthetic-auth|fixture-key|fixture-header/u);
  const [visible]=await repo.latest();
  assert.equal(visible.context.input,12);
});

ownerOnly('read-only clients can inspect v2; migration and writes require ownership',async t=>{
  const f=await fixture(t);
  await fs.writeFile(f.legacy,'[]');
  const readOnly=await f.readonly();
  assert.equal(readOnly.read(),null);
  assert.equal(readOnly.writable,false);
  await assert.rejects(create(readOnly,task('a')),{code:'TASK_STORAGE_READ_ONLY'});
  await assert.rejects(fs.stat(f.path),{code:'ENOENT'});
  const repo=await f.open(), current=await f.readonly();
  assert.deepEqual(current.read(),repo.read());
  await assert.rejects(create(current,task('a')),{code:'TASK_STORAGE_READ_ONLY'});
  await f.close();
  await assert.rejects(create(repo,task('a')),{code:'TASK_STORAGE_READ_ONLY'});
});

ownerOnly('a permanent EIO before replacement keeps the exact confirmed state and allows a retry',async t=>{
  const f=await fixture(t), repo=await f.open(), a=task('a');
  const first=await create(repo,a), before=await fs.readFile(f.path);
  const original=fs.rename;
  const mocked=t.mock.method(fs,'rename',async(from,to)=>{
    if(to===f.path)throw Object.assign(Error('before replace'),{code:'EIO'});
    return original(from,to);
  });
  syncBuiltinESMExports();
  try {await assert.rejects(repo.commit(identity(first),{...a.row,partial:'retry'}),{code:'EIO'});}
  finally{mocked.mock.restore();syncBuiltinESMExports();}
  assert.deepEqual(await fs.readFile(f.path),before);
  assert.equal(repo.read().checkpointSeq,2);
  assert.equal((await repo.commit(identity(first),{...a.row,partial:'retry'})).task.revision,2);
});

ownerOnly('a failure after visible replacement blocks mutations until verification on reopen',async t=>{
  const f=await fixture(t), observations=[];
  const repo=await f.open({onUncertain:error=>observations.push(error.code)}), a=task('a');
  const first=await create(repo,a), before=repo.read(), original=fs.rename;
  const mocked=t.mock.method(fs,'rename',async(from,to)=>{
    await original(from,to);
    if(to===f.path)throw Object.assign(Error('after replace'),{code:'EIO'});
  });
  syncBuiltinESMExports();
  try {await assert.rejects(repo.commit(identity(first),{...a.row,partial:'visible'}),{code:'TASK_COMMIT_UNCERTAIN'});}
  finally{mocked.mock.restore();syncBuiltinESMExports();}
  assert.equal(repo.writable,false);
  assert.deepEqual(repo.read(),before);
  assert.deepEqual(observations,['TASK_COMMIT_UNCERTAIN']);
  await assert.rejects(create(repo,task('new')),{code:'TASK_STORAGE_READ_ONLY'});
  await f.close();
  const reopened=await f.open();
  assert.equal(reopened.read().checkpointSeq,before.checkpointSeq+1);
  assert.equal((await reopened.readProgress(reopened.get('a'))).partial,'visible');
});

const childSource=String.raw`
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
const env=process.env;
const {claimChatWriter}=await import(env.DD_TASK_LOCK_MODULE);
const {openTaskRepository,taskFingerprint}=await import(env.DD_TASK_REPO_MODULE);
const claim=await claimChatWriter(env.DD_TASK_DATA);
if(env.DD_TASK_CRASH_POINT==='contender'){
  process.exitCode=2;
  await claim.close();
}else{
  process.on('message',()=>{});
  const stop=async()=>{
    process.send({point:env.DD_TASK_CRASH_POINT});
    await new Promise(()=>{});
  };
  const open=fs.open,rename=fs.rename;
  fs.open=async(path,...args)=>{
    const file=await open(path,...args);
    if(typeof path==='string'&&/tasks\.v2\.json\..*\.tmp$/u.test(path)){
      const write=file.writeFile.bind(file),sync=file.sync.bind(file);
      file.writeFile=async bytes=>{
        if(env.DD_TASK_CRASH_POINT==='before-write')await stop();
        if(env.DD_TASK_CRASH_POINT==='during-write'){
          await write(bytes.subarray(0,bytes.length>>1));
          await stop();
        }
        return write(bytes);
      };
      file.sync=async()=>{
        await sync();
        if(env.DD_TASK_CRASH_POINT==='after-sync')await stop();
      };
    }
    return file;
  };
  fs.rename=async(from,to)=>{
    await rename(from,to);
    if(to.endsWith('tasks.v2.json')&&env.DD_TASK_CRASH_POINT==='after-rename')await stop();
  };
  syncBuiltinESMExports();
  const repo=await openTaskRepository(env.DD_TASK_DATA,{claim});
  await repo.create({commandId:'child-command',chatId:'child',replyId:'reply',fingerprint:taskFingerprint('child')},
    {id:'child',chatId:'child',userId:'user',replyId:'reply',source:{messageId:'user',hash:taskFingerprint('user')},
      state:'running',reason:null,stage:'prepare',partial:'test',limits:{seconds:30}});
}
`;

function crashChild(directory,point) {
  const child=spawn(process.execPath,['--input-type=module','-e',childSource],{
    env:{...process.env,DD_TASK_DATA:directory,DD_TASK_CRASH_POINT:point,
      DD_TASK_LOCK_MODULE:new URL('../src/chat-storage.mjs',import.meta.url).href,
      DD_TASK_REPO_MODULE:new URL('../src/task-repository.mjs',import.meta.url).href},
    stdio:['ignore','ignore','pipe','ipc'],windowsHide:true
  });
  let errors='';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',data=>{errors+=data;});
  return {child,ended:once(child,'close'),errors:()=>errors};
}

for(const point of ['before-write','during-write','after-sync','after-rename']){
  ownerOnly('process death at '+point+' exposes only the canonical snapshot on reopen',async t=>{
    const f=await fixture(t), repo=await f.open(), before=repo.read();
    await f.close();
    const {child,ended,errors}=crashChild(f.directory,point);
    try {
      const [event]=await Promise.race([
        once(child,'message',{signal:AbortSignal.timeout(6000)}),
        ended.then(([exitCode])=>assert.fail('Child exited '+exitCode+' before the barrier. '+errors()))
      ]);
      assert.equal(event.point,point);
      const visible=await f.disk();
      if(point==='after-rename')assert.equal(visible.checkpointSeq,before.checkpointSeq+1);
      else assert.deepEqual(visible,before);
    } finally {
      if(child.exitCode===null&&child.signalCode===null)child.kill();
      await ended;
    }
    const staged=(await fs.readdir(f.directory)).filter(name=>name.endsWith('.tmp'));
    const reopened=await f.open();
    assert.deepEqual(reopened.read(),await f.disk());
    if(point==='after-rename'){
      assert.equal(reopened.get('child').state,'running');
      assert.equal(staged.length,0);
    }else{
      assert.deepEqual(reopened.read(),before);
      assert.equal(staged.length,1);
      assert.ok((await fs.readdir(f.directory)).includes(staged[0]));
    }
  });
}

ownerOnly('a different process cannot claim the active data directory',async t=>{
  const f=await fixture(t), repo=await f.open();
  const {child,ended,errors}=crashChild(f.directory,'contender');
  try{
    const [exitCode]=await Promise.race([ended,once(child,'message',{signal:AbortSignal.timeout(6000)})]);
    assert.equal(exitCode,1,errors());
    assert.match(errors(),/EADDRINUSE/u);
    assert.equal(repo.writable,true);
    assert.equal(repo.read().checkpointSeq,1);
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await ended;
  }
});
