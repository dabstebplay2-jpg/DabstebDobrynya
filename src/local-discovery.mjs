import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {opendir, readlink, statfs} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, dirname, join, parse, resolve} from 'node:path';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {checkedPath, ggufMetadata, ggufSet, localError, safeComponent, samePath, sha256File, siblingsFor} from './local-weights.mjs';

const exec = promisify(execFile);
const windows = process.platform === 'win32';
const powerShell = () => join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const captureOptions = {windowsHide:true,shell:false,timeout:6000,maxBuffer:65536};

async function windowsJson(script) {
  const command = '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ' + script;
  const {stdout} = await exec(powerShell(),['-NoProfile','-NonInteractive','-EncodedCommand',
    Buffer.from(command,'utf16le').toString('base64')],captureOptions);
  return JSON.parse(stdout.trim());
}

export async function nativeModelPicker(kind,{runner=exec,platform=process.platform,report=()=>{}}={}) {
  if (platform !== 'win32' || !['engine','weights','projector','folder'].includes(kind)) {
    throw localError('Выбор файла через системное окно недоступен. Можно ввести путь вручную.');
  }
  try {
    const {stdout} = await runner(powerShell(),['-NoProfile','-STA','-File',
      fileURLToPath(new URL('./local-model-picker.ps1',import.meta.url)),'-Kind',kind],
    {...captureOptions,timeout:180000});
    const result = JSON.parse(stdout.trim());
    if (result !== null && (typeof result !== 'string' || result.length > 2048)) throw Error('Invalid picker response');
    return result;
  } catch (error) {
    report(String(error.stderr || error.message).slice(0,2000));
    throw localError('Не удалось открыть окно выбора. Попробуйте ещё раз или введите путь вручную.');
  }
}

export function createOllamaStorageResolver({readSettings=async()=>windows ?
  windowsJson("[pscustomobject]@{user=[Environment]::GetEnvironmentVariable('OLLAMA_MODELS','User');machine=[Environment]::GetEnvironmentVariable('OLLAMA_MODELS','Machine')} | ConvertTo-Json -Compress") :
  {},env=process.env,home=homedir(),cacheMs=4000}={}) {
  let persisted, until=0;
  return async ({override,refresh=false}={}) => {
    if (!override && (refresh || !persisted || Date.now() >= until)) {
      until=Date.now()+cacheMs;
      persisted=Promise.resolve().then(readSettings).catch(()=>({}));
    }
    const settings=override?{}:await persisted;
    const configured=[
      [override,'Настройка DD'],[settings?.user,'OLLAMA_MODELS пользователя'],
      [settings?.machine,'OLLAMA_MODELS системы'],[env.OLLAMA_MODELS,'OLLAMA_MODELS процесса']
    ].find(([value]) => typeof value === 'string' && value.trim());
    const [path,source]=configured||[join(home,'.ollama','models'),'Стандартный каталог Ollama'];
    const valid=await checkedPath(path.trim(),true).catch(()=>null);
    return {path:valid?.path||path.trim(),source,available:!!valid};
  };
}

export async function localModelDrives({readDisks,probe=statfs}={}) {
  const read=readDisks||(windows?()=>windowsJson("ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType = 3 OR DriveType = 2' | ForEach-Object { [pscustomobject]@{path=$_.DeviceID + '\\';name=$_.VolumeName} })"):
    async()=>[{path:parse(homedir()).root}]);
  const rows=await Promise.resolve().then(read).catch(()=>[]);
  return Promise.all((Array.isArray(rows)?rows:[]).filter(row=>row?.path && parse(row.path).root===row.path).map(async row=>{
    const disk=await probe(row.path).catch(()=>null);
    return {path:row.path,name:typeof row.name==='string'?row.name:'',available:!!disk,
      total:disk?disk.blocks*disk.bsize:null,free:disk?disk.bavail*disk.bsize:null};
  }));
}

export function quickModelRoots(directory, libraries, recent, env=process.env, home=homedir()) {
  const hf=env.HF_HUB_CACHE || (env.HF_HOME?join(env.HF_HOME,'hub'):join(home,'.cache','huggingface','hub'));
  return [
    ...libraries.map(path=>({path,source:'Библиотека DD'})),
    ...recent.map(path=>({path,source:'Недавняя папка'})),
    {path:join(directory,'local-gguf'),source:'Хранилище DD'},
    {path:hf,source:'Hugging Face',cache:true},
    {path:join(home,'.lmstudio','models'),source:'LM Studio'},
    {path:join(home,'.cache','lm-studio','models'),source:'LM Studio'},
    {path:join(home,'jan','models'),source:'Jan'},
    ...(env.APPDATA?[{path:join(env.APPDATA,'Jan','data','models'),source:'Jan'}]:[]),
    {path:join(home,'GPT4All'),source:'GPT4All'},
    ...(env.LOCALAPPDATA?[{path:join(env.LOCALAPPDATA,'nomic.ai','GPT4All'),source:'GPT4All'}]:[]),
    {path:join(home,'Models'),source:'Пользовательские модели'},
    {path:join(home,'Documents','Models'),source:'Пользовательские модели'}
  ];
}

