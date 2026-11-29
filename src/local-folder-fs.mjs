import {spawn, execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {lstat, realpath, open, opendir, readFile} from 'node:fs/promises';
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

export function folderPathParts(value) {
  if (value==='') return [];
  if (typeof value!=='string' || value.length>1024) throw forbidden();
  const parts = value.split('/');
  if (parts.length>32 || parts.some(name=>!allowedName(name))) throw forbidden();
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

async function withWindowsGuard(run, signal) {
  const worker = spawn(powershell, await shellArgs(), {windowsHide:true, stdio:['pipe','pipe','ignore'],signal});
  const closed = new Promise(resolve=>worker.once('close',resolve));
  const lines = createInterface({input:worker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  let failure;
  worker.on('error',error=>{failure=error;});
  worker.stdin.on('error',error=>{failure=error;});
  const timer = setTimeout(()=>worker.kill(), 12000);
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

const withGuard = (run,signal) => windows ? withWindowsGuard(run,signal) : run(null);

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
  async function checkRoot() {
    signal?.throwIfAborted();
    const current = await verifyPath(resource.root).catch(()=>{throw unavailable();});
    if (!current.isDirectory() || !sameEntry(current,resource.identity)) throw unavailable();
  }

  async function fromPath(relative, kind, use) {
    const parts = folderPathParts(relative);
    const target = path.join(resource.root,...parts);
    if (resource.protectedPaths.some(blocked=>inside(blocked,target))) throw forbidden();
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
            resource.protectedPaths.some(blocked=>inside(blocked,path.join(target,item.name)))) continue;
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

  async function read(relative) {
    if (!folderPathParts(relative).length || !textName(relative.split('/').at(-1))) throw forbidden();
    return fromPath(relative,'file',async (_target,before,entry)=>{
      const cached=cache?.files.get(relative);
      if(cached&&sameVersion(cached.stat,before))return cached.text;
      if (before.size>BigInt(maxFileBytes)) {
        throw folderError('FOLDER_FILE_TOO_LARGE', 'Лимит размера текстового файла — 256 КБ.', 413);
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
        try { text = decoder.decode(buffer); }
        catch { throw folderError('FOLDER_FILE_NOT_TEXT', 'Файл должен содержать текст в UTF-8.', 415); }
        if (nonText.test(text)) throw folderError('FOLDER_FILE_NOT_TEXT', 'Файл должен содержать текст в UTF-8.', 415);
        if (likelySecret.test(text)) throw forbidden();
        if(cache&&(cache.files.size<16||cache.files.has(relative)))cache.files.set(relative,{stat:opened,text});
        return text;
      } finally { await file.close(); }
    });
  }
  return {list,read,async status() {
    await guard?.hold(resource.root);
    await checkRoot();
  }};
}

export function withDiskFolder(resource, signal, run, cache) {
  const timeout = AbortSignal.timeout(12000);
  const operation = signal ? AbortSignal.any([signal,timeout]) : timeout;
  return withGuard(guard=>run(diskFolder(resource,guard,operation,cache),operation),operation);
}
