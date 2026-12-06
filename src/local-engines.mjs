import {execFile,spawn} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {lstat,mkdir,open,readdir,unlink} from 'node:fs/promises';
import net from 'node:net';
import {homedir} from 'node:os';
import {basename,delimiter,dirname,isAbsolute,join,parse} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {checkedPath,localError,ollamaModelsRoot,samePath,sha256File} from './local-weights.mjs';
import {fetchCatalog,headersFor,providerBoundary} from './providers.mjs';
import {safeDiagnostic} from './faults.mjs';

const command=promisify(execFile);
export const localEngines={
  ollama:{name:'Ollama',adapter:'ollama',exe:'ollama',port:11434,repo:'ollama/ollama'},
  llama:{name:'llama.cpp',adapter:'llamacpp',exe:'llama-server',port:8081,repo:'ggml-org/llama.cpp'},
  prism:{name:'llama.cpp · Prism ML',adapter:'llamacpp',exe:'llama-server',port:8082,repo:'PrismML-Eng/llama.cpp'}
};
const windows=process.platform==='win32';
const localhost=new Set(['127.0.0.1','localhost','[::1]','::1']);
const formatHost=host=>host==='::1'?'[::1]':host;
export const engineAddress=(definition,settings={})=>'http://'+formatHost(settings.host||'127.0.0.1')+':'+
  (settings.port||definition.port)+(definition.adapter==='llamacpp'?'/v1':'');
export function engineNetwork(input={}) {
  const host=input.host==='localhost'?'127.0.0.1':input.host==='[::1]'?'::1':input.host;
  if (!['127.0.0.1','::1'].includes(host)) throw localError('Выберите адрес loopback 127.0.0.1 или ::1.');
  if (!Number.isInteger(input.port)||input.port<1024||input.port>65535) throw localError('Порт должен быть от 1024 до 65535.');
  return {host,port:input.port};
}

export const profileFields={
  context:{label:'Контекст',flag:'--ctx-size',min:512,max:2097152},
  gpuLayers:{label:'Слои на GPU',flag:'--gpu-layers',aliases:['--n-gpu-layers'],min:0,max:999},
  cpuMoeLayers:{label:'Слои с экспертами на CPU',flag:'--n-cpu-moe',min:0,max:999},
  moeCache:{label:'Кэш экспертов на GPU, МиБ',flag:'--moe-cache-mib',min:0,max:65536},
  threads:{label:'Потоки CPU',flag:'--threads',min:1,max:512},
  batch:{label:'Batch size',flag:'--batch-size',min:1,max:131072},
  microBatch:{label:'Micro batch size',flag:'--ubatch-size',min:1,max:131072},
  parallel:{label:'Параллельные запросы',flag:'--parallel',min:1,max:32},
  flash:{label:'Flash Attention',flag:'--flash-attn',choices:['auto','on','off']},
  cacheK:{label:'KV-кэш K',flag:'--cache-type-k',choices:['f16','bf16','q8_0','q4_0','q4_1','q5_0','q5_1','iq4_nl']},
  cacheV:{label:'KV-кэш V',flag:'--cache-type-v',choices:['f16','bf16','q8_0','q4_0','q4_1','q5_0','q5_1','iq4_nl']},
  mtp:{label:'MTP / speculative decoding',flag:'--spec-type',choices:['draft-mtp','ngram-simple','ngram-cache']},
  draftMax:{label:'Макс. токенов для draft',flag:'--spec-draft-n-max',min:1,max:128},
  mmap:{label:'Отображение файла в память',flag:'--mmap',choices:['on','off']},
  mlock:{label:'Блокировка памяти',flag:'--mlock',choices:['on','off']},
  lazy:{label:'Чтение весов по требованию',flag:'--lazy-mode',choices:['auto','on','off']},
  fit:{label:'Подгонка параметров движком',flag:'--fit',choices:['on','off']},
  repack:{label:'Перепаковка весов',flag:'--repack',choices:['on','off']},
  promptCacheRam:{label:'Лимит кэша промптов, МиБ',flag:'--cache-ram',min:-1,max:1048576},
  checkpoints:{label:'Контрольные точки контекста',flag:'--ctx-checkpoints',min:0,max:1024},
  idle:{label:'Выгрузка при простое, с',flag:null,min:0,max:86400},
  extra:{label:'Развёрнутый журнал',flag:'--verbose',choices:['on','off']}
};

function parseHelp(help) {
  const lines=help.split(/\r?\n/u).filter(line=>/^\s*-[a-z-]/i.test(line));
  const flags=[...new Set(lines.flatMap(line=>line.split(/\s{2,}/u).find(piece=>piece.includes('--'))?.match(/--[a-z][\w-]*/g)||[]))];
  const choices={};
  for (const name of ['mtp','flash','cacheK','cacheV']) {
    const field=profileFields[name], match=lines.findIndex(line=>line.includes(field.flag));
    if(match<0)continue;
    const next=help.indexOf(lines[match]), section=help.slice(next).split(/\r?\n(?=\s*-[a-z-])/iu)[0];
    const values=field.choices.filter(value=>new RegExp('(?:^|[^\\w-])'+value+'(?:$|[^\\w-])','u').test(section));
    if(values.length)choices[name]=values;
  }
  return {flags,choices};
}

