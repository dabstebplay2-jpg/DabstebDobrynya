import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import dns from 'node:dns';
import cp from 'node:child_process';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {syncBuiltinESMExports} from 'node:module';
import {promisify} from 'node:util';
import {performance} from 'node:perf_hooks';
import {trace} from './trace.mjs';

const windows=process.platform==='win32';
const {DD_TEST_WORK:work,DD_TEST_LOGS:logs,DD_TEST_PORTS:ports,DD_TEST_DOCKER:docker}=process.env;
if(!work||!logs||!ports)throw Error('Missing isolated DD test environment.');
const {realpathSync,readFileSync,writeFileSync,unlinkSync,existsSync}=fs;
const allowedRoots=[work,logs].map(root=>realpathSync(root));
const absolute=path=>resolve(path instanceof URL?fileURLToPath(path):String(path));
const within=(root,path)=>{
  const rel=relative(root,path);
  return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));
};
const denied=(area,code='DD_TEST_ISOLATION')=>Object.assign(Error('Isolated DD test blocked '+area+'.'),{code});

function guardPath(path,{directory=false,entry=false}={}) {
  if(typeof path==='number')return;
  const full=absolute(path);
  let probe=entry?dirname(full):full;
  while(!existsSync(probe)&&dirname(probe)!==probe)probe=dirname(probe);
  const real=realpathSync(probe);
  const allowed=allowedRoots.some(root=>within(root,full)&&within(root,real)||within(root,real)&&full.startsWith('/proc/self/fd/'));
  if(!allowed&&!(directory&&allowedRoots.some(root=>within(real,root))))throw denied('filesystem content','EACCES');
}
const paths={
  appendFile:[0],chmod:[0],copyFile:[0,1],cp:[0,1],mkdir:[0],mkdtemp:[0],open:[0],
  opendir:[0],readFile:[0],readdir:[0],rename:[0,1],rm:[0],rmdir:[0],truncate:[0],
  unlink:[0],writeFile:[0],link:[0,1],symlink:[0,1]
};
function guardCall(name,args){
  for(const index of paths[name]){
    guardPath(args[index],{
      directory:name==='open'&&typeof args[1]==='number'&&!!(args[1]&fs.constants.O_DIRECTORY),
      entry:['rm','rmdir','unlink','rename','symlink'].includes(name)&&!(name==='symlink'&&index===0)
    });
  }
}
for(const name of Object.keys(paths)){
  const promise=fsp[name],sync=fs[name+'Sync'],callback=fs[name];
  if(promise)fsp[name]=async function(...args){guardCall(name,args);return Reflect.apply(promise,this,args);};
  if(sync)fs[name+'Sync']=function(...args){guardCall(name,args);return Reflect.apply(sync,this,args);};
  if(callback)fs[name]=function(...args){guardCall(name,args);return Reflect.apply(callback,this,args);};
}
for(const name of ['createReadStream','createWriteStream']){
  const stream=fs[name];fs[name]=function(path,...args){guardPath(path);return Reflect.apply(stream,this,[path,...args]);};
}

const loopback=new Set(['127.0.0.1','::1','localhost']);
const chatIPC=address=>/^(?:\\\\\.\\pipe\\|\0)dd-chat-storage-[a-f\d]{64}$/iu.test(address);
const portFile=port=>join(ports,String(port));
const ownedPorts=new Map();
const live=pid=>{
  try {process.kill(pid,0);return true;}
  catch(error){return error.code==='EPERM';}
};
const listen=net.Server.prototype.listen, emit=net.Server.prototype.emit, connect=net.Socket.prototype.connect;
net.Server.prototype.listen=function(...args){
  const [target,host]=args;
  const socketPath=typeof target==='string'&&!/^\d+$/u.test(target)?target:target?.path;
  if(socketPath){if(!chatIPC(socketPath))throw denied('IPC listener');}
  else {
    const address=typeof target==='object'?target.host:typeof host==='string'?host:undefined;
    if(!loopback.has(address))throw denied('non-loopback listener');
  }
  return Reflect.apply(listen,this,args);
};
net.Server.prototype.emit=function(event,...args){
  if(event==='listening'){
    const address=this.address();
    if(address?.port){
      writeFileSync(portFile(address.port),JSON.stringify({pid:process.pid,host:address.address}));
      ownedPorts.set(this,address.port);
    }
  }
  if(event==='close'&&ownedPorts.has(this)){
    const port=ownedPorts.get(this);
    ownedPorts.delete(this);
    removePort(port);
  }
  return Reflect.apply(emit,this,[event,...args]);
};
function removePort(port){
  try{if(JSON.parse(readFileSync(portFile(port),'utf8')).pid===process.pid)unlinkSync(portFile(port));}catch{}
}
net.Socket.prototype.connect=function(...args){
  const original=Array.isArray(args[0])?args[0][0]:args[0];
  let target=original;
  if(typeof target==='number')target={port:target,host:typeof args[1]==='string'?args[1]:'localhost'};
  if(typeof target==='string')target=/^\d+$/u.test(target)?{port:Number(target),host:'localhost'}:{path:target};
  if(target?.path){
    if(!chatIPC(target.path))throw denied('IPC connection');
  }else {
    const host=target?.host||'localhost',port=Number(target?.port);
    if(!loopback.has(host)||!Number.isInteger(port)||port<1||port>65535)throw denied('network destination');
    let owner;
    try {owner=JSON.parse(readFileSync(portFile(port),'utf8'));}catch{}
    if(!owner||!live(owner.pid)||(host!=='localhost'&&host!==owner.host))throw denied('unregistered loopback destination','ECONNREFUSED');
    if(host==='localhost'){
      const options={...target,host:owner.host};
      if(Array.isArray(args[0]))args[0][0]=options;
      else if(typeof original==='object')args[0]=options;
      else args=[options,...args.slice(typeof args[1]==='string'?2:1)];
    }
  }
  return Reflect.apply(connect,this,args);
};

