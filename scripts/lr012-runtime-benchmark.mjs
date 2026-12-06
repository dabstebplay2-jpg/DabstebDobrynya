import {execFile,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {appendFile,cp,mkdir,mkdtemp,realpath} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {isAbsolute,join,parse as parsePath} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {parseArgs,promisify} from 'node:util';

const {values}=parseArgs({options:{
  model:{type:'string'},output:{type:'string'},phase:{type:'string',default:'compare'},context:{type:'string'}
}});
const targetContext=values.context===undefined?undefined:Number(values.context);
if(process.platform!=='win32'||!values.model||!isAbsolute(values.model)||!['compare','stability','harness','smoke'].includes(values.phase)||
   targetContext!==undefined&&(values.phase!=='harness'||![4096,8192].includes(targetContext))) {
  throw Error('Usage on Windows: node scripts/lr012-runtime-benchmark.mjs --model <absolute-GGUF-path> --phase compare|stability|harness|smoke [--output <directory>] [--context 4096|8192 for harness]');
}
const run=promisify(execFile), repo=fileURLToPath(new URL('../',import.meta.url));
const model=await realpath(values.model), disk=parsePath(model).root.slice(0,2);
const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const MiB=1024**2;
const ps=(command,env={})=>run(shell,['-NoProfile','-NonInteractive','-Command',command],
  {env:{...process.env,...env},windowsHide:true,timeout:6000,maxBuffer:64000});
const activeLlama=async()=>JSON.parse((await ps('ConvertTo-Json -Compress -InputObject @(Get-Process llama-server -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)')).stdout);
const managedLlama=async()=>JSON.parse((await ps(`
  $owner = [int]$env:DD_BENCH_OWNER
  ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter ("Name='llama-server.exe' AND ParentProcessId="+$owner) |
    Select-Object -ExpandProperty ProcessId)`,{DD_BENCH_OWNER:String(dd.pid)})).stdout);
const original=await activeLlama();
if(original.length)throw Error('A llama-server process already runs. The benchmark leaves it alone.');

const destination=values.output?await realpath(values.output):tmpdir();
const dir=await mkdtemp(join(destination,'DD-LR012-'));
const artifacts=join(dir,'results.ndjson'), samples=join(dir,'resources.ndjson');
const record=async(event,data)=>{
  const line=JSON.stringify({event,data});
  await appendFile(artifacts,line+'\n');
  console.log(line);
};
const port=async()=>{
  const listener=createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const address=listener.address();
  await new Promise(resolve=>listener.close(resolve));
  return address.port;
};
const appPort=await port(), runtimePort=await port(), origin='http://127.0.0.1:'+appPort;
for(const name of ['server.mjs','src','prompts','vendor','skills'])await cp(join(repo,name),join(dir,name),{recursive:true});
await mkdir(join(dir,'home'));
await record('environment',{dir,origin,phase:values.phase,model,disk,runtimePort});
const dd=spawn(process.execPath,['server.mjs'],{cwd:dir,windowsHide:true,stdio:['ignore','pipe','pipe'],
  env:{...process.env,PORT:String(appPort),HOME:join(dir,'home'),USERPROFILE:join(dir,'home'),OLLAMA_MODELS:join(dir,'home','models')}});
const ddExit=once(dd,'exit');
for(const stream of [dd.stdout,dd.stderr])stream.on('data',data=>void appendFile(join(dir,'dd.log'),data).catch(()=>{}));

async function request(path,body,{method=body?'POST':'GET',signal=AbortSignal.timeout(300000)}={}) {
  return fetch(origin+path,{method,signal,headers:{origin,'content-type':'application/json','x-dabi-local-manager':'1'},
    ...(body?{body:JSON.stringify(body)}:{})});
}
async function json(path,body,method) {
  const response=await request(path,body,{method});
  return {status:response.status,body:await response.json()};
}
const invoke=(action,body={})=>json('/api/local-models',{...body,action,engine:'llama'});
function requireOk(result) {
  if(result.status>=400)throw Error(JSON.stringify(result));
  return result.body;
}

let selection, stage='setup', phase='', ownedPid, peak, pressureChild, samplerDone=false;
const sampleScript=`
  $id = [int]$env:DD_BENCH_PID
  $system = Get-CimInstance Win32_PerfRawData_PerfOS_Memory
  $process = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter ('IDProcess='+$id)
  $disk = Get-CimInstance Win32_PerfRawData_PerfDisk_LogicalDisk -Filter ("Name='"+$env:DD_BENCH_DISK+"'")
  $gpu = Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUProcessMemory -ErrorAction SilentlyContinue |
    Where-Object Name -Like ('pid_' + $id + '_*')
  $smi = & (Join-Path $env:SystemRoot 'System32/nvidia-smi.exe') --query-gpu=memory.used,memory.free --format=csv,noheader,nounits
  $values = if($LASTEXITCODE -eq 0) { ($smi | Select-Object -First 1) -split ',' }
  @{available=$system.AvailableBytes;commit=$system.CommittedBytes;commitLimit=$system.CommitLimit;
    hardPages=$system.PagesInputPersec;pageReads=$system.PageReadsPersec;diskReadBytes=$disk.DiskReadBytesPersec;
    workingSet=$process.WorkingSet;peakWorkingSet=$process.WorkingSetPeak;privateBytes=$process.PrivateBytes;
    privateWorkingSet=$process.WorkingSetPrivate;processFaults=$process.PageFaultsPersec;processReadBytes=$process.IOReadBytesPersec;
    dedicated=($gpu|Measure-Object -Property DedicatedUsage -Sum).Sum;shared=($gpu|Measure-Object -Property SharedUsage -Sum).Sum;
    gpuUsedMiB=$values[0];gpuFreeMiB=$values[1]} | ConvertTo-Json -Compress`;

const sampleLoop=(async()=>{
  while(!samplerDone){
    const pid=ownedPid, name=phase, step=stage;
    if(pid)try {
      const {stdout}=await ps(sampleScript,{DD_BENCH_PID:String(pid),DD_BENCH_DISK:disk});
      const sample=JSON.parse(stdout);
      if(pid===ownedPid&&peak) {
        await appendFile(samples,JSON.stringify({at:Date.now(),phase:name,stage:step,pid,...sample})+'\n');
        for(const key of ['workingSet','peakWorkingSet','privateBytes','privateWorkingSet','dedicated','shared','commit','gpuUsedMiB']) {
          if(sample[key]!=null&&Number.isFinite(Number(sample[key])))peak[key]=Math.max(peak[key]||0,Number(sample[key]));
        }
        for(const key of ['available','gpuFreeMiB'])if(sample[key]!=null&&Number.isFinite(Number(sample[key]))) {
          peak['min_'+key]=Math.min(peak['min_'+key]??Infinity,Number(sample[key]));
        }
      }
    } catch(error) {
      await appendFile(samples,JSON.stringify({at:Date.now(),phase:name,stage:step,unavailable:true,message:error.message.slice(0,300)})+'\n');
    }
    await delay(1200);
  }
})();

async function stop() {
  if(!ownedPid)return;
  stage='stop';
  requireOk(await invoke('engine-stop'));
  ownedPid=null;
  await record('resources-peak',{phase,...peak});
  await record('processes-after-stop',{phase,pids:await activeLlama()});
}
async function start(name,profile) {
  stage='admission';phase=name;
  if((await activeLlama()).length)throw Error('Unexpected llama-server before launch.');
  if(profile) {
    const options={id:selection.model,values:profile,profileMode:'advanced',auto:false};
    await record('projection',{phase,result:await invoke('command',options)});
    const saved=await invoke('profile',options);
    if(saved.status>=400){await record('profile-refused',{phase,result:saved});return false;}
  } else {
    if(targetContext!==undefined)requireOk(await invoke('profile',{id:selection.model,
      values:{context:targetContext},profileMode:'auto',auto:false}));
    await record('projection',{phase,result:await invoke('profile-recommend',{id:selection.model})});
  }
  const begin=performance.now(), launch=invoke('engine-start',{id:selection.model});
  let starting=true;
  const settled=launch.finally(()=>{starting=false;});
  const capture=(async()=>{
    while(starting) {
      const ids=await managedLlama();
      if(ids.length===1){ownedPid=ids[0];peak={};stage='loading';break;}
      await delay(500);
    }
  })();
  const result=await settled;
  await capture;
  await record('launch',{phase,ms:performance.now()-begin,result});
  if(result.status>=400){await stop().catch(()=>{});ownedPid=null;return false;}
  const state=requireOk(await invoke('engine-check'));
  if(!state.api||!state.modelReady||state.owner!=='app')throw Error('Runtime has not confirmed the ready model.');
  if(ownedPid!==state.pid){ownedPid=state.pid;peak={};}
  await record('ready',{phase,pid:state.pid,context:state.models?.[0]?.runtimeContext});
  if(targetContext!==undefined&&state.models?.[0]?.runtimeContext!==targetContext) {
    throw Error('The active model did not admit the requested context.');
  }
  stage='ready';return true;
}
const settings=active=>json('/api/model-settings',{...selection,active},'PUT').then(requireOk);

async function chat(label,messages,extra={},cancel=false) {
  stage=label;
  const controller=new AbortController(), begin=performance.now();
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(210000)]);
  const response=await request('/api/chat',{...selection,searchMode:'off',reasoningMode:'none',messages,...extra},{signal});
  const packets=[], reader=response.body.getReader(), chunks=new TextDecoder();
  let raw='', first=null, cancelled=false;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done)break;
      raw+=chunks.decode(value,{stream:true});
      let end;
      while((end=raw.indexOf('\n'))!==-1) {
        const line=raw.slice(0,end).trim();raw=raw.slice(end+1);
        if(!line)continue;
        const row=JSON.parse(line);packets.push(row);
        if(first===null&&['delta','reasoning'].includes(row.type)&&row.text) {
          first=performance.now()-begin;
          if(cancel) {cancelled=true;controller.abort();break;}
        }
      }
    }
  } catch(error) {if(!cancelled)throw error;}
  if(raw.trim()&&!cancelled)packets.push(JSON.parse(raw));
  const metrics=packets.findLast(p=>p.type==='metrics');
  const validated=packets.findLast(p=>p.type==='validated_output'&&!p.provisional);
  const detail={phase,label,http:response.status,ms:performance.now()-begin,firstStreamMs:first,cancelled,
    types:[...new Set(packets.map(p=>p.type))],reply:validated?.text??packets.filter(p=>p.type==='delta').map(p=>p.text).join(''),
    errorPackets:packets.filter(p=>p.type==='error'||p.error),done:packets.findLast(p=>p.type==='done'),
    metrics,task:packets.findLast(p=>p.type==='task')?.task,
    work:packets.filter(p=>p.type==='work_event').map(p=>p.event)};
  await record('turn',detail);
  if(metrics?.reason==='resources'||detail.errorPackets.some(error=>error.category==='resources'||error.code==='RESOURCE_GUARD')) {
    throw Object.assign(Error('Resource Guard stopped this trial.'),{code:'RESOURCE_GUARD'});
  }
  return detail;
}
const user=content=>({role:'user',content});
const compareText='Output only the word blue, separated by spaces, at least one hundred times.';
function benchmarkPrompt(size) {
  return (size===0?'':(' amber'.repeat(size)+'\nThe material above is a synthetic token count sample. '))+compareText;
}

