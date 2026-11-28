import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdir,mkdtemp,rename,rm,statfs,unlink} from 'node:fs/promises';
import {arch,platform} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {checkedPath,localError,safeComponent,sha256File,sha256Pattern,shardPattern} from './local-weights.mjs';
import {localEngines} from './local-engines.mjs';

const exec=promisify(execFile);
const article=/^[a-z\d][a-z\d._-]{0,95}$/iu;
const size=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const stripSecrets=(message,secret)=>String(message||'Ошибка операции').replaceAll(secret||'\u0000','[скрыто]')
  .replace(/https?:\/\/[^\s]+/g,url=>url.split('?')[0]).slice(0,600);
const digest=value=>typeof value==='string'&&sha256Pattern.test(value)?value.toLowerCase():null;
const hfHost=host=>host==='huggingface.co'||host.endsWith('.huggingface.co')||host.endsWith('.hf.co');
const githubHost=host=>['api.github.com','github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(host);

export async function downloadRequest(url,{hosts,token,headers={},signal,fetcher=fetch}={}) {
  let target=new URL(url);
  for(let hops=0;hops<7;hops++) {
    if (target.protocol!=='https:'||target.port||target.username||target.password||!hosts(target.hostname)) {
      throw localError('Адрес загрузки выходит за пределы официального источника.',502);
    }
    const reply=await fetcher(target,{headers:{'User-Agent':'My-AI-Hub/Local-Models',...headers,
      ...(token&&target.hostname==='huggingface.co'?{Authorization:'Bearer '+token}:{})},redirect:'manual',signal});
    if (![301,302,303,307,308].includes(reply.status)) return reply;
    await reply.body?.cancel();
    if (!reply.headers.get('location')) throw localError('Источник не сообщил адрес перенаправления.',502);
    target=new URL(reply.headers.get('location'),target);
  }
  throw localError('Слишком много перенаправлений при загрузке.',502);
}

function repoInput(raw) {
  const url=new URL(raw);
  if (url.origin!=='https://huggingface.co'||url.username||url.password||
    [...url.searchParams].some(([key,value])=>key!=='download'||!['true','1'].includes(value))) {
    throw localError('Укажите HTTPS-ссылку на модель или GGUF-файл на huggingface.co.');
  }
  const [owner,model,action,ref,...parts]=url.pathname.split('/').slice(1).filter(Boolean).map(decodeURIComponent);
  if (!article.test(owner||'')||!article.test(model||'')||
      (action&&!['tree','blob','resolve'].includes(action))||(action&&(!ref||ref.length>200||ref.includes('\0')))||
      !parts.every(safeComponent)) throw localError('Неподдерживаемый путь Hugging Face.');
  return {repo:owner+'/'+model,ref:ref||'main',file:action==='tree'?'':parts.join('/')};
}

export async function huggingFaceFiles(input,fetcher=fetch) {
  const {repo,ref,file}=repoInput(input.url);
  const response=await downloadRequest('https://huggingface.co/api/models/'+repo+'/revision/'+encodeURIComponent(ref)+'?blobs=true',
    {hosts:hfHost,token:input.token,signal:AbortSignal.timeout(15000),fetcher});
  if (!response.ok) throw localError('Hugging Face · HTTP '+response.status,502);
  const result=await response.json();
  if (!/^[a-f\d]{40}$/i.test(result.sha||'')||!Array.isArray(result.siblings)) throw localError('Hugging Face не сообщил ревизию или список файлов.',502);
  const files=result.siblings.flatMap(item=>{
    const name=item.rfilename;
    if(typeof name!=='string'||!/\.gguf$/i.test(name)||name.length>1024||!name.split('/').every(safeComponent))return [];
    return [{name,bytes:size(item.lfs?.size??item.size),sha256:digest(item.lfs?.sha256)}];
  });
  if(files.length>5000) throw localError('В репозитории слишком много файлов GGUF.');
  if(file&&!files.some(item=>item.name===file))throw localError('В ревизии отсутствует указанный GGUF.',404);
  return {repo,commit:result.sha,file,files};
}

export function hfSelection(catalog,name,projector) {
  const chosen=catalog.files.find(file=>file.name===name);
  if (!chosen) throw localError('Выберите файл из каталога репозитория.');
  const split=basename(name).match(shardPattern);
  let entries=[chosen];
  if (split) {
    const total=Number(split[3]), parent=name.slice(0,name.length-basename(name).length);
    if (total<2||total>500||Number(split[2])<1||Number(split[2])>total) throw localError('Некорректный набор частей GGUF.');
    entries=Array.from({length:total},(_,index)=>catalog.files.find(file=>file.name===
      parent+split[1]+'-'+String(index+1).padStart(5,'0')+'-of-'+split[3]+'.gguf'));
    if(entries.some(file=>!file))throw localError('В репозитории отсутствуют части GGUF.');
  }
  const projection=projector?catalog.files.find(file=>file.name===projector):null;
  if(projector&&(!projection||entries.some(file=>file.name===projection.name)))throw localError('Выберите отдельный файл mmproj из каталога.');
  if (projection) entries.push(projection);
  const names=entries.map(file=>basename(file.name).toLowerCase());
  if (new Set(names).size!==names.length) throw localError('Выбранные файлы имеют совпадающие имена.');
  return {entries,projector:projection?.name??null};
}

export async function releaseAssets(key,hardware,{fetcher=fetch}={}) {
  if (platform()!=='win32') throw localError('Установка готовых сборок доступна на Windows.');
  const machine=arch()==='x64'?'x64':arch()==='arm64'?'arm64':null;
  if (!machine) throw localError('Явная поддержка архитектуры отсутствует.');
  const {repo}=localEngines[key];
  const reply=await downloadRequest('https://api.github.com/repos/'+repo+'/releases?per_page=6',
    {hosts:githubHost,signal:AbortSignal.timeout(15000),fetcher});
  if(!reply.ok)throw localError('GitHub Releases · HTTP '+reply.status,502);
  const releases=await reply.json();
  if(!Array.isArray(releases))throw localError('GitHub вернул неожиданный список версий.',502);
  const installers=[];
  for(const release of releases.filter(item=>!item.draft&&safeComponent(item.tag_name)).slice(0,4)) {
    const assets=(release.assets||[]).flatMap(asset=>{
      if(!safeComponent(asset.name)||!asset.browser_download_url?.startsWith('https://github.com/'+repo+'/releases/download/')||!size(asset.size))return [];
      return [{name:asset.name,url:asset.browser_download_url,bytes:asset.size,
        sha256:digest(asset.digest?.replace(/^sha256:/,''))}];
    });
    const choices=key==='ollama'?['portable']:hardware.nvidia&&machine==='x64'?['cuda-12.4','cpu']:['cpu'];
    for(const variant of choices) {
      const main=assets.find(asset=>key==='ollama'?asset.name==='ollama-windows-'+(machine==='x64'?'amd64':'arm64')+'.zip':
        !asset.name.startsWith('cudart')&&asset.name.endsWith('-bin-win-'+variant+'-'+machine+'.zip'));
      if(!main)continue;
      const runtimes=variant.startsWith('cuda')?assets.find(asset=>asset.name==='cudart-llama-bin-win-'+variant+'-'+machine+'.zip'):null;
      if(variant.startsWith('cuda')&&!runtimes)continue;
      const list=[main,...(runtimes?[runtimes]:[])];
      installers.push({id:release.tag_name+'/'+variant,version:release.tag_name,variant,assets:list,size:list.reduce((sum,item)=>sum+item.bytes,0),
        prerelease:!!release.prerelease});
    }
  }
  return installers;
}

export async function reserveSpace(root,bytes) {
  if(!bytes)return;
  const disk=await statfs(root);
  if (disk.bavail*disk.bsize<bytes) throw localError('На диске недостаточно свободного места.',409);
}

export async function ensureDirectory(root,name) {
  if (!safeComponent(name)) throw localError('Недопустимое имя каталога.');
  const canonical=(await checkedPath(root,true)).path, destination=join(canonical,name);
  await mkdir(destination).catch(error=>{if(error.code!=='EEXIST')throw error;});
  return (await checkedPath(destination,true)).path;
}

export async function transfer(asset,destination,{signal,token,hosts,onProgress=()=>{},fetcher=fetch,maximum=250*1024**3}) {
  let previous=await checkedPath(destination).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if (previous&&previous.links!==1) throw localError('Промежуточный файл связан с другим файлом.');
  let offset=previous?.size||0;
  const expected=asset.bytes;
  if (expected!==null&&offset>expected) {await unlink(destination);offset=0;previous=null;}
  if (offset>0&&expected===offset&&(!asset.sha256||await sha256File(destination,signal)===asset.sha256)) {
    onProgress(offset,expected);
    return;
  }
  if (expected===offset&&offset>0) {await unlink(destination);offset=0;previous=null;}
  const response=await downloadRequest(asset.url,{hosts,token,signal,fetcher,
    headers:{'Accept-Encoding':'identity',...(offset>0?{Range:'bytes='+offset+'-'}:{})}});
  const reject=async message=>{await response.body?.cancel();throw localError(message,502);};
  if (!response.ok||!response.body) await reject('Загрузка · HTTP '+response.status);
  const range=response.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  if(response.status===206&&(!range||Number(range[1])!==offset||(expected!==null&&Number(range[3])!==expected))) {
    await reject('Источник вернул несовместимый диапазон при возобновлении.');
  }
  if (response.status!==206) offset=0;
  const length=Number(response.headers.get('content-length')||0), total=expected??(range?Number(range[3]):length||null);
  if ((total??0)>maximum) await reject('Размер загрузки превышает допустимый предел.');
  let received=offset;
  onProgress(received,total);
  const counter=new Transform({transform(chunk,encoding,callback){
    received+=chunk.length;
    if(received>maximum||(total!==null&&received>total))return callback(localError('Сервер передал больше данных, чем объявлено.',502));
    onProgress(received,total);callback(null,chunk);
  }});
  await pipeline(Readable.fromWeb(response.body),counter,createWriteStream(destination,{flags:offset?'a':previous?'w':'wx'}),{signal});
  if(total!==null&&received!==total)throw localError('Загрузка завершилась раньше объявленного размера.',502);
  if (asset.sha256&&await sha256File(destination,signal)!==asset.sha256) {
    await unlink(destination);
    throw localError('Контрольная сумма SHA-256 не совпала.',502);
  }
}

export function downloadJobs() {
  const jobs=new Map();
  const locked=new Set();
  function add(key,title,work,{secret='',cleanup}={}) {
    if (locked.has(key)) throw localError('Такая операция уже выполняется.',409);
    if (locked.size>=3) throw localError('Дождитесь завершения одной из загрузок.',409);
    const controller=new AbortController(), started=Date.now();
    const job={id:randomUUID(),key,title,state:'running',received:0,total:null,speed:null,stage:'Подготовка',controller,cleanup};
    jobs.set(job.id,job);locked.add(key);
    for(const [id,old] of jobs) {
      if(jobs.size<=40)break;
      if(old.state!=='running')jobs.delete(id);
    }
    let recent={at:started,received:0};
    const progress=(received,total,stage)=>{
      const now=Date.now();
      if(now-recent.at>=800) {
        job.speed=Math.max(0,Math.round((received-recent.received)*1000/(now-recent.at)));
        recent={at:now,received};
      }
      Object.assign(job,{received,total,...(stage?{stage}:{})});
    };
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(12*60*60*1000)]);
    void Promise.resolve().then(()=>work({signal,progress})).then(value=>{
      job.state='completed';job.result=value;job.speed=null;
    },error=>{
      job.state=controller.signal.aborted?'cancelled':'error';job.speed=null;
      if(!controller.signal.aborted)job.error=stripSecrets(error.message,secret);
    }).finally(()=>locked.delete(key));
    return {id:job.id};
  }
  return {add,list:()=>[...jobs.values()].reverse().map(({controller,cleanup,key,...view})=>({...view,canDiscard:!!cleanup})),
    cancel(id) {const job=jobs.get(id);if(job?.state!=='running')throw localError('Загрузка уже завершилась.',409);job.controller.abort();},
    async discard(id) {
      const job=jobs.get(id);
      if(!job?.cleanup||locked.has(job.key)||!['cancelled','error'].includes(job.state))throw localError('Незавершённые файлы уже отсутствуют или заняты.',409);
      locked.add(job.key);
      try {await job.cleanup();job.cleanup=null;} finally {locked.delete(job.key);}
    }};
}

