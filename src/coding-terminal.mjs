import {execFile, spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, writeFile, unlink, rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {promisify} from 'node:util';
import {dockerArgs, dockerCommand, dockerOptions} from './execution-sandbox.mjs';
import {containsFolderSecret, folderError, folderPathParts, isFolderText, withDiskFolder} from './local-folder-fs.mjs';

const exec = promisify(execFile);
const image = 'dd-coding:1';
const failure = (code,message) => folderError(code,message,503);
const unavailable = () => failure('CODING_TERMINAL_UNAVAILABLE',
  'Запустите Docker с Linux-контейнерами и соберите образ: docker build -t dd-coding:1 -f execution/Coding.Dockerfile execution');
const git = (root,args,signal,maxBuffer=128000) => exec('git',
  ['--no-pager','--literal-pathspecs','-c','core.fsmonitor=false','-C',root,...args],{
    ...dockerOptions,env:{...dockerOptions.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
      GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',LC_ALL:'C'},signal,timeout:6000,maxBuffer
  });

export async function codingDiff(resource,relative,signal,{removed=false}={}) {
  const text=await withDiskFolder(resource,signal,async disk=>{
    if(!removed)return disk.read(relative);
    if(await disk.absent(relative))return '';
    throw failure('CODING_REVISION_CONFLICT','Удалённый файл появился снова. Проверьте рабочую копию.');
  });
  try {
    const root=await git(resource.root,['rev-parse','--show-toplevel'],signal);
    if(!sameRoot(root.stdout,resource.root))throw Error('root');
    const tracked=await git(resource.root,['ls-files','-z','--',relative],signal);
    let before='', newFile=!tracked.stdout;
    if(tracked.stdout){
      try {before=(await git(resource.root,['cat-file','blob','HEAD:'+relative],signal,1024*1024)).stdout;}
      catch(error){if(error.code!==128)throw error;newFile=true;}
    }
    if(containsFolderSecret(before))throw failure('FOLDER_PATH_BLOCKED','Исходная версия содержит материал, исключённый политикой папки.');
    const directory=await mkdtemp(join(tmpdir(),'dd-coding-diff-'));
    try{
      await Promise.all(['before','after'].map((name,index)=>writeFile(join(directory,name),index?text:before,{mode:0o600,flag:'wx'})));
      const {stdout}=await git(directory,['diff','--no-index','--no-ext-diff','--no-textconv','--no-color',
        '--','before','after'],signal).catch(error=>{if(error.code===1)return error;throw error;});
      return {path:relative,tracked:!!tracked.stdout,...(removed?{removed:true}:{revision:hash(text)}),
        ...(newFile&&!removed?{newFile:true}:{}),diff:stdout.slice(0,12000),truncated:stdout.length>12000};
    }finally{
      await Promise.all(['before','after'].map(name=>unlink(join(directory,name)).catch(()=>{})));
      await rmdir(directory).catch(()=>{});
    }
  }catch(error){
    signal.throwIfAborted();
    throw error.toolProblem?error:failure('CODING_GIT_UNAVAILABLE','Для diff нужен подключённый корень Git с доступным HEAD и текстовым файлом.');
  }
}

const hash = text=>createHash('sha256').update(text).digest('hex');
function sameRoot(raw,root) {
  const key=value=>value.trim().replaceAll('\\','/');
  return process.platform==='win32'?key(raw).toLowerCase()===key(root).toLowerCase():key(raw)===key(root);
}

async function snapshot(resource, paths, signal) {
  let names, trackedVendor=new Set();
  try {
    const root=await git(resource.root,['rev-parse','--show-toplevel'],signal);
    if(!sameRoot(root.stdout,resource.root))throw Error('root');
    const {stdout}=await git(resource.root,['ls-files','-z','--cached','--others','--exclude-standard','--',...paths],signal);
    names=[...new Set(stdout.split('\0').filter(Boolean))].sort();
    if(names.some(name=>name.startsWith('vendor/'))){
      const tracked=await git(resource.root,['ls-files','-z','--cached','--','vendor/'],signal);
      trackedVendor=new Set(tracked.stdout.split('\0').filter(Boolean));
    }
  }catch{
    signal.throwIfAborted();
    if(!paths.length)throw failure('CODING_SNAPSHOT_PATHS','Подключите корень Git или перечислите входные файлы в paths.');
    names=paths;
  }
  if(names.length>1200)throw failure('CODING_SNAPSHOT_LIMIT','Выберите меньший набор файлов в paths.');
  return withDiskFolder(resource,signal,async disk=>{
    const files=[], omitted=[];
    let bytes=0;
    for(const relative of names){
      try{
        const options={dependencies:trackedVendor.has(relative)};
        if(!folderPathParts(relative,options).length||!isFolderText(relative))
          throw folderError('FOLDER_PATH_BLOCKED','Недопустимый входной файл.');
        const text=await disk.read(relative,options);
        bytes+=Buffer.byteLength(text);
        if(bytes>12_000_000)throw failure('CODING_SNAPSHOT_LIMIT','Выберите меньший набор файлов в paths.');
        files.push([relative,text]);
      }catch(error){
        signal.throwIfAborted();
        if(!['FOLDER_PATH_BLOCKED','FOLDER_FILE_TOO_LARGE','FOLDER_FILE_NOT_TEXT','FOLDER_ENTRY_UNAVAILABLE'].includes(error.toolProblem?.code))
          throw error;
        if(paths.includes(relative))throw error;
        omitted.push(relative);
      }
    }
    return {files,omitted:omitted.length};
  },undefined,60000);
}

const launch = String.raw`
const {mkdirSync,writeFileSync}=require('node:fs');
const {dirname,join}=require('node:path');
const {createInterface}=require('node:readline');
const {spawn}=require('node:child_process');
const line=createInterface({input:process.stdin,crlfDelay:Infinity});
setTimeout(()=>process.exit(124),500000).unref();
line.once('line',raw=>{
  line.close();
  process.stdin.destroy();
  const {files,argv,cwd,timeoutMs}=JSON.parse(raw);
  for(const [name,text] of files){
    const target=join('/work',name);
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,text,{flag:'wx'});
  }
  const directory=join('/work',cwd);
  const child=spawn(argv[0],argv.slice(1),{cwd:directory,stdio:['ignore','inherit','inherit']});
  const timer=setTimeout(()=>process.exit(124),timeoutMs);
  child.once('error',error=>{console.error(error.code||'Could not start command');process.exit(127);});
  child.once('close',(code,signal)=>{clearTimeout(timer);process.exit(code??(signal?128:1));});
});
`;

let active=0;
export async function codingTerminal(resource,{argv,cwd='',paths=[],timeoutMs=120000},signal,onOutput) {
  if(active>=2)throw failure('CODING_TERMINAL_BUSY','Изолированные исполнители заняты.');
  active++;
  const name='dd-coding-'+randomUUID();
  let created=false, child;
  try{
    const [engine,record]=await Promise.all([
      dockerCommand(['info','--format','{{.OSType}} {{.MemoryLimit}} {{.SwapLimit}} {{.PidsLimit}} {{.CPUCfsQuota}}'],{signal}),
      dockerCommand(['image','inspect','--format','{{json .}}',image],{signal})
    ]).catch(()=>{signal.throwIfAborted();throw unavailable();});
    const inspected=JSON.parse(record.stdout);
    if(engine.stdout.trim()!=='linux true true true true'||inspected.Os!=='linux'||
       inspected.Config?.Labels?.['org.dabstebdobrynya.coding']!=='1'||
       Object.keys(inspected.Config?.Volumes||{}).length||!/^sha256:[a-f\d]{64}$/u.test(inspected.Id))throw unavailable();
    const source=await snapshot(resource,paths,signal);
    signal.throwIfAborted();
    created=true;
    await dockerCommand(['create','--name',name,'--pull=never','--rm','-i','--network=none','--read-only',
      '--cap-drop=ALL','--security-opt=no-new-privileges','--user=65534:65534','--cpus=2','--memory=1536m','--memory-swap=1536m',
      '--pids-limit=96','--ulimit=nofile=256:256','--log-driver=none','--env=HOME=/tmp','--env=CI=1',
      '--tmpfs=/work:rw,nosuid,nodev,size=160m,mode=1777','--tmpfs=/tmp:rw,nosuid,nodev,size=64m,mode=1777',
      '--entrypoint=node',inspected.Id,'-e',launch],{signal});
    const bounded=AbortSignal.any([signal,AbortSignal.timeout(timeoutMs+15000)]);
    bounded.throwIfAborted();
    child=spawn('docker',dockerArgs(['start','-ai',name]),{...dockerOptions,signal:bounded});
    const out=commandOutput(line=>onOutput?.('stdout',line)), err=commandOutput(line=>onOutput?.('stderr',line));
    child.stdout.on('data',out.write);
    child.stderr.on('data',err.write);
    child.stdin.on('error',()=>{});
    const code=new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('close',resolve);
    });
    child.stdin.end(JSON.stringify({files:source.files,argv,cwd,timeoutMs})+'\n');
    const exitCode=await code;
    bounded.throwIfAborted();
    return {exitCode,stdout:out.finish(),stderr:err.finish(),truncated:out.truncated()||err.truncated(),
      omitted:source.omitted,...(exitCode===124?{timedOut:true}:{})};
  }catch(error){
    signal.throwIfAborted();
    throw error.toolProblem?error:failure('CODING_TERMINAL_FAILED','Изолированное выполнение прервалось. Проверьте Docker.');
  }finally{
    if(created)await dockerCommand(['rm','-f',name]).catch(()=>{});
    child?.kill();
    active--;
  }
}