async function compare() {
  // Keep the architecture and batch settings fixed while comparing context sizes.
  const base={gpuLayers:999,cpuMoeLayers:24,moeCache:0,parallel:1,flash:'on',mmap:'on',lazy:'auto',
    fit:'off',repack:'off',batch:512,microBatch:128,cacheK:'f16',cacheV:'f16',promptCacheRam:0,checkpoints:0};
  await settings({maxOutput:32,temperature:0,tools:'disabled'});
  for(const context of [2048,4096,8192]) {
    if(!await start('ctx-'+context,{...base,context}))continue;
    try {
      for(const size of [0,640])for(const repeat of [1,2]) {
        await chat((size?'medium':'short')+'-'+(repeat===1?'first':'repeat'),[user(benchmarkPrompt(size))]);
      }
      if(context>=4096)await chat('long-first',[user(benchmarkPrompt(context===8192?4500:1800))]);
    } catch(error) {
      if(error.code!=='RESOURCE_GUARD')throw error;
      await record('profile-stopped',{phase,reason:error.message});
    } finally {await stop();}
  }
}

async function stability() {
  if(!await start('automatic'))throw Error('The automatic profile was not admitted.');
  await settings({maxOutput:32,temperature:0,tools:'disabled'});
  for(const size of [0,640])for(const repeat of [1,2]) {
    await chat('tuned-'+(size?'medium':'short')+'-'+(repeat===1?'first':'repeat'),[user(benchmarkPrompt(size))]);
  }
  const observation=requireOk(await json('/api/local-models')).models.find(item=>item.id===selection.model);
  await record('runtime-observation',{context:observation?.runtimeContext,timing:observation?.runtimeTiming});
  await settings({maxOutput:96,temperature:0,tools:'disabled'});
  const results=[];
  for(let turn=1;turn<=20;turn++){
    const result=await chat('sequence-'+turn,[user('Reply with exactly the word blue and no punctuation.')]);
    results.push({turn,status:result.metrics?.status,reply:!!result.reply});
  }
  await record('sequence-summary',results);
  const dialogueId='bench-dialogue-'+randomUUID(), dialogue=[];
  let revision=null;
  async function saveDialogue() {
    const saved={id:dialogueId,title:'Isolated dialogue history',selection,messages:dialogue};
    const ack=requireOk(await json('/api/chats',{chats:[saved],revisions:{[dialogueId]:revision}},'PUT'));
    revision=ack.revisions[dialogueId];
  }
  for(const next of [null,'Repeat the notebook code exactly.','What does the number in that code equal?',
    'Add one to that number.','Name the tree cited at the beginning.','Answer with the original code again.',
    'Now give only the number after the hyphen.','End by writing the original code exactly.']) {
    dialogue.push({...user(next||'A synthetic notebook has code MAPLE-47. Reply with OK only.'),id:randomUUID()});
    await saveDialogue();
    const history=requireOk(await json('/api/chats')).chats.find(item=>item.id===dialogueId);
    const result=await chat('dialogue-'+dialogue.length,history.messages,{chatId:dialogueId});
    if(result.reply)dialogue.push({role:'assistant',id:randomUUID(),content:result.reply});
  }
  await saveDialogue();
  await record('dialogue-saved',{phase,stored:requireOk(await json('/api/chats')).chats.find(item=>item.id===dialogueId)?.messages.length});
  await chat('cancel',[user('Write a very long list of the word blue, with spaces, starting now.')],{},true);
  await chat('after-cancel',[user('Reply with OK only.')]);
  const current=requireOk(await json('/api/local-models?view=resources'));
  const available=current.ram.available-current.guard.settings.ramReserve*MiB;
  const addedMiB=Math.min(384,Math.floor((available/MiB-512)/2));
  if(addedMiB>=64) {
    pressureChild=spawn(process.execPath,['-e','const b=Buffer.alloc(Number(process.argv[1])*1024*1024);for(let i=0;i<b.length;i+=4096)b[i]=1;process.send("ready");setInterval(()=>b[0],1000);',String(addedMiB)],
      {windowsHide:true,stdio:['ignore','ignore','pipe','ipc']});
    await once(pressureChild,'message',{signal:AbortSignal.timeout(10000)});
    await record('moderate-load',{addedMiB,availableOverReserve:available});
    try {await chat('moderate-load',[user('Answer with the number five.')]);}
    finally {const stopped=once(pressureChild,'exit');pressureChild.kill();await stopped;pressureChild=null;}
  } else await record('moderate-load-skipped',{availableOverReserve:available});
  await stop();
  if(!await start('restart'))throw Error('The clean restart was not admitted.');
  await chat('after-restart',[user('Reply with OK only.')]);
  await checkHarness();
  await stop();
}