export function hfDownload(jobs,root,catalog,selection,token,register) {
  const id=createHash('sha256').update(JSON.stringify([catalog.repo,catalog.commit,selection.entries.map(file=>file.name)])).digest('hex');
  const names=selection.entries.map(file=>basename(file.name));
  const total=selection.entries.every(file=>file.bytes!==null)?selection.entries.reduce((sum,file)=>sum+file.bytes,0):null;
  const cleanup=async()=>{
    const staging=join(root,'.dabi-partials',id);
    const verified=await checkedPath(staging,true).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    if(verified)for(const name of names) {
      const path=join(verified.path,name);
      const info=await checkedPath(path).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(info?.links===1)await unlink(info.path);
    }
  };
  return jobs.add('hf:'+root+':'+id,'Hugging Face · '+catalog.repo,async({signal,progress})=>{
    const partial=await ensureDirectory(root,'.dabi-partials');
    const staging=await ensureDirectory(partial,id);
    let paid=0;
    for(const item of selection.entries) {
      const name=basename(item.name), destination=join(staging,name);
      const stored=await checkedPath(destination).catch(()=>null);
      await reserveSpace(staging,Math.max(0,(item.bytes||0)-(stored?.size||0)));
      const path=item.name.split('/').map(encodeURIComponent).join('/');
      await transfer({...item,url:'https://huggingface.co/'+catalog.repo+'/resolve/'+catalog.commit+'/'+path},destination,
        {signal,token,hosts:hfHost,onProgress:received=>progress(paid+received,total,name)});
      paid+=(await checkedPath(destination)).size;
    }
    signal.throwIfAborted();
    progress(paid,total,'Регистрация GGUF');
    return register({staging,names,catalog,selection});
  },{secret:token,cleanup});
}

