import {createHash,randomUUID} from 'node:crypto';
import {open,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {isChatWriter,withChatWriter} from './chat-storage.mjs';
import {writeTaskFile} from './task-file.mjs';
import {validWorkspaceId as id} from './workspace.mjs';

export const taskSnapshotLimit=32*1024*1024;
export const taskProjectionLimit=16*1024;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const digest=/^[a-f0-9]{64}$/u;
const integer=value=>Number.isSafeInteger(value)&&value>=0;
const number=value=>Number.isFinite(value)&&value>=0;
const nullable=(value,test)=>value===null||test(value);
const active=state=>state==='running'||state==='stopping';
const terminal=state=>['completed','failed','cancelled','paused','needs_review'].includes(state);
const validState=state=>active(state)||terminal(state);
const problem=(code,message,status=503)=>Object.assign(Error(message),{code,status});
const invalid=()=>problem('TASK_STORAGE_INVALID','Некорректный снимок задач.');
const conflict=()=>problem('TASK_REVISION_CONFLICT','Ревизия или владелец задачи изменились.',409);
const reused=()=>problem('TASK_COMMAND_CONFLICT','Идентификатор команды уже использован для другого запроса.',409);
const tooLarge=()=>problem('TASK_STORAGE_LIMIT','Превышен допустимый размер снимка задач.',507);
const unavailable=()=>problem('TASK_STORAGE_READ_ONLY','Для записи задач требуется проверенный владелец каталога.');
export const unverifiedTaskSource=()=>problem('TASK_SOURCE_UNVERIFIED',
  'Исходная версия сообщения задачи не подтверждена. Запустите новый запрос.',409);
const sha256=value=>createHash('sha256').update(value).digest('hex');
function parse(bytes) {
  try {return JSON.parse(bytes.toString('utf8'));}
  catch {throw invalid();}
}
function canonical(value) {
  if(Array.isArray(value))return '['+value.map(item=>canonical(item??null)).join(',')+']';
  if(object(value))return '{'+Object.keys(value).sort().filter(key=>value[key]!==undefined)
    .map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
  return JSON.stringify(value);
}
export const taskFingerprint=value=>sha256(canonical(value));
export const taskSourceHash=message=>taskFingerprint({id:message.id,role:message.role,content:message.content,attachments:message.attachments||[]});
const pick=(value,keys)=>Object.fromEntries(keys.filter(key=>Object.hasOwn(value||{},key)).map(key=>[key,value[key]]));
const progressKeys=['goal','partial','actions','reads','errors','steps','elapsed','usage','lastUsage','cost','reservation',
  'mutationStarted','pendingWorkspaceKey','projectId','localFolderRun','codingProgress','context','contextScale','fromStep','outcome','requestId','artifacts'];
const limitKeys=['window','windowSource','output','outputEnforced','auto','maxSteps','maxTools','seconds','budget','inputPrice','outputPrice'];
const openedWriters=new WeakSet();

async function readBytes(path,limit) {
  let file;
  try {file=await open(path,'r');}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
  try {
    if((await file.stat()).size>limit)throw tooLarge();
    const bytes=await file.readFile();
    if(bytes.length>limit)throw tooLarge();
    return bytes;
  }finally{await file.close();}
}

function unique(rows,key) {
  if(!Array.isArray(rows))throw invalid();
  const index=new Map();
  for(const row of rows){
    if(!object(row)||!id(row[key])||index.has(row[key]))throw invalid();
    index.set(row[key],row);
  }
  return index;
}

function verifyProjection(progress) {
  if(!object(progress)||Object.keys(progress).length!==1)throw invalid();
  if(object(progress.inline)){
    if(Buffer.byteLength(JSON.stringify(progress.inline))>taskProjectionLimit)throw invalid();
  }else if(!object(progress.artifact)||!digest.test(progress.artifact.sha256)||
      !integer(progress.artifact.size)||progress.artifact.size<=taskProjectionLimit||progress.artifact.size>taskSnapshotLimit){
    throw invalid();
  }
}

function indexes(snapshot) {
  const tasks=unique(snapshot.tasks,'taskId'), attempts=unique(snapshot.attempts,'attemptId'), commands=unique(snapshot.commands,'commandId');
  for(const task of tasks.values()){
    if(!id(task.chatId)||!nullable(task.commandId,id)||!nullable(task.userId,id)||!nullable(task.replyId,id)||
        !object(task.source)||!nullable(task.source.messageId,id)||!nullable(task.source.hash,value=>digest.test(value))||
        task.source.messageId!==task.userId||!validState(task.state)||!nullable(task.reason,value=>typeof value==='string')||
        !integer(task.revision)||task.revision===0||!nullable(task.lastAttemptId,id)||!object(task.configuration)||!object(task.context))throw invalid();
    verifyProjection(task.progress);
    if(task.lastAttemptId!==null){
      const last=attempts.get(task.lastAttemptId);
      if(last?.taskId!==task.taskId||last.state!==task.state)throw invalid();
    }else if(active(task.state))throw invalid();
    if(task.commandId!==null&&commands.get(task.commandId)?.taskId!==task.taskId)throw invalid();
  }
  for(const attempt of attempts.values()){
    const task=tasks.get(attempt.taskId);
    if(!task||!id(attempt.ownerEpoch)||!id(attempt.ownerSession)||!validState(attempt.state)||
        ![attempt.startedAt,attempt.heartbeatAt,attempt.progressAt,attempt.eventSeq].every(integer)||
        !nullable(attempt.phaseDeadline,integer)||!nullable(attempt.deadline,integer)||typeof attempt.phase!=='string'||
        !object(attempt.cancellation)||!nullable(attempt.cancellation.requestedAt,integer)||
        !number(attempt.cost)||!nullable(attempt.actualCost,number)||!number(attempt.reservation)||
        !object(attempt.usage)||!object(attempt.estimatedUsage)||!object(attempt.limits)||
        (active(attempt.state)?attempt.result!==null||task.lastAttemptId!==attempt.attemptId:
          !object(attempt.result)||attempt.result.state!==attempt.state||!integer(attempt.result.finishedAt)))throw invalid();
    if(attempt.result)verifyProjection(attempt.result.progress);
  }
  for(const command of commands.values()){
    const task=tasks.get(command.taskId);
    if(!task||task.commandId!==command.commandId||task.chatId!==command.chatId||task.replyId!==command.replyId||
        !digest.test(command.fingerprint))throw invalid();
  }
  return {tasks,attempts,commands};
}

function loadSnapshot(bytes) {
  const snapshot=parse(bytes);
  if(!object(snapshot)||snapshot.schemaVersion!==2||!id(snapshot.storeId)||
      !integer(snapshot.checkpointSeq)||snapshot.checkpointSeq===0||!object(snapshot.migration)||
      !['fresh','v1'].includes(snapshot.migration.from)||!integer(snapshot.migration.at)||
      !integer(snapshot.migration.count)||(snapshot.migration.from==='v1'?!digest.test(snapshot.migration.sourceHash):
        snapshot.migration.sourceHash!==null||snapshot.migration.count!==0))throw invalid();
  const {contentHash,...content}=snapshot;
  if(!digest.test(contentHash)||taskFingerprint(content)!==contentHash)throw invalid();
  return {snapshot,...indexes(snapshot)};
}

export async function openTaskRepository(directory,{claim,artifacts,secrets=()=>[],onUncertain}={}) {
  directory=await realpath(directory);
  const path=join(directory,'tasks.v2.json');
  const ownerSession=randomUUID();
  let confirmed, blocked=false, queue=Promise.resolve();
  const owned=isChatWriter(claim,directory);
  if(owned&&openedWriters.has(claim))throw unavailable();
  if(owned)openedWriters.add(claim);
  try {
    const existing=await readBytes(path,taskSnapshotLimit);
    if(existing)confirmed=loadSnapshot(existing);
    else if(owned)await withChatWriter(claim,directory,async()=>{
      const legacy=await readBytes(join(directory,'tasks.json'),taskSnapshotLimit);
      const tasks=legacy?await migrate(parse(legacy)):[];
      await publish({schemaVersion:2,storeId:randomUUID(),checkpointSeq:1,
        migration:{from:legacy?'v1':'fresh',at:Date.now(),sourceHash:legacy?sha256(legacy):null,count:tasks.length},
        tasks,attempts:[],commands:[]});
    });
  }catch(error){
    if(owned)openedWriters.delete(claim);
    throw error;
  }

  function writable() {return owned&&!blocked&&isChatWriter(claim,directory);}
  async function publish(content) {
    const snapshot={...content,contentHash:taskFingerprint(content)};
    const bytes=Buffer.from(JSON.stringify(snapshot));
    if(bytes.length>taskSnapshotLimit)throw tooLarge();
    const next={snapshot,...indexes(snapshot)};
    if(!writable())throw unavailable();
    try {await writeTaskFile(path,bytes);}
    catch(error){
      if(error.code==='TASK_COMMIT_UNCERTAIN'){
        blocked=true;
        onUncertain?.(error);
      }
      throw error;
    }
    confirmed=next;
  }
  function change(operation) {
    const work=queue.catch(()=>{}).then(()=>withChatWriter(claim,directory,async()=>{
      if(!writable()||!confirmed)throw unavailable();
      const {snapshot}=confirmed;
      if(snapshot.checkpointSeq===Number.MAX_SAFE_INTEGER)throw tooLarge();
      const next={...snapshot,checkpointSeq:snapshot.checkpointSeq+1,
        tasks:[...snapshot.tasks],attempts:[...snapshot.attempts],commands:[...snapshot.commands]};
      delete next.contentHash;
      const {result,write=true}=await operation(next);
      if(write)await publish(next);
      return structuredClone(result);
    }));
    queue=work;
    return work;
  }

  function clean(value,keys) {
    const credentials=secrets().filter(secret=>typeof secret==='string'&&secret).sort((a,b)=>b.length-a.length);
    function scrub(item) {
      if(typeof item==='string'){
        for(const secret of credentials)item=item.replaceAll(secret,'[скрыто]');
        return item.replace(/\bBearer\s+[^\s,;]+/gi,'Bearer [скрыто]')
          .replace(/((?:authorization|x-api-key|x-goog-api-key|cookie)"?\s*[:=]\s*["']?)[^\r\n",;]+/gi,'$1[скрыто]')
          .replace(/([?&](?:api[_-]?key|key|token|access_token|password)=)[^&#\s]+/gi,'$1[скрыто]');
      }
      if(Array.isArray(item))return item.map(scrub);
      if(object(item))return Object.fromEntries(Object.entries(item).filter(([key,datum])=>datum!==undefined&&
        !/api.?key|authorization|credential|secret|password|token$|headers|cookie/i.test(key)).map(([key,datum])=>[key,scrub(datum)]));
      return item;
    }
    return scrub(pick(value,keys));
  }

  async function pack(row) {
    const data=clean(row,progressKeys);
    const bytes=Buffer.from(JSON.stringify(data));
    if(bytes.length<=taskProjectionLimit)return {inline:data};
    if(bytes.length>taskSnapshotLimit||!artifacts)throw tooLarge();
    return {artifact:await artifacts.save(bytes)};
  }
  async function unpack(progress) {
    if(progress.inline)return structuredClone(progress.inline);
    if(!artifacts)throw invalid();
    return parse(await artifacts.read(progress.artifact));
  }

  function metadata(row,commandId,source) {
    const selection=clean(row.selection,['kind','providerId','model','reasoningMode','reasoningChoice']);
    const workspace=row.workspace===undefined?undefined:clean(row.workspace,['enabled','projectId','mode','file']);
    return {taskId:row.id,chatId:row.chatId,commandId,userId:row.userId??null,replyId:row.replyId??null,
      source,configuration:{selection,...clean(row,['profileId'])},
      context:{...clean(row,['searchMode','searchProtocol','boundary','codingBinding','codingProvider']),...(workspace?{workspace}:{})}};
  }
  function expectsRevision(taskId,revision) {
    const task=confirmed.tasks.get(taskId);
    if(!task||task.revision!==revision||task.revision===Number.MAX_SAFE_INTEGER)throw conflict();
    return task;
  }
  const replace=(rows,key,row)=>{
    const index=rows.findIndex(item=>item[key]===row[key]);
    rows[index]=row;
  };
  function begin(next,task,row) {
    const startedAt=Date.now();
    const deadline=row.limits?.seconds?startedAt+row.limits.seconds*1000:null;
    const attempt=describeAttempt({attemptId:randomUUID(),taskId:task.taskId,ownerEpoch:randomUUID(),ownerSession,
      startedAt,deadline,eventSeq:0,cancellation:{requestedAt:null}},row,'running',startedAt,startedAt);
    const updated={...task,state:'running',reason:null,lastAttemptId:attempt.attemptId};
    next.attempts.push(attempt);
    return {task:updated,attempt};
  }
  function describeAttempt(attempt,row,state,now,progressAt) {
    const usage=clean(row.attemptUsage||row.usage,['input','output','reasoning']);
    const estimatedUsage=clean(row.attemptEstimatedUsage,['input','output']);
    const phaseDeadline=row.phaseDeadline==null?null:Math.min(row.phaseDeadline,attempt.deadline??Infinity);
    return {...attempt,state,heartbeatAt:now,progressAt,phase:row.stage||state,phaseDeadline,
      eventSeq:row.eventSeq??attempt.eventSeq,cancellation:{requestedAt:row.cancelRequestedAt??attempt.cancellation.requestedAt},
      cost:Math.max(0,(row.cost??0)-(row.fromCost??0)),actualCost:row.attemptActualCost??null,
      reservation:row.reservation??0,usage,estimatedUsage,limits:clean(row.limits,limitKeys),result:null};
  }
  async function update(identity,row,finished) {
    identity=structuredClone(identity);
    row=structuredClone(row);
    return change(async next=>{
      const task=expectsRevision(identity.taskId,identity.revision);
      const activeAttempt=confirmed.attempts.get(task.lastAttemptId);
      if(!active(task.state)||activeAttempt?.attemptId!==identity.attemptId||
          activeAttempt.ownerEpoch!==identity.ownerEpoch||activeAttempt.ownerSession!==ownerSession)throw conflict();
      if((finished?!terminal(row.state):!active(row.state))||row.id!==task.taskId||row.chatId!==task.chatId)throw conflict();
      if(row.eventSeq!==undefined&&row.eventSeq<activeAttempt.eventSeq)throw conflict();
      const now=Math.max(Date.now(),activeAttempt.heartbeatAt), progress=await pack(row);
      const updated={...task,revision:task.revision+1,progress,state:row.state,reason:row.reason??null};
      const progressed=taskFingerprint(task.progress)!==taskFingerprint(progress);
      const attempt=describeAttempt(activeAttempt,row,row.state,now,progressed?now:activeAttempt.progressAt);
      if(finished)attempt.result={state:row.state,reason:row.reason??null,finishedAt:now,progress};
      replace(next.tasks,'taskId',updated);
      replace(next.attempts,'attemptId',attempt);
      return {result:{task:updated,attempt}};
    });
  }
  function findCommand(commandId) {
    const command=confirmed?.commands.get(commandId);
    return command?{...command,task:confirmed.tasks.get(command.taskId)}:null;
  }

  async function migrate(rows) {
    const records=unique(rows,'id'), chats=new Set();
    // Validate the entire source before producing a snapshot or any artifact.
    for(const row of records.values()){
      if(!id(row.chatId)||chats.has(row.chatId)||!validState(row.state)||
          !nullable(row.userId??null,id)||!nullable(row.replyId??null,id)||
          row.reason!=null&&typeof row.reason!=='string'||
          ['actions','reads','errors','artifacts'].some(key=>row[key]!==undefined&&
            (!Array.isArray(row[key])||!row[key].every(object)))||
          row.partial!==undefined&&typeof row.partial!=='string'||
          ['steps','elapsed','reservation','cost'].some(key=>row[key]!==undefined&&!number(row[key]))||
          row.mutationStarted!==undefined&&typeof row.mutationStarted!=='boolean')throw invalid();
      chats.add(row.chatId);
    }
    const tasks=[];
    for(const raw of records.values()){
      // v1 supplies a message ID but no proof of which version started the turn.
      const source={messageId:raw.userId??null,hash:null};
      const interrupted=active(raw.state);
      const row=interrupted?{...raw,state:'paused',reason:'interrupted',
        cost:(raw.cost??0)+(raw.reservation??0),reservation:0}:raw;
      tasks.push({...metadata(row,null,source),state:row.state,reason:row.reason??null,revision:1,lastAttemptId:null,
        recoveryReason:'source_unverified',
        progress:await pack(row)});
    }
    return tasks;
  }

  async function latest() {
    const records=new Map();
    for(const task of confirmed?.tasks.values()||[])records.set(task.chatId,task);
    return Promise.all([...records.values()].map(async record=>{
      const progress=await unpack(record.progress);
      const interrupted=active(record.state);
      const recoveryReason=!record.source.hash?'source_unverified':interrupted?
        (progress.mutationStarted===false?'interrupted':'operation_unverified'):record.recoveryReason;
      return {partial:'',actions:[],reads:[],errors:[],steps:0,elapsed:0,cost:0,
        usage:{input:0,output:0,reasoning:null,inputEstimated:false,outputEstimated:false},...progress,
        id:record.taskId,chatId:record.chatId,userId:record.userId,replyId:record.replyId,commandId:record.commandId,
        source:record.source,...record.configuration,...record.context,state:interrupted?'paused':record.state,
        reason:interrupted?'interrupted':record.reason,stage:interrupted?'paused':record.state,
        revision:record.revision,attemptId:record.lastAttemptId,ownerEpoch:confirmed.attempts.get(record.lastAttemptId)?.ownerEpoch??null,
        recoveryReason,
        ...(interrupted?{cost:(progress.cost??0)+(progress.reservation??0),reservation:0}:{})};
    }));
  }

  return {
    get writable(){return writable()&&!!confirmed;},
    read:()=>structuredClone(confirmed?.snapshot??null),
    get:taskId=>structuredClone(confirmed?.tasks.get(taskId)??null),
    getByCommandId:commandId=>structuredClone(findCommand(commandId)),
    readProgress:record=>unpack(record.progress),
    latest,
    create(command,row) {
      command=structuredClone(command);
      row=structuredClone(row);
      return change(async next=>{
        const found=findCommand(command.commandId);
        if(found){
          if(found.chatId!==command.chatId||found.replyId!==command.replyId||found.fingerprint!==command.fingerprint)throw reused();
          return {result:{task:found.task,duplicate:true},write:false};
        }
        if(!id(command.commandId)||!digest.test(command.fingerprint)||!id(row.userId)||!digest.test(row.source?.hash)||
            row.chatId!==command.chatId||row.replyId!==command.replyId||confirmed.tasks.has(row.id))throw conflict();
        if([...confirmed.tasks.values()].some(task=>task.chatId===row.chatId&&
            (task.replyId===row.replyId||active(task.state)&&confirmed.attempts.get(task.lastAttemptId)?.ownerSession===ownerSession)))throw conflict();
        const record={...metadata(row,command.commandId,row.source),revision:1,progress:await pack(row)};
        const result=begin(next,record,row);
        next.tasks.push(result.task);
        next.commands.push({...pick(command,['commandId','chatId','replyId','fingerprint']),taskId:record.taskId});
        return {result};
      });
    },
    beginAttempt(identity,row) {
      identity=structuredClone(identity);
      row=structuredClone(row);
      return change(async next=>{
        const task=expectsRevision(identity.taskId,identity.revision);
        if(!task.source.hash)throw unverifiedTaskSource();
        const previous=confirmed.attempts.get(task.lastAttemptId);
        if(row.id!==task.taskId||row.chatId!==task.chatId||identity.attemptId!==task.lastAttemptId||
            identity.ownerEpoch!==(previous?.ownerEpoch??null)||
            !['paused','cancelled'].includes(task.state)&&!active(task.state))throw conflict();
        if([...confirmed.tasks.values()].some(other=>other.taskId!==task.taskId&&other.chatId===task.chatId&&
            active(other.state)&&confirmed.attempts.get(other.lastAttemptId)?.ownerSession===ownerSession))throw conflict();
        if(active(task.state)){
          if(previous.ownerSession===ownerSession)throw conflict();
          replace(next.attempts,'attemptId',{...previous,state:'paused',phase:'paused',reservation:0,
            cost:previous.cost+previous.reservation,
            result:{state:'paused',reason:'interrupted',finishedAt:Math.max(Date.now(),previous.heartbeatAt),progress:task.progress}});
        }
        const result=begin(next,{...task,revision:task.revision+1,progress:await pack(row)},row);
        replace(next.tasks,'taskId',result.task);
        return {result};
      });
    },
    commit:(identity,row)=>update(identity,row,false),
    finishAttempt:(identity,row)=>update(identity,row,true)
  };
}
