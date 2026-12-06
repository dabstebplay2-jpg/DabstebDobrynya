import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {estimateQwenMemory,fitRuntimeWorkingSet,qwenFixedProfile,qwenWeightLayout,readFitMemory,recommendQwenProfiles,
  selectLocalRuntimeProfile} from '../src/local-llama-memory.mjs';
import {launchContextWindow} from '../src/context-window.mjs';
import {guardSettings,createResourceGuard,forecastModel} from '../src/resource-guard.mjs';
import {createEngineRuntime,llamaArguments} from '../src/local-engines.mjs';
import {checkedPath,sha256File} from '../src/local-weights.mjs';

const MiB=1024**2, GiB=1024**3;
const fit=readFitMemory('CUDA0 8671 163 168 \r\nHost 21304 0 5 \r\n');
const meta={architecture:'qwen4exp',fileType:30,tensorDataVerified:true,layers:41,experts:256,expertsUsed:8,
  tensorLayout:[{name:'per_layer_token_embd.weight',shape:[128,160003584],bytes:10987*MiB},
    {name:'blk.0.ffn_gate_exps.weight',shape:[2048,512,256],bytes:512*MiB}]};
const layout=qwenWeightLayout(meta);
const profile={context:4096,mmap:'on',lazy:'auto'};
const sample=({ram=17*GiB,commit=22*GiB,vram=11*GiB}={})=>({
  sampledAt:1000,ram:{total:24*GiB,used:24*GiB-ram,available:ram},
  commit:commit===null?null:{limit:34*GiB,used:34*GiB-commit},
  gpus:[{name:'NVIDIA fixture',total:12*GiB,used:12*GiB-vram,free:vram}]
});
const guard=createResourceGuard({settings:()=>guardSettings({ramReserve:4096,vramReserve:1024},24*GiB,12*GiB)});

test('budget separates mapped weights, lazy PLE, working buffers and Windows commit',()=>{
  const mapped=estimateQwenMemory(fit,layout,profile);
  assert.equal(mapped.hostWeights,10317*MiB);
  assert.equal(mapped.lazyWeights,10987*MiB);
  assert.equal(mapped.gpuContext,163*MiB);
  assert.equal(mapped.vram,(8671+163+168+384)*MiB);
  assert.equal(mapped.ram,(10317+5+2048)*MiB);
  assert.equal(mapped.workingSetLimit,mapped.ram);
  assert.equal(mapped.commit,mapped.vram+(2048+5)*MiB);
  assert.doesNotThrow(()=>guard.preflight(sample(),mapped));
  const prior=forecastModel({engine:'llama',metadata:meta,bytes:30*GiB,profile:{gpuLayers:0}},null,sample());
  assert.throws(()=>guard.preflight(sample(),prior),/RAM.*commit/iu);
  const eager=estimateQwenMemory(fit,layout,{...profile,lazy:'off'});
  const copied=estimateQwenMemory(fit,layout,{...profile,mmap:'off'});
  assert.equal(eager.ram,mapped.ram+layout.lazyBytes);
  assert.equal(eager.commit,mapped.commit);
  assert.equal(eager.workingSetLimit,null);
  assert.equal(copied.ram,eager.ram);
  assert.equal(copied.commit,eager.commit+fit.host.weights);
  assert.throws(()=>guard.preflight(sample(),eager),/RAM/u);
  assert.throws(()=>guard.preflight(sample(),copied),/RAM.*commit/iu);
});

test('preflight leaves RAM, commit and dedicated VRAM reserves under competing load',()=>{
  const forecast=estimateQwenMemory(fit,layout,profile);
  assert.throws(()=>guard.preflight(sample({ram:15*GiB}),forecast),/RAM \d+ МиБ/u);
  assert.throws(()=>guard.preflight(sample({commit:13*GiB}),forecast),/commit \d+ МиБ/u);
  assert.throws(()=>guard.preflight(sample({vram:9*GiB}),forecast),/VRAM \d+ МиБ/u);
  assert.throws(()=>guard.preflight(sample({commit:null}),forecast),/commit \(нет свежего измерения\)/u);
  const partial=sample();partial.commit.used=null;
  assert.throws(()=>guard.preflight(partial,forecast),/commit \(нет свежего измерения\)/u);
  const noGpu=sample();noGpu.gpus[0].free=null;noGpu.gpus[0].sharedGpu=8*GiB;
  assert.throws(()=>guard.preflight(noGpu,forecast),/VRAM \(нет свежего измерения\)/u);
  assert.throws(()=>guard.preflight(sample({vram:0.5*GiB}),{requiredTelemetry:true}),/VRAM/u);
  assert.equal(guard.view().history[0].severity,'warning');
});

