import {spawn, execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat, realpath, open, opendir, readFile, link, mkdir, rename, unlink} from 'node:fs/promises';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';

const windows = process.platform === 'win32';
const linux = process.platform === 'linux';
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32',
  'WindowsPowerShell', 'v1.0', 'powershell.exe');
const windowsScript = new URL('./local-folder-windows.ps1', import.meta.url);
const blockedNames = /^(?:\.|__pycache__$|node_modules$|vendor$|target$|dist$|build$|coverage$|tmp$|temp$|windows$|appdata$|programdata$|secrets?(?:\.|$)|credentials?(?:\.|$)|tokens?(?:\.|$)|private[_-]?keys?(?:\.|$)|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.|$)|service[_-]?accounts?(?:\.|$)|(?:config|settings|local|appsettings)[._-](?:local|secrets?|private|credentials)(?:\.|$))/iu;
const reservedDevice = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu;
const textExtensions = new Set(('txt md mdc mdx rst adoc json jsonc toml yaml yml xml ini cfg conf csv tsv ' +
  'js jsx mjs cjs ts tsx mts cts css scss sass less htm html vue svelte astro py pyi rb php go rs java kt kts ' +
  'cs csproj sln fs fsx vb c cc cpp h hh hpp swift lua r sql sh bash zsh fish ps1 psm1 psd1 bat cmd cmake gradle gql graphql').split(' '));
const textNames = /^(?:dockerfile(?:\.[a-z0-9_-]+)?|makefile|readme|license|copying|notice|changelog|gemfile|rakefile|justfile)$/iu;
const likelySecret = /-----BEGIN [^-]*(?:PRIVATE KEY|CERTIFICATE)-----|\b(?:sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[a-z0-9-]{15,}|AIza[a-z0-9_-]{32,})\b|https?:\/\/[^/\s:@]+:[^/\s@]+@|(?:^|[\s{,])["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret[_-]?key|authorization)["']?\s*[:=]\s*(?:["'][^"'\r\n]{4,}["']|bearer\s+\S{4,}|[^\s,;{}"'()]{12,}\s*(?:[\r\n]|$))/iu;
const nonText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u;
const maxFileBytes = 256 * 1024;
const maxDirectoryEntries = 500;
const decoder = new TextDecoder('utf-8', {fatal:true});
export const containsFolderSecret = text => likelySecret.test(text);
export const folderRevision = text => createHash('sha256').update(text).digest('hex');
export const isFolderText = relative => textName(relative.split('/').at(-1));
export function folderLineStarts(text) {
  const starts=[0];
  for(let i=text.indexOf('\n');i>=0;i=text.indexOf('\n',i+1))starts.push(i+1);
  return starts;
}

export function folderError(code, message, status = 400) {
  return Object.assign(new Error(message), {status, toolProblem:{code, message, retryable:false}});
}

const forbidden = () => folderError('FOLDER_PATH_BLOCKED', 'Этот путь исключён из доступа к папке.', 403);
const unavailable = () => folderError('FOLDER_UNAVAILABLE', 'Папка недоступна. Если её переместили, подключите её заново.', 409);
const unavailableFile = () => folderError('FOLDER_ENTRY_UNAVAILABLE', 'Файл или каталог недоступен.', 404);
const sameEntry = (a,b) => a.dev===b.dev && a.ino===b.ino;
const sameVersion = (a,b) => sameEntry(a,b)&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.size===b.size;
const samePath = (a,b) => path.relative(a,b)==='';
const inside = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..'+path.sep));
};

