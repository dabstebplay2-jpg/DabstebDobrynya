import {execFile,spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,readFile,readdir,stat,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {promisify} from 'node:util';
import {toolProblem} from './tool-arguments.mjs';
import {syncTaskParent,writeTaskFile} from './task-file.mjs';

const exec=promisify(execFile);
const endpoint=process.platform==='win32'?'npipe:////./pipe/dockerDesktopLinuxEngine':'unix:///var/run/docker.sock';
const image='dd-execution:1';
const transferLimit=9_000_000;
const packetLimit=13_000_000;
const outputLimit=12_000;
const idleMs=10*60_000;
const id=value=>typeof value==='string'&&/^[\w-]{1,80}$/u.test(value);
const name=value=>typeof value==='string'&&/^[^/\\:\x00-\x1f]{1,150}$/u.test(value)&&!['.','..'].includes(value);
const failure=(code,message)=>toolProblem(code,'$','available isolated execution','unavailable',message,false);
const unavailable=failure('EXECUTION_UNAVAILABLE','Для Python запустите Linux-движок Docker Desktop и соберите образ DD Execution.');
const protocolError=()=>failure('EXECUTION_PROTOCOL','Контейнер прервал протокол выполнения. Состояние сессии сброшено.');
const cliConfig=join(tmpdir(),'dd-execution-cli-'+randomUUID());
export const dockerArgs=args=>['--config',cliConfig,'--host',endpoint,...args];
export const dockerOptions={env:Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:path|systemroot|windir|temp|tmp)$/iu.test(key))),windowsHide:true};
const command=(args,options={})=>exec('docker',dockerArgs(args),{...dockerOptions,timeout:6000,maxBuffer:64000,...options});
export {command as dockerCommand};

const flags=['--pull=never','--rm','--interactive','--network=none','--read-only','--cap-drop=ALL',
  '--security-opt=no-new-privileges','--user=65534:65534','--cpus=1','--memory=768m','--memory-swap=768m',
  '--pids-limit=48','--ulimit=nofile=256:256','--shm-size=16m','--log-driver=none',
  '--tmpfs','/work:rw,nosuid,nodev,noexec,size=100m,mode=1777',
  '--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=40m,mode=1777',
  '--env=HOME=/tmp','--env=MPLCONFIGDIR=/tmp','--env=MPLBACKEND=Agg','--env=OPENBLAS_NUM_THREADS=1',
  '--env=OMP_NUM_THREADS=1','--env=PYTHONUTF8=1','--env=PYTHONDONTWRITEBYTECODE=1'];

export const sandboxFilePath=/^\/api\/execution\/files\/([\w-]{1,80})\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/u;
export const artifactCard=(file,chatId)=>name(file?.name)&&Number.isSafeInteger(file.size)&&file.size>=0&&
  file.size<=transferLimit&&sandboxFilePath.exec(file.href)?.[1]===chatId ?
  {name:file.name,size:file.size,href:file.href,...(id(file.projectId)?{projectId:file.projectId}:{})}:null;

export function cleanExecutionRuns(raw,chatId) {
  if(!Array.isArray(raw))return [];
  return raw.slice(-8).filter(run=>id(run?.id)&&run.tool==='python_execute').map(run=>({id:run.id,tool:run.tool,
    code:typeof run.code==='string'?run.code.slice(0,20000):'',state:['running','completed','error','cancelled'].includes(run.state)?run.state:'error',
    stdout:typeof run.stdout==='string'?run.stdout.slice(0,outputLimit):'',stderr:typeof run.stderr==='string'?run.stderr.slice(0,outputLimit):'',
    exitCode:[0,1].includes(run.exitCode)?run.exitCode:null,durationMs:Number.isInteger(run.durationMs)?Math.max(0,Math.min(run.durationMs,120000)):0,
    truncated:run.truncated===true,
    files:Array.isArray(run.files)?run.files.slice(0,8).map(file=>artifactCard(file,chatId)).filter(Boolean):[]}));
}

function worker(child,broken) {
  const decoder=new StringDecoder('utf8');
  let buffer='',active,closed=false;
  const ready=Promise.withResolvers();
  function close(error){
    if(closed)return;
    closed=true;
    ready.reject(error);
    active?.reject(error);
    broken();
  }
  ready.promise.catch(()=>{});
  child.stdout.on('data',bytes=>{
    buffer+=decoder.write(bytes);
    if(buffer.length>packetLimit){close(protocolError());return;}
    let end;
    while(!closed&&(end=buffer.indexOf('\n'))!==-1){
      const line=buffer.slice(0,end);
      buffer=buffer.slice(end+1);
      let packet;
      try {packet=JSON.parse(line);}catch{close(protocolError());return;}
      if(packet?.ready===true&&!active){ready.resolve();continue;}
      if(!active||packet?.id!==active.id){close(protocolError());return;}
      if(['stdout','stderr'].includes(packet.stream)&&typeof packet.text==='string'){
        active.progress?.(packet.stream,packet.text.slice(0,outputLimit));
        continue;
      }
      if(typeof packet.error==='string')active.reject(failure('EXECUTION_FILE',packet.error.slice(0,400)));
      else if(packet.result&&typeof packet.result==='object')active.resolve(packet.result);
      else {close(protocolError());return;}
      active=null;
    }
  });
  child.stdout.on('error',()=>close(protocolError()));
  child.stderr.resume();
  child.on('error',()=>close(protocolError()));
  child.on('exit',()=>close(protocolError()));
  child.stdin.on('error',()=>close(protocolError()));
  return {ready:ready.promise,send(input,progress){
    if(closed||active)throw protocolError();
    const pending=Promise.withResolvers();
    active={...pending,id:randomUUID(),progress};
    child.stdin.write(JSON.stringify({...input,id:active.id})+'\n');
    return pending.promise;
  }};
}