function commandOutput(onLine) {
  const decoder=new StringDecoder('utf8');
  let head='',tail='',hidden=false,truncated=false,pending='',last=0,dropping=false;
  const take=text=>{
    hidden||=containsFolderSecret(tail.slice(-160)+text);
    if(onLine&&!hidden){
      const firstBreak=text.indexOf('\n');
      if(!dropping)pending+=text;
      else if(firstBreak>=0){pending=text.slice(firstBreak+1);dropping=false;}
      const end=pending.lastIndexOf('\n');
      if(end>=0){
        const complete=pending.slice(0,end);
        pending=pending.slice(end+1);
        const line=complete.split('\n').at(-1)?.trim();
        if(line&&line.length<=2000&&!containsFolderSecret(complete)&&Date.now()-last>=900){
          onLine(line);
          last=Date.now();
        }
      }
      if(pending.length>16000){pending='';dropping=true;}
    }
    const first=text.slice(0,Math.max(0,6000-head.length));
    head+=first;
    tail+=text.slice(first.length);
    if(tail.length>6000){tail=tail.slice(-6000);truncated=true;}
  };
  return {write:bytes=>take(decoder.write(bytes)),truncated:()=>truncated,finish(){
    take(decoder.end());
    if(hidden||containsFolderSecret(head+tail))return '[вывод скрыт политикой папки]';
    return head+(truncated?'\n[вывод сокращён]\n':'')+tail;
  }};
}
