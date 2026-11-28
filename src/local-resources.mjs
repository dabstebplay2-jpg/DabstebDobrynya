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
        const capacity=bytes(total), allocated=bytes(used);
        return {name,total:capacity,used:allocated,free:capacity!=null&&allocated!=null?Math.max(0,capacity-allocated):null,
          utilization:number(utilization),temperature:number(temperature),driver};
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

async function windowsMemory(pids) {
  if(!windows)return {processes:pids.filter(pid=>pid===process.pid).map(pid=>{
    const {rss,heapUsed,external}=process.memoryUsage();return {pid,ram:rss,heapUsed,external};
  })};
  const root=process.env.SystemRoot||'C:\\Windows';
  const command=`
    $ids = $env:DABI_LMM_PIDS.Split(',') -as [int[]]
    $system = Get-CimInstance Win32_PerfRawData_PerfOS_Memory
    $filter = ($ids | ForEach-Object { 'IDProcess=' + $_ + ' OR CreatingProcessID=' + $_ }) -join ' OR '
    $private = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter $filter -ErrorAction SilentlyContinue
    $own = @(($ids + @($private | Where-Object { $_.IDProcess -ne $PID -and $_.Name -notmatch '^(nvidia-smi|powershell)(#|$)' } | ForEach-Object IDProcess)) | Select-Object -Unique)
    $graphics = Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUProcessMemory -ErrorAction SilentlyContinue
    $processes = foreach ($p in (Get-Process -Id $own -ErrorAction SilentlyContinue)) {
      $g = $graphics | Where-Object Name -Like ('pid_' + $p.Id + '_*')
      $counter = $private | Where-Object IDProcess -eq $p.Id
      @{pid=$p.Id; name=$p.ProcessName; ram=$p.WorkingSet64; privateBytes=$p.PrivateMemorySize64;
        privateRam=$counter.WorkingSetPrivate; parentPid=$counter.CreatingProcessID;
        vram=($g | Measure-Object -Property DedicatedUsage -Sum).Sum;
        sharedGpu=($g | Measure-Object -Property SharedUsage -Sum).Sum}
    }
    @{commit=@{used=$system.CommittedBytes;limit=$system.CommitLimit};cache=$system.CacheBytes;
      standby=([double]$system.StandbyCacheCoreBytes+[double]$system.StandbyCacheNormalPriorityBytes+[double]$system.StandbyCacheReserveBytes);
      processes=@($processes)} | ConvertTo-Json -Depth 4 -Compress`;
  try {
    const {stdout}=await exec(join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,shell:false,timeout:4500,maxBuffer:65536,
        env:{...process.env,DABI_LMM_PIDS:pids.join(',')}});
    return JSON.parse(stdout);
  } catch {return {processes:[{pid:process.pid,name:'node',ram:process.memoryUsage.rss()}]};}
}

export function resourceSampler() {
  let cache, pending, hardware;
  return async function sample(paths,activePids=[],fresh=false) {
    const pids=[...new Set([process.pid,...activePids.filter(pid=>Number.isSafeInteger(pid)&&pid>0)])];
    const key=JSON.stringify([paths,pids]);
    if (!fresh&&cache&&performance.now()-cache.at<4000&&cache.key===key) return cache.value;
    if (pending) {
      if (!fresh&&pending.key===key) return pending.promise;
      await pending.promise;
      return sample(paths,activePids,fresh);
    }
    const promise=(async()=>{
      const start=cpuTimes();
      const roots=[...new Set(paths.map(path=>parse(path).root).filter(Boolean))];
      const [gpus,disks,memory]=await Promise.all([nvidiaInfo(),Promise.all(roots.map(async root=>{
        try {
          const {bsize,blocks,bavail}=await statfs(root);
          return {root,total:blocks*bsize,free:bavail*bsize};
        } catch {return {root,total:null,free:null};}
      })),windowsMemory(pids),delay(250)]);
      const end=cpuTimes();
      hardware=gpus.length?gpus:hardware;
      const time=end.total-start.total;
      const available=freemem();
      const value={...memory,cpu:{name:cpus()[0]?.model||null,threads:cpus().length,
        utilization:time>0?Math.round(100*(1-(end.idle-start.idle)/time)):null},
        ram:{total:totalmem(),used:totalmem()-available,available},gpus:gpus.length?gpus:(hardware||[]).map(({name})=>({name})),
        disks,scope:'system',sampledAt:Date.now()};
      cache={at:performance.now(),key,value};
      return value;
    })().finally(()=>{pending=null;});
    pending={key,promise};
    return promise;
  };
}