const systemDirectory = /^(?:windows|programdata|program files(?: \(x86\))?|system volume information|\$recycle\.bin|recovery|boot|appdata|node_modules)$/iu;
const ggufName = /\.gguf$/iu;
const projectorName = /(?:^|[-_. ])mmproj(?:[-_. ]|$)/iu;
const keyOf = path => windows ? path.toLowerCase() : path;

async function cacheBlob(cacheRoot,path) {
  // Resolve only the declared HF cache pointer shape, then open the plain blob directly.
  const snapshot=dirname(path), snapshots=dirname(snapshot), repo=dirname(snapshots);
  if (!samePath(dirname(repo),cacheRoot) || basename(snapshots)!=='snapshots' ||
      !basename(repo).startsWith('models--') || !/^[a-f0-9]{40,64}$/iu.test(basename(snapshot))) return null;
  const link=await readlink(path).catch(()=>null);
  if(!link||!/^\.\.[\\/]\.\.[\\/]blobs[\\/][a-f0-9]{40,64}$/iu.test(link))return null;
  const actual=resolve(snapshot,link);
  return (await checkedPath(actual).catch(()=>null))?.path??null;
}

export async function inspectDiscoveredFile(candidate,signal,metadataCache) {
  const info=await checkedPath(candidate.path);
  const slices=candidate.alias?siblingsFor(candidate.alias):siblingsFor(info.path);
  if(candidate.alias&&slices.length>1)throw localError('Составной набор из кеша HF требует локальной папки со всеми частями.');
  const files=await Promise.all((candidate.alias?[info.path]:slices).map(async path=>checkedPath(path)));
  const identity=files.map(file=>file.inode?file.device+':'+file.inode:keyOf(file.path)).join(';');
  const stamp=files.map(file=>file.size+':'+file.mtime).join(';');
  const cached=metadataCache?.get(identity);
  const meta=cached?.stamp===stamp?cached.meta:await ggufSet(files.map(file=>file.path),signal);
  if(metadataCache&&cached?.stamp!==stamp){
    if(metadataCache.size>=1024)metadataCache.delete(metadataCache.keys().next().value);
    metadataCache.set(identity,{stamp,meta});
  }
  const projectorPaths=[];
  if (meta.architecture !== 'clip' && !candidate.alias && !candidate.ollamaId) {
    const dir=await opendir(dirname(files[0].path)).catch(()=>null);
    let checked=0, projectorsInspected=0;
    if(dir) for await(const entry of dir) {
      signal?.throwIfAborted();
      if(entry.isFile()&&ggufName.test(entry.name)&&projectorName.test(entry.name)&&safeComponent(entry.name)){
        if(++projectorsInspected>24)break;
        const projector=await checkedPath(join(dirname(files[0].path),entry.name)).catch(()=>null);
        const projectorMeta=projector?await ggufMetadata(projector.path,signal).catch(()=>null):null;
        signal?.throwIfAborted();
        if(projectorMeta?.architecture==='clip'||projectorMeta?.images===true)projectorPaths.push(projector.path);
      }
      if(projectorPaths.length>=12||++checked>=1500)break;
      if(checked%128===0)await yieldTurn();
    }
  }
  projectorPaths.sort((a,b)=>a.localeCompare(b));
  return {...candidate,path:files[0].path,meta,files:files.map(file=>file.path),...(files.every(file=>file.inode)?{identity}:{}),
    name:meta.name||basename(candidate.alias||candidate.path),bytes:files.reduce((total,file)=>total+file.size,0),projectorPaths};
}