function executableName(key) { return localEngines[key].exe+(windows?'.exe':''); }
export async function detectEnginePaths({env=process.env,roots=[parse(homedir()).root]}={}) {
  const home=homedir(), data=env.LOCALAPPDATA, program=env.ProgramFiles;
  const known=windows?{
    ollama:[data&&join(data,'Programs','Ollama','ollama.exe'),program&&join(program,'Ollama','ollama.exe')],
    llama:[join('C:\\','AI','llama.cpp','llama-server.exe'),join('C:\\','llama.cpp','llama-server.exe'),
      program&&join(program,'llama.cpp','llama-server.exe')],
    prism:[join('C:\\','Ollama-cpp-PrismML','llama-server.exe'),join('C:\\','AI','PrismML','llama-server.exe')]
  }:{ollama:['/usr/local/bin/ollama','/usr/bin/ollama'],llama:['/usr/local/bin/llama-server','/usr/bin/llama-server'],
    prism:[join(home,'.local/share/prism-llama/llama-server')]};
  if (windows) {
    const portable=[...new Set(roots)].filter(root=>/^[a-z]:[\\/]$/iu.test(root));
    const bases=portable.flatMap(root=>[join(root,'AI','Tools'),join(root,'AI'),root]);
    if(data)bases.push(join(data,'Microsoft','WinGet','Packages'));
    for (const base of bases) {
      if(!await checkedPath(base,true).catch(()=>null))continue;
      const directories=(await readdir(base,{withFileTypes:true}).catch(()=>[])).
        filter(entry=>entry.isDirectory()&&/^(?:ggml\.llama\.cpp_|llama(?:[ ._-]|$)|(?:ollama-cpp-)?prism)/iu.test(entry.name)).
        sort((a,b)=>b.name.localeCompare(a.name,undefined,{numeric:true})).slice(0,32);
      for (const {name} of directories) {
        const key=/prism/iu.test(name)?'prism':'llama';
        known[key].push(join(base,name,'llama-server.exe'),join(base,name,'bin','llama-server.exe'));
      }
    }
  }
  const fromPath={ollama:[],llama:[],prism:[]};
  for (const raw of (env.PATH||env.Path||'').split(delimiter)) {
    const dir=raw.trim().replace(/^"(.*)"$/u,'$1');
    if(!isAbsolute(dir))continue;
    const key=/prism/iu.test(dir)?'prism':'llama';
    fromPath[key].push(join(dir,executableName(key)));
    fromPath.ollama.push(join(dir,executableName('ollama')));
  }
  const found={};
  for (const [key,paths] of Object.entries(known)) {
    for (const path of new Set([...fromPath[key],...paths.filter(Boolean)])) {
      const info=await validateEnginePath(key,path).catch(()=>null);
      if (info) {found[key]=info.path;break;}
    }
  }
  return found;
}

export async function windowsEngineListeners() {
  if(!windows)return [];
  const shell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const script=`
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $engines = @(Get-CimInstance Win32_Process -Filter "Name = 'llama-server.exe' OR Name = 'ollama.exe'")
    $rows = foreach ($engine in $engines) {
      if (!$engine.ExecutablePath) { continue }
      Get-NetTCPConnection -OwningProcess $engine.ProcessId -State Listen -ErrorAction SilentlyContinue |
        ForEach-Object { @{path=$engine.ExecutablePath;port=$_.LocalPort;host=$_.LocalAddress;pid=$engine.ProcessId} }
    }
    ConvertTo-Json -Compress -InputObject @($rows)`;
  const {stdout}=await command(shell,['-NoProfile','-NonInteractive','-Command',script],
    {timeout:5000,maxBuffer:65536,windowsHide:true,shell:false});
  return JSON.parse(stdout);
}

export async function validateEnginePath(key,raw) {
  if (!Object.hasOwn(localEngines,key)) throw localError('Неизвестный движок.');
  const info=await checkedPath(raw).catch(error=>{
    if(error.code==='ENOENT'||error.code==='ENOTDIR')throw localError('Исполняемый файл движка не найден.',404);
    throw error;
  });
  if (basename(info.path).toLowerCase()!==executableName(key)||info.links!==1) throw localError('Выберите исполняемый файл '+executableName(key)+'.');
  return info;
}

export async function probeEngine(key,raw) {
  const info=await validateEnginePath(key,raw);
  const run=async name=>{
    try {
      const {stdout,stderr}=await command(info.path,[name],{cwd:dirname(info.path),windowsHide:true,timeout:10000,maxBuffer:1024*1024,
        env:launchEnvironment(key),shell:false});
      return stdout+'\n'+stderr;
    } catch (error) {
      throw localError('Не удалось проверить файл движка ('+name+'). '+safeDiagnostic(error.stderr||error.code||error.message));
    }
  };
  const versionLines=(await run('--version')).split(/\r?\n/u);
  const marker=key==='ollama'?/(?:ollama |client )version\s+(?:is\s+)?v?\d/iu:/^version:\s*v?\d/iu;
  const versionLine=versionLines.find(line=>marker.test(line.trim()));
  if (!versionLine) throw localError('Файл не сообщил ожидаемую версию '+localEngines[key].name+'.');
  const buildLine=versionLines.find(line=>/^built with /iu.test(line.trim()));
  const version=[versionLine.trim(),buildLine?.trim()].filter(Boolean).join(' · ').slice(0,500);
  const capabilities=key==='ollama'?{flags:[],choices:{}}:parseHelp(await run('--help'));
  if(key!=='ollama'&&!['--model','--host','--port','--alias','--api-key'].every(flag=>capabilities.flags.includes(flag))) {
    throw localError('Сборка llama-server не сообщила обязательные параметры запуска.');
  }
  const hash=await sha256File(info.path);
  return {...info,hash,version,...capabilities};
}

export function launchEnvironment(key,extra={}) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!(/^(?:LLAMA_ARG_|OLLAMA_HOST$|OLLAMA_ORIGINS$|OLLAMA_DEBUG$|OLLAMA_KEEP_ALIVE$)/i.test(name))));
  return {...env,...(key==='ollama'?{OLLAMA_MODELS:ollamaModelsRoot()}:{}),...extra};
}

export function supportedProfile(engine) {
  return Object.fromEntries(Object.entries(profileFields).flatMap(([name,field])=>{
    const has=flag=>engine?.flags?.includes(flag);
    let supported=!field.flag||[field.flag,...(field.aliases||[])].some(has);
    let choices=field.choices;
    if (name==='mmap') {
      supported=has('--load-mode')||has('--mmap')||has('--no-mmap');
      choices=has('--load-mode')?field.choices:[...(has('--mmap')?['on']:[]),...(has('--no-mmap')?['off']:[])];
    } else if (name==='mlock') {
      supported=has('--load-mode')||has('--mlock');
      choices=has('--load-mode')?field.choices:has('--mlock')?['on']:[];
    } else if (name==='repack') {
      supported=has('--repack')||has('--no-repack');
      choices=[...(has('--repack')?['on']:[]),...(has('--no-repack')?['off']:[])];
    } else if (['flash','mtp','cacheK','cacheV'].includes(name)) {
      choices=engine?.choices?.[name]||[];
      if (!choices.length) supported=false;
    }
    return [[name,{label:field.label,supported,...(choices?{choices}:{min:field.min,max:field.max})}]];
  }));
}