export function executionSandbox(directory,{enabled=()=>false}={}) {
  const sessions=new Map();
  const busyChats=new Set();
  let cached,checkedAt=0;
  function inspect(){
    if(cached&&Date.now()-checkedAt<5000)return cached;
    checkedAt=Date.now();
    cached=Promise.all([
      command(['info','--format','{{.OSType}} {{.MemoryLimit}} {{.SwapLimit}} {{.PidsLimit}} {{.CPUCfsQuota}}']),
      command(['image','inspect','--format','{{json .}}',image])
    ]).then(([engine,record])=>{
      const inspected=JSON.parse(record.stdout);
      if(engine.stdout.trim()!=='linux true true true true'||inspected.Os!=='linux'||
        inspected.Config?.Labels?.['org.dabstebdobrynya.execution']!=='1'||
        Object.keys(inspected.Config?.Volumes||{}).length||!/^sha256:[a-f\d]{64}$/u.test(inspected.Id))throw unavailable;
      return inspected.Id;
    }).catch(()=>null);
    return cached;
  }
  async function status(){
    return {enabled:enabled(),python:await inspect()?'ready':'setup_required',cmd:'windows_isolation_required',
      powershell:'windows_isolation_required',sessions:sessions.size};
  }
  function close(session){
    if(!session.cleanup){
      clearTimeout(session.timer);
      session.cleanup=(async()=>{
        await session.creation?.catch(()=>{});
        try {await command(['rm','-f',session.name]);}
        catch(error){if(!/No such container/i.test(error.stderr||''))return false;}
        finally{session.child?.kill();}
        return true;
      })().finally(()=>{if(sessions.get(session.chatId)===session)sessions.delete(session.chatId);});
    }
    return session.cleanup;
  }
  async function getSession(chatId,signal){
    if(!id(chatId)||!enabled())throw unavailable;
    const existing=sessions.get(chatId);
    if(existing){await existing.start;return existing;}
    if(sessions.size>=2)throw failure('EXECUTION_BUSY','Открыто максимальное число сессий Python.');
    const session={chatId,name:'dd-python-'+randomUUID(),inputs:new Map()};
    sessions.set(chatId,session);
    session.start=(async()=>{
      const imageId=await inspect();
      signal.throwIfAborted();
      if(!imageId||session.cleanup)throw unavailable;
      session.creation=command(['create','--name',session.name,...flags,imageId]);
      await session.creation;
      signal.throwIfAborted();
      if(session.cleanup)throw protocolError();
      session.child=spawn('docker',dockerArgs(['start','-ai',session.name]),dockerOptions);
      session.worker=worker(session.child,()=>void close(session));
      await session.worker.ready;
    })();
    try {await session.start;return session;}
    catch(error){await close(session);throw error.toolProblem?error:unavailable;}
  }
  async function transact(chatId,signal,operation){
    if(busyChats.has(chatId))throw failure('EXECUTION_BUSY','В этой сессии уже выполняется операция.');
    busyChats.add(chatId);
    const limit=AbortSignal.timeout(90_000);
    const combined=AbortSignal.any([signal,limit]);
    let session=sessions.get(chatId);
    let interrupt;
    const stopped=new Promise((_,reject)=>{interrupt=()=>reject(combined.reason);});
    combined.addEventListener('abort',interrupt,{once:true});
    try {
      combined.throwIfAborted();
      session=await Promise.race([getSession(chatId,combined),stopped]);
      if(session.cleanup)throw failure('EXECUTION_BUSY','Сессия закрывается.');
      clearTimeout(session.timer);
      try{return await Promise.race([operation(session,combined),stopped]);}
      finally{
        if(!session.cleanup){session.timer=setTimeout(()=>void close(session),idleMs);session.timer.unref();}
      }
    }catch(error){
      if(combined.aborted){
        const current=session||sessions.get(chatId);
        const cleaned=!current||await close(current);
        signal.throwIfAborted();
        throw failure('EXECUTION_TIMEOUT',cleaned?'Достигнут лимит времени Python. Сессия закрыта.':
          'Достигнут лимит времени Python. Остановку контейнера не удалось подтвердить.');
      }
      throw error;
    }finally{combined.removeEventListener('abort',interrupt);busyChats.delete(chatId);}
  }
  async function importAttachments(session,attachments,signal){
    const files=[];
    for(const [index,file] of attachments.entries()){
      signal.throwIfAborted();
      const filename=name(file.name)?file.name.slice(0,125):'attachment';
      const data=Buffer.from(file.data.split(',')[1]||'','base64');
      const digest=createHash('sha256').update(data).digest('hex').slice(0,16);
      const target=digest+'-'+index+'-'+filename;
      if(!session.inputs.has(target)){
        if(session.inputs.size>=36)throw failure('EXECUTION_INPUT_LIMIT','В сессии слишком много входных файлов.');
        await session.worker.send({action:'input',name:target,data:data.toString('base64')});
        session.inputs.set(target,true);
      }
      files.push({name:filename,path:'inputs/'+target,size:data.length});
    }
    return files;
  }
  async function exportFile(chatId,session,filename){
    if(!name(filename))throw failure('EXECUTION_FILE','Укажите имя обычного файла из outputs.');
    const result=await session.worker.send({action:'export',name:filename});
    const bytes=typeof result.data==='string'?Buffer.from(result.data,'base64'):null;
    if(!bytes||bytes.length>transferLimit)throw protocolError();
    return saveFile(chatId,filename,bytes);
  }
  async function saveFile(chatId,filename,bytes){
    if(!id(chatId)||!name(filename)||!Buffer.isBuffer(bytes)||bytes.length>transferLimit){
      throw failure('EXECUTION_FILE','Проверьте имя и размер выходного файла.');
    }
    const folder=join(directory,chatId), fileId=randomUUID();
    const stored=join(folder,fileId+'.bin');
    await mkdir(folder,{recursive:true});
    if((await readdir(folder)).length>=80)throw failure('EXECUTION_EXPORT_LIMIT','Исчерпан лимит сохранённых файлов этого чата.');
    await writeFile(stored,bytes,{flag:'wx'});
    try {await writeFile(join(folder,fileId+'.json'),JSON.stringify({name:filename,size:bytes.length}),{flag:'wx'});}
    catch(error){await unlink(stored).catch(()=>{});throw error;}
    return {name:filename,size:bytes.length,href:'/api/execution/files/'+chatId+'/'+fileId};
  }
  async function file(path){
    const match=sandboxFilePath.exec(path);
    if(!match)return null;
    const base=join(directory,match[1],match[2]);
    try{
      const metadata=JSON.parse(await readFile(base+'.json','utf8'));
      if(!name(metadata.name)||!Number.isSafeInteger(metadata.size)||metadata.size<0||metadata.size>transferLimit)return null;
      if((await stat(base+'.bin')).size!==metadata.size)return null;
      const bytes=await readFile(base+'.bin');
      return name(metadata.name)&&bytes.length===metadata.size&&bytes.length<=transferLimit?{...metadata,bytes}:null;
    }catch(error){if(error.code==='ENOENT')return null;throw error;}
  }
  // Internal checkpoint artifacts share the execution results store and are never public downloads.
  const taskArtifactDirectory=join(directory,'task-checkpoints');
  const artifactHash=bytes=>createHash('sha256').update(bytes).digest('hex');
  const taskArtifacts={
    async save(bytes) {
      const sha256=artifactHash(bytes), size=bytes.length;
      const path=join(taskArtifactDirectory,sha256+'.json');
      const created=await mkdir(taskArtifactDirectory,{recursive:true});
      try {await taskArtifacts.read({sha256,size});}
      catch(error){
        if(error.code!=='ENOENT')throw error;
        await writeTaskFile(path,bytes);
      }
      if(created){
        await syncTaskParent(taskArtifactDirectory);
        await syncTaskParent(directory);
      }
      return {sha256,size};
    },
    async read({sha256,size}) {
      if(!/^[a-f0-9]{64}$/u.test(sha256))throw Error('Invalid task artifact reference');
      const path=join(taskArtifactDirectory,sha256+'.json');
      if((await stat(path)).size!==size)throw Error('Invalid task artifact size');
      const bytes=await readFile(path);
      if(bytes.length!==size||artifactHash(bytes)!==sha256)throw Error('Invalid task artifact hash');
      return bytes;
    }
  };
  async function run(chatId,code,attachments,signal,progress){
    return transact(chatId,signal,async(session,active)=>{
      const inputs=await importAttachments(session,attachments,active);
      const result=await session.worker.send({action:'run',code},progress);
      return {inputs,exitCode:result.exitCode===0?0:1,stdout:String(result.stdout||'').slice(0,outputLimit),
        stderr:String(result.stderr||'').slice(0,outputLimit),truncated:result.truncated===true,
        files:Array.isArray(result.files)?result.files.slice(0,40).filter(row=>name(row?.name)&&Number.isSafeInteger(row.bytes))
          .map(({name,bytes})=>({name,bytes})):[]};
    });
  }
  return {status,run,file,saveFile,taskArtifacts,
    inputs:(chatId,attachments,signal)=>transact(chatId,signal,(session,active)=>importAttachments(session,attachments,active)),
    export:(chatId,filename,signal)=>transact(chatId,signal,session=>exportFile(chatId,session,filename)),
    cancel:chatId=>sessions.has(chatId)?close(sessions.get(chatId)):Promise.resolve(true),
    close:()=>Promise.all([...sessions.values()].map(close))};
}
