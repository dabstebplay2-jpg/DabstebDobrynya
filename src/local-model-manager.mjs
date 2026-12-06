import {randomUUID} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,mkdtemp,readFile,rename,rmdir,statfs,unlink} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {totalmem} from 'node:os';
import {adapterFor,endpoint,headersFor} from './providers.mjs';
import {safeDiagnostic} from './faults.mjs';
import {canonicalSlotPath,cleanLaunchProfile,createEngineRuntime,detectEnginePaths,engineNetwork,llamaLaunchCommand,supportedProfile,
  localEngines,ollamaApi,probeEngine,validateEnginePath,windowsEngineListeners} from './local-engines.mjs';
import {downloadJobs,engineDownload,ensureDirectory,hfDownload,hfSelection,huggingFaceFiles,releaseAssets,reserveSpace} from './local-downloads.mjs';
import {limitRuntimeWorkingSet,resourceSampler,startupStorage} from './local-resources.mjs';
import {adaptiveProfile,createResourceGuard,forecastModel,guardSettings,resourcePressure} from './resource-guard.mjs';
import {launchContextWindow} from './context-window.mjs';
import {fitRuntimeWorkingSet,qwenFitReader,qwenFixedProfile,recommendQwenProfiles,selectLocalRuntimeProfile,
  supportsQwenFit} from './local-llama-memory.mjs';
import {checkedPath,ggufMetadata,ggufSet,insidePath,localError,ollamaFiles,samePath,
  scanGguf,sha256File,siblingsFor} from './local-weights.mjs';

import {createModelDiscovery,createOllamaStorageResolver,localModelDrives,nativeModelPicker,quickModelRoots,inspectDiscoveredFile} from './local-discovery.mjs';
import {formatFailure as unsupported,modelCompatibility,prismQuant as privateQuant} from './local-compatibility.mjs';

const managedId=/^local-[a-f0-9-]{36}$/u;
export const isManagedModelId=id=>typeof id==='string'&&managedId.test(id);
const externalEngineId=/^local-engine-(llama|prism)$/u;
export const isRuntimeModelId=id=>isManagedModelId(id)||typeof id==='string'&&externalEngineId.test(id);
const modelTag=tag=>typeof tag==='string'&&tag.length<=255&&/^[\w./:-]+$/u.test(tag)&&!tag.split('/').includes('..');
const initials=()=>({directories:[],primary:null,recentDirectories:[],ollamaDirectory:null,engines:{},models:{},ollamaFailures:{},keepAlive:null,autoOllama:false});
const componentOf=id=>'dabi-'+id;
const resourceSnapshot=sample=>({sampledAt:sample.sampledAt,ram:sample.ram,commit:sample.commit||null,
  vram:sample.gpus.map(({name,total,used,free})=>({name,total,used,free}))});
const label=value=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,150):null;

function engineKey(id) {
  if(!Object.hasOwn(localEngines,id)) throw localError('Неизвестный движок.');
  return id;
}
function ollamaBaseFrom(raw) {
  try {
    const url=new URL(raw);
    if(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&!url.username&&!url.password&&!url.search&&!url.hash) return url.href.replace(/\/$/,'');
  } catch {}
  return '';
}

