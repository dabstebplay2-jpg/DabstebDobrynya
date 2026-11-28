const MiB=1024**2;
const GiB=1024**3;

export function guardSettings(raw,ramTotal,vramTotal) {
  const number=(key,min,max,fallback)=>Number.isInteger(raw?.[key])&&raw[key]>=min&&raw[key]<=max?raw[key]:fallback;
  const warning=number('warning',65,95,85);
  const vramReserve=vramTotal>0?Math.min(1024,Math.max(256,Math.round(vramTotal/MiB/8/128)*128)):1024;
  return {
    enabled:raw?.enabled!==false,mode:raw?.mode==='manual'?'manual':'auto',
    ramReserve:number('ramReserve',256,1048576,Math.min(4096,Math.max(512,Math.round(ramTotal/MiB/6/128)*128))),
    vramReserve:number('vramReserve',0,1048576,vramReserve),warning,critical:number('critical',warning+2,99,Math.max(94,warning+2)),
    idle:number('idle',0,86400,900),policy:['off','idle','pressure','both'].includes(raw?.policy)?raw.policy:'both',
    cancelActive:raw?.cancelActive!==false
  };
}

export function resourcePressure(sample,settings) {
  const warning=[],critical=[];
  const check=(name,total,used,reserve)=>{
    if(!(total>0)||!Number.isFinite(used))return;
    const free=total-used;
    if(free<reserve||used/total*100>=settings.warning)warning.push(name);
    if(free<Math.min(reserve*.40,total*.05)||used/total*100>=settings.critical)critical.push(name);
  };
  check('RAM',sample.ram.total,sample.ram.used,settings.ramReserve*MiB);
  check('commit',sample.commit?.limit,sample.commit?.used,settings.ramReserve*MiB);
  // A busy display adapter must not evict a model running on a separate GPU.
  const gpus=sample.gpus.filter(gpu=>Number.isFinite(gpu.free));
  const gpu=gpus.reduce((best,item)=>!best||item.free>best.free?item:best,null);
  if(gpu)check('VRAM',gpu.total,gpu.used,settings.vramReserve*MiB);
  return {level:critical.length?'critical':warning.length?'warning':'normal',reasons:critical.length?critical:warning};
}

// The measured profile applies only to the tested build, quantization and CUDA device.
function measuredBonsai(model,engine,sample) {
  return model.engine==='prism'&&model.meta.architecture==='qwen35'&&model.meta.quantization==='PQ2_0'&&
    /Ternary[- ]Bonsai[- ]2\.5[- ]27B/i.test(model.meta.name||'')&&String(engine?.version).includes('f70247610')&&
    sample.gpus.some(gpu=>/^NVIDIA GeForce RTX 3060$/i.test(gpu.name)&&gpu.total>=12*GiB);
}

export function adaptiveProfile(model,engine,sample,settings) {
  if(!model || !settings.enabled || settings.mode!=='auto'||!measuredBonsai(model,engine,sample))return model;
  const profile=model.profile||{};
  const measuredWindow=(profile.context||4096)<=16384&&(profile.parallel||1)===1;
  const fullOffload=profile.gpuLayers===undefined||profile.gpuLayers>=65;
  const defaults={...(engine.flags.includes('--cache-ram')?{promptCacheRam:256}:{}),
    ...(measuredWindow&&fullOffload&&engine.flags.includes('--load-mode')&&profile.mlock!=='on'?{mmap:'off'}:{})};
  return {...model,profile:{...defaults,...model.profile}};
}