export function engineDownload(jobs,root,key,build,register) {
  return jobs.add('engine:'+key,localEngines[key].name+' · '+build.version,async({signal,progress})=>{
    await reserveSpace(root,Math.ceil(build.size*2.5));
    const staging=await mkdtemp(join(root,'.engine-'));
    const output=await ensureDirectory(staging,'bin');
    try {
      let paid=0;
      for (const asset of build.assets) {
        const path=join(staging,asset.name);
        await transfer(asset,path,{signal,hosts:githubHost,maximum:8*1024**3,
          onProgress:received=>progress(paid+received,build.size,asset.name)});
        paid+=asset.bytes;
        progress(paid,build.size,'Распаковка');
        await exec(join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
          ['-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('./local-engine-unzip.ps1',import.meta.url)),
            '-Archive',path,'-Destination',output],{signal,windowsHide:true,shell:false,timeout:300000,maxBuffer:65536});
      }
      const version=await ensureDirectory(root,key+'-'+randomUUID());
      const installation=join(version,'bin');
      await rename(output,installation);
      return await register(installation,build.version);
    } finally {
      const safe=await checkedPath(staging,true).catch(()=>null);
      if (safe&&dirname(safe.path)===root&&basename(safe.path).startsWith('.engine-')) {
        await rm(safe.path,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
      }
    }
  });
}