export function cleanLaunchProfile(input,engine,meta) {
  if (!input||typeof input!=='object'||Array.isArray(input)) throw localError('Профиль должен быть объектом.');
  const fields=supportedProfile(engine), out={};
  for (const [name,value] of Object.entries(input)) {
    const field=Object.hasOwn(fields,name)?fields[name]:null;
    if (!field||!field.supported||
        (field.choices?!field.choices.includes(value):!Number.isInteger(value)||value<field.min||value>field.max)) {
      throw localError('Недоступное поле профиля или значение: '+name.slice(0,50));
    }
    if (name==='mtp'&&value==='draft-mtp'&&meta?.mtp!==true) throw localError('Модель не сообщает о встроенной поддержке MTP.');
    out[name]=value;
  }
  if(out.microBatch&&out.batch&&out.microBatch>out.batch) throw localError('Micro batch не может быть больше batch.');
  if(out.lazy==='on'&&out.mmap==='off')throw localError('Чтение весов по требованию требует mmap.');
  return out;
}

export function llamaProfileArguments(model,engine) {
  const config=model.profile||{}, has=flag=>engine.flags.includes(flag),args=[];
  const defaults={...(has('--ctx-size')?{context:4096}:{}),...(has('--parallel')?{parallel:1}:{})};
  const profile=cleanLaunchProfile({...defaults,...config},engine,model.meta);
  for (const [key,value] of Object.entries(profile)) {
    if (['idle','mmap','mlock'].includes(key)) continue;
    const field=profileFields[key], flag=[field.flag,...(field.aliases||[])].find(has);
    if (key==='extra') { if(value==='on') args.push(flag); }
    else if(key==='repack')args.push(value==='on'?'--repack':'--no-repack');
    else args.push(flag,String(value));
  }
  if (has('--load-mode')&&(profile.mmap||profile.mlock)) {
    const mmap=profile.mmap==='on',mlock=profile.mlock==='on';
    args.push('--load-mode',mmap&&mlock?'mmap+mlock':mmap?'mmap':mlock?'mlock':profile.mmap==='off'?'none':'auto');
  } else {
    if (profile.mmap) args.push(profile.mmap==='on'?'--mmap':'--no-mmap');
    if (profile.mlock==='on') args.push('--mlock');
  }
  return args;
}

export function llamaArguments(model,engine,settings,apiKey) {
  const has=flag=>engine.flags.includes(flag);
  const args=['--model',model.files[0],'--host',settings.host,'--port',String(settings.port)];
  if (!has('--alias')||!has('--api-key')) throw localError('В сборке должны поддерживаться --alias и --api-key.');
  args.push('--alias',model.id);
  if (apiKey) args.push('--api-key',apiKey);
  if (has('--jinja')) args.push('--jinja');
  if (model.projector) {
    if (!has('--mmproj')) throw localError('Выбранная сборка не поддерживает mmproj.');
    args.push('--mmproj',model.projector);
  } else if (has('--no-mmproj-auto')) args.push('--no-mmproj-auto');
  return [...args,...llamaProfileArguments(model,engine)];
}

export function llamaLaunchCommand(file,model,engine,settings,slotDirectory,apiKey) {
  const args=llamaArguments(model,engine,settings,apiKey);
  const slots=slotDirectory&&engine.flags.includes('--slot-save-path');
  // Prism's Windows argument validator can reject Unicode in an absolute path.
  const relativeSlots=slots&&windows&&/[^\x00-\x7f]/u.test(slotDirectory);
  if(slots)args.push('--slot-save-path',relativeSlots?basename(slotDirectory):slotDirectory);
  return {file,args,cwd:relativeSlots?dirname(slotDirectory):dirname(file)};
}

const slotFsReason=error=>({EACCES:'Отказано в доступе.',EPERM:'Отказано в доступе.',ENOSPC:'На диске нет свободного места.',
  ENOENT:'Родительская папка отсутствует.',EROFS:'Файловая система доступна только для чтения.'})[error.code]||error.message;

export async function canonicalSlotPath(path) {
  const parent=(await checkedPath(dirname(path),true)).path;
  const target=join(parent,basename(path));
  try {
    if((await lstat(target)).isFile())throw Error('По этому пути уже существует файл.');
    return (await checkedPath(target,true)).path;
  }
  catch(error){if(error.code==='ENOENT')return target;throw error;}
}

async function prepareSlotDirectory(path) {
  let directory;
  try {
    const target=await canonicalSlotPath(path);
    try {await mkdir(target,{mode:0o700});}
    catch(error) {
      if(error.code!=='EEXIST')throw error;
      if((await lstat(target)).isFile())throw Error('По этому пути уже существует файл.');
    }
    directory=(await checkedPath(target,true)).path;
  } catch(error) {
    throw localError('Не удалось подготовить папку KV-кэша «'+path+'». '+slotFsReason(error),409);
  }
  const probe=join(directory,'.write-test-'+randomBytes(12).toString('hex'));
  try {
    const handle=await open(probe,'wx',0o600);
    try {await handle.writeFile('1');}
    finally {try {await handle.close();} finally {await unlink(probe);}}
  } catch(error) {
    throw localError('Папка KV-кэша недоступна для записи «'+directory+'». '+slotFsReason(error),409);
  }
  return directory;
}

function engineFailure(entry,code,signal) {
  const lines=(entry.startupOutput+'\n'+entry.log).split(/\r?\n/u).map(line=>line.trim());
  const formatFailure=lines.find(line=>/unsupported tensor|unknown model architecture|unsupported GGUF|unsupported model architecture/iu.test(line));
  const cause=formatFailure||lines.find(line=>/^error while handling argument\b/iu.test(line))||lines.findLast(line=>
    /^(?:error|fatal)(?:\s*:|\b.*(?:failed|unable))|\s[EF]\s+\S+|\b(?:failed to (?:load|initialize|bind|allocate)|out of memory)\b/iu.test(line));
  const status='Процесс завершился ('+String(signal||code)+').';
  return cause?status+' '+safeDiagnostic(cause,[entry.apiKey]).slice(0,700):status+' Подробности доступны в журнале движка.';
}

export async function portAvailable(host,port) {
  const probe=net.createServer().unref();
  try { probe.listen({host,port,exclusive:true});await once(probe,'listening');return true; }
  catch (error) { if (['EADDRINUSE','EACCES'].includes(error.code)) return false; throw error; }
  finally { if(probe.listening) await new Promise(resolve=>probe.close(resolve)); }
}

