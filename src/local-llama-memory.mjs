import {execFile} from 'node:child_process';
import {dirname,join} from 'node:path';
import {promisify} from 'node:util';
import {launchEnvironment,llamaProfileArguments} from './local-engines.mjs';
import {checkedPath,ggufSet,localError} from './local-weights.mjs';

const MiB=1024**2;
const run=promisify(execFile);
const auditedBuild=/\bbuild 12973, commit 59b716523\b/u;
const requiredFlags=['--n-cpu-moe','--moe-cache-mib','--fit','--lazy-mode','--load-mode','--no-repack',
  '--gpu-layers','--ctx-size','--parallel','--batch-size','--ubatch-size','--flash-attn',
  '--cache-type-k','--cache-type-v','--cache-ram','--ctx-checkpoints'];

export function supportsQwenFit(model,engine,sample,platform=process.platform) {
  return platform==='win32'&&model?.engine==='llama'&&model.meta?.architecture==='qwen4exp'&&
    model.files?.length===2&&!model.projector&&!!engine?.hash&&!engine.pending&&auditedBuild.test(engine.version)&&
    requiredFlags.every(flag=>engine.flags.includes(flag))&&sample.gpus.length===1&&/^NVIDIA /iu.test(sample.gpus[0].name);
}

export function qwenWeightLayout(meta) {
  if(meta.architecture!=='qwen4exp'||meta.fileType!==30||!meta.tensorDataVerified||
    !meta.layers||!meta.experts||!meta.expertsUsed||meta.expertsUsed>meta.experts) {
    throw localError('Для точной оценки Qwen4 нужны полные метаданные обоих файлов IQ4_XS.',409);
  }
  const ple=meta.tensorLayout.filter(tensor=>tensor.name==='per_layer_token_embd.weight');
  if(ple.length!==1||ple[0].shape.length!==2||!Number.isSafeInteger(ple[0].bytes)||ple[0].bytes<=4096*MiB) {
    throw localError('Сборка не может подтвердить ленивый доступ к таблице PLE по метаданным GGUF.',409);
  }
  const expertBytes=meta.tensorLayout.filter(tensor=>/^blk\.\d+\.ffn_\w+_exps\.weight$/u.test(tensor.name))
    .reduce((sum,tensor)=>sum+tensor.bytes,0);
  if(!expertBytes)throw localError('В таблице GGUF не найдены веса маршрутизируемых экспертов.',409);
  return {layers:meta.layers,lazyBytes:ple[0].bytes,expertBytes};
}

export function readFitMemory(stdout) {
  const rows=new Map();
  for(const line of stdout.trim().split(/\r?\n/u)) {
    const match=/^(CUDA0|Host)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/u.exec(line);
    if(!match||rows.has(match[1]))throw localError('llama-fit-params вернул неизвестный формат оценки.',409);
    const values=match.slice(2).map(value=>Number(value)*MiB);
    if(!values.every(Number.isSafeInteger))throw localError('llama-fit-params вернул недопустимый размер памяти.',409);
    rows.set(match[1],{weights:values[0],context:values[1],compute:values[2]});
  }
  if(!rows.get('Host')?.weights||!rows.get('CUDA0')?.weights)throw localError('Нет раздельной оценки Host и CUDA0.',409);
  return {host:rows.get('Host'),gpu:rows.get('CUDA0')};
}

export function estimateQwenMemory(memory,layout,profile) {
  if(layout.lazyBytes>memory.host.weights+MiB)throw localError('Размещение таблицы PLE в Host не подтверждено.',409);
  const lazy=profile.mmap==='on'&&['on','auto'].includes(profile.lazy);
  const mappedLazy=lazy?layout.lazyBytes:0;
  const hostWeights=Math.max(0,memory.host.weights-mappedLazy);
  const hostBuffers=memory.host.context+memory.host.compute;
  const gpuBuffers=memory.gpu.context+memory.gpu.compute;
  // Keep the entire slot state for each checkpoint and leave room for an in-flight copy.
  const checkpoints=profile.checkpoints||0;
  const contextState=memory.host.context+Math.max(0,memory.gpu.context-(profile.moeCache||0)*MiB);
  const checkpointBytes=checkpoints>0?(checkpoints+1)*contextState:0;
  // Host budget includes the resident weights, page traffic and runtime/staging overhead.
  const hostAllowance=2048*MiB;
  const vram=memory.gpu.weights+gpuBuffers+384*MiB;
  // File-backed weights are pageable. Budget the CUDA footprint again against the separate Windows commit limit.
  const privateWeights=profile.mmap==='on'?0:memory.host.weights;
  const ram=Math.ceil((hostWeights+hostBuffers+hostAllowance+checkpointBytes)/MiB)*MiB;
  return {ram,vram,commit:privateWeights+hostBuffers+hostAllowance+checkpointBytes+vram,
    context:profile.context,source:'llama-fit-params 12973 · расчёт с запасом',requiredTelemetry:true,
    hostWeights,hostBuffers,lazyWeights:mappedLazy,gpuWeights:memory.gpu.weights,gpuContext:memory.gpu.context,
    gpuCompute:memory.gpu.compute,checkpointBytes,workingSetLimit:lazy?ram:null};
}

