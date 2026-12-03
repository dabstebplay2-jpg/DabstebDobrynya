import { randomUUID } from 'node:crypto';
import {toolProblem} from './tool-arguments.mjs';

const invalid = (message,status=400) => Object.assign(new Error(message),{status});
const MAX_FILES_PER_WRITE = 30;
const MAX_FILE_BYTES = 250_000;
const MAX_FILE_VERSIONS=4;
const MAX_VERSION_BYTES=3_000_000;
const MAX_PATH_LENGTH = 220;
const revisionConflict = (field, message) => Object.assign(toolProblem('WORKSPACE_VERSION_CONFLICT',field,
  'current file revision','file changed',message,false),{status:409});
export const validWorkspaceId = value => typeof value==='string' && /^[\w-]{1,80}$/.test(value);
export function projectPath(value) {
  if (typeof value!=='string' || value.length>MAX_PATH_LENGTH) throw invalid('Некорректный путь проекта.');
  const path = value.normalize('NFC');
  for (const part of path.split('/')) {
    if (!/^[\p{L}\p{N}_. -]{1,100}$/u.test(part) || part!==part.trim() || part.endsWith('.') ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) {
      throw invalid('Путь должен указывать на файл внутри проекта.');
    }
  }
  return path;
}
const hasEntry = project => project.files.some(file=>file.path==='index.html');
export function projectSummary(project) {
  return {id:project.id,chatId:project.chatId,name:project.name,updatedAt:project.updatedAt,version:project.version,
    status:hasEntry(project)?'ready':'draft',entry:hasEntry(project)?'index.html':'',
    files:project.files.map(({path,revision})=>({path,revision})),trash:project.trash.map(({path})=>path)};
}
export function projectFile(project, input) {
  const path = projectPath(input), file = project.files.find(file=>file.path===path);
  if (!file) throw Object.assign(toolProblem('WORKSPACE_FILE_NOT_FOUND','path','existing file in this project',
    'missing file','Файл проекта не найден.',false),{status:404});
  return file;
}
export function newProject(chatId,name) {
  if (!validWorkspaceId(chatId)) throw invalid('Диалог не выбран.');
  if (typeof name!=='string'||!name.trim()) throw invalid('Укажите название проекта.');
  return {id:randomUUID(),chatId,name:name.trim().slice(0,100),updatedAt:Date.now(),version:0,files:[],trash:[]};
}
function changed(project,patch) {
  return {...project,...patch,updatedAt:Date.now(),version:project.version+1};
}
function trimVersions(files){
  const history=files.flatMap(file=>file.versions||[]).sort((a,b)=>b.time-a.time);
  const kept=new Set();
  let bytes=0;
  for(const version of history){
    const size=Buffer.byteLength(version.content);
    if(bytes+size>MAX_VERSION_BYTES)continue;
    bytes+=size;
    kept.add(version.revision);
  }
  return files.map(file=>file.versions?{...file,versions:file.versions.filter(version=>kept.has(version.revision))}:file);
}
export function writeProjectFiles(project, edits, {checkRevision=false}={}) {
  if (!Array.isArray(edits)||!edits.length||edits.length>MAX_FILES_PER_WRITE) throw invalid('Передайте от 1 до 30 файлов.');
  const files = new Map(project.files.map(file=>[file.path,file]));
  for (const [index,edit] of edits.entries()) {
    const path = projectPath(edit?.path), previous = files.get(path);
    if (typeof edit.content!=='string'||Buffer.byteLength(edit.content)>MAX_FILE_BYTES) throw invalid('Размер одного текстового файла ограничен 250 КБ.');
    if (checkRevision && (previous?.revision||null)!==(edit.revision||null)) {
      throw revisionConflict('files['+index+'].revision','Файл изменился. Откройте текущую версию перед сохранением.');
    }
    const lower = path.toLowerCase();
    for (const other of files.keys()) {
      if (other===path) continue;
      const candidate = other.toLowerCase();
      if (lower===candidate || candidate.startsWith(lower+'/') || lower.startsWith(candidate+'/')) {
        throw Object.assign(toolProblem('WORKSPACE_PATH_CONFLICT','files['+index+'].path','non-conflicting path',
          'path collides with another file or folder','Путь конфликтует с существующим файлом или папкой.',false),{status:400});
      }
    }
    const updatedAt=Date.now();
    const versions=previous?[{revision:previous.revision,content:previous.content,time:previous.updatedAt||project.updatedAt},
      ...(previous.versions||[])].slice(0,MAX_FILE_VERSIONS):[];
    files.set(path,{path,content:edit.content,revision:randomUUID(),updatedAt,...(versions.length?{versions}:{})});
  }
  const entries = [...files.values()].sort((a,b)=>a.path.localeCompare(b.path));
  if (entries.length>120 || entries.reduce((sum,file)=>sum+Buffer.byteLength(file.content),0)>3_000_000) {
    throw invalid('Проект ограничен 120 файлами и 3 МБ текста.');
  }
  return changed(project,{files:trimVersions(entries)});
}
export function patchProjectFile(project,{path,oldText,newText,offset},read) {
  const file = projectFile(project,path);
  const readRequired = () => toolProblem('WORKSPACE_READ_REQUIRED','oldText','text from a range read in this turn',
    'unread span','Сначала прочитайте диапазон с исходным фрагментом через workspace_read.');
  if (!read) throw readRequired();
  if (file.revision!==read.revision) {
    throw revisionConflict('path','Файл изменился. Прочитайте текущую версию перед правкой.');
  }
  const start = offset??file.content.indexOf(oldText);
  if (start===-1) {
    throw toolProblem('WORKSPACE_PATCH_NOT_FOUND','oldText','one exact match','no match','Исходный фрагмент в файле не найден.');
  }
  if (offset===undefined&&file.content.indexOf(oldText,start+1)!==-1) {
    throw toolProblem('WORKSPACE_PATCH_AMBIGUOUS','oldText','one exact match','multiple matches',
      'Исходный фрагмент повторяется. Укажите более точный фрагмент.');
  }
  const end = start+oldText.length;
  if (start<read.offset||end>read.end) throw readRequired();
  if(file.content.slice(start,end)!==oldText)throw toolProblem('WORKSPACE_PATCH_NOT_FOUND','oldText',
    'exact text at the supplied offset','different text','Исходный фрагмент на указанной позиции изменился.');
  const content = file.content.slice(0,start)+newText+file.content.slice(end);
  try {
    return writeProjectFiles(project,[{path,content,revision:read.revision}],{checkRevision:true});
  } catch (error) {
    if (error.toolProblem||error.status!==400) throw error;
    throw toolProblem('WORKSPACE_PATCH_LIMIT','newText','result within Workspace size limits','oversized result',error.message);
  }
}
export function removeProjectFile(project,path,revision) {
  const file = projectFile(project,path);
  if (file.revision!==revision) throw revisionConflict('path','Файл изменился. Откройте текущую версию перед удалением.');
  return changed(project,{files:project.files.filter(item=>item!==file),
    trash:[...project.trash.filter(item=>item.path!==file.path),file].slice(-20)});
}
export function restoreProjectFile(project,path) {
  const file = project.trash.find(item=>item.path===projectPath(path));
  if (!file) throw invalid('Файл не найден в списке удалённых.',404);
  const restored=writeProjectFiles(project,[{path:file.path,content:file.content}],{checkRevision:true});
  const files=file.versions?.length?trimVersions(restored.files.map(row=>row.path===file.path?{...row,versions:file.versions}:row)):restored.files;
  return {...restored,files,
    trash:project.trash.filter(item=>item!==file)};
}