export function forecastModel(model,engine,sample,previous) {
  if(!model||!Number.isFinite(model.bytes)||model.bytes<=0)return null;
  const profile=model.profile||{}, context=profile.context||4096;
  const altered=['cacheK','cacheV','mtp','batch','microBatch'].some(key=>profile[key]!==undefined)||
    profile.mlock==='on'||profile.gpuLayers!==undefined&&profile.gpuLayers<65;
  if(measuredBonsai(model,engine,sample)&&!altered&&(profile.parallel||1)===1&&context<=16384) {
    // Entire measured envelope at 16K, including room for cache growth and driver overhead.
    const bounded=Number.isInteger(profile.promptCacheRam)&&profile.promptCacheRam>=0&&profile.promptCacheRam<=256;
    const ram=profile.mmap==='off'?(bounded?2700:4800):(bounded?8250:9850);
    return {ram:ram*MiB,vram:8250*MiB,commit:11700*MiB,context,source:'Bonsai 16K · измеренный профиль'};
  }
  if(previous?.ram>0)return {...previous,context,source:'Предыдущий запуск этого профиля'};
  const gpu=sample.gpus.some(item=>Number.isFinite(item.free))&&profile.gpuLayers!==0&&model.engine!=='ollama';
  // Disk size is only a conservative starting allowance for unknown layouts.
  // Buffer lifetimes, KV and repacking vary with the architecture and engine.
  const allowance=Math.max(512*MiB,Math.ceil(model.bytes*.2))*(context>16384?Math.ceil(context/16384):1);
  return {ram:model.bytes+allowance,vram:gpu?model.bytes+allowance:null,commit:model.bytes+allowance,context,source:'Предварительная оценка'};
}

export function createResourceGuard({settings,sample,reclaim,report}) {
  let level='normal',candidate='normal',since=0,reasons=[],forecast=null,lastSample,pending;
  const history=[];
  const record=(text,severity='info')=>{
    const item={at:Date.now(),text,severity};
    history.unshift(item);if(history.length>30)history.pop();report?.(item);
    return item;
  };
  const inspect=value=>{
    lastSample=value;
    const config=settings(), pressure=resourcePressure(value,config);
    const now=value.sampledAt;
    if(!config.enabled){level=candidate='normal';reasons=[];return;}
    if(pressure.level!==candidate){candidate=pressure.level;since=now;}
    const interval=candidate==='normal'?12000:candidate==='critical'?6500:3500;
    if(candidate!==level&&now-since>=interval){
      level=candidate;reasons=pressure.reasons;
      record(level==='normal'?'Доступная память восстановилась.':'Дефицит памяти: '+reasons.join(', ')+'.',level==='normal'?'info':'warning');
    }
  };
  return {
    view:()=>({settings:settings(),level,reasons,history:history.slice(),forecast,sampledAt:lastSample?.sampledAt}),
    record,observe:inspect,
    preflight(value,projected,{recordEvent=true,released={}}={}) {
      inspect(value);
      if(recordEvent)forecast=projected;
      const config=settings();
      if(!config.enabled)return;
      const shortage=[];
      const need=(name,free,amount,recovery=0)=>{
        if(Number.isFinite(free)&&free+recovery<amount)shortage.push(name+' '+Math.ceil((amount-free-recovery)/MiB)+' МиБ');
      };
      need('RAM',value.ram.available,config.ramReserve*MiB+(projected?.ram||0),released.ram||0);
      if(Number.isFinite(value.commit?.limit)&&Number.isFinite(value.commit?.used)) {
        need('commit',value.commit.limit-value.commit.used,config.ramReserve*MiB+(projected?.commit||0),released.privateBytes||0);
      }
      const gpuFree=value.gpus.map(gpu=>gpu.free).filter(Number.isFinite);
      if(gpuFree.length&&projected?.vram)need('VRAM',Math.max(...gpuFree),config.vramReserve*MiB+projected.vram,released.vram||0);
      if(!shortage.length&&level!=='critical')return;
      const message=shortage.length?'Для операции не хватает: '+shortage.join(', ')+'. Освободите память или измените профиль запуска.':
        'Устойчивый критический дефицит памяти: '+reasons.join(', ')+'. Дождитесь восстановления.';
      if(recordEvent)record(message,'warning');
      throw Object.assign(new Error(message),{status:409,code:'RESOURCE_GUARD'});
    },
    tick() {
      if(pending)return pending;
      pending=(async()=>{
        const config=settings();if(!config.enabled)return;
        const value=await sample();inspect(value);
        if(config.mode==='auto')await reclaim({config,level,record,sample:value});
      })().finally(()=>{pending=null;});
      return pending;
    }
  };
}
