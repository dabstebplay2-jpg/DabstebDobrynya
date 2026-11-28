import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,mkdtemp,readFile,rename,rmdir,statfs,unlink} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {totalmem} from 'node:os';
import {promisify} from 'node:util';
import {adapterFor,endpoint,headersFor} from './providers.mjs';
import {cleanLaunchProfile,createEngineRuntime,detectEnginePaths,engineNetwork,llamaArguments,
  localEngines,ollamaApi,probeEngine,validateEnginePath} from './local-engines.mjs';
import {downloadJobs,engineDownload,ensureDirectory,hfDownload,hfSelection,huggingFaceFiles,releaseAssets,reserveSpace} from './local-downloads.mjs';
import {resourceSampler} from './local-resources.mjs';
import {adaptiveProfile,createResourceGuard,forecastModel,guardSettings} from './resource-guard.mjs';
import {checkedPath,ggufMetadata,insidePath,localError,ollamaFiles,ollamaModelsRoot,samePath,
  scanGguf,sha256File,siblingsFor} from './local-weights.mjs';

const exec=promisify(execFile), managedId=/^local-[a-f0-9-]{36}$/u;
const unsupported=/unsupported tensor|unknown model architecture|unsupported GGUF|unsupported model architecture/iu;
const modelTag=tag=>typeof tag==='string'&&tag.length<=255&&/^[\w./:-]+$/u.test(tag)&&!tag.split('/').includes('..');
const privateQuant=quant=>['PQ2_0','PQ1_0','PTQ1_0'].includes(quant);
const initials=()=>({directories:[],primary:null,engines:{},models:{},ollamaFailures:{},keepAlive:null,autoOllama:false});
const componentOf=id=>'dabi-'+id;
const label=value=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,150):null;

async function nativePicker(kind) {
  if(process.platform!=='win32'||!['engine','weights','folder'].includes(kind)) throw localError('Введите путь вручную.');
  const powershell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const {stdout}=await exec(powershell,['-NoProfile','-STA','-File',fileURLToPath(new URL('./local-model-picker.ps1',import.meta.url)),
    '-Kind',kind],{windowsHide:true,shell:false,timeout:180000,maxBuffer:65536});
  return JSON.parse(stdout.trim());
}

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

