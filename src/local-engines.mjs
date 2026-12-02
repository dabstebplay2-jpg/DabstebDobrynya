import {execFile,spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {lstat,mkdir,open,unlink} from 'node:fs/promises';
import net from 'node:net';
import {homedir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {checkedPath,localError,ollamaModelsRoot,sha256File} from './local-weights.mjs';
import {fetchCatalog,headersFor} from './providers.mjs';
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
export async function detectEnginePaths() {
  const home=homedir(), data=process.env.LOCALAPPDATA;
  const program=process.env.ProgramFiles;
  const known=windows?{
    ollama:[data&&join(data,'Programs','Ollama','ollama.exe'),program&&join(program,'Ollama','ollama.exe')],
    llama:[join('C:\\','AI','llama.cpp','llama-server.exe'),join('C:\\','llama.cpp','llama-server.exe'),
      program&&join(program,'llama.cpp','llama-server.exe')],
    prism:[join('C:\\','Ollama-cpp-PrismML','llama-server.exe'),join('C:\\','AI','PrismML','llama-server.exe')]
  }:{ollama:['/usr/local/bin/ollama','/usr/bin/ollama'],llama:['/usr/local/bin/llama-server','/usr/bin/llama-server'],
    prism:[join(home,'.local/share/prism-llama/llama-server')]};
  if (windows&&data) {
    const winGet=join(data,'Microsoft','WinGet','Packages');
    const {readdir}=await import('node:fs/promises');
    for (const entry of await readdir(winGet).catch(()=>[])) {
      if (/^ggml\.llama\.cpp_/i.test(entry)) known.llama.push(join(winGet,entry,'llama-server.exe'));
    }
  }
  const found={};
  for (const [key,paths] of Object.entries(known)) {
    for (const path of paths.filter(Boolean)) {
      const info=await checkedPath(path).catch(()=>null);
      if (info) {found[key]=info.path;break;}
    }
  }
  return found;
}

export async function validateEnginePath(key,raw) {
  if (!Object.hasOwn(localEngines,key)) throw localError('Неизвестный движок.');
  const info=await checkedPath(raw);
  if (basename(info.path).toLowerCase()!==executableName(key)||info.links!==1) throw localError('Выберите исполняемый файл '+executableName(key)+'.');
  return info;
}

export async function probeEngine(key,raw) {
  const info=await validateEnginePath(key,raw);
  const run=async name=>{
    const result=await command(info.path,[name],{cwd:dirname(info.path),windowsHide:true,timeout:10000,maxBuffer:1024*1024,
      env:launchEnvironment(key),shell:false});
    return result.stdout+'\n'+result.stderr;
  };
  const version=(await run('--version')).split(/\r?\n/u).filter(Boolean).slice(0,2).join(' · ').slice(0,500);
  const capabilities=key==='ollama'?{flags:[],choices:{}}:parseHelp(await run('--help'));
  if (!version) throw localError('Движок не сообщил версию.');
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
  return out;
}

export function llamaArguments(model,engine,settings,apiKey) {
  const config=model.profile||{}, has=flag=>engine.flags.includes(flag);
  const args=['--model',model.files[0],'--host',settings.host,'--port',String(settings.port)];
  if (!has('--alias')||!has('--api-key')) throw localError('В сборке должны поддерживаться --alias и --api-key.');
  args.push('--alias',model.id);
  if (apiKey) args.push('--api-key',apiKey);
  if (has('--jinja')) args.push('--jinja');
  if (model.projector) {
    if (!has('--mmproj')) throw localError('Выбранная сборка не поддерживает mmproj.');
    args.push('--mmproj',model.projector);
  } else if (has('--no-mmproj-auto')) args.push('--no-mmproj-auto');
  const defaults={...(has('--ctx-size')?{context:4096}:{}),...(has('--parallel')?{parallel:1}:{})};
  const profile=cleanLaunchProfile({...defaults,...config},engine,model.meta);
  for (const [key,value] of Object.entries(profile)) {
    if (['idle','mmap','mlock'].includes(key)) continue;
    const field=profileFields[key], flag=[field.flag,...(field.aliases||[])].find(has);
    if (key==='extra') { if(value==='on') args.push(flag); }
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

async function prepareSlotDirectory(path) {
  let directory;
  try {
    const parent=(await checkedPath(dirname(path),true)).path;
    const target=join(parent,basename(path));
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

export function createEngineRuntime({settings,app,launch=spawn,fetcher=fetch,prepareLaunch,onReady,slotDirectory,ollamaDirectory}) {
  const entries=new Map();
  const externalLeases=new Map();
  let queue=Promise.resolve();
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
  function appendLog(entry,chunk) {
    let text=String(chunk);
    if(entry.apiKey)text=text.replaceAll(entry.apiKey,'[скрыто]');
    entry.log=(entry.log+text).slice(-32000);
    if(entry.state==='loading'&&entry.startupOutput.length<12000)entry.startupOutput=(entry.startupOutput+text).slice(0,12000);
  }
  async function apiState(key,base,apiKey,signal=AbortSignal.timeout(1500)) {
    try {
      if (key==='ollama') {
        const data=await (await ollamaApi(base,'/api/version',{signal,fetcher})).json();
        if(typeof data.version==='string') return {ok:true,version:data.version};
        return {ok:false};
      }
      const provider={adapter:'llamacpp',baseUrl:base,apiKey};
      const health=await fetcher(new URL(base.slice(0,-3)+'/health'),{headers:headersFor(provider),signal,redirect:'error'});
      if (health.status===503) return {ok:false,loading:true};
      if (![404,405].includes(health.status)&&(!health.ok||(await health.json())?.status!=='ok')) return {ok:false};
      const models=await fetchCatalog(provider,{fetcher,signal});
      return {ok:true,models};
    } catch { return {ok:false}; }
  }
  async function status(key,probe=true) {
    const engine=settings(key), entry=active(key), base=entry?.child?entry.base:endpoint(key);
    const api=probe&&entry?.state!=='loading' ? await apiState(key,base,entry?.apiKey) : null;
    const state=entry?.child?(busy(key)?'generating':entry.state):api?.ok?'external':api?.loading?'loading':entry?.state||'stopped';
    return {id:key,...localEngines[key],path:engine?.path||null,verified:!!engine?.hash,version:engine?.version||api?.version||null,
      baseUrl:base,port:Number(new URL(base).port),host:new URL(base).hostname,
      state,owner:entry?.child?'app':api?.ok||api?.loading?'external':null,api:api?.ok??(entry?.state==='ready'),
      pid:entry?.child?.pid||null,error:entry?.error||null,modelId:entry?.child?entry.modelId:null,
      profiles:supportedProfile(engine),canClearCache:!!entry?.slotActions,...(engine?.pending?{pending:true}:{})};
  }
  function schedule(key,entry) {
    clearTimeout(entry.timer);
    entry.lastUsed=Date.now();
    if (!entry.idle||busy(key)||!entry.child) return;
    entry.timer=setTimeout(()=>void serial(async()=>{
      if (active(key)===entry&&!busy(key)&&entry.child) await stop(key);
    }).catch(error=>{entry.error=error.message;}),entry.idle*1000).unref();
  }
  async function stop(key) {
    const entry=active(key);
    if (!entry?.child) throw localError('My AI Hub не управляет этим процессом.',409);
    if (busy(key)) throw localError('Дождитесь завершения ответа или остановите его в чате.',409);
    clearTimeout(entry.timer);
    entry.state='unloading';
    const child=entry.child;
    child.kill();
    try { await Promise.race([entry.closed,delay(12000,null,{ref:false}).then(()=>{throw Error('Процесс ещё не завершён.');})]); }
    catch { throw localError('Не удалось подтвердить остановку процесса.',409); }
  }
  async function start(key,model,explicit=false,restart=false) {
    const engine=settings(key), current=active(key), network=profileNet(key,model);
    const base=engineAddress(localEngines[key],network);
    const revision=JSON.stringify([engine?.hash,network,model?.files,model?.projector,model?.profile,model?.profileMode]);
    if (!restart&&current?.child&&current.modelId===(model?.id||null)&&current.revision===revision) {
      if(current.state==='ready') return current;
      throw localError('Дождитесь запуска движка.',409);
    }
    if (!explicit&&current?.state==='error'&&current.revision===revision) {
      throw localError('Предыдущий запуск завершился ошибкой. '+current.error,409);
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
    const prepared=prepareLaunch&&await prepareLaunch(key,model?{...model,bytes}:null,current?.child?current:null);
    if (prepared?.model)model=prepared.model;
    try {
      const slots=key!=='ollama'&&slotDirectory&&engine.flags.includes('--slot-save-path')?await prepareSlotDirectory(slotDirectory):null;
      if (current?.child) {await stop(key);await prepared?.verify?.();}
      if (!await portAvailable(network.host,network.port)) throw localError('Порт занят внешним процессом. Выберите другой порт.',409);
      return await spawnEngine(key,model,engine,exe,network,base,revision,prepared,slots);
    } finally {prepared?.release?.();}
  }
  async function spawnEngine(key,model,engine,exe,network,base,revision,prepared,slots) {
    const apiKey=key==='ollama'?null:randomBytes(32).toString('hex');
    const {args,cwd}=key==='ollama'?{args:['serve'],cwd:dirname(exe.path)}:llamaLaunchCommand(exe.path,model,engine,network,slots,apiKey);
    const env=key==='ollama'?{OLLAMA_HOST:formatHost(network.host)+':'+network.port,
      ...(ollamaDirectory?{OLLAMA_MODELS:await ollamaDirectory()}: {})}:undefined;
    const entry={state:'loading',base,apiKey,idle:model?.profile?.idle??0,leases:0,log:'',startupOutput:'',revision,
      startedAt:Date.now(),lastUsed:Date.now(),profile:model?.profile||{},forecast:prepared?.forecast,slotActions:!!slots,
      modelId:model?.id||null,error:null,paths:[...(model?.files||[]),...(model?.projector?[model.projector]:[])]};
    entries.set(key,entry);
    const child=launch(exe.path,args,{cwd,env:launchEnvironment(key,env),windowsHide:true,shell:false,
      stdio:['ignore','pipe','pipe']});
    entry.child=child;
    for (const stream of [child.stdout,child.stderr]) {
      stream?.setEncoding('utf8');stream?.on('data',chunk=>appendLog(entry,chunk));
    }
    child.once('error',error=>{entry.error=error.message;});
    entry.closed=new Promise(resolve=>child.once('close',(code,signal)=>{
      clearTimeout(entry.timer);
      const intentional=entry.state==='unloading';
      entry.state=intentional?'stopped':'error';
      if (!intentional) entry.error||=engineFailure(entry,code,signal);
      entry.child=null;
      resolve();
    }));
    const deadline=performance.now()+150000;
    while (entry.child&&performance.now()<deadline) {
      const state=await apiState(key,base,apiKey);
      if (entry.child&&state.ok&&(key==='ollama'||state.models?.some(item=>item.id===model.id))) {
        entry.state='ready';
        entry.startupOutput='';
        schedule(key,entry);
        onReady?.(key,model,entry,prepared);
        return entry;
      }
      await Promise.race([delay(400),entry.closed]);
    }
    if (entry.child) { await stop(key);entry.state='error';entry.error='Движок не подтвердил готовность API за 150 секунд.'; }
    throw localError(entry.error||'Не удалось запустить модель. Подробности доступны в журнале.',502);
  }
  function retainOllama(base,model) {
    const name=base+'\n'+model;
    externalLeases.set(name,(externalLeases.get(name)||0)+1);
    return ()=>{const count=externalLeases.get(name);if(count>1)externalLeases.set(name,count-1);else externalLeases.delete(name);};
  }
  return {status,active,busy,endpoint,network:profileNet,
    configure:(key,work)=>serial(async()=>{
      if(active(key)?.child)throw localError('Остановите управляемый движок перед изменением его настроек.',409);
      return work();
    }),
    log:key=>{const entry=active(key);return entry?.apiKey?entry.log.replaceAll(entry.apiKey,'[скрыто]'):entry?.log||'';},
    logsError(key,error){ const entry=active(key);if (!entry?.child) entries.set(key,{...entry,state:'error',error:error.message}); },
    start:(key,model)=>serial(()=>start(key,model,true)),
    stop:key=>serial(()=>stop(key)),
    stopModel:(key,id)=>serial(async()=>{
      if(active(key)?.modelId===id&&active(key)?.child)await stop(key);
    }),
    restart:(key,model)=>serial(()=>start(key,model,true,true)),
    async eraseSlots(key) {
      return serial(async()=>{
        const entry=active(key);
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
      const entry=await start(key,model);
      clearTimeout(entry.timer);entry.leases++;
      return {base:entry.base,apiKey:entry.apiKey,release:()=>{entry.leases--;schedule(key,entry);}};
    }),
    retainOllama,
    ollamaBusy:(base,model)=>externalLeases.has(base+'\n'+model),
    probe:apiState,
    shutdown(){ for(const entry of entries.values()) { clearTimeout(entry.timer);if(entry.child)entry.child.kill(); } }
  };
}
