import assert from 'node:assert/strict';
import {test} from 'node:test';
import {contextBreakdown,contextSnapshot,countLlamaPrompt} from '../src/context-window.mjs';
import {adaptiveProfile,createResourceGuard,forecastModel,guardSettings,resourcePressure} from '../src/resource-guard.mjs';

const GiB=1024**3;
const settings=guardSettings(null,24*GiB);
const memory=(sampledAt,available=14*GiB)=>({sampledAt,ram:{total:24*GiB,available,used:24*GiB-available},
  commit:{used:12*GiB,limit:32*GiB},gpus:[{name:'NVIDIA GeForce RTX 3060',total:12*GiB,used:GiB,free:11*GiB}]});

test('Resource Guard preflight keeps headroom for additional model RAM, VRAM and commit',()=>{
  const history=[];
  const guard=createResourceGuard({settings:()=>settings,report:event=>history.push(event)});
  const projected={ram:8*GiB,vram:8*GiB,commit:9*GiB};
  assert.equal(settings.ramReserve,4096);
  assert.equal(guardSettings(null,24*GiB,4*GiB).vramReserve,512);
  assert.doesNotThrow(()=>guard.preflight(memory(0),projected));
  assert.throws(()=>guard.preflight(memory(1,9*GiB),projected),{code:'RESOURCE_GUARD',status:409});
  assert.doesNotThrow(()=>guard.preflight(memory(2,9*GiB),projected,{released:{ram:4*GiB}}));
  assert.throws(()=>guard.preflight({...memory(3),commit:{limit:32*GiB,used:25*GiB}},projected),/commit/);
  assert.throws(()=>guard.preflight({...memory(4),gpus:[{total:12*GiB,used:5*GiB,free:7*GiB}]},projected),/VRAM/);
  assert.equal(history.length,3);
});

test('Resource Guard waits for sustained pressure and recovery and respects manual mode',async()=>{
  let current=memory(0,GiB),config=settings;
  const actions=[];
  const guard=createResourceGuard({settings:()=>config,sample:async()=>current,reclaim:async event=>actions.push(event.level)});
  await guard.tick();
  current=memory(6400,GiB);
  await guard.tick();
  assert.equal(guard.view().level,'normal');
  current=memory(7600,GiB);
  await guard.tick();
  assert.equal(guard.view().level,'critical');
  current=memory(8000);
  await guard.tick();
  config={...config,mode:'manual'};
  current=memory(21000);
  await guard.tick();
  assert.equal(guard.view().level,'normal');
  assert.deepEqual(actions,['normal','normal','critical','critical']);
  assert.equal(guard.view().history.length,2);
});

test('high VRAM utilization with a preserved reserve does not trigger reclaim',async()=>{
  const at=Date.now()-12000;
  const high=(sampledAt,free)=>({...memory(sampledAt),gpus:[{name:'RTX 3060',total:12*GiB,free,used:12*GiB-free}]});
  let current=high(at,1.3*GiB);
  const evict=[];
  const guard=createResourceGuard({settings:()=>settings,sample:()=>current,
    reclaim:event=>{if(event.level!=='normal'&&event.level===event.pressure?.level)evict.push(event.pressure);}});
  await guard.tick();
  current=high(at+10000,1.3*GiB);
  await guard.tick();
  assert.equal(guard.view().level,'normal');
  assert.deepEqual(guard.view().highUtilization,['VRAM']);
  assert.deepEqual(evict,[]);
  assert.equal(resourcePressure(high(at,.33*GiB),settings).level,'critical');
  assert.equal(resourcePressure({...memory(at),commit:{limit:32*GiB,used:31*GiB}},settings).level,'critical');
});