test('a bounded reduction in file-backed residency preserves the launch profile and all resource reserves',()=>{
  const forecast=estimateQwenMemory(fit,layout,{...profile,checkpoints:2});
  const available=15*GiB, afterReserve=available-4*GiB;
  assert.throws(()=>guard.preflight(sample({ram:available}),forecast),/RAM/u);
  const capped=fitRuntimeWorkingSet(forecast,afterReserve);
  assert.equal(capped.ram,afterReserve-128*MiB);
  assert.equal(capped.workingSetLimit,capped.ram);
  assert.equal(capped.pagedHostWeights,forecast.ram-capped.ram);
  for(const key of ['vram','commit','context','checkpointBytes'])assert.equal(capped[key],forecast[key]);
  assert.doesNotThrow(()=>guard.preflight(sample({ram:available}),capped));
  assert.equal(fitRuntimeWorkingSet(forecast,9*GiB),forecast);
  const eager=estimateQwenMemory(fit,layout,{...profile,lazy:'off'});
  assert.equal(fitRuntimeWorkingSet(eager,afterReserve),eager);
});

test('GGUF layout and fit output require positive evidence before discounting the PLE table',()=>{
  assert.throws(()=>qwenWeightLayout({...meta,tensorDataVerified:false}),/полные метаданные/u);
  assert.throws(()=>qwenWeightLayout({...meta,tensorLayout:meta.tensorLayout.slice(1)}),/таблице PLE/u);
  assert.throws(()=>estimateQwenMemory(fit,{...layout,lazyBytes:fit.host.weights+100*MiB},profile),/размещение таблицы PLE/iu);
  for(const raw of ['Host 21304 0 5','CUDA0 0 163 168\nHost 21304 0 5','CUDA0 2 3 4\nCUDA0 2 3 4\nHost 7 8 9']) {
    assert.throws(()=>readFitMemory(raw),/оценки/u);
  }
});

test('profile selection moves expert layers when VRAM is scarce, accounts for KV and leaves a smaller-context option',async()=>{
  const model={meta:{context:8192},profile:{context:4096}};
  const reader={layout:{...layout,expertBytes:41*416*MiB},async estimate(option){
    const weights=fit.gpu.weights+(24-option.cpuMoeLayers)*416*MiB;
    return estimateQwenMemory({host:{...fit.host,weights:fit.host.weights+fit.gpu.weights-weights},
      gpu:{weights,context:fit.gpu.context*option.context/4096+option.moeCache*MiB,compute:fit.gpu.compute}},layout,option);
  }};
  const limits=sample({vram:10*GiB});
  const check=forecast=>{
    try {guard.preflight(limits,forecast,{recordEvent:false});return null;}
    catch(error) {return error;}
  };
  const options=await recommendQwenProfiles(model,reader,check,9*GiB);
  assert.equal(options.length,3);
  const [gpu,balanced,lowRam]=options;
  assert.equal(gpu.error,null);
  assert.ok(gpu.profile.cpuMoeLayers>=25);
  assert.equal(lowRam.profile.context,4096);
  assert.equal(lowRam.profile.checkpoints,0);
  assert.ok(lowRam.forecast.ram<gpu.forecast.ram);
  assert.equal(balanced.forecast.gpuContext-gpu.forecast.gpuContext,512*MiB);
  assert.ok(qwenFixedProfile(gpu.profile));
  const noCommit=await recommendQwenProfiles(model,reader,()=>Object.assign(Error('Недостаточно commit'),{resources:['commit']}),9*GiB);
  assert.ok(noCommit.every(item=>item.error==='Недостаточно commit'));
  const fallback=await recommendQwenProfiles({...model,profile:{context:8192}},reader,forecast=>
    forecast.context>4096?Object.assign(Error('Недостаточно commit'),{resources:['commit']}):null);
  assert.equal(selectLocalRuntimeProfile(fallback,25*GiB).candidate.profile.context,4096);
  const flags=['--alias','--api-key','--n-cpu-moe','--moe-cache-mib','--fit','--lazy-mode','--load-mode','--no-repack',
    '--gpu-layers','--ctx-size','--parallel','--batch-size','--ubatch-size','--flash-attn','--cache-type-k','--cache-type-v',
    '--cache-ram','--ctx-checkpoints'];
  const argv=llamaArguments({id:'model',files:['piece-1.gguf','piece-2.gguf'],profile:gpu.profile},
    {flags,choices:{flash:['on'],cacheK:['f16'],cacheV:['f16']}},{host:'127.0.0.1',port:8081},null);
  assert.deepEqual(argv.slice(0,2),['--model','piece-1.gguf']);
  assert.equal(argv[argv.indexOf('--n-cpu-moe')+1],String(gpu.profile.cpuMoeLayers));
  assert.equal(argv[argv.indexOf('--fit')+1],'off');
  assert.equal(argv[argv.indexOf('--load-mode')+1],'mmap');
  assert.ok(argv.includes('--no-repack'));
});

