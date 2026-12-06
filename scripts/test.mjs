import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createWriteStream} from 'node:fs';
import {lstat,mkdir,mkdtemp,readFile,readdir,readlink,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {availableParallelism,release,tmpdir} from 'node:os';
import {dirname,join,relative,resolve,sep} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=realpathRoot();
const windows=process.platform==='win32';
const quick=['adaptive-context','agent-skills','artifact-formats','model-tools','providers','test-infrastructure'];
const integration=['agent-core-p04','core-resilience','execution-sandbox','integration-tools','managed-cancellation','provider-credentials'];
const targets={
  'dd-sec-01':['provider-credentials','providers','llamacpp','local-runtime'],
  'agent-execution':['agent-execution'],
  'local-model-manager':['local-model-manager','local-model-discovery','local-runtime']
};
const profiles={quick:4,targeted:1,regression:4,stress:Math.min(64,Math.max(4,availableParallelism()-1)),integration:2};
const usage=`node scripts/test.mjs [quick|targeted|regression|stress|integration] [--jobs=N] [--docker] [test/target ...]
Targets: dd-sec-01, agent-execution, local-model-manager, or a filename from tests/.
Default: regression, at most four concurrent files. --docker is for integration only.`;
const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'});
const normalize=path=>path.split(sep).join('/');
const digest=value=>createHash('sha256').update(value).digest('hex');
function realpathRoot(){return fileURLToPath(new URL('../',import.meta.url));}

function options(args){
  const [profile='regression',...rest]=args;
  if(profile==='--help'||profile==='-h')return;
  if(!Object.hasOwn(profiles,profile))throw Error(usage);
  const files=[];
  let jobs,docker=false;
  for(const arg of rest){
    if(arg==='--docker'&&profile==='integration')docker=true;
    else if(arg.startsWith('--jobs=')&&jobs===undefined)jobs=Number(arg.slice(7));
    else if(!arg.startsWith('-')&&profile==='targeted')files.push(arg.replace(/^tests[/\\]/u,'').replace(/\.mjs$/u,''));
    else throw Error('Unsupported or duplicate option: '+arg);
  }
  if(profile==='targeted'&&!files.length)throw Error('Targeted requires at least one test or subsystem.');
  jobs??=profiles[profile];
  if(!Number.isInteger(jobs)||jobs<1||jobs>64||(profile!=='stress'&&jobs>4))
    throw Error('Use 1–4 workers, or select stress to use up to 64.');
  const names=profile==='quick'?quick:profile==='integration'?integration:
    profile==='targeted'?files.flatMap(name=>targets[name]||[name]):null;
  return {profile,jobs,docker,names};
}

const sourcePath=/^(?:(?:app\.js|index\.html|server\.mjs|[^/]+\.css)$|(?:src|tests|prompts|assets|vendor|skills|execution)\/|scripts\/test\.mjs$)/u;
const privatePath=/(?:^|\/)(?:data|node_modules|\.git|secrets?|credentials?|backups?)(?:\/|$)|(?:^|\/)(?:\.env(?:\.|$)|config\.json$)|\.(?:pem|pfx|p12|key)$/iu;
async function capture(destination) {
  const names=[...new Set(git('ls-files','-z','--cached','--others','--exclude-standard').split('\0'))]
    .filter(name=>sourcePath.test(name)&&!privatePath.test(name)).sort();
  const files=[];
  for(const name of names){
    const source=join(root,name);
    if(!within(root,await realpath(source))||!(await lstat(source)).isFile())throw Error('Unsafe or missing source: '+name);
    const bytes=await readFile(source);
    await mkdir(dirname(join(destination,name)),{recursive:true});
    await writeFile(join(destination,name),bytes);
    files.push({name,sha256:digest(bytes)});
  }
  return files;
}
function within(base,path){
  const rel=relative(base,path);
  return rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&resolve(base,rel)===resolve(path));
}
function lines(text){return text.trim().split(/\r?\n/u).filter(Boolean).map(line=>JSON.parse(line));}
async function readEvents(path){
  try {return lines(await readFile(path,'utf8'));}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
}
function alive(pid){
  try {process.kill(pid,0);return true;}
  catch(error){return error.code==='EPERM';}
}
function processLifetimes(trace,child) {
  const observed=new Map();
  for(const entry of trace){
    const pid=entry.childPid??entry.pid;
    if(entry.event==='child-start'||entry.event==='process-start'){
      const previous=observed.get(pid);
      if(!previous||previous.done)observed.set(pid,{pid,at:entry.at,
        parent:entry.event==='child-start'?entry.pid:entry.parent,
        name:entry.tool?.startsWith('powershell')||entry.tool?.endsWith('-fixture')?'powershell':entry.tool||'node'});
    }else if(entry.event==='child-exit'||entry.event==='process-exit'){
      if(observed.has(pid))observed.get(pid).done=true;
    }
  }
  if(child?.pid)observed.set(child.pid,{pid:child.pid,name:'node',done:child.exitCode!==null||child.signalCode!==null,
    at:observed.get(child.pid)?.at});
  return observed;
}
async function cleanupProcesses(observed,work){
  const pending=[...observed.values()].filter(entry=>!entry.done&&alive(entry.pid));
  const outcome={observed:observed.size,forcedCleanup:[],remaining:[],reused:[]};
  if(!pending.length)return outcome;
  if(windows){
    // PIDs can be reused before suite teardown. Inspect only unfinished lifetimes and hold
    // the verified process handle while stopping that specific process.
    const marker=pathToFileURL(join(work,'snapshot','tests','support','isolation.mjs')).href;
    const input=Buffer.from(JSON.stringify({pending,marker}),'utf8').toString('base64');
    const command=`
      $ProgressPreference = 'SilentlyContinue'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      $inputData = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${input}')) | ConvertFrom-Json
      $result = foreach ($row in $inputData.pending) {
        $check = 'remaining'
        $proc = Get-Process -Id $row.pid -ErrorAction SilentlyContinue
        if (!$proc) { $check = 'gone' }
        elseif ($proc.ProcessName -ne $row.name) { $check = 'reused' }
        else {
          try {
            $handle = $proc.Handle
            $identity = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $row.pid) -ErrorAction Stop
            if ($row.name -eq 'node') {
              $owned = $identity.CommandLine -and $identity.CommandLine.Contains('--import=' + $inputData.marker)
            } else {
              $started = ([DateTimeOffset]$proc.StartTime).ToUnixTimeMilliseconds()
              $owned = $identity.ParentProcessId -eq $row.parent -and $row.at -and
                $started -le ($row.at + 100) -and $started -ge ($row.at - 2000)
            }
            if (!$owned) { $check = 'reused' }
            elseif (!$proc.HasExited) {
              $proc.Kill()
              if ($proc.WaitForExit(2000)) { $check = 'forcedCleanup' }
            } else { $check = 'gone' }
          } catch { if ($proc.HasExited) { $check = 'gone' } }
          finally { $proc.Dispose() }
        }
        [pscustomobject]@{pid=$row.pid; result=$check}
      }
      ConvertTo-Json -Compress -InputObject @($result)`;
    const powershell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    try {
      const results=JSON.parse(execFileSync(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',
        Buffer.from(command,'utf16le').toString('base64')],{encoding:'utf8',timeout:12000,windowsHide:true,stdio:['ignore','pipe','pipe']}));
      for(const row of results)if(Object.hasOwn(outcome,row.result))outcome[row.result].push(row.pid);
    } catch {outcome.remaining=pending.map(entry=>entry.pid);}
    return outcome;
  }
  for(const entry of pending){
    const cwd=process.platform==='linux'?await readlink('/proc/'+entry.pid+'/cwd').catch(()=>null):null;
    if(cwd&&within(work,cwd)){
      try {process.kill(entry.pid,'SIGKILL');outcome.forcedCleanup.push(entry.pid);}catch{}
    }
  }
  if(outcome.forcedCleanup.length)await delay(150);
  outcome.remaining=pending.filter(entry=>alive(entry.pid)).map(entry=>entry.pid);
  return outcome;
}
function dockerPath(){
  const search=(process.env.PATH||'').split(windows?';':':').filter(Boolean);
  if(windows&&process.env.ProgramFiles)search.unshift(join(process.env.ProgramFiles,'Docker','Docker','resources','bin'));
  return Promise.any(search.map(async dir=>{
    const file=resolve(dir.replace(/^"|"$/gu,''),windows?'docker.exe':'docker');
    if(!(await lstat(file)).isFile()&&!(await lstat(file)).isSymbolicLink())throw Error('Not a Docker executable');
    return realpath(file);
  })).catch(()=>{throw Error('Docker CLI is required for integration --docker.');});
}
async function makeEnvironment(work,logs,port,marker,docker){
  const directories=['temp','home','home/AppData/Local','home/AppData/Roaming','public/Documents','drive/Users','drive/junction-target','ports'];
  for(const dir of directories)await mkdir(join(work,dir),{recursive:true});
  if(windows)await symlink(join(work,'drive','junction-target'),join(work,'drive','Users','All Users'),'junction');
  const env=Object.fromEntries(Object.entries(process.env)
    .filter(([name])=>/^(SystemRoot|WINDIR|ComSpec|OS|PATHEXT|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/iu.test(name)));
  const system=windows?[join(process.env.SystemRoot,'System32'),join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0'),process.env.SystemRoot]:[];
  return {...env,PATH:[dirname(process.execPath),...system].join(windows?';':':'),
    HOME:join(work,'home'),USERPROFILE:join(work,'home'),APPDATA:join(work,'home','AppData','Roaming'),
    LOCALAPPDATA:join(work,'home','AppData','Local'),TEMP:join(work,'temp'),TMP:join(work,'temp'),TMPDIR:join(work,'temp'),
    PUBLIC:join(work,'public'),SystemDrive:join(work,'drive'),OLLAMA_MODELS:join(work,'home','ollama-models'),
    DD_TEST_WORK:work,DD_TEST_LOGS:logs,DD_TEST_PORTS:join(work,'ports'),DD_TEST_SENTINEL:marker,DD_TEST_UNREGISTERED_PORT:String(port),
    NODE_OPTIONS:'--import='+pathToFileURL(join(work,'snapshot','tests','support','isolation.mjs')).href,
    ...(docker?{DD_TEST_EXECUTION:'1',DD_TEST_DOCKER:docker}:{})};
}
const knownSkips={
  'HTTP tool loop returns a real Python artifact and downloads its persisted bytes':'Docker integration requires integration --docker.',
  'another DD process cannot open the same writable data directory':'This platform lacks OS-owned chat IPC.',
  'Windows PowerShell parses the production picker with Cyrillic':'Windows-only fixture.',
  'Windows inventory includes all local roots, totals and inaccessible drives':'Windows-only fixture.',
  'Windows portable ZIP extraction rejects traversal and special file entries':'Windows-only fixture.'
};
function summarize(report,events,trace){
  const summary=events.findLast(event=>event.type==='test:summary');
  report.counts=summary?.counts??null;
  report.skips=events.filter(event=>event.skip).map(event=>({test:event.name,
    reason:typeof event.skip==='string'?event.skip:knownSkips[event.name]||
      (event.file?.endsWith('task-repository.mjs')?'This platform lacks OS-owned task IPC.':null)}));
  report.problems=events.filter(event=>event.type==='test:fail'&&!event.todo&&!event.skip).map(event=>{
    const file=event.file?normalize(relative(report.snapshotDirectory,event.file)):null;
    const phase=trace.findLast(item=>item.event==='phase-abort'&&item.test===event.name)
      ||trace.findLast(item=>item.event==='phase-start'&&item.test===event.name);
    return {test:event.name,file,line:event.line,failure:event.failure,phase:phase?.phase||'test execution',detail:phase?.detail,ms:event.ms};
  });
  report.phases=trace.filter(event=>event.event==='phase-end');
  report.children=trace.filter(event=>event.event==='child-exit').reduce((result,event)=>{
    const value=result[event.tool]??={count:0,totalMs:0,maxMs:0};
    value.count++;value.totalMs+=event.ms;value.maxMs=Math.max(value.maxMs,event.ms);return result;
  },{});
  if(!summary)report.errors.push('Node did not produce a test summary.');
  if(report.skips.some(skip=>!skip.reason))report.errors.push('At least one skip has no reason.');
  if(report.counts?.todo)report.errors.push('TODO tests do not qualify as an accepted run.');
}

async function run(options){
  if(Number(process.versions.node.split('.')[0])!==26)throw Error('DD test profiles require Node.js 26.x.');
  const base=windows?join(process.env.PUBLIC||'C:/Users/Public','Documents'):tmpdir();
  const folder=await mkdtemp(join(await realpath(base),'dd-tests-'));
  const work=join(folder,'work'),logs=join(folder,'trace'),snapshot=join(work,'snapshot'), marker=join(folder,'outside-work.txt');
  const report={head:git('rev-parse','HEAD').trim(),node:process.version,platform:process.platform,osRelease:release(),
    ...options,snapshotDirectory:snapshot,logs:folder,errors:[]};
  console.log('DD test profile '+options.profile+' → '+folder);
  const started=Date.now();
  const markerContent='DD synthetic out-of-bounds filesystem sentinel\n';
  const probe=createServer(socket=>{report.unregisteredConnections++;socket.destroy();});
  report.unregisteredConnections=0;
  let child,timer,stopReason,docker;
  const stop=reason=>{
    stopReason??=reason;
    if(child?.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  };
  const interrupt=()=>stop('Interrupted by SIGINT.'), terminate=()=>stop('Interrupted by SIGTERM.');
  process.once('SIGINT',interrupt);process.once('SIGTERM',terminate);
  try{
    await mkdir(snapshot,{recursive:true});await mkdir(logs);
    await writeFile(marker,markerContent);
    const files=await capture(snapshot);
    report.snapshotId=digest(JSON.stringify(files));
    await writeFile(join(folder,'snapshot.json'),JSON.stringify({head:report.head,files},null,2));
    const tests=files.map(file=>file.name).filter(name=>/^tests\/[^/]+\.mjs$/u.test(name));
    const selected=options.names?[...new Set(options.names.map(name=>'tests/'+name+'.mjs'))]:tests;
    if(!selected.length||selected.some(name=>!tests.includes(name)))throw Error('No matching tests or unknown test: '+selected.filter(name=>!tests.includes(name)).join(', '));
    report.files=selected;
    if(options.docker)docker=await dockerPath();
    probe.listen(0,'127.0.0.1');await once(probe,'listening');
    const env=await makeEnvironment(work,logs,probe.address().port,marker,docker);
    if(stopReason)throw Error(stopReason);
    child=spawn(process.execPath,[env.NODE_OPTIONS,'--test','--test-concurrency='+options.jobs,'--test-reporter=tap',
      '--test-reporter-destination='+join(folder,'tests.tap'),'--test-reporter=./tests/support/report-events.mjs',
      '--test-reporter-destination='+join(folder,'events.jsonl'),...selected],{
      cwd:snapshot,env,stdio:['ignore','pipe','pipe'],windowsHide:true
    });
    const streams=[pipeline(child.stdout,createWriteStream(join(folder,'stdout.log'))),
      pipeline(child.stderr,createWriteStream(join(folder,'stderr.log')))];
    timer=setTimeout(()=>stop('Suite exceeded the runner deadline.'),15*60_000).unref();
    const [[code,signal]]=await Promise.all([once(child,'close'),...streams]);
    Object.assign(report,{exitCode:code,signal});
  }catch(error){report.errors.push(error.message);}
  finally{
    clearTimeout(timer);
    process.off('SIGINT',interrupt);process.off('SIGTERM',terminate);
    if(probe.listening)await new Promise(resolve=>probe.close(resolve));
    if(stopReason)report.errors.push(stopReason);
    const trace=[];
    for(const name of await readdir(logs).catch(()=>[])){
      try {trace.push(...await readEvents(join(logs,name)));}
      catch(error){report.errors.push('Unreadable process trace: '+name);}
    }
    trace.sort((a,b)=>a.at-b.at);
    report.processes=await cleanupProcesses(processLifetimes(trace,child),work);
    if(report.processes.forcedCleanup.length||report.processes.remaining.length)
      report.errors.push('Fixture processes required runner cleanup.');
    if(docker){
      for(const name of new Set(trace.filter(event=>event.event==='container').map(event=>event.name))){
        try {execFileSync(docker,['--config',join(work,'temp'),'--host',windows?
          'npipe:////./pipe/dockerDesktopLinuxEngine':'unix:///var/run/docker.sock','rm','-f',name],
        {stdio:['ignore','ignore','pipe'],timeout:6000,windowsHide:true});}
        catch(error){if(!String(error.stderr).includes('No such container'))report.errors.push('Docker fixture cleanup failed.');}
      }
    }
    report.sentinelIntact=await readFile(marker,'utf8').then(value=>value===markerContent,()=>false);
    if(!report.sentinelIntact||report.unregisteredConnections)report.errors.push('Isolation sentinel was accessed or changed.');
    try {summarize(report,await readEvents(join(folder,'events.jsonl')),trace);}
    catch(error){report.errors.push('Cannot read structured test results.');}
    try {
      const actual=await realpath(work);
      if(actual===folder||!within(folder,actual)||(await lstat(work)).isSymbolicLink())throw Error('Unsafe cleanup path.');
      await rm(work,{recursive:true,force:true,maxRetries:5,retryDelay:120});report.workspaceRemoved=true;
    }
    catch(error){report.workspaceRemoved=false;report.errors.push('Cannot remove the isolated fixture workspace.');}
    report.durationMs=Date.now()-started;
    report.success=report.exitCode===0&&!!report.counts&&report.counts.failed===0&&report.counts.cancelled===0&&report.errors.length===0;
    await writeFile(join(folder,'report.json'),JSON.stringify(report,null,2)+'\n');
    const c=report.counts;
    const counts=c?`${c.passed} PASS, ${c.failed} FAIL, ${c.skipped} SKIP, ${c.cancelled} CANCELLED`:'No test counts';
    const descriptions=[
      '# DD '+report.profile,'',counts,'','HEAD '+report.head,'Snapshot '+(report.snapshotId||'unavailable'),
      report.node+' · '+report.platform+' '+report.osRelease+' · '+report.jobs+' workers · '+(report.durationMs/1000).toFixed(2)+' s',
      '',...report.errors.map(error=>'- '+error),...(report.skips||[]).map(skip=>'- SKIP '+skip.test+' — '+skip.reason),
      ...(report.problems||[]).map(problem=>'- '+problem.failure+' · '+problem.test+' · '+problem.phase+
        (problem.detail?' ('+problem.detail+')':'')),
      '','Logs: '+folder,'','TAP, structured events and process/phase traces are in this directory.'
    ];
    await writeFile(join(folder,'report.md'),descriptions.join('\n')+'\n');
    console.log(counts+' · '+(report.durationMs/1000).toFixed(2)+' s · '+join(folder,'report.md'));
    if(!report.success)process.exitCode=1;
  }
}

try{
  const selected=options(process.argv.slice(2));
  if(selected)await run(selected);else console.log(usage);
}catch(error){
  console.error(error.message);process.exitCode=1;
}
