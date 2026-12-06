import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {PassThrough} from 'node:stream';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createEngineRuntime,detectEnginePaths,engineStartupLimits,probeEngine,validateEnginePath} from '../src/local-engines.mjs';
import {localModelManager} from '../src/local-model-manager.mjs';
import {samePath,sha256File} from '../src/local-weights.mjs';

const exeName=process.platform==='win32'?'llama-server.exe':'llama-server';
const listen=async (server,port=0)=>{
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
};
const close=server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
const send=(res,json,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(json));};

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'dd-lr01-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  const bin=join(root,'Папка с пробелами');
  const exe=join(bin,exeName);
  await mkdir(bin);
  await writeFile(exe,'This fixture is not a valid executable');
  return {root,bin,exe};
}

test('discovers Windows paths with Unicode and spaces, validates binary and preserves per-engine settings',async t=>{
  const {root,bin,exe}=await fixture(t);
  const found=await detectEnginePaths({env:{PATH:['relative','"'+bin+'"'].join(delimiter)},roots:[]});
  const checked=await validateEnginePath('llama',exe);
  assert.ok(found.llama&&samePath(found.llama,checked.path));
  assert.equal(checked.links,1);
  await assert.rejects(validateEnginePath('llama','relative.exe'),/абсолютный путь/);
  await assert.rejects(validateEnginePath('llama',join(root,exeName)),/не найден/);
  await assert.rejects(probeEngine('llama',exe),/Не удалось проверить файл/);
  let probes=0;
  const init=()=>localModelManager({directory:root,app:()=>({port:3333}),
    resolveOllama:async()=>({path:join(root,'ollama'),source:'fixture',available:false}),
    fetcher:async()=>{throw Error('offline');},
    findEngines:async()=>({llama:checked.path,prism:join(root,exeName)}),
    inspectEngine:async(key,path)=>{
      probes++;
      const file=await validateEnginePath(key,path);
      return {...file,hash:await sha256File(file.path),version:'version: 12973',flags:['--model'],choices:{}};
    },
    write:(file,record)=>writeFile(file,JSON.stringify(record))});
  let manager=await init();
  t.after(()=>manager.shutdown());
  const pick=(status,id)=>status.engines.find(item=>item.id===id);
  const first=await manager.snapshot();
  assert.equal(pick(first,'llama').state,'configured');
  assert.equal(pick(first,'llama').api,false);
  assert.equal(pick(first,'prism').state,'not_found');
  assert.equal(pick(first,'ollama').state,'not_found');
  await manager.invoke({action:'engine-settings',engine:'llama',host:'::1',port:49181});
  manager.shutdown();
  manager=await init();
  const second=await manager.snapshot();
  const saved=pick(second,'llama');
  assert.equal(saved.baseUrl,'http://[::1]:49181/v1');
  assert.equal(saved.version,'version: 12973');
  assert.equal(saved.verified,true);
  assert.equal(probes,3);
  assert.equal(JSON.parse(await readFile(join(root,'local-models.json'),'utf8')).version,1);
});

test('an external API never implies installation or readiness of unloaded router models',async t=>{
  let loading=true,loaded=false,autoload=false;
  const upstream=createServer((req,res)=>{
    if(req.url==='/health')return loading?send(res,{error:{message:'Loading model'}},503):send(res,{status:'ok'});
    if(req.url==='/props')return send(res,{role:'router',build_info:'b12973',models_autoload:autoload});
    return send(res,{data:[{id:'router-model',status:{value:loaded?'loaded':'unloaded'}}]});
  });
  const port=await listen(upstream);
  t.after(()=>close(upstream));
  const runtime=createEngineRuntime({settings:()=>({port}),app:()=>({port:3333})});
  assert.equal((await runtime.status('llama')).state,'starting');
  loading=false;
  const router=await runtime.status('llama');
  assert.equal(router.owner,'external');
  assert.equal(router.installed,false);
  assert.equal(router.api,true);
  assert.equal(router.models[0].loaded,false);
  assert.equal(router.models[0].ready,false);
  await assert.rejects(runtime.stop('llama'),/не управляет/);
  loaded=true;
  assert.equal((await runtime.status('llama')).models[0].ready,true);
  autoload=true;
  assert.equal((await runtime.status('llama')).models[0].ready,false);
  await close(upstream);
  const lost=await runtime.status('llama');
  assert.equal(lost.state,'degraded');
  assert.equal(lost.api,false);
  assert.equal(lost.models,null);
  await listen(upstream,port);
  assert.equal((await runtime.status('llama')).state,'ready');
});