function allowedName(name) {
  return !!name && name.length<=255 && !blockedNames.test(name) && !reservedDevice.test(name) &&
    !/[<>:"/\\|?*\x00-\x1f]|[. ]$/u.test(name);
}

export function folderPathParts(value,{dependencies=false}={}) {
  if (value==='') return [];
  if (typeof value!=='string' || value.length>1024) throw forbidden();
  const parts = value.split('/');
  if (parts.length>32 || parts.some((name,index)=>!allowedName(name)&&
    !(dependencies&&index===0&&name==='vendor'))) throw forbidden();
  return parts;
}

function textName(name) {
  return textExtensions.has(path.extname(name).slice(1).toLowerCase()) || textNames.test(name);
}

function absoluteParts(target) {
  const {root} = path.parse(target);
  const paths = [root];
  for (const name of target.slice(root.length).split(path.sep).filter(Boolean)) {
    paths.push(path.join(paths.at(-1),name));
  }
  return paths;
}

async function verifyPath(target) {
  const entries = absoluteParts(target);
  for (const [index, entry] of entries.entries()) {
    const stat = await lstat(entry,{bigint:true});
    if (stat.isSymbolicLink() || (index<entries.length-1 && !stat.isDirectory())) throw forbidden();
    if (index===entries.length-1) {
      if (!samePath(await realpath(entry),entry)) throw forbidden();
      return stat;
    }
  }
}

async function pinLinuxDirectory(target) {
  const flags = constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW;
  const [root,...entries] = absoluteParts(target);
  let directory = await open(root,flags);
  try {
    for (const entry of entries) {
      const child = await open(path.join('/proc/self/fd',String(directory.fd),path.basename(entry)),flags);
      await directory.close();
      directory = child;
    }
    return directory;
  } catch (error) {
    await directory.close();
    throw error;
  }
}

async function shellArgs(pick = false) {
  const script = await readFile(windowsScript,'utf8');
  // Run only the bundled application code. Paths are sent as JSON over stdin.
  const command = Buffer.from('& {\n'+script+'\n}'+(pick?' -Pick':''),'utf16le').toString('base64');
  return ['-NoLogo','-NoProfile','-STA','-EncodedCommand',command];
}

async function withWindowsGuard(run, signal, timeoutMs) {
  const worker = spawn(powershell, await shellArgs(), {windowsHide:true, stdio:['pipe','pipe','ignore'],signal});
  const closed = new Promise(resolve=>worker.once('close',resolve));
  const lines = createInterface({input:worker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  let failure;
  worker.on('error',error=>{failure=error;});
  worker.stdin.on('error',error=>{failure=error;});
  const timer = setTimeout(()=>worker.kill(), timeoutMs);
  timer.unref();
  async function exchange(action, paths = []) {
    signal?.throwIfAborted();
    if (failure) throw unavailable();
    worker.stdin.write(JSON.stringify({action,paths})+'\n','utf8');
    const {done,value} = await lines.next();
    if (done) throw unavailable();
    const result = JSON.parse(value);
    if (result===false) throw forbidden();
    return result;
  }
  try {
    return await run({
      hold:target=>exchange('hold',absoluteParts(target)),
      release:()=>exchange('release'),
      filter:targets=>exchange('filter',targets)
    });
  } finally {
    clearTimeout(timer);
    worker.stdin.end();
    if (worker.exitCode===null && worker.signalCode===null) worker.kill();
    await closed;
  }
}

const withGuard = (run,signal,timeoutMs=12000) => windows ? withWindowsGuard(run,signal,timeoutMs) : run(null);

export async function pickLocalFolder(signal) {
  if (!windows) return null;
  try {
    const {stdout} = await promisify(execFile)(powershell,await shellArgs(true),
      {windowsHide:true,timeout:120000,signal,maxBuffer:8192});
    return JSON.parse(stdout.trim());
  } catch {
    throw folderError('FOLDER_PICKER_UNAVAILABLE', 'Не удалось открыть выбор папки. Введите полный путь вручную.', 503);
  }
}

export async function connectFolder(raw, protectedPaths, signal) {
  if (typeof raw!=='string' || raw.length>1024 || !path.isAbsolute(raw) ||
      (windows && !/^[a-z]:[\\/]/iu.test(raw))) {
    throw folderError('FOLDER_PATH_INVALID', 'Введите полный путь к папке на компьютере.');
  }
  const device = path.parse(path.normalize(raw)).root;
  const rawParts = raw.slice(device.length).split(windows ? /[\\/]+/u : /\/+/u).filter(Boolean);
  if (!rawParts.length || rawParts.some((name,index)=>!allowedName(name) &&
      !(!windows && name==='tmp' && index<rawParts.length-1))) throw forbidden();
  const root = path.resolve(raw);
  if (protectedPaths.some(blocked=>inside(blocked,root))) throw forbidden();
  return withGuard(async guard=>{
    try {
      await guard?.hold(root);
      const identity = await verifyPath(root);
      if (!identity.isDirectory()) throw unavailable();
      return {root,identity,protectedPaths};
    } catch (error) {
      throw error.toolProblem ? error : unavailable();
    }
  },signal);
}

function diskFolder(resource, guard, signal, cache) {
  const protectedEntry = target => resource.protectedPaths.some(blocked=>inside(blocked,target)) ||
    resource.coding && path.relative(resource.root,target).split(path.sep).some(name=>
      /^(?:data|config\.json|logs?|backups?)$|^dabi-.*-backup(?:-|$)|^data-before-|\.local(?:\.|$)|\.(?:pem|pfx|p12|key)$/iu.test(name));
  async function checkRoot() {
    signal?.throwIfAborted();
    const current = await verifyPath(resource.root).catch(()=>{throw unavailable();});
    if (!current.isDirectory() || !sameEntry(current,resource.identity)) throw unavailable();
  }

  async function fromPath(relative, kind, use, options) {
    const parts = folderPathParts(relative,options);
    const target = path.join(resource.root,...parts);
    if (protectedEntry(target)) throw forbidden();
    await checkRoot();
    let directory;
    try {
      await guard?.hold(target);
      const before = await verifyPath(target);
      if (before.dev!==resource.identity.dev || (kind==='file' ?
        !before.isFile() || before.nlink!==1n : !before.isDirectory())) throw forbidden();
      let entry = target;
      if (linux) {
        const parent = kind==='file' ? path.dirname(target) : target;
        directory = await pinLinuxDirectory(parent);
        const fd = path.join('/proc/self/fd',String(directory.fd));
        entry = kind==='file' ? path.join(fd,path.basename(target)) : fd;
        const pinned = kind==='file' ? await lstat(entry,{bigint:true}) : await directory.stat({bigint:true});
        if (!sameEntry(before,pinned) || !samePath(await realpath(entry),target)) throw forbidden();
      }
      const result = await use(target,before,entry);
      if (linux && !samePath(await realpath(entry),target)) throw forbidden();
      const after = await verifyPath(target);
      if (!sameEntry(before,after) || kind==='file' && (after.nlink!==1n || before.mtimeNs!==after.mtimeNs ||
          before.ctimeNs!==after.ctimeNs || before.size!==after.size)) throw unavailableFile();
      await checkRoot();
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      throw error.toolProblem ? error : unavailableFile();
    } finally {
      await directory?.close();
      if (!signal?.aborted) await guard?.release();
    }
  }

  async function list(relative, maxEntries = 160) {
    return fromPath(relative,'directory',async (target,before,entry)=>{
      const snapshot=cache?.empty.get(relative);
      if(snapshot&&sameVersion(snapshot,before))return {entries:[],truncated:false};
      const entries = [];
      const directory = await opendir(entry);
      let visited = 0;
      for await (const item of directory) {
        signal?.throwIfAborted();
        if (++visited>maxDirectoryEntries) break;
        if (!allowedName(item.name) || item.isSymbolicLink() ||
            !item.isDirectory() && !(item.isFile() && textName(item.name)) ||
            protectedEntry(path.join(target,item.name))) continue;
        entries.push({path:[relative,item.name].filter(Boolean).join('/'),name:item.name,
          type:item.isDirectory()?'directory':'file'});
      }
      if(cache){
        if(visited===0&&cache.empty.size<32)cache.empty.set(relative,before);
        else cache.empty.delete(relative);
      }
      const permitted = guard ? new Set(await guard.filter(entries.map(item=>path.join(target,item.name)))) : null;
      const visible = entries.filter(item=>!permitted||permitted.has(path.join(target,item.name)));
      visible.sort((a,b)=>a.type.localeCompare(b.type)||a.name.localeCompare(b.name,'ru',{numeric:true}));
      return {entries:visible.slice(0,maxEntries),truncated:visited>maxDirectoryEntries||visible.length>maxEntries};
    });
  }

  async function read(relative,options) {
    if (!folderPathParts(relative,options).length || !textName(relative.split('/').at(-1))) throw forbidden();
    return fromPath(relative,'file',async (_target,before,entry)=>{
      const cached=cache?.files.get(relative);
      if(cached&&sameVersion(cached.stat,before))return cached.text;
      if (before.size>BigInt(resource.coding ? 1024*1024 : maxFileBytes)) {
        throw folderError('FOLDER_FILE_TOO_LARGE', resource.coding?'Лимит текстового файла — 1 МБ.':'Лимит размера текстового файла — 256 КБ.', 413);
      }
      const file = await open(entry,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
      try {
        const opened = await file.stat({bigint:true});
        if (!opened.isFile() || opened.nlink!==1n || !sameEntry(before,opened) ||
            opened.ctimeNs!==before.ctimeNs || opened.mtimeNs!==before.mtimeNs ||
            opened.size!==before.size) throw forbidden();
        const buffer = Buffer.alloc(Number(opened.size));
        let cursor = 0;
        while (cursor<buffer.length) {
          signal?.throwIfAborted();
          const {bytesRead} = await file.read(buffer,cursor,buffer.length-cursor,cursor);
          if (!bytesRead) throw unavailableFile();
          cursor += bytesRead;
        }
        let text;
      try { text = resource.coding ? new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer) : decoder.decode(buffer); }
        catch { throw folderError('FOLDER_FILE_NOT_TEXT', 'Файл должен содержать текст в UTF-8.', 415); }
        if (nonText.test(text)) throw folderError('FOLDER_FILE_NOT_TEXT', 'Файл должен содержать текст в UTF-8.', 415);
        if (likelySecret.test(text)) throw forbidden();
        if(cache&&(cache.files.size<16||cache.files.has(relative)))cache.files.set(relative,{stat:opened,text});
        return text;
      } finally { await file.close(); }
    },options);
  }
  function withParent(relative,use){
    const parts=folderPathParts(relative);
    if(!parts.length)throw forbidden();
    const target=path.join(resource.root,...parts);
    if(protectedEntry(target))throw forbidden();
    return fromPath(parts.slice(0,-1).join('/'),'directory',async (_target,_stat,entry)=>{
      if(!samePath(await realpath(entry),path.dirname(target)))throw forbidden();
      return use(path.join(entry,path.basename(target)),entry);
    });
  }
  async function absent(relative){
    return withParent(relative,async destination=>{
      try {await lstat(destination);return false;}
      catch(error){if(error.code==='ENOENT')return true;throw error;}
    });
  }
  async function change({action,path:relative,revision,text}) {
    if ((!windows&&!linux)||!folderPathParts(relative).length||(action!=='mkdir'&&!isFolderText(relative))) throw forbidden();
    if (text!==undefined&&(nonText.test(text)||likelySecret.test(text)||Buffer.byteLength(text)>1024*1024)) throw forbidden();
    const target=path.join(resource.root,...folderPathParts(relative));
    if(protectedEntry(target))throw forbidden();
    if(action==='mkdir')return withParent(relative,async destination=>{
      signal?.throwIfAborted();
      await mkdir(destination).catch(error=>{
        if(error.code==='EEXIST')throw folderError('CODING_REVISION_CONFLICT','Каталог или файл уже существует.',409);
        throw error;
      });
      return {path:relative,action};
    });
    if (action!=='create'&&folderRevision(await read(relative))!==revision)
      throw folderError('CODING_REVISION_CONFLICT','Файл изменился. Прочитайте его ещё раз.',409);
    return withParent(relative,async (destination,entry)=>{
      const temporary=path.join(entry,'.dd-write-'+randomUUID());
      let staged;
      try {
        if(action!=='remove'){
          const current=await lstat(destination,{bigint:true}).catch(error=>{if(error.code!=='ENOENT')throw error;});
          staged=await open(temporary,'wx',current?Number(current.mode&0o777n):0o644);
          await staged.writeFile(text,'utf8');
          await staged.sync();
          await staged.close();
        }
        signal?.throwIfAborted();
        if(!samePath(await realpath(entry),path.dirname(target)))throw forbidden();
        if(action==='create'){
          await link(temporary,destination).catch(error=>{
            if(error.code==='EEXIST')throw folderError('CODING_REVISION_CONFLICT','Файл уже существует. Прочитайте его и используйте точечную правку.',409);
            throw error;
          });
        }else{
          const current=await open(destination,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
          try{
            const info=await current.stat({bigint:true});
            const identity=await lstat(destination,{bigint:true});
            if(!info.isFile()||info.nlink!==1n||info.size>1024n*1024n||identity.isSymbolicLink()||!sameVersion(info,identity))
              throw folderError('CODING_REVISION_CONFLICT','Файл изменился. Прочитайте его ещё раз.',409);
            const buffer=Buffer.alloc(Number(info.size)+1);
            const {bytesRead}=await current.read(buffer,0,buffer.length,0);
            if(bytesRead!==Number(info.size)||folderRevision(buffer.subarray(0,bytesRead))!==revision||
              !sameVersion(info,await lstat(destination,{bigint:true})))
              throw folderError('CODING_REVISION_CONFLICT','Файл изменился. Прочитайте его ещё раз.',409);
          }finally{await current.close();}
          signal?.throwIfAborted();
          if(action==='remove')await unlink(destination);
          else await rename(temporary,destination);
        }
        return {path:relative,action,...(text===undefined?{}:{revision:folderRevision(text)})};
      }finally{
        if(staged){await staged.close().catch(()=>{});await unlink(temporary).catch(()=>{});}
      }
    });
  }
  return {list,read,change,absent,async status() {
    await guard?.hold(resource.root);
    await checkRoot();
  }};
}

export function withDiskFolder(resource, signal, run, cache,timeoutMs=12000) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const operation = signal ? AbortSignal.any([signal,timeout]) : timeout;
  return withGuard(guard=>run(diskFolder(resource,guard,operation,cache),operation),operation,timeoutMs);
}