export function restoreProjectVersion(project,{path,revision,version}) {
  const file=projectFile(project,path);
  if(file.revision!==revision)throw revisionConflict('revision','Файл изменился. Откройте текущую версию перед восстановлением.');
  const snapshot=file.versions?.find(item=>item.revision===version);
  if(!snapshot)throw invalid('Эта версия файла недоступна.',404);
  return writeProjectFiles(project,[{path:file.path,revision,content:snapshot.content}],{checkRevision:true});
}

const contentTypes = {
  html:'text/html',htm:'text/html',css:'text/css',js:'text/javascript',mjs:'text/javascript',json:'application/json',gltf:'model/gltf+json',
  svg:'image/svg+xml',txt:'text/plain',md:'text/plain'
};
export function previewType(path) {
  const ext = path.split('.').at(-1).toLowerCase();
  return Object.hasOwn(contentTypes,ext)?contentTypes[ext]:'text/plain';
}
const pathArg = {type:'string',minLength:1,maxLength:MAX_PATH_LENGTH,
  description:'Project-relative file path, e.g. src/main.js. Use / separators, no .. or absolute paths.'};
const editList = {type:'array',minItems:1,maxItems:MAX_FILES_PER_WRITE,items:{
  type:'object',additionalProperties:false,properties:{path:pathArg,
    content:{type:'string',maxLength:MAX_FILE_BYTES,description:'Complete file contents, at most 250 KB in UTF-8.'}},
  required:['path','content']
}};
const workspaceTool = (action,description,properties={},required=[]) => ({
  type:'function',function:{name:'workspace_'+action,description,
    parameters:{type:'object',additionalProperties:false,properties,required}}
});
export const workspaceTools = {
  create:workspaceTool('create','Create and open a project in this chat.',{name:{type:'string',minLength:1,maxLength:100,pattern:'\\S'},files:editList},['name']),
  list:workspaceTool('list','List files in the active project.'),
  read:workspaceTool('read','Read a file or a range in UTF-16 code units. Offset is zero-based. Use the exclusive end as the next offset.',
    {path:pathArg,offset:{type:'integer',minimum:0,maximum:250000},limit:{type:'integer',minimum:1,maximum:48000}},['path']),
  write:workspaceTool('write','Save full files. Read each existing file before replacing it. Provide files as an array of {path, content}.',
    {files:editList},['files']),
  patch:workspaceTool('patch','Replace one exact, unique text span. Read its range first. Do not regenerate the whole file.',
    {path:pathArg,oldText:{type:'string',minLength:1,maxLength:48000},newText:{type:'string',maxLength:48000},
      offset:{type:'integer',minimum:0,maximum:250000,description:'Exact absolute UTF-16 offset if the same text occurs more than once.'}},
    ['path','oldText','newText']),
  remove:workspaceTool('remove','Move an explicitly requested file to recoverable trash. Read it first and repeat its exact path in confirmPath.',
    {path:pathArg,confirmPath:pathArg},['path','confirmPath']),
  open:workspaceTool('open','Open a project, file or preview. Defaults to code mode.',{
    projectId:{type:'string',pattern:'^[A-Za-z0-9_-]{1,80}$'},path:pathArg,mode:{type:'string',enum:['code','preview'],default:'code'}
  }),
  export:workspaceTool('export','Prepare a ZIP download for the active project.')
};