function reservedPort(app,port) {
  if (port===app.port) return 'My AI Hub';
  for (const [name,raw] of [['Ollama',app.ollama],['веб-поиск',app.search]]) {
    if (!raw) continue;
    try {
      const target=new URL(raw), destination=Number(target.port||(target.protocol==='https:'?443:80));
      if (localhost.has(target.hostname)&&destination===port) return name;
    } catch {}
  }
  return null;
}

export async function ollamaApi(base,path,{body,signal=AbortSignal.timeout(6000),fetcher=fetch}={}) {
  const response=await fetcher(base.replace(/\/$/u,'')+path,{signal,redirect:'error',
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  if (!response.ok) {
    const message=await response.json().then(item=>item.error,()=>null);
    throw localError(typeof message==='string'?message.slice(0,500):'Ollama · HTTP '+response.status,502);
  }
  return response;
}

export function engineStartupLimits(bytes,storage) {
  const slow=storage==='hdd', rate=slow?65:storage==='ssd'?220:90;
  return {totalMs:Math.min(900000,Math.max(150000,90000+Math.ceil(bytes/(rate*1024**2))*1000)),
    stallMs:slow?110000:storage==='ssd'?70000:95000,storage};
}

const stopLabels={manual:'Остановлен вручную.',idle:'Выгружен после простоя.',
  resource_pressure:'Выгружен из-за дефицита памяти.',startup_pressure:'Загрузка остановлена защитой ресурсов.',
  startup_timeout:'Истекло время загрузки.',process_exit:'Процесс завершился неожиданно.',
  api_lost:'Управляемый API или модель перестали отвечать.',switch:'Остановлен для смены модели или профиля.',
  shutdown:'Остановлен при завершении DD.',admission:'Запуск отклонён до создания процесса.'};

export function createEngineRuntime({settings,app,launch=spawn,fetcher=fetch,prepareLaunch,onReady,
  onLog=()=>{},onFailure=()=>{},readListeners=async()=>[],slotDirectory,ollamaDirectory,
  startupSample,startupStorage=async()=> 'unknown',startupLimits=engineStartupLimits,idlePolicy=()=>({enabled:true,idle:0}),
  onChange=()=>{},recentResources=()=>null}) {
  const entries=new Map();
  const seenServers=new Map();
  const externalLeases=new Map();
  let queue=Promise.resolve(),shuttingDown=false;
  let listenerCache;
  const listeners=()=>{
    if(!listenerCache||Date.now()-listenerCache.at>2600) {
      listenerCache={at:Date.now(),value:readListeners().catch(()=>[])};
    }
    return listenerCache.value;
  };
  const serial=work=>{
    const result=queue.catch(()=>{}).then(work);
    queue=result;
    return result;
  };
  const profileNet=(key,model)=>{
    let external;
    if(key==='ollama') {
      try { const url=new URL(app().ollama);if(localhost.has(url.hostname)&&url.port)external=url; }catch{}
    }
    return engineNetwork({host:model?.network?.host||settings(key)?.host||
      (external?.hostname==='[::1]'?'::1':'127.0.0.1'),port:model?.network?.port||settings(key)?.port||
      Number(external?.port)||localEngines[key].port});
  };
  const active=key=>entries.get(key);
  const busy=key=>(active(key)?.leases||0)+(key==='ollama'?[...externalLeases.values()].reduce((a,b)=>a+b,0):0);
  const endpoint=(key,model)=>engineAddress(localEngines[key],profileNet(key,model));
  const readLog=entry=>entry?.log?.replaceAll(entry.apiKey||'\0','[скрыто]')||'';
  const publishLog=(key,entry)=>onLog(key,{log:readLog(entry),error:entry.error||null,updatedAt:Date.now(),
    operation:entry.operation?structuredClone(entry.operation):null});
  function phase(key,entry,state) {
    if(entry.state===state)return;
    entry.state=state;
    if(entry.operation)entry.operation.state=state;
    onChange();
  }
  function appendLog(key,entry,chunk) {
    entry.log=(entry.log+chunk).slice(-32000);
    if(entry.state==='loading'&&entry.startupOutput.length<12000)entry.startupOutput=(entry.startupOutput+chunk).slice(0,12000);
    if(!entry.logTimer)entry.logTimer=setTimeout(()=>{
      entry.logTimer=null;publishLog(key,entry);
    },750).unref();
  }
  async function apiState(key,base,apiKey,signal=AbortSignal.timeout(1500)) {
    try {
      if (key==='ollama') {
        const data=await (await ollamaApi(base,'/api/version',{signal,fetcher})).json();
        if(typeof data.version==='string'&&data.version.trim()) {
          const ps=await ollamaApi(base,'/api/ps',{signal,fetcher}).then(response=>response.json()).catch(()=>null);
          const models=Array.isArray(ps?.models)?ps.models.flatMap(item=>{
            const id=item?.name||item?.model;
            return typeof id==='string'?[{id,name:id,loaded:true,ready:true}]:[];
          }):null;
          return {ok:true,version:data.version,models};
        }
        return {ok:false};
      }
      const provider={adapter:'llamacpp',baseUrl:base,apiKey};
      const health=await fetcher(new URL(base.slice(0,-3)+'/health'),{headers:headersFor(provider),signal,redirect:'error'});
      const healthy=health.ok&&(await health.json().catch(()=>null))?.status==='ok';
      if (health.status===503) {
        const detail=await health.json().catch(()=>null);
        return {ok:false,loading:/loading model|model is loading/iu.test(detail?.error?.message||'')};
      }
      if (![404,405].includes(health.status)&&!healthy) return {ok:false};
      const [models,props]=await Promise.all([
        fetchCatalog(provider,{fetcher,signal}),
        fetcher(base.slice(0,-3)+'/props',{headers:headersFor(provider),signal,redirect:'error'}).
          then(response=>response.ok?response.json():null).catch(()=>null)
      ]);
      const version=typeof props?.build_info==='string'?props.build_info.slice(0,160):null;
      const identified=!!version||typeof props?.model_alias==='string'&&!!props?.default_generation_settings||
        models.some(model=>model.developer==='llamacpp');
      return {ok:true,identified,version,models:models.map(model=>{
        const router=props?.role==='router'||model.loaded!==undefined;
        const loaded=model.loaded??(router?false:healthy?true:null);
        const ready=loaded===true&&model.capabilities?.text!==false&&
          (!router||props?.models_autoload===false);
        return {...model,loaded,ready};
      })};
    } catch { return {ok:false}; }
  }
  const llamaBoundary=baseUrl=>providerBoundary({baseUrl,adapter:'llamacpp'});
  const externalKey=(base,providers)=>{
    const boundary=llamaBoundary(base);
    return providers?.findLast(provider=>provider.adapter==='llamacpp'&&providerBoundary(provider)===boundary)?.apiKey||'';
  };
  const currentExternal=(key,server)=>!server||key==='ollama'||(server.apiKey||'')===externalKey(server.base,app().providers);
  async function external(key,preferred=endpoint(key)) {
    const config=app();
    const candidates=[{base:preferred}];
    if(key==='llama'&&Number(new URL(preferred).port)===localEngines.llama.port) {
      candidates.push({base:engineAddress(localEngines.llama,{host:profileNet(key).host,port:8080})});
    }
    if(key!=='ollama')for(const provider of config.providers||[]) {
      if(provider.adapter!=='llamacpp')continue;
      try {
        const url=new URL(provider.baseUrl);
        if(url.protocol!=='http:'||!localhost.has(url.hostname)||url.username||url.password||url.search||url.hash||
            !/^\/v1\/?$/u.test(url.pathname))continue;
        if(!candidates.some(item=>new URL(item.base).port===url.port))continue;
        if(!candidates.some(item=>llamaBoundary(item.base)===llamaBoundary(url.href)))
          candidates.push({base:url.href.replace(/\/$/u,'')});
      } catch {}
    }
    async function check(candidate) {
      const target=new URL(candidate.base), conflict=reservedPort(config,Number(target.port));
      if(conflict&&!(key==='ollama'&&conflict==='Ollama'))return null;
      if([...entries.values()].some(entry=>entry.child&&new URL(entry.base).port===target.port))return null;
      const apiKey=key==='ollama'?undefined:externalKey(candidate.base,config.providers);
      const api=await apiState(key,candidate.base,apiKey);
      if(key!=='ollama'&&api.ok&&!api.identified)return null;
      return api.ok||api.loading?{...candidate,apiKey,...api}:null;
    }
    const checked=await Promise.all(candidates.map(check));
    const connected=checked.find(item=>item?.ok)||checked.find(Boolean);
    if(connected)return connected;
    const engine=settings(key);
    if(!engine?.path||!engine.hash||engine.pending||profileNet(key).port!==localEngines[key].port)return null;
    const matches=new Map();
    for (const row of await listeners()) {
      if(typeof row.path!=='string'||!samePath(engine.path,row.path))continue;
      const host={'0.0.0.0':'127.0.0.1','::':'::1'}[row.host]||row.host;
      if(!['127.0.0.1','::1'].includes(host)||!Number.isInteger(row.port)||row.port<1024||row.port>65535)continue;
      const base=engineAddress(localEngines[key],{host,port:row.port});
      if(!candidates.some(item=>item.base===base))matches.set(base,{base,pid:row.pid});
    }
    const discovered=await Promise.all([...matches.values()].slice(0,8).map(check));
    return discovered.find(item=>item?.ok)||discovered.find(Boolean)||null;
  }
  const supportsModel=(key,entry,api)=>api.ok&&(key==='ollama'||api.models?.some(item=>item.id===entry.modelId&&item.ready));
  async function inspectManaged(key,entry) {
    if(entry.probing)return entry.probing;
    const probe=apiState(key,entry.base,entry.apiKey);
    entry.probing=probe;
    const api=await probe.finally(()=>{entry.probing=null;});
    if(active(key)===entry&&entry.child&&['ready','checking'].includes(entry.state)) {
      entry.api=api;
      if(supportsModel(key,entry,api)){
        entry.apiLostAt=null;
        if(entry.state==='checking'){phase(key,entry,'ready');schedule(key,entry,false);}
      } else {
        entry.apiLostAt??=Date.now();
        phase(key,entry,'checking');
        if(Date.now()-entry.apiLostAt>=15000&&!busy(key))void stopIfIdle(key,entry,{
          reason:'api_lost',initiator:'health_check',when:()=>Date.now()-entry.apiLostAt>=15000&&!!entry.apiLostAt&&
            entry.state==='checking',error:stopLabels.api_lost
        }).catch(()=>{});
      }
    }
    return api;
  }
  async function status(key,probe=true,{refresh=false}={}) {
    if(refresh)listenerCache=null;
    const engine=settings(key), entry=active(key), configuredBase=endpoint(key);
    const file=engine?.path?await validateEnginePath(key,engine.path).catch(()=>null):null;
    const verified=!!(file&&engine.hash&&!engine.pending&&file.mtime===engine.mtime&&file.size===engine.size);
    const base=entry?.child?entry.base:configuredBase;
    const cached=seenServers.get(key);
    const candidate=entry?.child?null:probe?await external(key,configuredBase):
      cached?.ok&&cached.configuredBase===configuredBase?cached:null;
    const connected=currentExternal(key,candidate)?candidate:null;
    if(active(key)!==entry||endpoint(key)!==configuredBase)return status(key,false);
    const previous=seenServers.get(key);
    if(probe&&!entry?.child) {
      if(connected)seenServers.set(key,{...connected,configuredBase});
      else if(previous?.ok)seenServers.set(key,{...previous,ok:false,loading:false,models:null});
    }
    let api=entry?.child?(probe&&['ready','checking'].includes(entry.state)&&entry.readyAt?await inspectManaged(key,entry):entry.api):connected;
    if(active(key)!==entry)return status(key,false);
    if(!entry?.child&&!connected)api=null;
    const running=!!entry?.child;
    const lost=!running&&!connected&&!!previous&&previous.configuredBase===configuredBase;
    const installation=verified?'configured':file?'detected':'not_found';
    const process=running?entry.state==='unloading'?'stopping':entry.readyAt?'running':'starting':
      connected?.loading?'starting':connected?.ok?'running':lost?'unknown':'stopped';
    const modelReady=running&&key!=='ollama'?!!(api&&supportsModel(key,entry,api)):
      api?.models===null?null:!!api?.models?.some(item=>item.ready);
    const state=running&&entry.state==='unloading'?'unloading':process==='starting'?'starting':
      running?(api?.ok&&(key==='ollama'||modelReady)?'ready':'degraded'):
      connected?.ok?'ready':entry?.state==='error'?'error':lost?'degraded':
      entry?.state==='stopped'&&verified?'stopped':installation;
    const actualBase=connected?.base||(lost?previous.base:base), address=new URL(actualBase), configured=new URL(configuredBase);
    const available=!!api?.ok;
    const connectionError=lost?'Связь с внешним сервером потеряна. Повторите проверку.':
      running&&process==='running'&&!available?'Управляемый процесс работает, но API не отвечает.':
      running&&key!=='ollama'&&available&&!modelReady?'API отвечает, но выбранная модель ещё не готова.':null;
    return {id:key,...localEngines[key],path:engine?.path||null,installed:!!file,installation,verified,version:engine?.version||api?.version||null,
      apiVersion:api?.version||null,baseUrl:actualBase,port:Number(address.port),host:address.hostname,
      configuredPort:Number(configured.port),configuredHost:configured.hostname,state,process,activity:busy(key)?'generating':null,
      owner:running?'app':connected?'external':null,api:available,models:available?api.models??null:null,modelReady,
      pid:entry?.child?.pid||connected?.pid||null,error:entry?.error||connectionError||
        (engine?.path&&!file?'Исполняемый файл недоступен.':engine?.error||null),
      modelId:running?entry.modelId:null,profiles:supportedProfile(engine),canClearCache:!!entry?.slotActions,
      progress:running&&!entry.readyAt?entry.progress:null,operation:entry?.operation||null,
      startup:running&&!entry.readyAt?entry.operation?.startup:null,termination:entry?.operation?.termination||null,
      ...(engine?.pending?{pending:true}:{})};
  }
  function schedule(key,entry,touch=true) {
    clearTimeout(entry.timer);
    if(touch)entry.lastUsed=Date.now();
    const due=()=>{
      const policy=idlePolicy(), seconds=entry.idle??policy.idle;
      return policy.enabled&&seconds>0&&entry.state==='ready'?entry.lastUsed+seconds*1000:null;
    };
    const deadline=due();
    if(!deadline||busy(key)||!entry.child)return;
    entry.timer=setTimeout(()=>void stopIfIdle(key,entry,{reason:'idle',initiator:'idle_timer',
      when:()=>{const current=due();return current!==null&&current<=Date.now();}}).catch(error=>{entry.error=error.message;}),
    Math.max(0,deadline-Date.now())).unref();
  }
  function stopIfIdle(key,entry,{when=()=>true,...options}={}) {
    return serial(async()=>{
      if(active(key)!==entry||!entry.child||busy(key)||!when())return false;
      await stop(key,options);
      return true;
    });
  }
  async function stop(key,{reason='manual',initiator='user',resources,threshold,error}={}) {
    const entry=active(key);
    if (!entry?.child) throw localError('My AI Hub не управляет этим процессом.',409);
    if (busy(key)) throw localError('Дождитесь завершения ответа или остановите его в чате.',409);
    clearTimeout(entry.timer);
    const previous=entry.state;
    entry.operation.termination={id:randomUUID(),reason,initiator,resources:resources||recentResources()||entry.operation.resources||null,
      threshold:threshold||null,at:Date.now(),lastState:entry.operation.state};
    entry.error=error||null;
    phase(key,entry,'unloading');
    publishLog(key,entry);
    const child=entry.child;
    try {
      child.kill();
      await Promise.race([entry.closed,delay(12000,null,{ref:false}).then(()=>{throw Error('Процесс ещё не завершён.');})]);
    } catch {
      if(entry.child){
        entry.operation.termination.failed=true;
        phase(key,entry,previous);publishLog(key,entry);
      }
      throw localError('Не удалось подтвердить остановку процесса.',409);
    }
  }
  async function start(key,model,explicit=false,restart=false,retain=false) {
    if(shuttingDown)throw localError('DD завершает работу.',409);
    const engine=settings(key), current=active(key), network=profileNet(key,model);
    const base=engineAddress(localEngines[key],network);
    const revision=JSON.stringify([engine?.hash,network,model?.files,model?.projector,model?.profile,model?.profileMode]);
    if (!restart&&current?.child&&current.modelId===(model?.id||null)&&(retain||current.revision===revision)) {
      if(current.readyAt&&['ready','checking'].includes(current.state)) {
        if(supportsModel(key,current,await inspectManaged(key,current))&&current.child)return current;
        throw localError('Процесс работает, но API или модель пока недоступны. Проверьте состояние или перезапустите движок.',409);
      }
      throw localError('Дождитесь запуска движка.',409);
    }
    if (!explicit&&current?.state==='error'&&current.revision===revision) {
      throw localError('Предыдущий запуск завершился ошибкой. '+current.error,409);
    }
    if(retain&&model?.auto===false) {
      const last=current?.modelId===model.id&&current.operation?.termination;
      throw localError((last?stopLabels[last.reason]+' ':'')+'Запустите модель вручную в менеджере локальных моделей.',409);
    }
    if (!engine?.hash||engine.pending) throw localError('Сначала проверьте исполняемый файл движка в настройках.');
    const exe=await validateEnginePath(key,engine.path);
    if (await sha256File(exe.path)!==engine.hash) throw localError('Файл движка изменился. Подтвердите его заново.');
    if (key!=='ollama'&&!model?.files?.length) throw localError('Сначала выберите модель GGUF.');
    let bytes=0;
    for (const file of [...(model?.files||[]),...(model?.projector?[model.projector]:[])]) {
      const info=await checkedPath(file).catch(()=>null);
      if (!info) throw localError('Файл модели отсутствует или был перемещён.',404);
      bytes+=info.size;
    }
    const conflict=reservedPort(app(),network.port);
    if (conflict && !(key==='ollama'&&conflict==='Ollama')) throw localError('Порт уже назначен сервису «'+conflict+'».',409);
    if ((!current?.child||current.base!==base)&&!await portAvailable(network.host,network.port))
      throw localError('Порт занят другим процессом. Остановите его или измените порт.',409);
    seenServers.delete(key);
    const prepared=prepareLaunch&&await prepareLaunch(key,model?{...model,bytes}:null,current?.child?current:null);
    if (prepared?.model)model=prepared.model;
    try {
      const slots=key!=='ollama'&&slotDirectory&&engine.flags.includes('--slot-save-path')?await prepareSlotDirectory(slotDirectory):null;
      const replacing=!!current?.child;
      if(replacing)await stop(key,{reason:'switch',initiator:explicit?'user':'chat'});
      if(replacing||prepared?.monitor)await prepared?.verify?.();
      if (!await portAvailable(network.host,network.port)) throw localError('Порт занят внешним процессом. Выберите другой порт.',409);
      return await spawnEngine(key,model,engine,exe,network,base,revision,prepared,slots,bytes,explicit?'user':'chat');
    } finally {prepared?.release?.();}
  }
  async function spawnEngine(key,model,engine,exe,network,base,revision,prepared,slots,bytes,initiator) {
    const apiKey=key==='ollama'?null:randomBytes(32).toString('hex');
    const {args,cwd}=key==='ollama'?{args:['serve'],cwd:dirname(exe.path)}:llamaLaunchCommand(exe.path,model,engine,network,slots,apiKey);
    const env=key==='ollama'?{OLLAMA_HOST:formatHost(network.host)+':'+network.port,
      ...(ollamaDirectory?{OLLAMA_MODELS:await ollamaDirectory()}: {})}:undefined;
    const limits=startupLimits(bytes,await startupStorage(model?.files?.[0]));
    if(shuttingDown)throw localError('DD завершает работу.',409);
    const entry={state:'starting',base,apiKey,idle:model?.profile?.idle,leases:0,log:'',startupOutput:'',revision,
      startedAt:Date.now(),lastUsed:Date.now(),profile:model?.profile||{},forecast:prepared?.forecast,slotActions:!!slots,
      modelId:model?.id||null,error:null,paths:[...(model?.files||[]),...(model?.projector?[model.projector]:[])]};
    entry.operation={id:randomUUID(),engine:key,modelId:entry.modelId,model:model?.name||null,initiator,
      profile:entry.profile,network,startedAt:entry.startedAt,state:entry.state,pid:null,resources:prepared?.resources||null,
      budget:prepared?.forecast||null,timeout:limits,termination:null};
    entries.set(key,entry);
    seenServers.delete(key);
    onChange();
    let child;
    try {
      child=launch(exe.path,args,{cwd,env:launchEnvironment(key,env),windowsHide:true,shell:false,
        stdio:['ignore','pipe','pipe']});
    } catch(error) {
      phase(key,entry,'error');entry.error=safeDiagnostic(error.message,[apiKey]);
      entry.operation.termination={reason:'process_exit',initiator:'process',lastState:'starting',at:Date.now(),exitCode:null,signal:null};
      publishLog(key,entry);
      throw Object.assign(localError(entry.error,502),{runtimeLogged:true});
    }
    entry.child=child;
    entry.operation.pid=child.pid||null;
    phase(key,entry,'loading');
    entry.progress={stage:'initializing',elapsedMs:0,storage:limits.storage,totalMs:limits.totalMs,stallMs:limits.stallMs};
    publishLog(key,entry);
    for (const stream of [child.stdout,child.stderr]) {
      stream?.setEncoding('utf8');stream?.on('data',chunk=>appendLog(key,entry,chunk));
    }
    child.once('error',error=>{entry.error=safeDiagnostic(error.message,[apiKey]);});
    entry.closed=new Promise(resolve=>child.once('close',(code,signal)=>{
      clearTimeout(entry.timer);
      clearTimeout(entry.logTimer);entry.logTimer=null;
      const intentional=entry.state==='unloading';
      if(!intentional)entry.operation.termination={id:randomUUID(),reason:'process_exit',initiator:'process',lastState:entry.operation.state,
        at:Date.now(),threshold:null,resources:recentResources()||entry.operation.resources||null};
      Object.assign(entry.operation.termination,{exitCode:code,signal});
      if (!intentional) entry.error||=engineFailure(entry,code,signal);
      phase(key,entry,intentional&&!entry.error?'stopped':'error');
      entry.child=null;entry.api=null;
      publishLog(key,entry);
      if(!intentional)onFailure(key,entry.error);
      resolve();
    }));
    async function protectStartup(check) {
      try {return await check();}
      catch(error) {
        if(entry.child)await stop(key,{reason:'startup_pressure',initiator:'resource_guard',
          threshold:error.resources||null,error:error.message});
        error.runtimeLogged=true;
        throw error;
      }
    }
    if(prepared?.limitWorkingSet)await protectStartup(()=>prepared.limitWorkingSet(child.pid));
    const started=performance.now();
    let lastProgress=started,nextSample=started,previousIo,previousStage,lastLogProgress,resourceReady=true;
    let lastIoAt=started,unattributedRead=0;
    while (entry.child&&performance.now()-started<limits.totalMs) {
      const state=await apiState(key,base,apiKey);
      if(entry.child)entry.api=state;
      const ready=supportsModel(key,entry,state), now=performance.now();
      const milestone=entry.log.split(/\r?\n/u).findLast(line=>
        /load_model|load_tensors|loading tensors|offload|repack|warm.?up|model buffer|initializ|listening/iu.test(line));
      const stage=state.ok?'checking_model':state.loading?'runtime_loading':
        /warm.?up|initializing.*slots/iu.test(milestone||'')?'warming':
        milestone&&!/initializing \.\.\./iu.test(milestone)?'reading_weights':'initializing';
      if(stage!==previousStage||milestone!==lastLogProgress){lastProgress=now;previousStage=stage;lastLogProgress=milestone;}
      if(entry.child&&(now>=nextSample||ready)) {
        const io=await startupSample?.(entry);
        if(io?.resources)entry.operation.resources=io.resources;
        const diskActive=Number(io?.readRate)>1024**2;
        const processProgress=io&&previousIo&&(io.readBytes>previousIo.readBytes||
          diskActive&&(io.cpuMs-previousIo.cpuMs>=100||io.pageFaults>previousIo.pageFaults)||
          io.cpuMs-previousIo.cpuMs>=500&&Math.abs(io.ram-previousIo.ram)>=8*1024**2);
        if(processProgress)lastProgress=now;
        // Windows prefetch can read mapped weights before process counters move. Allow one
        // file-size budget for this weaker signal, then require process, log or API progress.
        if(!processProgress&&diskActive&&stage==='reading_weights'){
          unattributedRead+=io.readRate*Math.min(6000,now-lastIoAt)/1000;
          if(unattributedRead<=bytes)lastProgress=now;
        }
        lastIoAt=now;
        previousIo=io;
        entry.progress={stage,elapsedMs:Math.round(now-started),storage:limits.storage,totalMs:limits.totalMs,stallMs:limits.stallMs,
          lastProgressMs:Math.round(now-lastProgress),readRate:io?.readRate??null};
        if(entry.child&&prepared?.monitor)resourceReady=await protectStartup(()=>prepared.monitor(io?.sample))!==false;
        if(entry.child)phase(key,entry,state.ok?'checking':'loading');
        nextSample=performance.now()+4000;
      }
      if (entry.child&&ready&&resourceReady) {
        entry.readyAt=Date.now();entry.operation.readyAt=entry.readyAt;
        entry.api=state;
        phase(key,entry,'ready');
        entry.startupOutput='';
        schedule(key,entry);
        publishLog(key,entry);
        onReady?.(key,model,entry,prepared);
        return entry;
      }
      if(performance.now()-lastProgress>=limits.stallMs)break;
      await Promise.race([delay(600),entry.closed]);
    }
    if(entry.child){
      const stalled=performance.now()-started<limits.totalMs;
      const seconds=(stalled?limits.stallMs:limits.totalMs)/1000;
      const error=stalled?'Загрузка остановлена. Движок не показал прогресса за '+seconds+' с.':
        'Модель не подтвердила готовность за '+seconds+' с.';
      await stop(key,{reason:'startup_timeout',initiator:'startup_watchdog',threshold:stalled?'stall':'total',error});
    }
    throw Object.assign(localError(entry.error||stopLabels[entry.operation.termination?.reason]||
      'Не удалось запустить модель. Подробности доступны в журнале.',502),{runtimeLogged:true});
  }
  function retainOllama(base,model) {
    const name=base+'\n'+model;
    externalLeases.set(name,(externalLeases.get(name)||0)+1);
    return ()=>{
      const count=externalLeases.get(name);
      if(count>1)externalLeases.set(name,count-1);else externalLeases.delete(name);
      const entry=active('ollama');
      if(entry?.child&&entry.base===base)schedule('ollama',entry);
    };
  }
  return {status,active,busy,endpoint,network:profileNet,
    configure:(key,work)=>serial(async()=>{
      if(active(key)?.child)throw localError('Остановите управляемый движок перед изменением его настроек.',409);
      return work();
    }),
    log:key=>readLog(active(key)),
    logsError(key,error,model,initiator='user'){
      if(error.runtimeLogged||shuttingDown)return;
      const entry=active(key);
      if(entry?.operation?.modelId===(model?.id||null)&&entry?.error===error.message)return;
      const failed={state:'error',error:safeDiagnostic(error.message,[entry?.apiKey]),modelId:model?.id||null};
      failed.operation={id:randomUUID(),engine:key,modelId:failed.modelId,model:model?.name||null,initiator,
        profile:model?.profile||{},startedAt:Date.now(),state:'error',pid:null,resources:error.resourceSnapshot||null,timeout:null,
        termination:{reason:'admission',initiator:error.code==='RESOURCE_GUARD'?'resource_guard':initiator,
          threshold:error.resources||null,lastState:'starting',at:Date.now(),exitCode:null,signal:null}};
      if(!entry?.child&&!entry?.error)entries.set(key,failed);
      publishLog(key,failed);
    },
    start:(key,model)=>serial(()=>start(key,model,true)),
    stop:(key,options)=>serial(()=>stop(key,options)),
    stopIfIdle,
    rescheduleIdle:()=>{for(const [key,entry] of entries)schedule(key,entry,false);},
    checkOwned:()=>Promise.all([...entries].filter(([,entry])=>entry.child&&entry.readyAt&&
      ['ready','checking'].includes(entry.state)).map(([key,entry])=>inspectManaged(key,entry))),
    stopModel:(key,id)=>serial(async()=>{
      if(active(key)?.modelId===id&&active(key)?.child)await stop(key);
    }),
    restart:(key,model)=>serial(()=>start(key,model,true,true)),
    async eraseSlots(key,{expected,when=()=>true}={}) {
      return serial(async()=>{
        const entry=active(key);
        if(expected&&(entry!==expected||!when()))return null;
        if(key==='ollama'||!entry?.child||entry.state!=='ready'||busy(key))throw localError('Очистка доступна для простаивающего управляемого llama-server.',409);
        if(!entry.slotActions)throw localError('Сборка не разрешает очистку слотов через API.',409);
        const base=entry.base.slice(0,-3), headers=headersFor({adapter:'llamacpp',apiKey:entry.apiKey});
        const options={headers,signal:AbortSignal.timeout(5000),redirect:'error'};
        const response=await fetcher(new URL(base+'/slots'),options);
        if(!response.ok)throw localError('Сборка не разрешает очистку слотов через API.',409);
        const slots=await response.json();
        if(!Array.isArray(slots)||slots.some(slot=>!Number.isInteger(slot.id)||slot.is_processing))throw localError('Слоты сервера используются или недоступны.',409);
        const cleared=[];
        for(const {id} of slots.slice(0,32)){
          const erased=await fetcher(new URL(base+'/slots/'+id+'?action=erase'),{...options,method:'POST',body:'{}'});
          if(!erased.ok)throw localError('Сервер отклонил очистку слота · HTTP '+erased.status+'.',409);
          const result=await erased.json();
          cleared.push(Number(result.n_erased)||0);
        }
        return {slots:cleared.length,tokens:cleared.reduce((total,count)=>total+count,0)};
      });
    },
    retain:(key,model)=>serial(async()=>{
      const entry=await start(key,model,false,false,true);
      clearTimeout(entry.timer);entry.leases++;
      entry.operation.state='generating';publishLog(key,entry);
      return {base:entry.base,apiKey:entry.apiKey,release:()=>{
        entry.leases--;
        if(!entry.leases&&entry.child&&entry.state==='ready'){entry.operation.state='ready';publishLog(key,entry);}
        schedule(key,entry);
      }};
    }),
    retainOllama,
    ollamaBusy:(base,model)=>externalLeases.has(base+'\n'+model),
    probe:apiState,
    connected(key){
      const server=seenServers.get(key);
      return server?.configuredBase===endpoint(key)&&currentExternal(key,server)?server:null;
    },
    async shutdown(){
      shuttingDown=true;
      const closing=[];
      for(const [key,entry] of entries) {
        clearTimeout(entry.timer);
        clearTimeout(entry.logTimer);entry.logTimer=null;
        if(!entry.child)continue;
        entry.operation.termination={id:randomUUID(),reason:'shutdown',initiator:'dd',at:Date.now(),
          lastState:entry.operation.state,resources:recentResources()||entry.operation.resources||null,threshold:null};
        phase(key,entry,'unloading');
        entry.child.kill();
        closing.push(entry.closed);
      }
      if(closing.length)await Promise.race([Promise.all(closing),delay(3000,null,{ref:false})]);
    }
  };
}