test('a stale or absent telemetry reading cannot justify a pressure eviction',async()=>{
  const at=Date.now()-14000;
  let current=memory(at,GiB),decision;
  const guard=createResourceGuard({settings:()=>settings,sample:()=>current,reclaim:value=>{decision=value;}});
  await guard.tick();
  current=memory(at+8000,GiB);
  await guard.tick();
  assert.equal(decision.pressure.level,'critical');
  current={...memory(at+9000),ram:{total:24*GiB,available:null}};
  await guard.tick();
  assert.equal(guard.view().level,'critical');
  assert.equal(decision.pressure.level,'normal');
  assert.deepEqual(decision.pressure.missing,['RAM']);
  current=memory(at-60000,GiB);
  await guard.tick();
  assert.equal(decision.pressure.level,'normal');
});

test('Adaptive Inference selects the measured cache cap and honors an explicit launch profile',()=>{
  const model={engine:'prism',meta:{architecture:'qwen35',quantization:'PQ2_0',name:'Ternary-Bonsai-2.5-27B'},
    bytes:7253354848,profile:{context:16384}};
  const engine={version:'f70247610',flags:['--cache-ram','--load-mode']};
  const sample=memory(0);
  const tuned=adaptiveProfile(model,engine,sample,settings);
  assert.deepEqual(tuned.profile,{context:16384,promptCacheRam:256,mmap:'off'});
  assert.equal(forecastModel(tuned,engine,sample).context,16384);
  const explicit={...model,profile:{...model.profile,promptCacheRam:0,mmap:'on'}};
  assert.equal(adaptiveProfile(explicit,engine,sample,settings).profile.promptCacheRam,0);
  assert.equal(adaptiveProfile(explicit,engine,sample,settings).profile.mmap,'on');
  assert.equal(adaptiveProfile(model,{...engine,version:'unknown'},sample,settings),model);
  assert.equal(adaptiveProfile(model,engine,sample,{...settings,mode:'manual'}),model);
});

test('Context telemetry reconciles categories to one provider call and reserves output once',()=>{
  const draft={role:'user',content:'Hello, weather?'};
  const result={role:'assistant',content:'Evidence provided by the search tool.'};
  const attachments=new WeakMap([[draft,{text:0,media:90}]]);
  const categories=contextBreakdown([{role:'system',content:'System prompt'},draft,result,
    {role:'tool',content:'Weather data'}],[{name:'weather'}],{attachments,draft,results:new WeakSet([result])});
  for(const key of ['system','draft','tools','results','attachments'])assert.ok(categories[key]>0,key);
  const round1=contextSnapshot({categories,count:700,source:'provider',output:200,window:1024,toolReserve:20,generated:50});
  const round2=contextSnapshot({categories,count:150,source:'provider',output:50,window:1024,generated:70,compression:'trimmed'});
  assert.equal(round1.free,104);
  assert.equal(round2.free,804);
  assert.equal(round2.compression,'trimmed');
  assert.equal(Object.values(round1.categories).reduce((a,b)=>a+b),700);
  assert.equal(Object.values(round2.categories).reduce((a,b)=>a+b),150);
});

test('llama.cpp counts the templated prompt and keeps uploads and nonlocal drafts out of counting requests',async()=>{
  const received=[];
  const fetcher=async(url,options)=>{
    received.push({path:url.pathname,body:JSON.parse(options.body),headers:options.headers});
    return Response.json(url.pathname.endsWith('/apply-template')?{prompt:'<special> test'}:{tokens:[0,2,3]});
  };
  const provider={adapter:'llamacpp',baseUrl:'http://127.0.0.1:8085/proxy/v1',apiKey:'local-test'};
  const body={messages:[{role:'user',content:'Привет'}],tools:[{name:'search'}]};
  assert.equal(await countLlamaPrompt(provider,body,{fetcher}),3);
  assert.equal(await countLlamaPrompt({...provider,baseUrl:'https://remote.invalid/v1'},body,{fetcher}),null);
  assert.equal(await countLlamaPrompt(provider,{messages:[{role:'user',content:[{type:'image_url'}]}]},{fetcher}),null);
  assert.deepEqual(received.map(item=>item.path),['/proxy/apply-template','/proxy/tokenize']);
  assert.equal(received[0].headers.Authorization,'Bearer local-test');
  assert.deepEqual(received[1].body,{content:'<special> test',add_special:false,parse_special:true});
});