const lookup=dns.lookup,lookupPromise=dns.promises.lookup;
dns.lookup=function(host,...args){
  if(!loopback.has(host))throw denied('DNS lookup');
  return Reflect.apply(lookup,this,[host,...args]);
};
dns.promises.lookup=async function(host,...args){
  if(!loopback.has(host))throw denied('DNS lookup');
  return Reflect.apply(lookupPromise,this,[host,...args]);
};

const powershell=windows?join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'):null;
const display=basename(process.argv[1]||'node');
const inherited=Object.fromEntries(Object.entries(process.env)
  .filter(([name])=>name==='NODE_OPTIONS'||name.startsWith('DD_TEST_')));
function authorize(file,args=[]){
  const tool=basename(file).toLowerCase();
  if(resolve(file).toLowerCase()===process.execPath.toLowerCase()){
    const marker=inherited.NODE_OPTIONS;
    return {file,args:args.includes(marker)?args:[marker,...args],tool:'node'};
  }
  if(powershell&&tool==='powershell.exe'&&(!isAbsolute(file)||resolve(file).toLowerCase()===powershell.toLowerCase())){
    const encoded=args.indexOf('-EncodedCommand'),command=args.indexOf('-Command');
    const input=encoded>=0?Buffer.from(args[encoded+1],'base64').toString('utf16le'):args[command+1]||'';
    const preamble='[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ';
    let replacement,kind=input.includes('function Hold-Path')||args.includes('-STA')?'powershell-guard':'powershell';
    if(input.includes("GetEnvironmentVariable('OLLAMA_MODELS'")){
      replacement=preamble+"'{\"user\":null,\"machine\":null}'";kind='ollama-config-fixture';
    }else if(input.includes('Get-CimInstance Win32_LogicalDisk')||input.includes('Get-CimInstance Win32_Process -Filter "Name =')){
      replacement=preamble+"'[]'";kind='engine-discovery-fixture';
    }
    if(replacement)args=encoded>=0?args.with(encoded+1,Buffer.from(replacement,'utf16le').toString('base64')):args.with(command+1,replacement);
    return {file:powershell,args,tool:kind};
  }
  if(docker&&tool==='docker'){
    const [option,config,host,endpoint,operation]=args;
    const expected=windows?'npipe:////./pipe/dockerDesktopLinuxEngine':'unix:///var/run/docker.sock';
    if(option!=='--config'||!within(work,absolute(config))||host!=='--host'||endpoint!==expected||
      !['info','image','create','start','rm'].includes(operation))throw denied('Docker operation');
    if(operation==='create'){
      const name=args[args.indexOf('--name')+1];
      if(!/^dd-python-[a-f\d-]{36}$/u.test(name)||!args.includes('--network=none')||!args.includes('--pull=never'))
        throw denied('Docker configuration');
      trace('container',{name});
    }
    return {file:docker,args,tool:'docker'};
  }
  throw denied('subprocess executable','ENOENT');
}
function track(child,tool){
  if(!child?.pid)return child;
  const started=performance.now(),childPid=child.pid;
  trace('child-start',{file:display,tool,childPid});
  child.once('exit',(code,signal)=>trace('child-exit',{file:display,tool,childPid,code,signal,ms:performance.now()-started}));
  return child;
}
function processOptions(tool,options){
  if(options?.shell)throw denied('shell subprocess');
  if(tool!=='node')return options;
  if(options?.cwd)guardPath(options.cwd);
  return {...options,env:{...process.env,...options?.env,...inherited}};
}
const spawn=cp.spawn, execFile=cp.execFile, execPromise=promisify(execFile);
cp.spawn=function(file,args,options){
  const command=authorize(file,args);
  return track(spawn(command.file,command.args,processOptions(command.tool,options)),command.tool);
};
cp.execFile=function(file,args,options,callback){
  const command=authorize(file,args);
  const done=typeof options==='function'?options:callback;
  const settings=processOptions(command.tool,typeof options==='function'?undefined:options);
  return track(execFile(command.file,command.args,settings,done),command.tool);
};
Object.defineProperty(cp.execFile,promisify.custom,{value(file,args,options){
  const command=authorize(file,args), pending=execPromise(command.file,command.args,processOptions(command.tool,options));
  track(pending.child,command.tool);
  return pending;
}});
syncBuiltinESMExports();
trace('process-start',{file:display,parent:process.ppid});
process.once('exit',code=>{
  for(const port of ownedPorts.values())removePort(port);
  trace('process-exit',{file:display,code});
});