export function validateWorkspaceArguments(args) {
  function validatePath(path,field) {
    try { return projectPath(path); }
    catch { throw toolProblem('INVALID_TOOL_ARGUMENTS',field,'safe relative project path','invalid path',
      'Укажите относительный путь внутри проекта.'); }
  }
  if (args.path!==undefined) args.path=validatePath(args.path,'path');
  if (args.confirmPath!==undefined && validatePath(args.confirmPath,'confirmPath')!==args.path) {
    throw toolProblem('INVALID_TOOL_ARGUMENTS','confirmPath','same path as path','different path','Подтвердите точный путь файла.');
  }
  for (const field of ['oldText','newText']) {
    if (args[field]!==undefined && !args[field].isWellFormed()) {
      throw toolProblem('INVALID_TOOL_ARGUMENTS',field,'well-formed UTF-16 text','unpaired surrogate',
        'Передайте полный символ Unicode. Прочитайте диапазон с обеими частями символа.');
    }
  }
  const paths = new Set();
  for (const [index,edit] of (args.files||[]).entries()) {
    const field='files['+index+']';
    edit.path=validatePath(edit.path,field+'.path');
    const key=edit.path.toLowerCase();
    if (paths.has(key)) throw toolProblem('INVALID_TOOL_ARGUMENTS',field+'.path','unique file path','duplicate path',
      'Уберите повторяющийся путь из пакета файлов.');
    paths.add(key);
    if(Buffer.byteLength(edit.content)>MAX_FILE_BYTES) {
      throw toolProblem('INVALID_TOOL_ARGUMENTS',field+'.content','text up to 250 KB in UTF-8','oversized string',
        'Содержимое файла превышает 250 КБ.');
    }
  }
}
