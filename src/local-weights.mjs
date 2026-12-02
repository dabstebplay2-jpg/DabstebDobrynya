import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,open,readdir,readFile,realpath} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join,parse,relative,resolve,sep} from 'node:path';
import {homedir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';

export const localError=(message,status=400)=>Object.assign(new Error(message),{status});
export const sha256Pattern=/^[a-f0-9]{64}$/i;
const windows=process.platform==='win32';
const reserved=/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;
export const safeComponent = name => typeof name==='string' && name.length>0 && name.length<=255 &&
  !/[\\/:*?"<>|\u0000-\u001f]/u.test(name) && !/[. ]$/u.test(name) && !reserved.test(name);
const pathKey=path=>windows?path.toLowerCase():path;
export const samePath=(a,b)=>pathKey(resolve(a))===pathKey(resolve(b));
export function insidePath(root,path) {
  const child=relative(root,path);
  return child===''||(!isAbsolute(child)&&child!=='..'&&!child.startsWith('..'+sep));
}

export async function checkedPath(raw, directory=false) {
  if (typeof raw!=='string'||raw.length>2048||!isAbsolute(raw)||(windows&&!/^[a-z]:[\\/]/i.test(raw))) {
    throw localError('Укажите абсолютный путь на локальном диске.');
  }
  const full=resolve(raw);
  const root=parse(full).root;
  if (!raw.slice(parse(raw).root.length).split(/[\\/]/u).filter(Boolean).every(safeComponent)) {
    throw localError('Путь содержит недопустимое имя или обращение к родительской папке.');
  }
  let current=root, status;
  for (const part of full.slice(root.length).split(sep).filter(Boolean)) {
    current=join(current,part);
    status=await lstat(current);
    if (status.isSymbolicLink()) throw localError('Символьные ссылки и точки перенаправления недопустимы.');
  }
  status ||= await lstat(root);
  if (directory?!status.isDirectory():!status.isFile()) throw localError('Путь имеет неподходящий тип.');
  const canonical=await realpath(full);
  if (!samePath(canonical,full)) {
    const source=full.split(sep), destination=canonical.split(sep);
    const shortName=windows&&source.length===destination.length&&source.every((part,index)=>
      pathKey(part)===pathKey(destination[index])||(index>0&&/~[1-9]\d*(?:\.[^.]{1,3})?$/iu.test(part)));
    const actual=shortName?await lstat(canonical):null;
    if(!actual||actual.dev!==status.dev||actual.ino!==status.ino)throw localError('Путь перенаправлен в другое расположение.');
  }
  return {path:canonical,size:status.size,links:status.nlink,mtime:status.mtimeMs};
}

export async function scanGguf(root,{limit=300,depth=5}={}) {
  root=(await checkedPath(root,true)).path;
  const paths=[];
  let visited=0;
  async function walk(directory,level) {
    if (visited++>=160||paths.length>=limit) return;
    const entries=await readdir(directory,{withFileTypes:true}).catch(()=>[]);
    for (const entry of entries) {
      if (!safeComponent(entry.name)||entry.name.startsWith('.')||paths.length>=limit) continue;
      const path=join(directory,entry.name);
      if (entry.isDirectory()&&level<depth) {
        if (await checkedPath(path,true).catch(()=>null)) await walk(path,level+1);
      } else if (entry.isFile()&&/\.gguf$/i.test(entry.name)) paths.push(path);
    }
  }
  await walk(root,0);
  return paths.sort((a,b)=>a.localeCompare(b));
}

export const shardPattern=/^(.*)-(\d{5})-of-(\d{5})\.gguf$/i;
export function siblingsFor(file, entries) {
  const split=basename(file).match(shardPattern);
  if (!split) return [file];
  const [,,number,total]=split;
  const count=Number(total);
  if (Number(number)<1||Number(number)>count||count<2||count>500) throw localError('Некорректная нумерация частей GGUF.');
  const siblings=Array.from({length:count},(_,index)=>join(dirname(file),
    split[1]+'-'+String(index+1).padStart(5,'0')+'-of-'+total+'.gguf'));
  if (entries) {
    const available=new Set(entries.map(pathKey));
    if (siblings.some(name=>!available.has(pathKey(name)))) throw localError('В наборе отсутствуют части GGUF.');
  }
  return siblings;
}

const formats={0:'F32',1:'F16',2:'Q4_0',3:'Q4_1',7:'Q8_0',8:'Q5_0',9:'Q5_1',10:'Q2_K',
  11:'Q3_K_S',12:'Q3_K_M',13:'Q3_K_L',14:'Q4_K_S',15:'Q4_K_M',16:'Q5_K_S',17:'Q5_K_M',18:'Q6_K',
  21:'Q2_K_S',32:'BF16',40:'Q1_0',41:'Q2_0',141:'PQ2_0',142:'PQ2_0',143:'PTQ1_0',144:'PQ1_0'};
const widths=[1,1,2,2,4,4,4,1,null,null,8,8,8];
const bounded=number=>Number.isSafeInteger(number)&&number>=0?number:null;
const decodedText=(text,length=180)=>typeof text==='string'?text.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,length):null;

export function decodeGguf(header,fileSize) {
  if (header.length<24||header.toString('ascii',0,4)!=='GGUF') throw localError('Файл не является GGUF.');
  const version=header.readUInt32LE(4);
  if (![2,3].includes(version)) throw localError('Поддерживаются заголовки GGUF v2 и v3 little-endian.');
  let offset=8;
  const read=(width,method)=>{
    if (offset+width>header.length) throw Object.assign(localError('Повреждённый или слишком большой заголовок GGUF.'),{code:'GGUF_HEADER_SHORT'});
    const value=method?header[method](offset):offset;
    offset+=width;
    return value;
  };
  const u32=()=>read(4,'readUInt32LE');
  const u64=()=>{
    const value=Number(read(8,'readBigUInt64LE'));
    if (bounded(value)===null) throw localError('Некорректный размер поля GGUF.');
    return value;
  };
  function string(keep) {
    const length=u64(), start=read(length);
    return keep?header.toString('utf8',start,start+Math.min(length,262144)):undefined;
  }
  function value(type,keep) {
    if (type===8) return string(keep);
    if (type===9) {
      const inner=u32(), length=u64();
      if (widths[inner]) read(length*widths[inner]);
      else if (inner===8&&length<=2000000) for(let i=0;i<length;i++) string(false);
      else throw localError('Неподдерживаемый массив метаданных GGUF.');
      return;
    }
    if (!widths[type]) throw localError('Неизвестный тип метаданных GGUF.');
    if (keep&&type===4) return u32();
    if (keep&&type===10) return u64();
    if (keep&&type===7) return read(1,'readUInt8')===1;
    read(widths[type]);
  }
  const tensors=u64(), count=u64();
  if (count>100000) throw localError('Слишком много полей метаданных GGUF.');
  const metadata=new Map();
  for(let index=0;index<count;index++) {
    const key=string(true), type=u32();
    const keep=/^(?:general\.(?:architecture|name|basename|size_label|file_type|parameter_count|alignment)|split\.(?:no|count)|[^.]+\.(?:context_length|nextn_predict_layers|mtp_num_layers)|clip\.has_vision_encoder)$/u.test(key);
    const item=value(type,keep);
    if (keep) metadata.set(key,item);
  }
  if(fileSize!==undefined&&tensors>0) {
    if(tensors>100000)throw localError('Слишком много тензоров GGUF.');
    let lastTensor=0;
    for(let i=0;i<tensors;i++) {
      string(false);
      const dimensions=u32();
      if(dimensions<1||dimensions>4)throw localError('Некорректная размерность тензора GGUF.');
      for(let d=0;d<dimensions;d++)if(!u64())throw localError('Пустой тензор GGUF.');
      u32();
      lastTensor=Math.max(lastTensor,u64());
    }
    const alignment=metadata.get('general.alignment')??32;
    if(!Number.isInteger(alignment)||alignment<=0||alignment>1048576||(alignment&(alignment-1)))throw localError('Некорректное выравнивание GGUF.');
    const start=Math.ceil(offset/alignment)*alignment;
    if(lastTensor>=fileSize-start)throw localError('Данные тензора выходят за пределы файла GGUF.');
  }
  const arch=metadata.get('general.architecture');
  return {format:'GGUF',version,tensors,
    name:decodedText(metadata.get('general.name')),family:decodedText(metadata.get('general.basename')),
    architecture:decodedText(arch),parameterLabel:decodedText(metadata.get('general.size_label'),40),
    parameters:bounded(metadata.get('general.parameter_count')),
    quantization:formats[metadata.get('general.file_type')]??null,
    fileType:metadata.get('general.file_type')??null,
    context:bounded(metadata.get(arch+'.context_length')),mtp:
      (metadata.get(arch+'.nextn_predict_layers')||metadata.get(arch+'.mtp_num_layers'))>0?true:null,
    images:metadata.get('clip.has_vision_encoder')===true?true:null,
    shards:metadata.get('split.count')??null};
}

export async function ggufMetadata(path,signal) {
  signal?.throwIfAborted();
  const handle=await open(path,'r');
  try {
    const stats=await handle.stat();
    if (!stats.isFile()) throw localError('Ожидается файл GGUF.');
    const limit=Math.min(stats.size,64*1024*1024);
    for(let length=Math.min(limit,256*1024);;length=Math.min(limit,length*4)) {
      signal?.throwIfAborted();
      const buffer=Buffer.alloc(length);
      let filled=0;
      while(filled<length) {
        const {bytesRead}=await handle.read(buffer,filled,length-filled,filled);
        if(!bytesRead)break;
        filled+=bytesRead;
      }
      signal?.throwIfAborted();
      try {return decodeGguf(buffer.subarray(0,filled),stats.size);}
      catch(error) {if(error.code!=='GGUF_HEADER_SHORT'||length===limit||filled<length)throw error;}
    }
  } finally { await handle.close(); }
}

export async function sha256File(path,signal,bytesPerSecond) {
  const hash=createHash('sha256');
  const start=performance.now();
  let received=0;
  for await (const bytes of createReadStream(path,{signal,highWaterMark:1024*1024})) {
    hash.update(bytes);
    received+=bytes.length;
    if(bytesPerSecond) {
      const pause=received/bytesPerSecond*1000-(performance.now()-start);
      if(pause>1)await delay(pause,null,{signal});
    }
  }
  return hash.digest('hex');
}

export const ollamaModelsRoot=()=>resolve(process.env.OLLAMA_MODELS||join(homedir(),'.ollama','models'));

export async function ollamaFiles(root=ollamaModelsRoot(),signal) {
  const rootPath=join(root,'manifests'), items=[];
  let visited=0;
  async function walk(dir,parts) {
    signal?.throwIfAborted();
    if (visited++>700||items.length>=500) return;
    for (const entry of await readdir(dir,{withFileTypes:true}).catch(()=>[])) {
      signal?.throwIfAborted();
      if (!safeComponent(entry.name)) continue;
      const path=join(dir,entry.name), names=[...parts,entry.name];
      if (entry.isDirectory()&&names.length<4) {
        if (await checkedPath(path,true).catch(()=>null)) await walk(path,names);
        continue;
      }
      if (!entry.isFile()||names.length!==4) continue;
      try {
        const stat=await checkedPath(path);
        if (stat.size>262144) continue;
        const manifest=JSON.parse(await readFile(stat.path,'utf8'));
        const layer=manifest.layers?.find(entry=>entry.mediaType==='application/vnd.ollama.image.model');
        const hash=typeof layer?.digest==='string'?layer.digest.match(/^sha256:([a-f0-9]{64})$/i)?.[1]:null;
        if (!hash) continue;
        const prefix=names[0]==='registry.ollama.ai'?(names[1]==='library'?'':names[1]+'/'):names.slice(0,2).join('/')+'/';
        const blob=await checkedPath(join(root,'blobs','sha256-'+hash)).catch(()=>null);
        items.push({id:prefix+names[2]+':'+names[3],path:blob?.path??null,bytes:blob?.size??layer.size??null,hash});
      } catch { /* One unreadable manifest does not hide the remaining models. */ }
    }
  }
  if (await checkedPath(rootPath,true).catch(()=>null)) await walk(rootPath,[]);
  return items;
}