test('discovers a nonstandard listener only when it belongs to the verified executable',async t=>{
  const {exe}=await fixture(t);
  const upstream=createServer((req,res)=>{
    if(req.url==='/health')return send(res,{status:'ok'});
    if(req.url==='/props')return send(res,{build_info:'b12973'});
    return send(res,{data:[{id:'external-model'}]});
  });
  const port=await listen(upstream);
  t.after(()=>close(upstream));
  const file=await validateEnginePath('llama',exe);
  const engine={...file,hash:await sha256File(file.path)};
  const app=()=>({port:3333});
  const fetcher=(url,options)=>Number(new URL(url).port)===port?fetch(url,options):Promise.reject(Error('offline'));
  const listeners=[{path:file.path,host:'0.0.0.0',port,pid:7721}];
  const runtime=createEngineRuntime({settings:()=>engine,app,fetcher,readListeners:async()=>listeners});
  const online=await runtime.status('llama');
  assert.equal(online.owner,'external');
  assert.equal(online.configuredPort,8081);
  assert.equal(online.port,port);
  assert.equal(online.pid,7721);
  const unrelated=createEngineRuntime({settings:()=>({...engine,path:join(file.path,'different')}),app,fetcher,
    readListeners:async()=>listeners});
  assert.equal((await unrelated.status('llama')).api,false);
});

test('managed start observes model readiness and API loss, reports exits, and retries on the same port',async t=>{
  const {root,exe}=await fixture(t);
  const weights=join(root,'Модель с пробелами.gguf');
  await writeFile(weights,'fixture');
  let alive=false,listed=false;
  const upstream=createServer((req,res)=>{
    if(!alive)return send(res,{},503);
    if(req.url==='/health')return send(res,{status:'ok'});
    if(req.url==='/props')return send(res,{build_info:'b12973'});
    return send(res,{data:listed?[{id:'managed-model'}]:[]});
  });
  const port=await listen(upstream);
  await close(upstream);
  const file=await validateEnginePath('llama',exe);
  const engine={...file,hash:await sha256File(exe),port,flags:['--alias','--api-key']};
  const model={id:'managed-model',files:[weights],profile:{}};
  let child,launches=0,stops=0,key;
  const launchesObserved=new EventEmitter();
  const logs=[],exits=[];
  const runtime=createEngineRuntime({settings:()=>engine,app:()=>({port:3333}),
    onLog:(_key,record)=>logs.push(record),onFailure:(_key,error)=>exits.push(error),
    launch(_exe,args,{shell}){
      assert.equal(shell,false);
      assert.equal(args[1],weights);
      key=args[args.indexOf('--api-key')+1];
      launches++;
      if(launches===1)throw Error('fixture launch failure');
      child=Object.assign(new EventEmitter(),{pid:7721,stdout:new PassThrough(),stderr:new PassThrough(),kill(){
        stops++;void close(upstream).then(()=>child.emit('close',0));
      }});
      void listen(upstream,port).then(()=>launchesObserved.emit('started'));
      return child;
    }});
  t.after(()=>runtime.shutdown());
  await assert.rejects(runtime.start('llama',model),/fixture launch failure/);
  assert.equal((await runtime.status('llama',false)).state,'error');
  const occupied=createServer();
  await listen(occupied,port);
  try {await assert.rejects(runtime.start('llama',model),/Порт занят/);}
  finally {await close(occupied);}
  const started=once(launchesObserved,'started');
  alive=true;
  const pending=runtime.start('llama',model);
  await started;
  assert.equal((await runtime.status('llama')).state,'starting');
  const firstRequest=runtime.retain('llama',{...model,auto:false});
  listed=true;
  await pending;
  const lease=await firstRequest;
  assert.equal(await runtime.stopIfIdle('llama',runtime.active('llama'),{reason:'resource_pressure'}),false);
  lease.release();
  await runtime.start('llama',model);
  assert.equal(launches,2);
  assert.equal((await runtime.status('llama')).modelReady,true);
  child.stdout.write('stdout '+key.slice(0,20));
  child.stdout.write(key.slice(20)+'\n');
  child.stderr.write('stderr\n');
  alive=false;
  assert.equal((await runtime.status('llama')).state,'degraded');
  assert.equal((await runtime.status('llama')).process,'running');
  await assert.rejects(runtime.start('llama',model),/API или модель пока недоступны/);
  assert.equal(launches,2);
  alive=true;
  assert.equal((await runtime.status('llama')).state,'ready');
  await close(upstream);
  child.emit('close',42);
  assert.match(exits[0],/42/);
  assert.equal((await runtime.status('llama')).state,'error');
  assert.equal(logs.at(-1).operation.termination.reason,'process_exit');
  assert.equal(logs.at(-1).operation.termination.exitCode,42);
  assert.match(logs.at(-1).log,/stdout.*\n.*stderr/su);
  assert.ok(!logs.at(-1).log.includes(key));
  await runtime.start('llama',model);
  assert.equal(launches,3);
  await runtime.stop('llama');
  assert.equal(stops,1);
  assert.equal((await runtime.status('llama',false)).state,'stopped');
  assert.equal(logs.at(-1).operation.termination.reason,'manual');
});