async function checkHarness() {
  await settings({maxOutput:384,temperature:0,tools:'enabled'});
  await record('model-info',await json('/api/model-info?'+new URLSearchParams({kind:'api',id:selection.providerId,model:selection.model})));
  const chatId='bench-'+randomUUID();
  // The runner uses only an isolated DD Workspace. No saved user chats or real files are attached.
  for(const [label,prompt,output] of [
    ['tool-read','Use the Workspace tool to read lookup.txt. Reply with the exact code in that file.',null],
    ['html','Create check.html in Workspace with exactly <h1>Cedar Trial</h1>. Use the tool to save the file, then report whether it was written.','check.html'],
    ['multi-step','Use Workspace to read lookup.txt. Then use Workspace to save result.txt containing just the exact code from lookup.txt. Read result.txt to verify it.','result.txt'],
    ['context-overflow','Follow the exact long synthetic user request. '+' map'.repeat(10000),null]
  ]) {
    const id=chatId+'-'+label, message={...user(prompt),id:'source'};
    requireOk(await json('/api/chats',{chats:[{id,title:'Isolated '+label,selection,messages:[message]}]},'PUT'));
    const project=requireOk(await json('/api/workspace',{chatId:id,action:'create',name:'Isolated '+label,
      files:[{path:'lookup.txt',content:'Code: CEDAR-271'}]}));
    const params={chatId:id,projectId:project.id};
    await chat(label,[message],{chatId:id,searchProtocol:4,workspace:{enabled:true,projectId:project.id},
      task:{userId:'source',replyId:'reply'}});
    await record('workspace-result',{phase,label,
      manifest:await json('/api/workspace?'+new URLSearchParams(params)),
      ...(output?{file:await json('/api/workspace/file?'+new URLSearchParams({...params,path:output}))}:{})});
  }
  const logs=requireOk(await invoke('engine-log')).log;
  await record('engine-tail',{phase,log:logs.slice(-18000)});
}