test('checkpoint state and its in-flight copy consume separate RAM and commit, not dedicated VRAM',()=>{
  const cached={...fit,gpu:{...fit.gpu,context:fit.gpu.context+512*MiB}};
  const basic=estimateQwenMemory(cached,layout,{...profile,moeCache:512});
  const withCheckpoints=estimateQwenMemory(cached,layout,{...profile,moeCache:512,checkpoints:2});
  assert.equal(withCheckpoints.checkpointBytes,3*fit.gpu.context);
  assert.equal(withCheckpoints.ram-basic.ram,withCheckpoints.checkpointBytes);
  assert.equal(withCheckpoints.commit-basic.commit,withCheckpoints.checkpointBytes);
  assert.equal(withCheckpoints.vram,basic.vram);
  assert.throws(()=>guard.preflight(sample({ram:16.5*GiB}),withCheckpoints),/RAM/u);
});

test('the verified resident limit keeps the requested window without charging every mapped page',()=>{
  const requested={profile:{context:4096},forecast:{ram:12*GiB,lazyWeights:10*GiB,workingSetLimit:12*GiB},error:null};
  const lean={profile:{context:2048},forecast:{ram:11*GiB,lazyWeights:10*GiB,workingSetLimit:11*GiB},error:null};
  const options=[requested,lean];
  assert.deepEqual(selectLocalRuntimeProfile(options,13*GiB),{candidate:requested,reason:'protected-paging'});
  const uncapped={...requested,forecast:{...requested.forecast,workingSetLimit:null}};
  assert.equal(selectLocalRuntimeProfile([uncapped,lean],13*GiB).candidate,lean);
  const rejected={...requested,error:'VRAM'};
  assert.equal(selectLocalRuntimeProfile([rejected,lean],13*GiB).candidate,lean);
  assert.equal(launchContextWindow({context:8192,parallel:2},8192),4096);
  assert.equal(launchContextWindow({context:8192,parallel:2},2048),2048);
});

test('a failed Windows working-set limit stops the owned child before an API probe',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dd-working-set-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const filename=process.platform==='win32'?'llama-server.exe':'llama-server';
  const exe=join(dir,filename), weights=join(dir,'fixture.gguf');
  await writeFile(exe,'fixture');
  await writeFile(weights,'fixture');
  const socket=createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const {port}=socket.address();
  await new Promise(resolve=>socket.close(resolve));
  const file=await checkedPath(exe);
  const engine={...file,hash:await sha256File(file.path),port,flags:['--alias','--api-key']};
  let stopped=0,probes=0;
  const runtime=createEngineRuntime({settings:()=>engine,app:()=>({port:3333}),
    prepareLaunch:async()=>({limitWorkingSet:async pid=>{assert.equal(pid,132);throw Error('limit denied');}}),
    fetcher:async()=>{probes++;throw Error('offline');},
    launch(){
      const child=Object.assign(new EventEmitter(),{pid:132,kill(){stopped++;setImmediate(()=>child.emit('close',0));}});
      return child;
    }});
  t.after(()=>runtime.shutdown());
  await assert.rejects(runtime.start('llama',{id:'fixture',files:[weights],profile:{}}),/limit denied/u);
  assert.equal((await runtime.status('llama',false)).state,'error');
  assert.equal(stopped,1);
  assert.equal(probes,0);
});