export function createModelDiscovery({inspect=inspectDiscoveredFile,decorate=row=>row,maxFiles=450000,maxDirectories=90000,maxResults=600}={}) {
  const metadataCache=new Map();
  let current;
  async function run(job,roots,manifestRows,excluded) {
    const signal=job.controller.signal, visited=new Set(), candidates=new Set();
    const hashes=new Map();
    let fileTarget=maxFiles,directoryTarget=maxDirectories,resultTarget=maxResults;
    const reached=()=>job.files>=fileTarget||job.directories>=directoryTarget||job.results.length>=resultTarget;
    async function checkpoint() {
      signal.throwIfAborted();
      if(reached()&&job.state==='running')job.state='limited';
      if(job.state==='running')return;
      const release=Promise.withResolvers();
      job.release=release.resolve;
      await release.promise;
      job.release=null;
      signal.throwIfAborted();
      if(reached()){
        fileTarget=job.files+maxFiles;directoryTarget=job.directories+maxDirectories;resultTarget=job.results.length+maxResults;
      }
    }
    async function add(candidate) {
      const paths=candidate.ollamaId||candidate.alias?[candidate.path]:siblingsFor(candidate.path);
      const key=keyOf(paths[0]);
      if(candidates.has(key)||projectorName.test(basename(candidate.alias||candidate.path)))return;
      candidates.add(key);
      const inspected=await inspect({...candidate,path:paths[0]},signal,metadataCache).catch(error=>{
        signal.throwIfAborted();
        return {...candidate,name:basename(candidate.alias||candidate.path),status:'invalid',error:error.status?error.message:'Файл недоступен.'};
      });
      signal.throwIfAborted();
      if(inspected.meta?.name&&inspected.files?.length){
        const sameShape=job.results.filter(row=>row.meta?.name===inspected.meta.name&&row.bytes===inspected.bytes&&
          row.meta.architecture===inspected.meta.architecture&&row.files?.length===inspected.files.length);
        if(sameShape.length&&!sameShape.some(row=>inspected.identity&&row.identity===inspected.identity)){
          const hash=async row=>{
            if(!hashes.has(row.path))hashes.set(row.path,Promise.all(row.files.map(file=>sha256File(file,signal)))
              .then(values=>values.join(':')).catch(error=>{signal.throwIfAborted();return null;}));
            return hashes.get(row.path);
          };
          inspected.contentHash=await hash(inspected);
          for(const row of sameShape)row.contentHash=await hash(row);
        }
      }
      if(inspected.meta?.architecture!=='clip')job.results.push(decorate({...inspected,key:String(job.results.length+1)},job.results));
    }
    try {
      for (const row of await manifestRows(signal)) {
        if(reached()||job.state!=='running')await checkpoint();
        job.directory=row.path?dirname(row.path):row.root;
        job.files++;
        if(row.path)await add(row);
        else job.results.push(decorate({...row,key:String(job.results.length+1),name:row.ollamaId,
          status:'invalid',error:'Файл весов в хранилище Ollama недоступен.'},job.results));
      }
      for (const root of roots) {
        const queue=[root.path];
        while(queue.length) {
          signal.throwIfAborted();
          if(reached()||job.state!=='running')await checkpoint();
          const directory=queue.pop();
          const checked=await checkedPath(directory,true).catch(()=>null);
          if(!checked){job.skipped++;continue;}
          const key=keyOf(checked.path);
          if(visited.has(key))continue;
          visited.add(key);
          job.directory=checked.path;
          job.directories++;
          const dir=await opendir(checked.path).catch(()=>null);
          if(!dir){job.skipped++;continue;}
          try {
            for await(const entry of dir) {
              signal.throwIfAborted();
              if(reached()||job.state!=='running')await checkpoint();
              if(!safeComponent(entry.name)||root.quick&&entry.name.startsWith('.'))continue;
              const path=join(checked.path,entry.name);
              if(entry.isDirectory()) {
                if(!excluded.has(entry.name.toLowerCase())&&!(root.quick&&systemDirectory.test(entry.name)))queue.push(path);
                else job.skipped++;
                continue;
              }
              if(++job.files%128===0)await yieldTurn();
              if(!ggufName.test(entry.name))continue;
              if(entry.isFile())await add({path,source:root.source}).catch(error=>{
                signal.throwIfAborted();
                job.results.push(decorate({key:String(job.results.length+1),path,source:root.source,name:entry.name,
                  status:'invalid',error:error.status?error.message:'Файл недоступен.'},job.results));
              });
              else if(root.cache&&entry.isSymbolicLink()){
                const blob=await cacheBlob(root.path,path);
                if(blob)await add({path:blob,alias:path,source:root.source});
                else job.skipped++;
              }
            }
          } catch(error) {
            signal.throwIfAborted();
            if(error.status)throw error;
            job.skipped++;
          }
          await yieldTurn();
        }
      }
      signal.throwIfAborted();
      job.state='done';
    } catch (error) {
      job.state=signal.aborted?'cancelled':'error';
      if(!signal.aborted)job.error='Не удалось завершить поиск. Проверьте доступность выбранных папок.';
    } finally {job.finished=Date.now();}
  }
  return {
    active:()=>current?.state==='running',
    start(roots,manifestRows=async()=>[],excluded=new Set()) {
      if(current&&!current.finished)throw localError('Текущий поиск ещё не завершён.',409);
      current={id:randomUUID(),state:'running',controller:new AbortController(),started:Date.now(),
        files:0,directories:0,skipped:0,results:[],directory:''};
      const job=current;
      void yieldTurn().then(()=>run(job,roots,manifestRows,excluded));
      return {id:job.id};
    },
    view(includeResults=true) {
      if(!current)return null;
      const {id,state,started,finished,files,directories,skipped,results,directory,error}=current;
      return {id,state,files,directories,skipped,found:results.length,directory,error,elapsed:(finished||Date.now())-started,
        ...(includeResults?{results:results.slice()}: {})};
    },
    stop(id) {
      if(current&&current.id===id&&!current.finished){current.controller.abort();current.release?.();}
    },
    pause(id) {
      if(current?.id!==id||current.state!=='running')throw localError('Активный поиск не найден.',409);
      current.state='paused';
    },
    resume(id) {
      if(current?.id!==id||!['paused','limited'].includes(current.state))throw localError('Поиск уже завершён или выполняется.',409);
      current.state='running';
      current.release?.();
    },
    candidate(id,key) {
      return current?.id===id?current.results.find(row=>row.key===key):null;
    }
  };
}