export function fitRuntimeWorkingSet(forecast,availableRam) {
  if(!forecast.workingSetLimit||!Number.isFinite(availableRam)||forecast.ram<=availableRam)return forecast;
  const limit=Math.floor((availableRam-128*MiB)/MiB)*MiB;
  const pagedHostWeights=forecast.ram-limit;
  // The audited mmap launch leaves these host weights file-backed. Keep the staging allowance
  // and all non-weight buffers in the budget while capping additional weight residency.
  if(pagedHostWeights>Math.min(2048*MiB,Math.floor(forecast.hostWeights*.25)))return forecast;
  return {...forecast,ram:limit,workingSetLimit:limit,pagedHostWeights};
}

export async function qwenFitReader(model,engine) {
  const files=await Promise.all(model.files.map(async path=>(await checkedPath(path)).path));
  const layout=qwenWeightLayout(await ggufSet(files,undefined,{layout:true}));
  const cwd=dirname(engine.path);
  const fit=await checkedPath(join(cwd,'llama-fit-params.exe')).catch(()=>null);
  if(!fit||fit.links!==1)throw localError('Рядом с llama-server.exe нужен llama-fit-params.exe из той же сборки.',409);
  const options={cwd,env:launchEnvironment('llama'),windowsHide:true,shell:false,timeout:10000,maxBuffer:256*1024};
  async function invoke(args) {
    try {return await run(fit.path,args,options);}
    catch {throw localError('Утилита llama-fit-params не смогла безопасно оценить этот профиль.',409);}
  }
  const version=await invoke(['--version']);
  if(!auditedBuild.test(version.stdout+version.stderr))throw localError('Версии llama-server и llama-fit-params различаются.',409);
  return {layout,async estimate(profile){
    const {promptCacheRam,checkpoints,idle,...measured}=profile;
    const args=llamaProfileArguments({...model,files,profile:measured},engine);
    const {stdout}=await invoke(['--model',files[0],...args,'--fit-print','on']);
    return estimateQwenMemory(readFitMemory(stdout),layout,profile);
  }};
}

export function qwenFixedProfile(profile) {
  return profile.fit==='off'&&profile.repack==='off'&&profile.parallel===1&&
    profile.gpuLayers===999&&Number.isInteger(profile.cpuMoeLayers)&&profile.promptCacheRam===0&&
    Number.isInteger(profile.checkpoints)&&profile.checkpoints>=0&&profile.checkpoints<=2&&
    Number.isInteger(profile.context)&&Number.isInteger(profile.batch)&&
    Number.isInteger(profile.microBatch)&&!profile.mtp&&!profile.draftMax&&profile.mlock!=='on';
}

export async function recommendQwenProfiles(model,{layout,estimate},check,gpuBudget) {
  const context=Math.max(512,Math.min(model.profile?.context||4096,model.meta.context||4096,16384));
  const base={context,gpuLayers:999,parallel:1,flash:'on',mmap:'on',lazy:'auto',fit:'off',repack:'off',
    batch:512,microBatch:128,cacheK:'f16',cacheV:'f16',promptCacheRam:0,checkpoints:2,
    ...(model.profile?.idle!==undefined?{idle:model.profile.idle}:{})};
  const alternatives=[
    {label:'Больше весов на GPU',cpuRatio:.55,profile:{moeCache:0}},
    {label:'Баланс CPU и GPU',cpuRatio:.61,profile:{moeCache:512}},
    {label:'Приоритет RAM',cpuRatio:.51,profile:{batch:256,microBatch:32,moeCache:0,checkpoints:0},allowSmallerContext:true}
  ];
  const results=[];
  for(const alternative of alternatives) {
    const profile={...base,...alternative.profile,cpuMoeLayers:Math.floor(layout.layers*alternative.cpuRatio)};
    let result;
    const windows=alternative.allowSmallerContext?[context,...[4096,2048].filter(size=>size<context)]:[context];
    for(const window of windows) {
      profile.context=window;
      // Move more expert layers only when dedicated VRAM is the limiting resource.
      for(let trial=0;trial<4;trial++){
        const forecast=await estimate(profile);
        const failure=check(forecast);
        result={label:alternative.label,profile:{...profile},forecast,error:failure?.message||null};
        if(!failure||failure.resources?.length!==1||failure.resources[0]!=='VRAM'||profile.cpuMoeLayers>=layout.layers)break;
        const step=Number.isFinite(gpuBudget)?Math.max(1,Math.ceil((forecast.vram-gpuBudget)/(layout.expertBytes/layout.layers))):1;
        profile.cpuMoeLayers=Math.min(layout.layers,profile.cpuMoeLayers+step);
      }
      if(!result.error)break;
      profile.cpuMoeLayers=Math.floor(layout.layers*alternative.cpuRatio);
    }
    results.push(result);
  }
  return results;
}

export function selectLocalRuntimeProfile(alternatives,freeRam) {
  for(const candidate of alternatives) {
    if(candidate.error)continue;
    const {ram,lazyWeights=0,workingSetLimit}=candidate.forecast;
    if(lazyWeights>Math.max(0,freeRam-ram)&&!workingSetLimit)continue;
    return {candidate,reason:workingSetLimit&&lazyWeights>Math.max(0,freeRam-ram)?
      'protected-paging':'resource-budget'};
  }
  return {candidate:null,reason:'resource-budget'};
}