test('slow startup follows engine progress, while stalled startup records its watchdog reason',async t=>{
  const {root,exe}=await fixture(t);
  const weights=join(root,'fixture.gguf');
  await writeFile(weights,'fixture');
  const listener=createServer(),port=await listen(listener);
  await close(listener);
  const engine={...await validateEnginePath('llama',exe),hash:await sha256File(exe),port,flags:['--alias','--api-key']};
  const model={id:'fixture',files:[weights],profile:{idle:0},auto:false};
  const limits=engineStartupLimits(30*1024**3,'hdd');
  assert.ok(limits.totalMs>240000);
  assert.ok(limits.totalMs>engineStartupLimits(30*1024**3,'ssd').totalMs);

  let progressing=true,ready=false;
  const runtime=createEngineRuntime({settings:()=>engine,app:()=>({port:3333}),idlePolicy:()=>({enabled:true,idle:1}),
    startupStorage:async()=> 'hdd',startupLimits:()=>({totalMs:5000,stallMs:1000,storage:'hdd'}),
    async fetcher(url){
      if(!ready)return Response.json({}, {status:503});
      if(String(url).endsWith('/health'))return Response.json({status:'ok'});
      if(String(url).endsWith('/props'))return Response.json({});
      return Response.json({data:[{id:model.id}]});
    },
    launch(){
      let step=0;
      const child=Object.assign(new EventEmitter(),{pid:7722,stdout:new PassThrough(),stderr:new PassThrough(),
        kill(){clearInterval(timer);queueMicrotask(()=>child.emit('close',null,'SIGTERM'));}});
      const timer=progressing?setInterval(()=>{
        child.stdout.write('load_tensors: block '+(++step)+'\n');
        if(step===6){ready=true;clearInterval(timer);}
      },300):null;
      return child;
    }});
  t.after(()=>runtime.shutdown());
  const first=await runtime.start('llama',model);
  assert.equal(first.operation.state,'ready');
  await delay(1100);
  assert.equal((await runtime.status('llama',false)).state,'ready');
  await runtime.stop('llama');
  progressing=false;ready=false;
  await assert.rejects(runtime.start('llama',model),/не показал прогресса/);
  const failed=await runtime.status('llama',false);
  assert.equal(failed.state,'error');
  assert.equal(failed.operation.termination.reason,'startup_timeout');
  assert.equal(failed.operation.termination.threshold,'stall');
  assert.equal(failed.operation.termination.signal,'SIGTERM');
});