export async function localModelManager({directory,write,app,fetcher=fetch,onGuardEvent}) {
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
  const activeRequests=new Map(), lastMeasurements=new Map(), clearedSlots=new WeakSet(), ollamaReservations=new Map(), launchReservations=new Map();
  let admission=Promise.resolve(), vramTotal;
  const admit=operation=>{
    const next=admission.catch(()=>{}).then(operation);admission=next;return next;
  };
  const settings=()=>guardSettings(data.guard,totalmem(),vramTotal);
  const owned=()=>Object.keys(localEngines).flatMap(key=>{
    const entry=runtime.active(key);return entry?.child?[[key,entry]]:[];
  });
  const rememberHardware=sample=>{
    const total=Math.max(0,...sample.gpus.map(gpu=>gpu.total||0));if(total>0)vramTotal=total;
    return sample;
  };
  const sampleOwned=(fresh=false)=>resources([],owned().map(([,entry])=>entry.child.pid),fresh).then(rememberHardware);
  const guard=createResourceGuard({settings,sample:sampleOwned,report:onGuardEvent,reclaim});
  const forecastKey=(model,engine)=>JSON.stringify([model.id,engine?.hash,model.profile]);
  const runtime=createEngineRuntime({settings:key=>data.engines[key],app,fetcher,prepareLaunch,
    slotDirectory:()=>ensureDirectory(directory,'llama-slots'),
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
    if(owned().length||activeRequests.size||guard.view().level!=='normal')void guard.tick().catch(()=>{});
  },4500).unref();
  const releases=new Map(), infoCache=new Map();
  let snapshotCache, snapshotPending, discovering, detected, weightSuggestions;
  const invalidate=()=>{snapshotCache=null;};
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
    if(!settings().enabled)return null;
    return admit(async()=>{
      const before=await sampleOwned(true), prepared=launchForecast(model,key,before);
      const proc=before.processes.find(row=>row.pid===current?.child?.pid);
      guard.preflight(before,reservedForecast(prepared.forecast),{released:proc});
      if(prepared.forecast)launchReservations.set(key,prepared.forecast);
      return {...prepared,verify:async()=>guard.preflight(await sampleOwned(true),reservedForecast(prepared.forecast,key)),
        release:()=>launchReservations.delete(key)};
    });
  }
  async function reclaim({config,level,record}) {
    const pressure=['pressure','both'].includes(config.policy)&&level!=='normal';
    const idle=['idle','both'].includes(config.policy)&&config.idle>0;
    const entries=owned().filter(([,entry])=>entry.state==='ready');
    const unused=entries.filter(([key])=>!runtime.busy(key)).sort((a,b)=>a[1].lastUsed-b[1].lastUsed);
    for(const [key,entry] of unused) {
      const elapsed=Date.now()-entry.lastUsed;
      if(!pressure&&!(idle&&elapsed>=config.idle*1000))continue;
      if(key==='ollama'&&[...ollamaChanges.keys()].some(value=>value.startsWith(entry.base+'\n')))continue;
      try {
        // Give slot erasure a chance to release optional context before evicting weights under warning pressure.
        if(pressure&&level==='warning'&&key!=='ollama'&&!clearedSlots.has(entry)) {
          clearedSlots.add(entry);
          const result=await runtime.eraseSlots(key).catch(()=>null);
          if(result?.tokens){record('Очищены слоты '+localEngines[key].name+' · '+result.tokens+' токенов.');return;}
        }
        await runtime.stop(key);
        invalidate();
        record('Управляемый '+localEngines[key].name+' остановлен '+(pressure?'из-за дефицита памяти.':'после простоя.'));
        return;
      } catch(error){if(error.status!==409)throw error;}
    }
    if(!pressure||level!=='critical'||!config.cancelActive)return;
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
      const row=loaded?.models?.find(item=>[item.name,item.model].includes(model));
      if(row&&(!context||!row.context_length||context<=row.context_length))return ()=>{};
      const item=catalog?.models?.find(record=>[record.name,record.model].includes(model));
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
    return data.engines.ollama?.port?runtime.endpoint('ollama'):original;
  }
  const localOllama=()=>ollamaBaseFrom(ollamaBase());
  const knownOllama=()=>!!localOllama()&&(!!runtime.active('ollama')?.child||
    !!data.engines.ollama?.hash&&localOllama()===ollamaBaseFrom(runtime.endpoint('ollama')));
  const ollamaStorage=()=>checkedPath(ollamaModelsRoot(),true).then(info=>info.path,()=>ollamaModelsRoot());
  const ollamaIdentity=(base,model)=>base+'\n'+model;
  function claimOllama(base,model,state) {
    const key=ollamaIdentity(base,model);
    if(ollamaChanges.has(key)||runtime.ollamaBusy(base,model))throw localError('Модель используется. Дождитесь окончания операции.',409);
    ollamaChanges.set(key,state);
    invalidate();
    return ()=>{ollamaChanges.delete(key);invalidate();};
  }
  const ownsPaths=model=>model.ownership==='managed'&&model.storageRoot&&
    [...model.files,...(model.projector?[model.projector]:[])].every(path=>samePath(dirname(path),join(model.storageRoot,componentOf(model.id))));
  const modelPaths=model=>[...model.files,...(model.projector?[model.projector]:[])];
  const chooseEngine=meta=>privateQuant(meta.quantization)||data.engines.prism?.hash&&!data.engines.llama?.hash?'prism':'llama';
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
  function modelChoices() {
    return Object.values(data.models).map(model=>({id:model.id,name:model.name,
      provider:localEngines[model.engine].name,auto:model.auto,unavailable:model.unavailable||false}));
  }
  function providerFor(id) {
    if(!managedId.test(id||''))return null;
    const model=modelFor(id), entry=runtime.active(model.engine);
    const online=entry?.child&&entry.modelId===id;
    const capabilities={text:true,tools:model.observed?.tools,reasoning:model.observed?.reasoning,
      imageInput:model.observed?.imageInput??(model.projector?null:false)};
    return {id,name:localEngines[model.engine].name,modelName:model.name,adapter:'llamacpp',baseUrl:online?entry.base:runtime.endpoint(model.engine,model),
      apiKey:online?entry.apiKey:null,managerModel:id,online:!!online,timeoutSeconds:300,
      configuredContext:Math.floor((model.profile?.context||4096)/(model.profile?.parallel||1)),launchContext:model.profile?.context||4096,
      catalog:[{id,name:model.name,runtimeContext:online?model.observed?.runtimeContext:null,
        ...(model.meta.context?{contextWindow:model.meta.context}:{}),capabilities,reasoning:model.observed?.control||{}}]};
  }

  async function observe(modelId,record) {
    const model=data.models[modelId];
    if(!model||!record)return;
    const observed={...model.observed};
    for(const key of ['tools','reasoning','imageInput']) {
      if(typeof record.capabilities?.[key]==='boolean')observed[key]=record.capabilities[key];
    }
    if(record.reasoning?.control)observed.control=record.reasoning;
    if(!observed.tested)observed.tested=model.engine;
    if(record.runtimeContext)observed.runtimeContext=record.runtimeContext;
    if(JSON.stringify(observed)===JSON.stringify(model.observed))return;
    await change(next=>{if(next.models[modelId])next.models[modelId].observed=observed;});
  }

  async function recordOllamaFailure(model,message) {
    if (!modelTag(model)||!unsupported.test(message)||Object.hasOwn(Object.prototype,model)||data.ollamaFailures[model]===message) return;
    await change(next=>{next.ollamaFailures[model]=String(message).slice(0,400);});
  }

  async function leaseChat(input) {
    if(input.kind==='api'&&managedId.test(input.providerId||'')) {
      const model=modelFor(input.providerId);
      if(input.model!==model.id)throw localError('Выберите модель из каталога My AI Hub.');
      const release=protect(model);
      try {
        const current=runtime.active(model.engine);
        if (model.auto===false&&(!current?.child||current.state!=='ready'||current.modelId!==model.id)) {
          throw localError('Запустите модель вручную в менеджере локальных моделей.',409);
        }
        if(current?.child&&current.modelId===model.id&&settings().enabled) {
          const state=guard.view();
          if(state.level==='critical')guard.preflight(await sampleOwned(),null);
        }
        const lease=await runtime.retain(model.engine,model);
        invalidate();
        return {provider:providerFor(model.id),...guardedLease(model.engine,()=>{lease.release();release();})};
      } catch(error) { release();invalidate();throw error; }
    }
    if(input.kind!=='ollama')return null;
    if(Object.hasOwn(data.ollamaFailures,input.model))throw localError('Ollama не загрузила эту модель: '+data.ollamaFailures[input.model],409);
    if(ollamaChanges.has(ollamaIdentity(localOllama(),input.model)))throw localError('С моделью выполняется операция в Ollama.',409);
    if(data.autoOllama&&data.engines.ollama?.hash&&ollamaBaseFrom(app().ollama)) {
      const base=localOllama();
      const available=await runtime.probe('ollama',base);
      if(!available.ok) {
        const lease=await runtime.retain('ollama');
        try {
          const releaseLoad=await admitOllama(localOllama(),input.model,input.context);
          const releaseModel=runtime.retainOllama(localOllama(),input.model);
          invalidate();
          return guardedLease('ollama',()=>{releaseModel();releaseLoad();lease.release();});
        } catch(error){lease.release();throw error;}
      }
    }
    const releaseLoad=knownOllama()?await admitOllama(localOllama(),input.model,input.context):()=>{};
    const releaseModel=runtime.retainOllama(localOllama()||ollamaBase(),input.model);
    return guardedLease('ollama',()=>{releaseModel();releaseLoad();},!!runtime.active('ollama')?.child);
  }
  async function listOllama() {
    const base=localOllama();
    const [disk,tags,ps]=await Promise.all([
      ollamaFiles(),
      base?ollamaApi(base,'/api/tags',{fetcher}).then(response=>response.json()).catch(()=>null):null,
      base?ollamaApi(base,'/api/ps',{fetcher}).then(response=>response.json()).catch(()=>null):null
    ]);
    const records=new Map(disk.map(item=>[item.id,item]));
    for(const item of tags?.models||[]) {
      const id=item.name||item.model;
      if(!modelTag(id))continue;
      records.set(id,{...records.get(id),id,tag:item});
    }
    const loaded=new Set((ps?.models||[]).map(item=>item.name||item.model));
    return [...records.values()].map(item=>{
      const failure=Object.hasOwn(data.ollamaFailures,item.id)?data.ollamaFailures[item.id]:null;
      const changing=base&&ollamaChanges.get(ollamaIdentity(base,item.id));
      const status=changing|| (failure?'incompatible':base&&runtime.ollamaBusy(base,item.id)?'generating':
        loaded.has(item.id)?'ready':item.tag?'installed':item.path?'installed':'unavailable');
      return {...item,tag:undefined,ownership:'ollama',name:item.id,engine:'ollama',status,source:'Ollama',
        bytes:item.bytes??item.tag?.size??null,error:failure,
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
    return {...row,meta:{...row.meta,...meta,...(capabilities?{images:capabilities.includes('vision'),
      tools:capabilities.includes('tools'),reasoning:capabilities.includes('thinking')}:{}),
      ...(shown?.model_info?.['general.parameter_count']?{parameters:shown.model_info['general.parameter_count']}:{})}};
  }
  async function findWeights() {
    const roots=[...new Set([join(directory,'local-gguf'),...data.directories])].slice(0,12);
    const files=Object.values(data.models).flatMap(model=>model.files);
    const key=JSON.stringify([roots,files]);
    if(weightSuggestions?.key===key&&Date.now()-weightSuggestions.at<25000)return weightSuggestions.value;
    const paths=(await Promise.all(roots.map(path=>scanGguf(path,{limit:12,depth:2}).catch(()=>[])))).flat();
    const options=[...new Set(paths)].filter(path=>!files.some(file=>samePath(file,path))&&
      !/(?:mmproj|-(?!00001)\d{5}-of-\d{5})[^\\/]*\.gguf$/iu.test(basename(path))).slice(0,12);
    const value=(await Promise.all(options.map(async path=>{
      const meta=await ggufMetadata(path).catch(()=>null);
      return meta?.architecture?{path,name:meta.name||basename(path),engine:chooseEngine(meta)}:null;
    }))).filter(Boolean);
    weightSuggestions={key,at:Date.now(),value};return value;
  }
  async function snapshot() {
    if(snapshotCache&&Date.now()-snapshotCache.at<3200)return snapshotCache.value;
    if(snapshotPending)return snapshotPending;
    snapshotPending=(async()=>{
      if(!detected||Date.now()-detected.at>25000)detected={at:Date.now(),value:detectEnginePaths().catch(()=>({}))};
      const [ollama,engines,found,suggestions]=await Promise.all([listOllama(),Promise.all(Object.keys(localEngines).map(key=>runtime.status(key))),
        detected.value,findWeights()]);
      for(const engine of engines)if(!engine.path&&found[engine.id]){engine.path=found[engine.id];engine.pending=true;}
      const models=await Promise.all(Object.values(data.models).map(async model=>{
        const stats=await engineFiles(model), current=runtime.active(model.engine);
        const status=stats.some(item=>!item)?'unavailable':current?.modelId===model.id?
          current?.leases?'generating':current.state:'installed';
        const duplicateOf=Object.values(data.models).find(item=>item.id!==model.id&&
          (model.hash&&item.hash===model.hash||samePath(model.files[0],item.files[0])))?.id||
          ollama.find(item=>item.hash&&item.hash===model.hash||item.path&&samePath(item.path,model.files[0]))?.id||null;
        return {...model,status,bytes:stats.every(Boolean)?stats.reduce((n,item)=>n+item.size,0):model.bytes,
          duplicateOf,compatibleEngines:Object.keys(localEngines).filter(key=>key!=='ollama').map(key=>({
            id:key,compatible:model.observed?.tested===key?true:key==='llama'&&privateQuant(model.meta.quantization)?false:null
          })),
          error:status==='error'?current?.error:status==='unavailable'?'Файл отсутствует или недоступен.':null};
      }));
      const value={models,ollama,engines,suggestions,selection:modelChoices(),directories:data.directories,primary:data.primary||join(directory,'local-gguf'),
        keepAlive:data.keepAlive,autoOllama:data.autoOllama,windows:process.platform==='win32'};
      snapshotCache={at:Date.now(),value};return value;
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
  async function artifacts(raw,{ollamaId,projector}={}) {
    const origin=ollamaId?(await ollamaFiles()).find(item=>item.id===ollamaId):null;
    if(ollamaId&&!origin?.path)throw localError('Файл весов не найден в локальном хранилище Ollama.',404);
    const main=await checkedPath(origin?.path||raw);
    if (!origin&&!/\.gguf$/iu.test(main.path))throw localError('Выберите GGUF-файл.');
    const files=await Promise.all((origin?[main.path]:siblingsFor(main.path)).map(async path=>(await checkedPath(path)).path));
    const meta=await ggufMetadata(files[0]);
    if(meta.shards>1&&files.length!==meta.shards)throw localError('В заголовке GGUF указаны отсутствующие части.');
    let vision=null;
    if(projector) {
      const info=await checkedPath(projector);
      const metadata=await ggufMetadata(info.path);
      if(metadata.architecture!=='clip'&&metadata.images!==true)throw localError('Файл не сообщает о поддержке мультимодального проектора.');
      if(files.some(path=>samePath(path,info.path)))throw localError('Выберите отдельный mmproj.');
      vision=info.path;
    }
    const linkedOllama=origin||insidePath(await ollamaStorage(),main.path);
    return {files,projector:vision,meta,ownership:linkedOllama?'ollama':'reference',source:origin?.id||'Импорт GGUF',hash:origin?.hash||null};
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
      identity&&item.downloadIdentity===identity);
    if(existing&&(mode!=='copy'||existing.ownership==='managed'))return {id:existing.id,reused:true};
    const id='local-'+randomUUID(), selected=engine??chooseEngine(raw.meta);
    if(!['llama','prism'].includes(selected))throw localError('Для GGUF выберите сборку llama.cpp.');
    const display=label(name)||raw.meta.name||(raw.ownership==='ollama'?raw.source:basename(raw.files[0]));
    let model={...raw,id,name:display,engine:selected,auto:true,profile:{},network:null,downloadIdentity:identity,
      bytes:await sizeOf([...raw.files,...(raw.projector?[raw.projector]:[])])};
    if(mode==='copy')model=await makeOwned(model,await managedRoot(root),{signal,progress});
    try {
      signal?.throwIfAborted();
      await change(next=>{next.models[id]=model;});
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
  async function viewResources() {
    const status=await snapshot();
    const sample=await resources([directory,...data.directories,...status.models.map(model=>model.files[0])],
      status.engines.filter(engine=>engine.owner==='app'&&engine.pid).map(engine=>engine.pid));
    guard.observe(rememberHardware(sample));
    const locations=await Promise.all(data.directories.map(async path=>{
      const info=await statfs(path).catch(()=>null);
      return {path,free:info?info.bavail*info.bsize:null};
    }));
    const allocations=new Map();
    for(const item of status.ollama)if(item.bytes)allocations.set(item.path||item.id,item.bytes);
    for(const item of status.models)if(item.bytes&&item.status!=='unavailable') {
      const missing=await engineFiles(item);
      for(const info of missing.filter(Boolean))allocations.set(info.path,info.size);
    }
    return {...sample,guard:guard.view(),locations,bytes:[...allocations.values()].reduce((a,b)=>a+b,0),
      engines:status.engines.filter(engine=>engine.owner),models:[...status.models,...status.ollama].filter(model=>['ready','generating'].includes(model.status))};
  }
  async function discover() {
    if(discovering)return discovering;
    discovering=(async()=>{
      const installed=await detectEnginePaths();
      for(const [key,path] of Object.entries(installed)) {
        if(data.engines[key]?.path)continue;
        const info=await probeEngine(key,path).catch(()=>null);
        await change(next=>{if(!next.engines[key]?.path)next.engines[key]={...next.engines[key],...(info||{path})};});
      }
      return snapshot();
    })().finally(()=>{discovering=null;});
    return discovering;
  }
  async function invoke(body) {
    const action=body?.action;
    if(action==='guard-settings') {
      await change(next=>{next.guard=guardSettings(body.settings,totalmem(),vramTotal);});
      void guard.tick().catch(()=>{});
      return {saved:true};
    }
    if(action==='engine-clear-cache') {
      const key=engineKey(body.engine), result=await runtime.eraseSlots(key);
      guard.record('Очищены слоты '+localEngines[key].name+' · '+result.tokens+' токенов.');
      return result;
    }
    if(action==='detect')return discover();
    if(action==='pick')return {path:await nativePicker(body.kind)};
    if(action==='engine-verify') {
      const key=engineKey(body.engine);
      if(body.confirm!==true)throw localError('Подтвердите запуск проверки исполняемого файла.');
      return runtime.configure(key,async()=>{
        const info=await probeEngine(key,body.path||data.engines[key]?.path);
        await change(next=>{next.engines[key]={...next.engines[key],...info,pending:false};});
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
      if(action==='engine-check')return runtime.status(key);
      if(action==='engine-log')return {log:runtime.log(key)};
      if(action==='engine-stop') {await runtime.stop(key);invalidate();return {stopped:true};}
      const model=key==='ollama'?null:modelFor(body.id);
      if(model&&model.engine!==key)throw localError('Модель настроена для другого движка.');
      if(key==='ollama'&&await runtime.probe(key,runtime.endpoint(key)).then(state=>state.ok)&&!runtime.active(key)?.child) {
        throw localError('Доступен внешний Ollama. My AI Hub не управляет его процессом.',409);
      }
      const release=model?protect(model):null;
      try {await runtime[action==='engine-start'?'start':'restart'](key,model);return {ready:true};}
      catch(error){runtime.logsError(key,error);throw error;}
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
      const root=await rootFor(body.path);
      await change(next=>{
        if(action==='storage-remove') {
          if(Object.values(next.models).some(model=>model.storageRoot&&samePath(model.storageRoot,root))) {
            throw localError('Переместите управляемые модели из этого каталога.',409);
          }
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
    if(action==='import') {
      const importCall=async(extra={})=>register(await artifacts(body.path,body),{...body,...extra});
      if(body.mode==='copy')return jobs.add('copy:'+(body.ollamaId||body.path),'Копирование GGUF',async({signal,progress})=>{
        signal.throwIfAborted();progress(0,null,'Локальное копирование');return serialize(()=>importCall({signal,progress}));
      });
      return serialize(importCall);
    }
    if(action==='profile'||action==='command'||action==='launch-context') {
      const model=modelFor(body.id);
      const selected=engineKey(body.engine||model.engine);
      if(selected==='ollama')throw localError('Для GGUF нужен профиль llama.cpp.');
      if(selected==='llama'&&privateQuant(model.meta.quantization)) {
        throw localError('Для этого формата весов выберите сборку Prism ML.');
      }
      const engine=data.engines[selected];
      const profile=cleanLaunchProfile(action==='launch-context'?{...model.profile,context:body.context}:body.values||{},engine,model.meta);
      const network=action==='launch-context'?model.network:body.network?engineNetwork(body.network):null;
      const next={...model,engine:selected,profile,network,auto:action==='launch-context'?model.auto:body.auto!==false};
      if(action==='command') {
        const {model:effective,forecast}=launchForecast(next,selected,await sampleOwned());
        const args=llamaArguments(effective,engine||{flags:[]},runtime.network(selected,next));
        if(engine?.flags.includes('--slot-save-path'))args.push('--slot-save-path',join(directory,'llama-slots'));
        return {file:engine?.path,args,forecast};
      }
      if(mutating.has(model.id))throw localError('Дождитесь изменения файлов модели.',409);
      if(selected!==model.engine&&runtime.active(model.engine)?.child&&runtime.active(model.engine).modelId===model.id) {
        throw localError('Выгрузите модель перед сменой движка.',409);
      }
      if(settings().enabled&&(profile.context||4096)>(model.profile?.context||4096)) {
        const sample=await sampleOwned(true), entry=runtime.active(selected);
        const released=sample.processes.find(row=>row.pid===entry?.child?.pid&&entry.modelId===model.id);
        guard.preflight(sample,reservedForecast(launchForecast(next,selected,sample).forecast),{released});
      }
      await change(state=>{state.models[model.id]={...state.models[model.id],engine:selected,profile,network,auto:next.auto};});
      return {saved:true};
    }
    if(action==='move'||action==='remove')return serialize(()=>changeDisk(body.id,body,action));
    if(action==='hash') {
      const model=modelFor(body.id);
      if(model.hash)return {hash:model.hash};
      if(model.files.length!==1)throw localError('У многокомпонентной модели контрольные суммы считаются отдельно при скачивании.');
      return jobs.add('hash:'+model.id,'SHA-256 · '+model.name,async({signal})=>{
        const release=protect(model);
        try{
          const hash=await sha256File((await checkedPath(model.files[0])).path,signal);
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
        const external=(await ollamaFiles()).find(item=>item.hash===first.sha256&&item.path);
        if(external)return serialize(async()=>{
          const result=await register(await artifacts(null,{ollamaId:external.id}),{identity});
          return {...result,reused:true};
        });
      }
      const root=await managedRoot(body.root);
      return hfDownload(jobs,root,catalog,selection,token,({staging,names})=>serialize(async()=>{
        const files=names.map(name=>join(staging,name)), projector=selection.projector?files.pop():null;
        const meta=await ggufMetadata(files[0]);
        const id='local-'+randomUUID(), destination=join(root,componentOf(id));
        if(projector)await ggufMetadata(projector);
        const bytes=await sizeOf([...files,...(projector?[projector]:[])]);
        await rename(staging,destination);
        const model={id,files:files.map(path=>join(destination,basename(path))),projector:projector?join(destination,basename(projector)):null,
          name:meta.name||basename(files[0]),meta,bytes,hash:files.length===1&&!projector?first.sha256:null,engine:chooseEngine(meta),
          profile:{},auto:true,source:'Hugging Face · '+catalog.repo,ownership:'managed',storageRoot:root,downloadIdentity:identity};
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
        const owned=(await ollamaFiles()).find(item=>item.id===model);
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
        const release=claimOllama(base,model,action==='ollama-unload'?'unloading':'loading');
        let releaseLoad;
        progress(0,null,action==='ollama-unload'?'Выгрузка из памяти':'Загрузка в память');
        try {
          if(action==='ollama-load')releaseLoad=await admitOllama(base,model);
          const reply=await (await ollamaApi(base,'/api/generate',{body:{model,stream:false,
            keep_alive:action==='ollama-unload'?0:data.keepAlive??300},signal,fetcher})).json();
          if(reply.error)throw localError(String(reply.error),502);
          if(action==='ollama-load'&&data.ollamaFailures[model])await change(next=>{delete next.ollamaFailures[model];});
        } catch(error) {await recordOllamaFailure(model,error.message);throw error;}
        finally {releaseLoad?.();release();}
        return {model};
      });
    }
    throw localError('Неизвестная операция локального менеджера.');
  }
  async function useStandardOllamaAddress() {
    if(!data.engines.ollama?.port)return;
    await runtime.configure('ollama',()=>change(next=>{delete next.engines.ollama.host;delete next.engines.ollama.port;}));
  }
  return {snapshot,resources:viewResources,jobs:jobs.list,invoke,modelChoices,providerFor,observe,useStandardOllamaAddress,
    guardStatus:()=>{const {level,reasons,history}=guard.view();return {level,reasons,lastEvent:history[0]};},
    leaseChat,recordOllamaFailure,ollamaBase,knownOllama,keepAlive:()=>data.keepAlive,shutdown(){clearInterval(guardTimer);runtime.shutdown();}};
}
