import {execFile} from 'node:child_process';
import {statfs} from 'node:fs/promises';
import {cpus,freemem,totalmem} from 'node:os';
import {join,parse} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {checkedPath} from './local-weights.mjs';

const exec=promisify(execFile);
const windows=process.platform==='win32';
const number=text=>text===''||!Number.isFinite(Number(text))?null:Number(text);
const bytes=text=>number(text)===null?null:Number(text)*1024**2;
const cpuTimes=()=>cpus().reduce((sum,{times})=>({
  idle:sum.idle+times.idle,total:sum.total+Object.values(times).reduce((a,b)=>a+b,0)
}),{idle:0,total:0});

async function nvidiaInfo() {
  const candidates=windows?[
    join(process.env.SystemRoot||'C:\\Windows','System32','nvidia-smi.exe'),
    join(process.env.ProgramFiles||'C:\\Program Files','NVIDIA Corporation','NVSMI','nvidia-smi.exe')
  ]:['/usr/bin/nvidia-smi','/usr/local/bin/nvidia-smi'];
  for (const path of candidates) {
    try {
      const {path:executable}=await checkedPath(path);
      const {stdout}=await exec(executable,['--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu,driver_version',
        '--format=csv,noheader,nounits'],{windowsHide:true,shell:false,timeout:3000,maxBuffer:65536});
      return stdout.trim().split(/\r?\n/).filter(Boolean).slice(0,32).map(row=>{
        const [name,total,used,utilization,temperature,driver]=row.split(',').map(item=>item.trim());
        return {name,total:bytes(total),used:bytes(used),utilization:number(utilization),temperature:number(temperature),driver};
      });
    } catch {}
  }
  if (!windows) return [];
  try {
    const powershell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout}=await exec(powershell,['-NoProfile','-NonInteractive','-Command',
      'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name | ConvertTo-Json -Compress'],
    {windowsHide:true,shell:false,timeout:4000,maxBuffer:32768});
    const names=JSON.parse(stdout);
    return [names].flat().filter(name=>typeof name==='string').map(name=>({name,total:null,used:null,temperature:null,utilization:null}));
  } catch { return []; }
}

async function ownProcesses(pids) {
  if(!windows||!pids.length)return [];
  const root=process.env.SystemRoot||'C:\\Windows';
  const options={windowsHide:true,shell:false,timeout:3500,maxBuffer:65536};
  const memory=exec(join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',
      'Get-Process -Id ($env:DABI_LMM_PIDS.Split(",") -as [int[]]) -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64 | ConvertTo-Json -Compress'],
    {...options,env:{...process.env,DABI_LMM_PIDS:pids.join(',')}})
    .then(({stdout})=>[JSON.parse(stdout)].flat().filter(Boolean),()=>[]).catch(()=>[]);
  const gpu=exec(join(root,'System32','nvidia-smi.exe'),['--query-compute-apps=pid,used_gpu_memory','--format=csv,noheader,nounits'],options)
    .then(({stdout})=>stdout.trim().split(/\r?\n/u).map(row=>row.split(',').map(value=>value.trim())),()=>[]);
  const [processes,compute]=await Promise.all([memory,gpu]);
  return pids.map(pid=>{
    const usage=compute.filter(([id])=>Number(id)===pid).map(([,value])=>bytes(value)).filter(value=>value!==null);
    return {pid,ram:processes.find(proc=>proc.Id===pid)?.WorkingSet64??null,
      vram:usage.length?usage.reduce((sum,value)=>sum+value,0):null};
  });
}

export function resourceSampler() {
  let cache, pending, hardware;
  return async function sample(paths,activePids=[]) {
    const pids=activePids.filter(pid=>Number.isSafeInteger(pid)&&pid>0);
    if (cache&&performance.now()-cache.at<4000&&cache.processList===pids.join(',')) return cache.value;
    if (pending) return pending;
    pending=(async()=>{
      const start=cpuTimes();
      const roots=[...new Set(paths.map(path=>parse(path).root).filter(Boolean))];
      const [gpus,disks,processes]=await Promise.all([nvidiaInfo(),Promise.all(roots.map(async root=>{
        try {
          const {bsize,blocks,bavail}=await statfs(root);
          return {root,total:blocks*bsize,free:bavail*bsize};
        } catch {return {root,total:null,free:null};}
      })),ownProcesses(pids),delay(250)]);
      const end=cpuTimes();
      hardware=gpus.length?gpus:hardware;
      const time=end.total-start.total;
      const value={cpu:{name:cpus()[0]?.model||null,threads:cpus().length,
        utilization:time>0?Math.round(100*(1-(end.idle-start.idle)/time)):null},
        ram:{total:totalmem(),used:totalmem()-freemem()},gpus:gpus.length?gpus:(hardware||[]).map(({name})=>({name})),
        disks,processes,scope:'system',sampledAt:Date.now()};
      cache={at:performance.now(),processList:pids.join(','),value};
      return value;
    })().finally(()=>{pending=null;});
    return pending;
  };
}