try {
  let available=false;
  for(let i=0;i<80;i++){if(await fetch(origin+'/api/config').then(r=>r.ok,()=>false)){available=true;break;}await delay(200);}
  if(!available)throw Error('The isolated DD instance failed to start.');
  const manager=requireOk(await invoke('detect'));
  await record('engine',manager.engines.find(item=>item.id==='llama'));
  requireOk(await invoke('engine-settings',{host:'127.0.0.1',port:runtimePort}));
  const {id}=requireOk(await invoke('import',{path:model,mode:'reference'}));
  selection={kind:'api',providerId:id,model:id};
  if(values.phase==='compare')await compare();
  else if(values.phase==='stability')await stability();
  else {
    if(!await start(values.phase))throw Error('The automatic profile was not admitted.');
    if(values.phase==='harness')await checkHarness();
    else {
      await settings({maxOutput:96,temperature:0,tools:'disabled'});
      const result=await chat('smoke-chat',[user('What is 17 plus 25? Answer with the number.')]);
      if(result.metrics?.status!=='completed'||!result.reply.includes('42'))throw Error('Compatibility chat did not complete as expected.');
    }
    await stop();
  }
} catch(error) {
  await record('failed',{phase,stage,message:error.message,code:error.code});
  process.exitCode=1;
} finally {
  if(pressureChild)pressureChild.kill();
  if(ownedPid)await stop().catch(()=>{});
  await invoke('engine-stop').catch(()=>{});
  samplerDone=true;
  await sampleLoop;
  dd.kill();await ddExit;
  console.log('Artifacts: '+dir);
}