export async function localModelManager({directory,write,app,fetcher=fetch,onGuardEvent,onDiagnostic=()=>{},
  resolveOllama=createOllamaStorageResolver(),listDrives=localModelDrives,picker=nativeModelPicker,
  findEngines=async()=>detectEnginePaths({roots:(await listDrives()).filter(drive=>drive.available).map(drive=>drive.path)}),
  inspectEngine=probeEngine,readListeners=windowsEngineListeners}) {
  const file=join(directory,'local-models.json');
  let data=initials(), writes=Promise.resolve(), storageChanges=Promise.resolve();
  try {
    const saved=JSON.parse(await readFile(file,'utf8'));
    const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
    if(saved?.version!==1||!Array.isArray(saved.directories)||!object(saved.engines)||!object(saved.models)||!object(saved.ollamaFailures)||
      Object.entries(saved.models).some(([id,model])=>!managedId.test(id)||!object(model)||model.id!==id||
        !Array.isArray(model.files)||!model.files.length||model.files.some(path=>typeof path!=='string')||
        !['llama','prism'].includes(model.engine)||!object(model.meta))) throw Error('Каталог локальных моделей повреждён.');
    data={...data,...saved};
  } catch(error) { if(error.code!=='ENOENT')throw error; }
  const jobs=downloadJobs(), resources=resourceSampler(), users=new Map(), mutating=new Set(), ollamaChanges=new Map();
  const activeRequests=new Map(), lastMeasurements=new Map(), runtimeTimings=new Map(), clearedSlots=new WeakSet(), ollamaReservations=new Map(), launchReservations=new Map();
  let admission=Promise.resolve(), vramTotal, recentResources;
  const admit=operation=>{
    const next=admission.catch(()=>{}).then(operation);admission=next;return next;
  };
  const settings=()=>guardSettings(data.guard,totalmem(),vramTotal);
  const owned=()=>Object.keys(localEngines).flatMap(key=>{
    const entry=runtime.active(key);return entry?.child?[[key,entry]]:[];
  });
  const rememberHardware=sample=>{
    const total=Math.max(0,...sample.gpus.map(gpu=>gpu.total||0));if(total>0)vramTotal=total;
    if(!recentResources||sample.sampledAt>recentResources.sampledAt)recentResources=resourceSnapshot(sample);
    return sample;
  };
  const sampleOwned=(fresh=false)=>resources([],owned().map(([,entry])=>entry.child.pid),fresh).then(rememberHardware);
  const guard=createResourceGuard({settings,sample:sampleOwned,report:onGuardEvent,reclaim});
  const forecastKey=(model,engine)=>JSON.stringify([model.id,engine?.hash,model.profile]);
  const logFile=key=>join(directory,'runtime-'+key+'.json');
  const logWrites=new Map(), latestLogs=new Map(), savedLogs=new Map(), operationHistory=new Map();
  function readSavedLog(key) {
    if(!savedLogs.has(key))savedLogs.set(key,readFile(logFile(key),'utf8').then(JSON.parse).catch(()=>null));
    return savedLogs.get(key);
  }
  async function previousLog(key) {
    return latestLogs.get(key)||await readSavedLog(key);
  }
  function persistLog(key,record) {
    latestLogs.set(key,record);
    if(record.operation){
      if(!operationHistory.has(key))operationHistory.set(key,new Map());
      const history=operationHistory.get(key);
      history.set(record.operation.id,record.operation);
      if(history.size>30)history.delete(history.keys().next().value);
    }
    const pending=logWrites.get(key);
    if(pending)return;
    const flush=async()=>{
      const current=latestLogs.get(key);
      try {
        const saved=await readSavedLog(key);
        const merged=new Map((saved?.operations||[]).map(operation=>[operation.id,operation]));
        for(const [id,operation] of operationHistory.get(key)||[])merged.set(id,operation);
        await write(logFile(key),{...current,operations:[...merged.values()].slice(-30)});
      }
      catch(error){onDiagnostic(key,'LOCAL_RUNTIME_LOG',error.message);}
      finally {
        logWrites.delete(key);
        if(latestLogs.get(key)!==current)persistLog(key,latestLogs.get(key));
      }
    };
    logWrites.set(key,flush());
  }
  const runtime=createEngineRuntime({settings:key=>data.engines[key],app,fetcher,prepareLaunch,readListeners,startupStorage,
    idlePolicy:()=>{
      const config=settings();
      return {enabled:config.enabled&&config.mode==='auto'&&['idle','both'].includes(config.policy),idle:config.idle};
    },
    async startupSample(entry){
      const sample=rememberHardware(await resources(entry.paths,[entry.child?.pid],true));
      const process=sample.processes.find(row=>row.pid===entry.child?.pid);
      return {...process,readRate:sample.diskIo?.reduce((sum,disk)=>sum+(disk.readRate||0),0),resources:resourceSnapshot(sample),sample};
    },
    onChange:()=>invalidate(),recentResources:()=>recentResources,
    onLog:persistLog,
    onFailure(key,error){
      for(const controller of activeRequests.get(key)||[])controller.abort(Object.assign(new Error(error),{code:'LOCAL_RUNTIME_EXIT'}));
      invalidate();onDiagnostic(key,'LOCAL_RUNTIME_EXIT',error);
    },
    ollamaDirectory:async()=>{
      const storage=await ollamaLocation();
      if(!storage.available&&storage.source!=='Стандартный каталог Ollama')throw localError('Настроенный каталог Ollama недоступен.');
      return storage.path;
    },
    slotDirectory:join(directory,'llama-slots'),
    onReady(key,model,entry,prepared){
      if(!model||!prepared)return;
      const pid=entry.child.pid;
      void sampleOwned(true).then(sample=>{
        const row=sample.processes.find(proc=>proc.pid===pid);
        if(!row?.ram)return;
        const values={ram:Math.ceil(row.ram*1.2),vram:row.vram?Math.ceil(row.vram*1.12):null,
          commit:Math.ceil((row.privateBytes||row.ram)*1.2)};
        lastMeasurements.set(forecastKey(model,data.engines[key]),values);
        while(lastMeasurements.size>48)lastMeasurements.delete(lastMeasurements.keys().next().value);
      }).catch(()=>{});
    }});
  const guardTimer=setInterval(()=>{
    if(owned().length)void runtime.checkOwned().catch(()=>{});
    if(owned().length||activeRequests.size||guard.view().level!=='normal')void guard.tick().catch(()=>{});
  },4500).unref();
  const releases=new Map(), infoCache=new Map();
  let snapshotCache, snapshotPending, discovering, detectedAt=0, discoveredEngines={}, connections, statusCache, revision=0;
  const invalidate=()=>{snapshotCache=null;revision++;};
  function launchForecast(model,key,sample) {
    const engine=data.engines[key];
    const effective=adaptiveProfile(model,engine,sample,settings());
    return {model:effective,forecast:forecastModel(effective,engine,sample,effective&&lastMeasurements.get(forecastKey(effective,engine)))};
  }
  function reservedForecast(forecast,ownKey) {
    const reservations=[...ollamaReservations.values(),...[...launchReservations].filter(([key])=>key!==ownKey).map(([,item])=>item)];
    if(!reservations.length)return forecast;
    const result={...forecast};
    for(const item of reservations)for(const metric of ['ram','commit','vram']) {
      if(item[metric])result[metric]=(result[metric]||0)+item[metric];
    }
    return result;
  }
  async function prepareLaunch(key,model,current) {
    if(!settings().enabled) {
      if(model?.profileMode==='auto'||model?.meta?.architecture==='qwen4exp')throw localError('Включите защиту памяти перед запуском.');
      return null;
    }
    return admit(async()=>{
      const before=await sampleOwned(true);
      if(model?.profileMode==='auto'&&(!settings().enabled||!model.bytes))throw localError('Для автоматического запуска нужна включённая защита памяти и доступные веса.');
      const proc=before.processes.find(row=>row.pid===current?.child?.pid);
      const prepared=await planLaunch(model,key,before,{released:proc}).catch(error=>{
        error.resourceSnapshot=resourceSnapshot(before);throw error;
      });
      const initial=prepared.forecast?.requiredTelemetry?await sampleOwned(true):before;
      const released=initial.processes.find(row=>row.pid===current?.child?.pid);
      try {guard.preflight(initial,reservedForecast(prepared.forecast),{released});}
      catch(error){error.resourceSnapshot=resourceSnapshot(initial);throw error;}
      if(prepared.forecast)launchReservations.set(key,prepared.forecast);
      let missingSince;
      return {...prepared,resources:resourceSnapshot(initial),
        verify:async()=>guard.preflight(await sampleOwned(true),reservedForecast(prepared.forecast,key)),
        monitor:async supplied=>{
          const sample=supplied||await sampleOwned(true);
          const config=settings(), pressure=resourcePressure(sample,config);
          guard.observe(sample);
          if(pressure.level==='critical'&&guard.confirmed()){
            throw Object.assign(localError('Критический дефицит при запуске: '+pressure.reasons.join(', ')+'.',409),
              {code:'RESOURCE_GUARD',resources:pressure.reasons});
          }
          if(prepared.forecast?.requiredTelemetry&&(pressure.missing.length||!sample.gpus.length)){
            missingSince??=sample.sampledAt;
            if(sample.sampledAt-missingSince<12000)return false;
            throw Object.assign(localError('Потеряны измерения памяти, необходимые для безопасной загрузки.',409),
              {code:'RESOURCE_GUARD',resources:pressure.missing.length?pressure.missing:['VRAM']});
          }
          missingSince=null;
        },
        limitWorkingSet:prepared.forecast?.workingSetLimit?async pid=>{
          try {await limitRuntimeWorkingSet(pid,prepared.forecast.workingSetLimit);}
          catch(error) {
            onDiagnostic(key,'LOCAL_WORKING_SET',safeDiagnostic(error.stderr||error.message));
            throw Object.assign(localError('Windows не подтвердила лимит Working Set. Запуск модели остановлен.',409),{code:'RESOURCE_GUARD'});
          }
        }:null,
        release:()=>launchReservations.delete(key)};
    });
  }
  async function reclaim({config,level,record,sample,pressure,confirmed}) {
    if(!['pressure','both'].includes(config.policy)||level==='normal'||!confirmed||pressure?.level!==level)return;
    const stillUnderPressure=()=>{
      const current=settings();
      return current.enabled&&current.mode==='auto'&&['pressure','both'].includes(current.policy)&&
        Date.now()-sample.sampledAt<15000&&guard.view().level===level&&guard.confirmed();
    };
    const entries=owned().filter(([,entry])=>entry.state==='ready');
    const unused=entries.filter(([key])=>!runtime.busy(key)).sort((a,b)=>a[1].lastUsed-b[1].lastUsed);
    for(const [key,entry] of unused) {
      const elapsed=Date.now()-entry.lastUsed;
      if(level==='warning'&&(elapsed<30000||Date.now()-entry.readyAt<90000))continue;
      if(key==='ollama'&&[...ollamaChanges.keys()].some(value=>value.startsWith(entry.base+'\n')))continue;
      try {
        // Give slot erasure a chance to release optional context before evicting weights under warning pressure.
        if(level==='warning'&&key!=='ollama'&&!clearedSlots.has(entry)&&entry.slotActions) {
          clearedSlots.add(entry);
          const result=await runtime.eraseSlots(key,{expected:entry,when:stillUnderPressure}).catch(()=>null);
          if(result?.tokens){record('Очищены слоты '+localEngines[key].name+' · '+result.tokens+' токенов.');return;}
        }
        const stopped=await runtime.stopIfIdle(key,entry,{reason:'resource_pressure',initiator:'resource_guard',
          resources:resourceSnapshot(sample),threshold:{level,resources:pressure.reasons,warning:config.warning,critical:config.critical},
          when:()=>entry.state==='ready'&&stillUnderPressure()&&
            (level==='critical'||Date.now()-entry.lastUsed>=30000)});
        if(!stopped)continue;
        invalidate();
        record('Управляемый '+localEngines[key].name+' остановлен из-за дефицита памяти.');
        return;
      } catch(error){if(error.status!==409)throw error;}
    }
    if(level!=='critical'||!settings().cancelActive||!stillUnderPressure())return;
    for(const [key,requests] of activeRequests) {
      if(!runtime.active(key)?.child)continue;
      const pending=[...requests].filter(controller=>!controller.signal.aborted);
      if(!pending.length)continue;
      const message='Resource Guard остановил генерацию из-за критического дефицита памяти. Полученный текст сохранён.';
      record(message,'warning');
      for(const controller of pending)controller.abort(Object.assign(new Error(message),{code:'RESOURCE_GUARD'}));
      return;
    }
  }
  function guardedLease(key,release,eligible=true) {
    if(!eligible)return {release};
    const controller=new AbortController();
    if(!activeRequests.has(key))activeRequests.set(key,new Set());
    activeRequests.get(key).add(controller);
    const entry=runtime.active(key);if(entry)clearedSlots.delete(entry);
    return {signal:controller.signal,release:()=>{
      const requests=activeRequests.get(key);
      requests?.delete(controller);if(!requests?.size)activeRequests.delete(key);
      release();invalidate();
    }};
  }
  async function admitOllama(base,model,context) {
    if(!base||!settings().enabled)return ()=>{};
    return admit(async()=>{
      const key=ollamaIdentity(base,model);
      const pending=ollamaReservations.get(key);
      if(pending)throw localError('Модель уже загружается. Дождитесь окончания операции.',409);
      const [loaded,catalog]=await Promise.all(['/api/ps','/api/tags'].map(path=>
        ollamaApi(base,path,{fetcher,signal:AbortSignal.timeout(1800)}).then(response=>response.json()).catch(()=>null)));
      const running=Array.isArray(loaded?.models)?loaded.models:[];
      const tags=Array.isArray(catalog?.models)?catalog.models:[];
      const row=running.find(item=>[item?.name,item?.model].some(tag=>modelTag(tag)&&ollamaTag(tag)===ollamaTag(model)));
      if(row&&(!context||!row.context_length||context<=row.context_length))return ()=>{};
      const item=tags.find(record=>[record?.name,record?.model].includes(model));
      const sample=await sampleOwned(true);
      const forecast=forecastModel({engine:'ollama',meta:{},profile:{context},bytes:item?.size},null,sample);
      guard.preflight(sample,reservedForecast(forecast));
      if(forecast)ollamaReservations.set(key,forecast);
      return ()=>{ollamaReservations.delete(key);};
    });
  }
  const serialize=work=>{
    const result=storageChanges.catch(()=>{}).then(work);storageChanges=result;return result;
  };
  function change(update) {
    const operation=writes.catch(()=>{}).then(async()=>{
      const next=structuredClone(data);
      update(next);
      await write(file,{...next,version:1});
      data=next;invalidate();
    });
    writes=operation;
    return operation;
  }
  const modelFor=id=>{
    const model=managedId.test(id||'')?data.models[id]:null;
    if(!model)throw localError('Локальная модель отсутствует в каталоге.',404);
    return model;
  };
  function ollamaBase(original=app().ollama) {
    const entry=runtime.active('ollama');
    if(entry?.child&&entry.state==='ready')return entry.base;
    if(data.engines.ollama?.port)return runtime.endpoint('ollama');
    const external=runtime.connected('ollama');
    if(external?.ok&&ollamaBaseFrom(original)&&new URL(original).port===String(localEngines.ollama.port))return external.base;
    return original;
  }
  const localOllama=()=>ollamaBaseFrom(ollamaBase());
  const knownOllama=()=>!!localOllama()&&(!!runtime.active('ollama')?.child||
    !!data.engines.ollama?.hash&&(localOllama()===ollamaBaseFrom(runtime.endpoint('ollama'))||
      localOllama()===runtime.connected('ollama')?.base));
  const ollamaLocation=(refresh=false)=>resolveOllama({override:data.ollamaDirectory,refresh});
  const ollamaStorage=async()=> (await ollamaLocation()).path;
  const ollamaDisk=async(storage,signal)=>{
    const location=storage||await ollamaLocation();
    return location.available?ollamaFiles(location.path,signal):[];
  };
  function resolvedModel(model,disk,storage) {
    if(model.ownership!=='ollama')return model;
    const row=disk.find(item=>item.path&&(model.hash?item.hash===model.hash:item.id===model.ollamaId));
    if(row)return {...model,files:[row.path]};
    if(!model.hash&&!model.ollamaId&&storage?.available&&insidePath(storage.path,model.files[0]))return model;
    return {...model,files:[]};
  }
  async function launchModel(model) {
    if(model.ownership!=='ollama')return model;
    const storage=await ollamaLocation();
    const latest=resolvedModel(model,await ollamaDisk(storage),storage);
    if(!latest.files.length)throw localError('Файл этой модели не найден в текущем хранилище Ollama.',404);
    return latest;
  }
  const ollamaTag=model=>model.split('/').at(-1).includes(':')?model:model+':latest';
  const ollamaIdentity=(base,model)=>base+'\n'+ollamaTag(model);
  function claimOllama(base,model,state) {
    const key=ollamaIdentity(base,model);
    if(ollamaChanges.has(key)||runtime.ollamaBusy(base,ollamaTag(model)))throw localError('Модель используется. Дождитесь окончания операции.',409);
    ollamaChanges.set(key,state);
    invalidate();
    return ()=>{ollamaChanges.delete(key);invalidate();};
  }
  const ownsPaths=model=>model.ownership==='managed'&&model.storageRoot&&
    [...model.files,...(model.projector?[model.projector]:[])].every(path=>samePath(dirname(path),join(model.storageRoot,componentOf(model.id))));
  const modelPaths=model=>[...model.files,...(model.projector?[model.projector]:[])];
  const chooseEngine=meta=>privateQuant(meta.quantization)||(meta.architecture!=='inkling2_loop'&&data.engines.prism?.hash&&!data.engines.llama?.hash)?'prism':'llama';
  const engineFiles=async model=>Promise.all(modelPaths(model).map(path=>checkedPath(path).catch(()=>null)));
  const protect=model=>{
    if(mutating.has(model.id))throw localError('С файлами модели выполняется операция.',409);
    users.set(model.id,(users.get(model.id)||0)+1);
    let released=false;
    return ()=>{
      if(released)return;
      released=true;
      const count=users.get(model.id);if(count>1)users.set(model.id,count-1);else users.delete(model.id);
    };
  };

  function rememberDirectory(next,path) {
    next.recentDirectories=[path,...next.recentDirectories.filter(item=>!samePath(item,path))].slice(0,12);
  }

  function discoveryRow(row,seen=[]) {
    if(row.status==='invalid')return row;
    const existing=Object.values(data.models).find(model=>model.files.some(file=>samePath(file,row.path))||
      row.hash&&model.hash===row.hash);
    const copies=seen.filter(item=>item.bytes===row.bytes&&(row.identity&&item.identity===row.identity||
      row.contentHash&&item.contentHash===row.contentHash));
    const locations=[...new Set([row.alias,row.path,...copies.flatMap(item=>item.locations||[item.alias||item.path])].filter(Boolean))];
    for (const item of copies)item.locations=locations;
    const compatibility=modelCompatibility(row.meta,{...discoveredEngines,...data.engines},existing?.observed,existing?.loadFailures,
      !!row.ollamaId&&Object.hasOwn(data.ollamaFailures,row.ollamaId));
    const suggested=chooseEngine(row.meta);
    const ready=compatibility.find(engine=>engine.id===suggested);
    const status=existing?'added':copies.length?'duplicate':!ready.installed?'engine':ready.compatible===true&&row.meta.tensorDataVerified?
      'ready':'unknown';
    const estimate=forecastModel({bytes:row.bytes,meta:row.meta,engine:suggested},null,{gpus:[{free:1}]});
    return {...row,status,existingId:existing?.id,compatibility,suggested,estimate,locations};
  }
  const discovery=createModelDiscovery({decorate:discoveryRow});

  function automaticProfile(model,key,sample,{released}={}) {
    const engine=data.engines[key];
    if(!settings().enabled)throw localError('Включите защиту памяти для автоматического профиля.');
    if(!engine?.hash||engine.pending)throw localError('Сначала подтвердите подходящую сборку движка.');
    if(!model.bytes||!Number.isFinite(sample.ram?.available))throw localError('Недостаточно данных для безопасного профиля.');
    const compatibility=modelCompatibility(model.meta,data.engines,model.observed,model.loadFailures).find(item=>item.id===key);
    if(compatibility?.compatible===false)throw localError(compatibility.reason);
    const fields=supportedProfile(engine);
    const context=Math.max(512,Math.min(model.profile?.context||4096,model.meta.context||4096));
    const base={...(fields.context.supported?{context}:{}),...(fields.parallel.supported?{parallel:1}:{}),
      ...(model.profile?.idle!==undefined?{idle:model.profile.idle}:{})};
    if(!privateQuant(model.meta.quantization)) {
      for(const field of ['cacheK','cacheV'])if(fields[field].choices?.includes('f16'))base[field]='f16';
    }
    const gpu=sample.gpus.some(item=>Number.isFinite(item.free));
    if(!fields.gpuLayers.supported)throw localError('Сборка не сообщает параметры GPU offload.');
    let lastFailure;
    for(const gpuLayers of gpu?[999,0]:[0]) {
      const prepared=launchForecast({...model,profile:{...base,gpuLayers}},key,sample);
      try {
        guard.preflight(sample,reservedForecast(prepared.forecast),{recordEvent:false,released});
        return prepared;
      } catch(error) {lastFailure=error;}
    }
    throw lastFailure;
  }

  async function planLaunch(model,key,sample,{released,preview=false}={}) {
    const engine=data.engines[key], automatic=model?.profileMode==='auto';
    const profile=model?.profile||{};
    if(!supportsQwenFit(model,engine,sample)||(!automatic&&!qwenFixedProfile(profile))) {
      return automatic?automaticProfile(model,key,sample,{released}):launchForecast(model,key,sample);
    }
    if(!settings().enabled)throw localError('Включите защиту памяти перед оценкой Qwen4.',409);
    const freeRam=sample.ram.available+(released?.ram||0)-settings().ramReserve*1024**2-(reservedForecast(null)?.ram||0);
    const reader=await qwenFitReader(model,engine);
    const estimate=async values=>fitRuntimeWorkingSet(await reader.estimate(values),freeRam);
    if(!automatic) {
      return {model,forecast:await estimate(profile)};
    }
    const compatibility=modelCompatibility(model.meta,data.engines,model.observed,model.loadFailures).find(item=>item.id===key);
    if(compatibility?.compatible===false)throw localError(compatibility.reason,409);
    const gpuFree=sample.gpus[0].free;
    const gpuBudget=!Number.isFinite(gpuFree)?null:gpuFree+(released?.vram||0)-
      settings().vramReserve*1024**2-(reservedForecast(null)?.vram||0);
    const alternatives=await recommendQwenProfiles(model,{layout:reader.layout,estimate},forecast=>{
      try {guard.preflight(sample,reservedForecast(forecast),{released,recordEvent:false});return null;}
      catch(error) {return error;}
    },gpuBudget);
    const {candidate:selected,reason}=selectLocalRuntimeProfile(alternatives,freeRam);
    if(!selected&&!preview) {
      const best=alternatives.at(-1), message='Даже профиль «'+best.label+'» отклонён. '+
        (best.error||'Для страниц весов нужен подтверждённый лимит Working Set.');
      guard.record(message,'warning');
      throw Object.assign(localError(message,409),{code:'RESOURCE_GUARD'});
    }
    const option=selected||alternatives.at(-1);
    return {model:{...model,profile:option.profile},forecast:option.forecast,alternatives,
      selected:selected?.label||null,selectionReason:selected?reason:null,requestedContext:alternatives[0].profile.context};
  }

  function friendlyLaunchFailure(error) {
    if(error.code==='RESOURCE_GUARD') {
      return localError(error.message+' Можно уменьшить контекст. Если веса всё равно не помещаются, выберите более компактный GGUF.',409);
    }
    if(unsupported.test(error.message))return localError('Эта сборка движка не поддерживает формат модели. Проверьте раздел совместимости.',409);
    if(error.status&&error.status<=502)return error;
    return localError('Движок не смог запуститься. Подробности в журнале движка.',502);
  }
  async function noteLaunchFailure(key,model,error,initiator) {
    runtime.logsError(key,error,model,initiator);
    if(error.status===502||unsupported.test(error.message))onDiagnostic(key,'LOCAL_MODEL_START',error.message);
    const hash=data.engines[key]?.hash;
    if(hash&&model&&unsupported.test(error.message)&&model.loadFailures?.[key]!==hash) {
      await change(next=>{if(next.models[model.id])next.models[model.id].loadFailures={...model.loadFailures,[key]:hash};}).catch(()=>{});
    }
  }
  async function launchWithFeedback(action,key,model) {
    try{return await runtime[action](key,model);}
    catch(error){await noteLaunchFailure(key,model,error);throw friendlyLaunchFailure(error);}
  }

  async function startDiscovery(body) {
    if(discovery.active())throw localError('Поиск уже выполняется.',409);
    const excluded=new Set((Array.isArray(body.exclude)?body.exclude:[]).slice(0,100)
      .filter(value=>typeof value==='string'&&value.length<=255).map(value=>value.trim().toLowerCase()).filter(Boolean));
    const known=quickModelRoots(directory,data.directories,data.recentDirectories);
    if(body.mode==='quick') {
      return discovery.start(known.map(root=>({...root,quick:true})),async signal=>{
        const storage=await ollamaLocation(true);
        return (await ollamaDisk(storage,signal)).map(row=>({...row,root:storage.path,ollamaId:row.id,source:'Ollama'}));
      },excluded);
    }
    if(body.mode==='folder') {
      const folder=await checkedPath(body.path,true);
      await change(next=>rememberDirectory(next,folder.path));
      return discovery.start([{path:folder.path,source:'Выбранная папка'}],undefined,excluded);
    }
    if(body.mode!=='disks'||body.confirm!==true||!Array.isArray(body.drives)||!body.drives.length||body.drives.length>26||
      body.drives.some(path=>typeof path!=='string'))throw localError('Выберите диски и подтвердите полный поиск.');
    const drives=await listDrives();
    const roots=[...new Set(body.drives)].map(path=>drives.find(drive=>drive.available&&samePath(drive.path,path)));
    if(roots.some(root=>!root))throw localError('Выбранный накопитель недоступен.');
    return discovery.start([...known.filter(root=>roots.some(drive=>insidePath(drive.path,root.path))),
      ...roots.map(root=>({path:root.path,source:'Полный поиск'}))],undefined,excluded);
  }

  async function importDiscovered(body) {
    if(!Array.isArray(body.items)||!body.items.length||body.items.length>100)throw localError('Выберите до 100 моделей.');
    const imported=[];
    for(const item of body.items) {
      const row=discovery.candidate(body.id,item?.key);
      if(!row||row.status==='invalid')throw localError('Обновите результаты поиска перед импортом.',409);
      if(item.projector&&!row.projectorPaths.some(path=>path===item.projector))throw localError('Выберите проектор из результатов.');
      try {
        const raw=await artifacts(row.path,{ollamaId:row.ollamaId,projector:item.projector,cacheAlias:row.alias});
        imported.push({key:row.key,...await register(raw,{mode:'reference',engine:row.suggested})});
      } catch(error) {imported.push({key:row.key,error:error.status?error.message:'Файл модели недоступен.'});}
    }
    return {imported};
  }
  function modelChoices() {
    const local=Object.values(data.models).map(model=>({id:model.id,name:model.name,
      provider:localEngines[model.engine].name,auto:model.auto,unavailable:model.unavailable||false}));
    for (const key of ['llama','prism']) {
      const provider=providerFor('local-engine-'+key);
      for (const model of provider?.catalog||[]) {
        local.push({id:provider.id,model:model.id,name:model.name,provider:provider.name,external:true});
      }
    }
    return local;
  }
  function providerFor(id) {
    const external=externalEngineId.exec(id||'');
    if(external) {
      const key=external[1], connection=runtime.connected(key);
      const catalog=connection?.models?.filter(model=>model.ready)||[];
      if(!connection?.ok||!catalog.length)return null;
      return {id,name:localEngines[key].name+' · внешний сервер',adapter:'llamacpp',
        baseUrl:connection.base,apiKey:connection.apiKey,catalog,timeoutSeconds:300};
    }
    if(!managedId.test(id||''))return null;
    const model=modelFor(id), entry=runtime.active(model.engine);
    const online=entry?.child&&entry.state==='ready'&&entry.api?.ok&&entry.modelId===id;
    const context=launchContextWindow(model.profile);
    const runtimeContext=online?launchContextWindow(entry.profile,entry.api.models?.find(item=>item.id===id)?.runtimeContext):null;
    const capabilities={text:true,tools:model.observed?.tools,reasoning:model.observed?.reasoning,
      imageInput:model.observed?.imageInput??(model.projector?null:false)};
    return {id,name:localEngines[model.engine].name,modelName:model.name,adapter:'llamacpp',baseUrl:online?entry.base:runtime.endpoint(model.engine,model),
      apiKey:online?entry.apiKey:null,managerModel:id,online:!!online,timeoutSeconds:300,
      configuredContext:context,launchContext:model.profile?.context||4096,
      catalog:[{id,name:model.name,runtimeContext,
        ...(model.meta.context?{contextWindow:model.meta.context}:{}),capabilities,reasoning:model.observed?.control||{}}]};
  }

  function recordRuntimeTurn(id,metrics) {
    const model=data.models[id], entry=model&&runtime.active(model.engine);
    if(!entry?.child||entry.modelId!==id||!['completed','paused'].includes(metrics.status))return;
    const call=metrics.calls?.findLast(item=>item.timing?.generationRate>0);
    if(!call)return;
    const {promptMs,promptEvaluated,cachedInput,generationRate}=call.timing;
    const measured={at:Date.now(),context:call.window||launchContextWindow(entry.profile),promptMs,promptEvaluated,
      cachedInput,generationRate,firstAnswerMs:metrics.firstAnswerMs,
      microBatch:entry.profile.microBatch,checkpoints:entry.profile.checkpoints};
    runtimeTimings.delete(id);
    runtimeTimings.set(id,measured);
    if(runtimeTimings.size>48)runtimeTimings.delete(runtimeTimings.keys().next().value);
    invalidate();
  }

  async function observe(modelId,record) {
    const model=data.models[modelId];
    if(!model||!record)return;
    const observed={...model.observed};
    for(const key of ['tools','reasoning','imageInput']) {
      if(typeof record.capabilities?.[key]==='boolean')observed[key]=record.capabilities[key];
    }
    if(record.reasoning?.control)observed.control=record.reasoning;
    observed.tested=model.engine;
    observed.engineHash=data.engines[model.engine]?.hash;
    if(record.runtimeContext)observed.runtimeContext=record.runtimeContext;
    if(JSON.stringify(observed)===JSON.stringify(model.observed))return;
    await change(next=>{if(next.models[modelId])next.models[modelId].observed=observed;});
  }

  async function recordOllamaFailure(model,message) {
    if (!modelTag(model)||!unsupported.test(message)||Object.hasOwn(Object.prototype,model)||data.ollamaFailures[model]===message) return;
    onDiagnostic('ollama','OLLAMA_FORMAT_REJECTED',message);
    await change(next=>{next.ollamaFailures[model]=String(message).slice(0,400);});
  }

  async function ollamaRunning(base,model) {
    const {models}=await (await ollamaApi(base,'/api/ps',{fetcher,signal:AbortSignal.timeout(1600)})).json();
    if(!Array.isArray(models))throw localError('Ollama не сообщила состояние моделей.',502);
    return models.some(item=>[item.name,item.model].some(tag=>modelTag(tag)&&ollamaTag(tag)===ollamaTag(model)));
  }

  async function clearOllamaFailure(model) {
    if(Object.hasOwn(data.ollamaFailures,model))await change(next=>{delete next.ollamaFailures[model];});
  }

  async function setOllamaMemory(base,model,load,signal) {
    const release=claimOllama(base,model,load?'loading':'unloading');
    let releaseLoad;
    try {
      if(await ollamaRunning(base,model).catch(()=>null)===load) {
        if(load)await clearOllamaFailure(model);
        return;
      }
      if(load)releaseLoad=await admitOllama(base,model);
      const reply=await (await ollamaApi(base,'/api/generate',{body:{model,stream:false,
        keep_alive:load?(data.keepAlive||300):0},signal,fetcher})).json();
      if(reply.error)throw localError(String(reply.error),502);
      if(load)await clearOllamaFailure(model);
    } catch(error) {await recordOllamaFailure(model,error.message);throw error;}
    finally {releaseLoad?.();release();}
  }

  async function modelMemory(body,changeMemory) {
    const load=body.load;
    if(changeMemory&&typeof load!=='boolean')throw localError('Укажите действие для модели.');
    if(body.kind==='api'&&body.providerId===body.model&&managedId.test(body.model||'')) {
      const model=modelFor(body.model), key=model.engine;
      if(changeMemory) {
        const release=protect(model);
        try {if(load)await launchWithFeedback('start',key,await launchModel(model));else await runtime.stopModel(key,model.id);}
        finally {release();invalidate();}
      }
      const entry=runtime.active(key);
      if(entry?.child) {
        if(['loading','unloading'].includes(entry.state))return {state:entry.state};
        if(runtime.busy(key))return {state:'busy'};
        return {state:entry.modelId===model.id?'loaded':'unloaded'};
      }
      const base=runtime.endpoint(key,model);
      const external=await runtime.probe(key,base);
      if(external.ok||external.loading)return {state:'external',message:'Этим llama-server управляет другая программа.'};
      return {state:'unloaded'};
    }
    const model=body.model,base=localOllama();
    if(body.kind!=='ollama'||!modelTag(model)||!base)throw localError('Выберите модель из локального каталога.');
    const canStart=data.autoOllama&&data.engines.ollama?.hash;
    if(changeMemory) {
      if(load&&canStart&&!(await runtime.probe('ollama',base)).ok)await runtime.start('ollama');
      if(load&&!(await listOllama()).some(item=>ollamaTag(item.id)===ollamaTag(model)))throw localError('Модель отсутствует в локальном каталоге.',404);
      await setOllamaMemory(base,model,load,AbortSignal.timeout(150000));
    }
    const pending=ollamaChanges.get(ollamaIdentity(base,model));
    if(pending)return {state:pending==='unloading'?'unloading':pending==='loading'?'loading':'busy'};
    if(runtime.ollamaBusy(base,ollamaTag(model)))return {state:'busy'};
    try {return {state:await ollamaRunning(base,model)?'loaded':'unloaded'};}
    catch {return canStart?{state:'unloaded'}:{state:'offline',message:'Нет связи с локальной Ollama.'};}
  }

  async function leaseChat(input) {
    const external=input.kind==='api'&&externalEngineId.exec(input.providerId||'');
    if(external) {
      await runtime.status(external[1]);
      const provider=providerFor(input.providerId);
      if(!provider?.catalog.some(model=>model.id===input.model)) {
        throw localError('Модель внешнего сервера недоступна. Проверьте подключение или выберите готовую модель.',409);
      }
      if(settings().enabled)guard.preflight(await sampleOwned(),null);
      return {provider,...guardedLease(external[1],()=>{},false)};
    }
    if(input.kind==='api'&&managedId.test(input.providerId||'')) {
      const model=modelFor(input.providerId);
      if(input.model!==model.id)throw localError('Выберите модель из каталога My AI Hub.');
      const release=protect(model);
      try {
        const current=runtime.active(model.engine);
        if(current?.child&&current.modelId===model.id&&settings().enabled) {
          const state=guard.view();
          if(state.level==='critical')guard.preflight(await sampleOwned(),null);
        }
        const latest=await launchModel(model);
        let lease;
        try {lease=await runtime.retain(model.engine,latest);}
        catch(error){await noteLaunchFailure(model.engine,latest,error,'chat');throw friendlyLaunchFailure(error);}
        invalidate();
        return {provider:providerFor(model.id),...guardedLease(model.engine,()=>{lease.release();release();})};
      } catch(error) { release();invalidate();throw error; }
    }
    if(input.kind!=='ollama'||!modelTag(input.model))return null;
    const base=localOllama()||ollamaBase();
    if(ollamaChanges.has(ollamaIdentity(base,input.model)))throw localError('С моделью выполняется операция в Ollama.',409);
    const releaseModel=runtime.retainOllama(base,ollamaTag(input.model));
    let lease;
    try {
      if(data.autoOllama&&data.engines.ollama?.hash&&ollamaBaseFrom(app().ollama)) {
        const available=await runtime.probe('ollama',base);
        if(!available.ok)lease=await runtime.retain('ollama');
      }
      const releaseLoad=knownOllama()?await admitOllama(localOllama(),input.model,input.context):()=>{};
      return guardedLease('ollama',()=>{releaseModel();releaseLoad();lease?.release();},!!runtime.active('ollama')?.child);
    } catch(error){releaseModel();lease?.release();throw error;}
  }
  async function listOllama(storage) {
    const base=localOllama();
    const [disk,tags,ps]=await Promise.all([
      ollamaDisk(storage),
      base?ollamaApi(base,'/api/tags',{fetcher}).then(response=>response.json()).catch(()=>null):null,
      base?ollamaApi(base,'/api/ps',{fetcher}).then(response=>response.json()).catch(()=>null):null
    ]);
    const records=new Map(disk.map(item=>[item.id,item]));
    for(const item of tags?.models||[]) {
      const id=item.name||item.model;
      if(!modelTag(id))continue;
      const diskId=[...records.keys()].find(key=>ollamaTag(key)===ollamaTag(id));
      const row=records.get(diskId);
      if(diskId&&diskId!==id)records.delete(diskId);
      records.set(id,{...row,id,tag:item});
    }
    const loaded=new Set((ps?.models||[]).map(item=>item.name||item.model));
    return [...records.values()].map(item=>{
      const failure=Object.hasOwn(data.ollamaFailures,item.id)?data.ollamaFailures[item.id]:null;
      const changing=base&&ollamaChanges.get(ollamaIdentity(base,item.id));
      const status=changing|| (base&&runtime.ollamaBusy(base,ollamaTag(item.id))?'generating':
        loaded.has(item.id)?'ready':item.tag||item.path?'installed':'unavailable');
      return {...item,tag:undefined,ownership:'ollama',name:item.id,engine:'ollama',status,source:'Ollama',
        bytes:item.bytes??item.tag?.size??null,error:failure&&!loaded.has(item.id)?'Ollama отклонила формат при последней попытке. Доступность других движков проверяется отдельно.':null,
        compatibleEngines:modelCompatibility({},data.engines,{}, {},!!failure&&!loaded.has(item.id)),
        meta:{format:item.tag?.details?.format||null,parameterLabel:item.tag?.details?.parameter_size||null,
          family:item.tag?.details?.family||null,quantization:item.tag?.details?.quantization_level||null},
        ...(item.path?{importable:true}:{}),busy:!!changing};
    });
  }
  async function detailsOllama(model) {
    const row=(await listOllama()).find(item=>item.id===model);
    if(!row)throw localError('Модель Ollama отсутствует.',404);
    const [meta,shown]=await Promise.all([row.path?ggufMetadata(row.path).catch(()=>null):null,
      localOllama()?ollamaApi(localOllama(),'/api/show',{body:{model},fetcher}).then(r=>r.json()).catch(()=>null):null]);
    const capabilities=Array.isArray(shown?.capabilities)?shown.capabilities:null;
    return {...row,compatibleEngines:modelCompatibility(meta||row.meta,data.engines,{}, {},!!row.error),meta:{...row.meta,...meta,...(capabilities?{images:capabilities.includes('vision'),
      tools:capabilities.includes('tools'),reasoning:capabilities.includes('thinking')}:{}),
      ...(shown?.model_info?.['general.parameter_count']?{parameters:shown.model_info['general.parameter_count']}:{})}};
  }
  async function snapshot({refresh=false}={}) {
    const storage=await ollamaLocation(refresh);
    const storageKey=JSON.stringify(storage);
    if(!refresh&&snapshotCache?.storageKey===storageKey&&Date.now()-snapshotCache.at<3200)return snapshotCache.value;
    if(snapshotPending)return snapshotPending;
    snapshotPending=(async()=>{
      await discover(false);
      const started=revision;
      const engines=await engineStatuses({refresh}), ollama=await listOllama(storage);
      const configured=Object.fromEntries(engines.map(item=>[item.id,{...data.engines[item.id],...item,
        hash:item.verified?data.engines[item.id]?.hash:null}]));
      discoveredEngines=configured;
      const models=await Promise.all(Object.values(data.models).map(async saved=>{
        const model=resolvedModel(saved,ollama,storage);
        const stats=await engineFiles(model), current=runtime.active(model.engine);
        const engine=engines.find(item=>item.id===model.engine);
        const lastOperation=engine.operation?.modelId===model.id?engine.operation:null;
        const status=!model.files.length||stats.some(item=>!item)?'unavailable':current?.modelId===model.id?
          current.state==='ready'&&engine.state==='degraded'?'degraded':current.leases?'generating':current.state:
          lastOperation?.state==='error'?'error':'installed';
        const duplicateOf=Object.values(data.models).find(item=>item.id!==model.id&&
          (model.hash&&item.hash===model.hash||model.files[0]&&samePath(model.files[0],item.files[0])))?.id||
          ollama.find(item=>item.hash&&item.hash===model.hash||item.path&&model.files[0]&&samePath(item.path,model.files[0]))?.id||null;
        return {...model,status,progress:current?.modelId===model.id&&current.child&&!current.readyAt?current.progress:null,
          lastTermination:lastOperation?.termination||null,
          bytes:stats.length&&stats.every(Boolean)?stats.reduce((n,item)=>n+item.size,0):model.bytes,
          runtimeTiming:runtimeTimings.get(model.id),runtimeContext:current?.child&&current.modelId===model.id?
            launchContextWindow(current.profile,current.api?.models?.find(item=>item.id===model.id)?.runtimeContext):null,
          duplicateOf,compatibleEngines:modelCompatibility(model.meta,configured,model.observed,model.loadFailures),
          error:['error','degraded'].includes(status)?engine.error||engine.lastLaunchError:
            status==='unavailable'?'Файл отсутствует или недоступен. Проверьте расположение.':null};
      }));
      const value={models,ollama,engines,selection:modelChoices(),directories:data.directories,primary:data.primary||join(directory,'local-gguf'),
        keepAlive:data.keepAlive,autoOllama:data.autoOllama,storage,storageOverride:data.ollamaDirectory,windows:process.platform==='win32'};
      if(started===revision)snapshotCache={at:Date.now(),value,storageKey};
      return value;
    })().finally(()=>{snapshotPending=null;});
    return snapshotPending;
  }
  async function rootFor(raw) {
    if(raw) {
      const root=(await checkedPath(raw,true)).path;
      if(insidePath(await ollamaStorage(),root))throw localError('Хранилище Ollama доступно только для чтения через импорт.');
      return root;
    }
    return ensureDirectory(directory,'local-gguf');
  }
  async function managedRoot(raw) {
    const root=await rootFor(raw||data.primary);
    if(raw&&!data.directories.some(dir=>samePath(dir,root)))throw localError('Сначала добавьте каталог хранилища.');
    return root;
  }
  async function artifacts(raw,{ollamaId,projector,cacheAlias}={}) {
    const origin=ollamaId?(await ollamaDisk()).find(item=>ollamaTag(item.id)===ollamaTag(ollamaId)):null;
    if(ollamaId&&!origin?.path)throw localError('Файл весов не найден в локальном хранилище Ollama.',404);
    const main=await checkedPath(origin?.path||raw);
    if (!origin&&!cacheAlias&&!/\.gguf$/iu.test(main.path))throw localError('Выберите GGUF-файл.');
    const files=await Promise.all((origin||cacheAlias?[main.path]:siblingsFor(main.path)).map(async path=>(await checkedPath(path)).path));
    const meta=await ggufSet(files);
    let vision=null;
    if(projector) {
      const info=await checkedPath(projector);
      const metadata=await ggufMetadata(info.path);
      if(metadata.architecture!=='clip'&&metadata.images!==true)throw localError('Файл не сообщает о поддержке мультимодального проектора.');
      if(files.some(path=>samePath(path,info.path)))throw localError('Выберите отдельный mmproj.');
      vision=info.path;
    }
    const linkedOllama=origin||insidePath(await ollamaStorage(),main.path);
    return {files,projector:vision,meta,ownership:linkedOllama?'ollama':'reference',
      source:origin?.id||(cacheAlias?'Кеш Hugging Face':'Импорт GGUF'),hash:origin?.hash||null,
      ...(origin?{ollamaId:origin.id}:{})};
  }
  async function sizeOf(paths) {
    return (await Promise.all(paths.map(path=>checkedPath(path)))).reduce((sum,item)=>sum+item.size,0);
  }
  async function makeOwned(record,root,{signal,progress}={}) {
    const folder=join(root,componentOf(record.id));
    const list=modelPaths(record);
    if(new Set(list.map(path=>basename(path).toLowerCase())).size!==list.length)throw localError('Имена файлов модели совпадают.');
    await mkdir(folder);
    const copied=[];
    try {
      const total=await sizeOf(list);
      await reserveSpace(root,total);
      let received=0;
      for(const path of list) {
        const source=await checkedPath(path), dest=join(folder,basename(path));
        copied.push(dest);
        const count=new Transform({transform(bytes,encoding,callback) {
          received+=bytes.length;progress?.(received,total,'Локальное копирование');callback(null,bytes);
        }});
        await pipeline(createReadStream(source.path),count,createWriteStream(dest,{flags:'wx'}),{signal});
      }
      return {...record,files:copied.slice(0,record.files.length),projector:record.projector?copied.at(-1):null,ownership:'managed',storageRoot:root};
    } catch(error) {
      for(const path of copied)await unlink(path).catch(()=>{});
      await rmdir(folder).catch(()=>{});
      throw error;
    }
  }
  async function register(raw, {root,mode='reference',name,engine,identity,signal,progress}={}) {
    signal?.throwIfAborted();
    const existing=Object.values(data.models).find(item=>samePath(item.files[0],raw.files[0])||
      raw.hash&&item.ownership==='ollama'&&item.hash===raw.hash||
      identity&&item.downloadIdentity===identity);
    if(existing&&(mode!=='copy'||existing.ownership==='managed'))return {id:existing.id,reused:true};
    const id='local-'+randomUUID(), selected=engine??chooseEngine(raw.meta);
    if(!['llama','prism'].includes(selected))throw localError('Для GGUF выберите сборку llama.cpp.');
    const display=label(name)||raw.meta.name||(raw.ownership==='ollama'?raw.source:basename(raw.files[0]));
    let model={...raw,id,name:display,engine:selected,auto:false,profileMode:'auto',profile:{},network:null,downloadIdentity:identity,
      bytes:await sizeOf([...raw.files,...(raw.projector?[raw.projector]:[])])};
    if(mode==='copy')model=await makeOwned(model,await managedRoot(root),{signal,progress});
    try {
      signal?.throwIfAborted();
      await change(next=>{
        next.models[id]=model;
        if(raw.ownership==='reference'&&!identity)rememberDirectory(next,dirname(raw.files[0]));
      });
    }
    catch(error) {
      if(mode==='copy')await removeOwned(model).catch(()=>{});
      throw error;
    }
    return {id,reused:false};
  }
  async function removeOwned(model) {
    if(!ownsPaths(model))throw localError('Модель не принадлежит управляемому хранилищу.',403);
    const root=await rootFor(model.storageRoot);
    for(const path of modelPaths(model)) {
      const item=await checkedPath(path).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(item?.links===1&&insidePath(root,item.path))await unlink(item.path);
    }
    await rmdir(join(root,componentOf(model.id))).catch(()=>{});
  }
  async function assertFree(model) {
    if(users.has(model.id))throw localError('Модель сейчас используется в чате.',409);
    const paths=modelPaths(model);
    for(const key of Object.keys(localEngines)) {
      const entry=runtime.active(key);
      if(entry?.child&&entry.paths.some(path=>paths.some(item=>samePath(item,path)))) {
        throw localError('Модель загружена в управляемый сервер. Сначала выгрузите её.',409);
      }
    }
    const external=app().providers.filter(provider=>adapterFor(provider)==='llamacpp'&&ollamaBaseFrom(provider.baseUrl));
    for(const key of ['llama','prism'])external.push({baseUrl:runtime.endpoint(key)});
    await Promise.all(external.map(async provider=>{
      const props=await fetcher(endpoint(provider.baseUrl.replace(/\/v1\/?$/u,''),'/props'),
        {headers:headersFor(provider),redirect:'error',signal:AbortSignal.timeout(850)})
        .then(response=>response.ok?response.json():null).catch(()=>null);
      if(typeof props?.model_path==='string'&&paths.some(path=>samePath(path,props.model_path))) {
        throw localError('Файл загружен во внешний llama-server. Выгрузите модель в этом сервере.',409);
      }
    }));
  }
  async function changeDisk(id,body,action) {
    if(body.confirm!==true)throw localError('Подтвердите изменение файлов.');
    const model=modelFor(id);
    if(mutating.has(id)||users.has(id))throw localError('Модель используется.',409);
    mutating.add(id);
    try {
      if(action==='remove'&&body.deleteFiles!==true) {
        const running=runtime.active(model.engine);
        if(running?.child&&running.modelId===id)throw localError('Выгрузите модель перед удалением записи.',409);
        await change(next=>{delete next.models[id];});return {removed:true};
      }
      await assertFree(model);
      if(!ownsPaths(model))throw localError('Можно изменять только принадлежащие приложению файлы.',403);
      const oldRoot=await rootFor(model.storageRoot), oldDir=join(oldRoot,componentOf(id));
      const ready=await checkedPath(oldDir,true).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(action==='move') {
        const root=await managedRoot(body.root);
        if(samePath(root,oldRoot))throw localError('Модель уже находится в выбранном каталоге.');
        const moved=await makeOwned(model,root);
        try {await change(next=>{next.models[id]=moved;});}
        catch(error){await removeOwned(moved).catch(()=>{});throw error;}
        try {await removeOwned(model);}
        catch { return {moved:true,warning:'Новая копия сохранена. Часть прежних файлов осталась по старому пути.'}; }
        return {moved:true};
      }
      const trash=ready?await mkdtemp(join(oldRoot,'.dabi-trash-')):null, renamed=[];
      try {
        if(trash)for(const path of modelPaths(model)) {
          const item=await checkedPath(path).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
          if(!item)continue;
          if(item.links!==1)throw localError('Файл связан с другой записью. Можно убрать только запись каталога.',409);
          const dest=join(trash,basename(path));
          await rename(item.path,dest);renamed.push([item.path,dest]);
        }
        await change(next=>{delete next.models[id];});
      } catch(error) {
        for(const [original,dest] of renamed.reverse())await rename(dest,original).catch(()=>{});
        throw error;
      } finally {
        if(trash) {
          if(!data.models[id])for(const [,dest] of renamed)await unlink(dest).catch(()=>{});
          await rmdir(trash).catch(()=>{});
        }
      }
      if(ready)await rmdir(ready.path).catch(()=>{});
      return {removed:true};
    } finally {mutating.delete(id);}
  }
  async function librarySpace() {
    const primary=data.primary||join(directory,'local-gguf');
    return Promise.all([...new Set([primary,...data.directories])].map(async path=>{
      const available=await checkedPath(path,true).catch(()=>null);
      const info=available?await statfs(available.path).catch(()=>null):
        path===primary&&!data.primary?await statfs(directory).catch(()=>null):null;
      return {path,free:info?info.bavail*info.bsize:null};
    }));
  }
  async function viewResources() {
    const status=await snapshot();
    const sample=await resources([directory,...data.directories,...status.models.flatMap(model=>model.files.slice(0,1))],
      status.engines.filter(engine=>engine.owner==='app'&&engine.pid).map(engine=>engine.pid));
    guard.observe(rememberHardware(sample));
    const locations=await librarySpace();
    const allocations=new Map();
    for(const item of status.ollama)if(item.bytes)allocations.set(item.path||item.id,item.bytes);
    for(const item of status.models)if(item.bytes&&item.status!=='unavailable') {
      const missing=await engineFiles(item);
      for(const info of missing.filter(Boolean))allocations.set(info.path,info.size);
    }
    return {...sample,guard:guard.view(),locations,bytes:[...allocations.values()].reduce((a,b)=>a+b,0),
      engines:status.engines.filter(engine=>engine.owner),models:[...status.models,...status.ollama].filter(model=>['ready','generating'].includes(model.status))};
  }
  async function engineStatuses({refresh=false}={}) {
    if(connections)return connections;
    if(!refresh&&statusCache?.revision===revision&&Date.now()-statusCache.at<2500)return statusCache.value;
    const started=revision;
    connections=Promise.all(Object.keys(localEngines).map(async key=>{
      const [state,record]=await Promise.all([runtime.status(key),previousLog(key)]);
      return {...state,lastLaunchError:record?.error||null,operation:state.operation||record?.operation||null};
    })).then(value=>{
      statusCache={at:Date.now(),revision:started,value};return value;
    }).finally(()=>{connections=null;});
    return connections;
  }
  async function refreshChatConnections() {
    if(connections){await connections;return;}
    if(statusCache?.revision===revision&&Date.now()-statusCache.at<2500)return;
    await Promise.all(['llama','prism'].map(key=>runtime.status(key)));
  }
  async function discover(force=true) {
    if(discovering)return discovering;
    if(!force&&Date.now()-detectedAt<25000)return;
    discovering=(async()=>{
      const installed=await findEngines().catch(error=>{
        onDiagnostic('discovery','LOCAL_RUNTIME_DETECT',error.message);
        return {};
      });
      await Promise.all(Object.entries(installed).map(async ([key,path])=>{
        const previous=data.engines[key];
        if(previous?.path&&(!previous.detected||previous.hash&&samePath(previous.path,path)))return;
        const info=await inspectEngine(key,path).then(result=>({...result,error:null}),error=>({
          path,error:safeDiagnostic(error.message),hash:null,version:null,flags:[],choices:{}
        }));
        await runtime.configure(key,async()=>{
          const current=data.engines[key];
          if(current?.path!==previous?.path||current?.hash!==previous?.hash||current?.detected!==previous?.detected)return;
          await change(next=>{next.engines[key]={...next.engines[key],...info,detected:true};});
        }).catch(error=>onDiagnostic(key,'LOCAL_RUNTIME_DETECT',error.message));
      }));
      detectedAt=Date.now();
    })().finally(()=>{discovering=null;});
    return discovering;
  }
  async function invoke(body) {
    const action=body?.action;
    if(action==='model-memory-state'||action==='model-memory')return modelMemory(body,action==='model-memory');
    if(action==='guard-settings') {
      await change(next=>{next.guard=guardSettings(body.settings,totalmem(),vramTotal);});
      runtime.rescheduleIdle();
      void guard.tick().catch(()=>{});
      return {saved:true};
    }
    if(action==='engine-clear-cache') {
      const key=engineKey(body.engine), result=await runtime.eraseSlots(key);
      guard.record('Очищены слоты '+localEngines[key].name+' · '+result.tokens+' токенов.');
      return result;
    }
    if(action==='detect'){await discover();return snapshot({refresh:true});}
    if(action==='catalog-refresh')return snapshot({refresh:true});
    if(action==='scan-start')return startDiscovery(body);
    if(action==='scan-stop'){discovery.stop(body.id);return {stopped:true};}
    if(action==='scan-pause'){discovery.pause(body.id);return {paused:true};}
    if(action==='scan-resume'){discovery.resume(body.id);return {resumed:true};}
    if(action==='scan-import')return serialize(()=>importDiscovered(body));
    if(action==='ollama-storage') {
      const value=body.path?(await checkedPath(body.path,true)).path:null;
      if(value&&!(await checkedPath(join(value,'manifests'),true).catch(()=>null)))throw localError('В папке Ollama отсутствует каталог manifests.');
      await change(next=>{next.ollamaDirectory=value;});
      return snapshot({refresh:true});
    }
    if(action==='profile-recommend') {
      let model=await launchModel(modelFor(body.id));
      const key=engineKey(body.engine||model.engine);
      const input=body.values??(body.context!==undefined?{...model.profile,context:body.context}:model.profile);
      const profile=cleanLaunchProfile(input||{},data.engines[key],model.meta);
      const profileMode=body.profileMode==='advanced'?'advanced':'auto';
      model={...model,engine:key,bytes:await sizeOf(modelPaths(model)),profile,profileMode};
      const sample=await sampleOwned(true);
      const entry=runtime.active(key);
      const released=sample.processes.find(row=>row.pid===entry?.child?.pid);
      const {model:effective,forecast,alternatives,selected,selectionReason,requestedContext}=
        await planLaunch(model,key,sample,{released,preview:true});
      let admissionError;
      try {guard.preflight(sample,reservedForecast(forecast),{released,recordEvent:false});}
      catch(error){admissionError=error.message;}
      return {profile:effective.profile,forecast,alternatives,selected,selectionReason,requestedContext,admissionError,
        ...(alternatives?{available:{ram:sample.ram.available,commit:sample.commit?.limit-sample.commit?.used,
          vram:sample.gpus[0]?.free},reserve:settings()}:{})};
    }
    if(action==='relink')return serialize(async()=>{
      const previous=modelFor(body.id);
      if(previous.ownership==='ollama')throw localError('Обновите расположение хранилища Ollama.');
      if((await engineFiles(previous)).every(Boolean))throw localError('Файл уже доступен по сохранённому пути.',409);
      await assertFree(previous);
      const raw=await artifacts(body.path,{projector:body.projector});
      if(raw.meta.architecture!==previous.meta.architecture||previous.meta.name&&raw.meta.name&&raw.meta.name!==previous.meta.name) {
        throw localError('Выбранный файл сообщает другое имя или архитектуру.');
      }
      const bytes=await sizeOf([...raw.files,...(raw.projector?[raw.projector]:[])]);
      await change(next=>{
        next.models[previous.id]={...previous,...raw,bytes,storageRoot:null,observed:undefined,loadFailures:undefined};
        rememberDirectory(next,dirname(raw.files[0]));
      });
      return {id:previous.id};
    });
    if(action==='pick')return {path:await picker(body.kind,{report:detail=>onDiagnostic('picker','LOCAL_MODEL_PICKER',detail)})};
    if(action==='engine-verify') {
      const key=engineKey(body.engine);
      if(body.confirm!==true)throw localError('Подтвердите запуск проверки исполняемого файла.');
      return runtime.configure(key,async()=>{
        const info=await inspectEngine(key,body.path||data.engines[key]?.path);
        await change(next=>{next.engines[key]={...next.engines[key],...info,pending:false,detected:false,error:null};});
        return {version:info.version};
      });
    }
    if(action==='engine-settings') {
      const key=engineKey(body.engine), config=engineNetwork(body);
      return runtime.configure(key,async()=>{
        await change(next=>{next.engines[key]={...next.engines[key],...config};});
        return config;
      });
    }
    if(['engine-start','engine-restart','engine-stop','engine-check','engine-log'].includes(action)) {
      const key=engineKey(body.engine);
      if(action==='engine-check'){
        await discover(false);
        const state=await runtime.status(key,true,{refresh:true});
        invalidate();
        return state;
      }
      if(action==='engine-log'){
        const log=runtime.log(key);
        const saved=await previousLog(key);
        const stored=await readFile(logFile(key),'utf8').then(JSON.parse).catch(()=>null);
        return {log:log||saved?.log||'',error:saved?.error||null,operation:saved?.operation||null,
          operations:stored?.operations||[]};
      }
      if(action==='engine-stop') {await runtime.stop(key);invalidate();return {stopped:true};}
      await discover(false);
      const model=key==='ollama'?null:await launchModel(modelFor(body.id));
      if(model&&model.engine!==key)throw localError('Модель настроена для другого движка.');
      if(key==='ollama'&&await runtime.probe(key,runtime.endpoint(key)).then(state=>state.ok)&&!runtime.active(key)?.child) {
        throw localError('Доступен внешний Ollama. My AI Hub не управляет его процессом.',409);
      }
      const release=model?protect(model):null;
      try {await launchWithFeedback(action==='engine-start'?'start':'restart',key,model);return {ready:true};}
      finally{release?.();invalidate();}
    }
    if(action==='engine-releases') {
      const key=engineKey(body.engine), disk=await resources([directory]);
      const options=await releaseAssets(key,{nvidia:disk.gpus.some(gpu=>typeof gpu.driver==='string'&&Number(gpu.driver)>=551.61)});
      releases.set(key,{options,expires:Date.now()+15*60000});
      return {releases:options.map(({assets,...item})=>({...item,verified:assets.every(asset=>asset.sha256)}))};
    }
    if(action==='engine-install') {
      const key=engineKey(body.engine), listing=releases.get(key);
      const build=listing?.expires>Date.now()?listing.options.find(item=>item.id===body.release):null;
      if(!build||body.confirm!==true)throw localError('Подтвердите загрузку выбранной официальной сборки.');
      if(data.engines[key]?.hash||data.engines[key]?.pending||runtime.active(key)?.child||
        (await detectEnginePaths())[key])throw localError('Движок уже найден. Сначала проверьте установленную копию.',409);
      const root=await ensureDirectory(directory,'local-engines');
      return engineDownload(jobs,root,key,build,async(installation,version)=>{
        const fileName=localEngines[key].exe+'.exe';
        const candidates=[join(installation,fileName),join(installation,'bin',fileName)];
        const info=(await Promise.all(candidates.map(path=>validateEnginePath(key,path).catch(()=>null)))).find(Boolean);
        if(!info)throw localError('В портативной сборке не найден ожидаемый исполняемый файл.');
        await change(next=>{
          if(next.engines[key]?.hash||next.engines[key]?.pending)throw localError('Движок уже настроен во время установки.',409);
          next.engines[key]={...next.engines[key],path:info.path,version,pending:true};
        });
        return {engine:key,pending:true};
      });
    }
    if(action==='storage-add'||action==='storage-primary'||action==='storage-remove') {
      const saved=action==='storage-remove'&&typeof body.path==='string'&&data.directories.find(path=>samePath(path,body.path));
      const root=saved||await rootFor(body.path);
      await change(next=>{
        if(action==='storage-remove') {
          next.directories=next.directories.filter(path=>!samePath(path,root));
          if(next.primary&&samePath(next.primary,root))next.primary=null;
        } else {
          if(!next.directories.some(path=>samePath(path,root)))next.directories.push(root);
          if(action==='storage-primary')next.primary=root;
        }
      });
      return {root};
    }
    if(action==='scan')return {paths:await scanGguf(body.path)};
    if(action==='inspect')return ggufMetadata((await checkedPath(body.path)).path);
    if(action==='inspect-file')return discoveryRow(await inspectDiscoveredFile({path:body.path,source:'Выбранный файл'}));
    if(action==='import') {
      const importCall=async(extra={})=>register(await artifacts(body.path,{ollamaId:body.ollamaId,projector:body.projector}),{...body,...extra});
      if(body.mode==='copy')return jobs.add('copy:'+(body.ollamaId||body.path),'Копирование GGUF',async({signal,progress})=>{
        signal.throwIfAborted();progress(0,null,'Локальное копирование');return serialize(()=>importCall({signal,progress}));
      });
      return serialize(importCall);
    }
    if(action==='profile'||action==='command'||action==='saved-command'||action==='launch-context') {
      const model=modelFor(body.id);
      const selected=engineKey(action==='saved-command'?model.engine:body.engine||model.engine);
      if(selected==='ollama')throw localError('Для GGUF нужен профиль llama.cpp.');
      if(selected==='llama'&&privateQuant(model.meta.quantization)) {
        throw localError('Для этого формата весов выберите сборку Prism ML.');
      }
      const engine=data.engines[selected];
      const saved=action==='saved-command';
      const profile=cleanLaunchProfile(saved?model.profile||{}:action==='launch-context'?{...model.profile,context:body.context}:body.values||{},engine,model.meta);
      const network=saved||action==='launch-context'?model.network:body.network?engineNetwork(body.network):null;
      const profileMode=saved?model.profileMode:action!=='launch-context'&&body.profileMode==='auto'?'auto':'advanced';
      const next={...model,engine:selected,profile,profileMode,network,auto:saved||action==='launch-context'?model.auto:body.auto!==false};
      if(action==='command'||saved) {
        const sample=await sampleOwned();
        let linked=await launchModel(next);
        linked={...linked,bytes:await sizeOf(modelPaths(linked))};
        const entry=runtime.active(selected);
        const released=sample.processes.find(row=>row.pid===entry?.child?.pid);
        const {model:effective,forecast}=await planLaunch(linked,selected,sample,{released});
        if(!engine?.path)throw localError('Сначала проверьте исполняемый файл движка в настройках.');
        const slots=engine.flags.includes('--slot-save-path')?await canonicalSlotPath(join(directory,'llama-slots')):null;
        return {...llamaLaunchCommand(engine.path,effective,engine,runtime.network(selected,next),slots),
          forecast,profile:effective.profile,profileMode,saved};
      }
      if(mutating.has(model.id))throw localError('Дождитесь изменения файлов модели.',409);
      if(selected!==model.engine&&runtime.active(model.engine)?.child&&runtime.active(model.engine).modelId===model.id) {
        throw localError('Выгрузите модель перед сменой движка.',409);
      }
      const savedProfile={id:model.id,engine:selected,profile,profileMode,network,auto:next.auto};
      await change(state=>{
        if(!state.models[model.id])throw localError('Локальная модель отсутствует в каталоге.',404);
        state.models[model.id]={...state.models[model.id],...savedProfile};
      });
      return {saved:true,model:savedProfile};
    }
    if(action==='move'||action==='remove')return serialize(()=>changeDisk(body.id,body,action));
    if(action==='hash') {
      const model=modelFor(body.id);
      if(model.hash)return {hash:model.hash};
      if(model.files.length!==1)throw localError('У многокомпонентной модели контрольные суммы считаются отдельно при скачивании.');
      return jobs.add('hash:'+model.id,'SHA-256 · '+model.name,async({signal})=>{
        const release=protect(model);
        try{
          const hash=await sha256File((await checkedPath((await launchModel(model)).files[0])).path,signal,64*1024**2);
          await change(next=>{next.models[model.id].hash=hash;});return {hash};
        }finally{release();}
      });
    }
    if(action==='hf-files'||action==='hf-download') {
      const token=typeof body.token==='string'&&/^[a-zA-Z\d_-]{1,300}$/u.test(body.token)?body.token:'';
      const catalog=await huggingFaceFiles({url:body.url,token},fetcher);
      if(action==='hf-files')return catalog;
      if(body.confirm!==true)throw localError('Подтвердите скачивание выбранных весов.');
      if(body.commit!==catalog.commit)throw localError('Репозиторий изменился. Обновите список файлов.',409);
      const selection=hfSelection(catalog,body.file,body.projector), first=selection.entries[0];
      const identity=catalog.repo+'@'+catalog.commit+':'+selection.entries.map(item=>item.name).join(',');
      const imported=Object.values(data.models).find(item=>item.downloadIdentity===identity||
        selection.entries.length===1&&first.sha256&&item.hash===first.sha256);
      if(imported&&(await engineFiles(imported)).every(Boolean))return {id:imported.id,reused:true};
      if(selection.entries.length===1&&first.sha256) {
        const external=(await ollamaDisk()).find(item=>item.hash===first.sha256&&item.path);
        if(external)return serialize(async()=>{
          const result=await register(await artifacts(null,{ollamaId:external.id}),{identity});
          return {...result,reused:true};
        });
      }
      const root=await managedRoot(body.root);
      return hfDownload(jobs,root,catalog,selection,token,({staging,names})=>serialize(async()=>{
        const files=names.map(name=>join(staging,name)), projector=selection.projector?files.pop():null;
        const meta=await ggufSet(files);
        const id='local-'+randomUUID(), destination=join(root,componentOf(id));
        if(projector)await ggufMetadata(projector);
        const bytes=await sizeOf([...files,...(projector?[projector]:[])]);
        await rename(staging,destination);
        const model={id,files:files.map(path=>join(destination,basename(path))),projector:projector?join(destination,basename(projector)):null,
          name:meta.name||basename(files[0]),meta,bytes,hash:files.length===1&&!projector?first.sha256:null,engine:chooseEngine(meta),
          profile:{},auto:false,profileMode:'auto',source:'Hugging Face · '+catalog.repo,ownership:'managed',storageRoot:root,downloadIdentity:identity};
        try {await change(next=>{next.models[id]=model;});}
        catch(error){await rename(destination,staging).catch(()=>{});throw error;}
        return {id};
      }));
    }
    if(action==='job-cancel'){jobs.cancel(body.id);return {cancelled:true};}
    if(action==='job-discard'){if(body.confirm!==true)throw localError('Подтвердите удаление незавершённой загрузки.');await jobs.discard(body.id);return {discarded:true};}
    if(action==='ollama-settings') {
      const keep=body.keepAlive;
      if(keep!==null&&(!Number.isInteger(keep)||keep<0||keep>86400))throw localError('Keep Alive должен быть от 0 до 86400 секунд.');
      await change(next=>{next.keepAlive=keep;next.autoOllama=body.auto===true;});
      return {saved:true};
    }
    if(action==='ollama-info')return detailsOllama(body.model);
    if(['ollama-pull','ollama-load','ollama-unload','ollama-delete'].includes(action)) {
      const model=body.model,base=localOllama();
      if(!modelTag(model)||!base)throw localError('Укажите ID модели и подключите локальную Ollama.');
      if(body.confirm!==true)throw localError('Подтвердите операцию с Ollama.');
      if(action!=='ollama-pull'&&!(await listOllama()).some(item=>item.id===model))throw localError('Модель отсутствует в локальном каталоге.',404);
      if(action==='ollama-pull')return jobs.add('ollama:'+base+':'+model,'Ollama · '+model,async({signal,progress})=>{
        const release=claimOllama(base,model,'downloading');
        try {
        const response=await ollamaApi(base,'/api/pull',{body:{model,stream:true},signal,fetcher});
        const layers=new Map();let pending='',done=false;
        const decoder=new TextDecoder();
        for await(const chunk of response.body) {
          pending+=decoder.decode(chunk,{stream:true});
          let newline;while((newline=pending.indexOf('\n'))>=0) {
            const line=pending.slice(0,newline);pending=pending.slice(newline+1);
            if(!line.trim())continue;
            const row=JSON.parse(line);
            if(row.error)throw localError(String(row.error).slice(0,400),502);
            if(row.digest&&Number.isSafeInteger(row.total))layers.set(row.digest,[Math.min(row.completed||0,row.total),row.total]);
            const sums=[...layers.values()].reduce(([got,total],[bytes,length])=>[got+bytes,total+length],[0,0]);
            progress(sums[0],sums[1]||null,row.status||'Ollama');
            done||=row.status==='success';
          }
          if(pending.length>1048576)throw localError('Ollama вернула слишком большой пакет прогресса.',502);
        }
        if(!done)throw localError('Ollama не подтвердила установку.',502);
        await change(next=>{delete next.ollamaFailures[model];});
        return {model};
        }finally{release();}
      });
      if(action==='ollama-delete') {
        const release=claimOllama(base,model,'installed');
        try {
        const state=await (await ollamaApi(base,'/api/ps',{fetcher})).json();
        if(state.models?.some(item=>(item.name||item.model)===model))throw localError('Модель загружена. Сначала выгрузите её.',409);
        const owned=(await ollamaDisk()).find(item=>item.id===model);
        if(owned?.path&&Object.values(data.models).some(item=>item.files.some(path=>samePath(path,owned.path)))) {
          throw localError('Этот blob используется в GGUF-каталоге My AI Hub.',409);
        }
        const response=await fetcher(base+'/api/delete',{method:'DELETE',redirect:'error',signal:AbortSignal.timeout(15000),
          headers:{'Content-Type':'application/json'},body:JSON.stringify({model})});
        if(!response.ok)throw localError('Ollama отказала в удалении · HTTP '+response.status,502);
        await change(next=>{delete next.ollamaFailures[model];});
        return {removed:true};
        }finally{release();}
      }
      return jobs.add('ollama:'+base+':'+model,'Ollama · '+model,async({signal,progress})=>{
        progress(0,null,action==='ollama-unload'?'Выгрузка из памяти':'Загрузка в память');
        await setOllamaMemory(base,model,action==='ollama-load',signal);
        return {model};
      });
    }
    throw localError('Неизвестная операция локального менеджера.');
  }
  async function useStandardOllamaAddress() {
    if(!data.engines.ollama?.port)return;
    await runtime.configure('ollama',()=>change(next=>{delete next.engines.ollama.host;delete next.engines.ollama.port;}));
  }
  return {snapshot,refreshChatConnections,resources:viewResources,jobs:jobs.list,invoke,modelChoices,providerFor,observe,useStandardOllamaAddress,
    discovery:()=>discovery.view(!discovery.active()),drives:listDrives,librarySpace,
    guardStatus:()=>{const {level,reasons,history}=guard.view();return {level,reasons,lastEvent:history[0]};},
    leaseChat,recordRuntimeTurn,recordOllamaFailure,ollamaBase,knownOllama,keepAlive:()=>data.keepAlive,
    async shutdown(){
      clearInterval(guardTimer);
      discovery.stop(discovery.view(false)?.id);
      await runtime.shutdown();
      while(logWrites.size)await Promise.all(logWrites.values());
    }};
}
