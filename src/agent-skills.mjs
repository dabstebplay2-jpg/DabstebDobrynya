import {lstat,mkdir,mkdtemp,open,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {Worker} from 'node:worker_threads';
import {checkedPath,safeComponent} from './local-weights.mjs';
import {matchesTerm,searchTerms} from './search.mjs';

const skillName=/^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const resourcePart=/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,100}$/u;
const allowedText=/\.(?:md|txt|css|html|json|xml|ya?ml|csv|tsv|svg|ini|toml)$/iu;
const problem=(message,status=400)=>Object.assign(new Error(message),{status});
const idWords=new Set(searchTerms('помогает работа используй через если для когда использовать задача work use where help with when task open project'));

function scalar(value) {
  const clean=value.trim();
  if(clean.startsWith('"')){
    try {const decoded=JSON.parse(clean);if(typeof decoded==='string')return decoded;} catch {}
    throw problem('Некорректная YAML-строка.');
  }
  if(clean.startsWith("'")&&clean.endsWith("'"))return clean.slice(1,-1).replaceAll("''","'");
  return clean.replace(/\s+#.*$/u,'');
}
export function parseSkill(source,folder) {
  const match=/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/u.exec(source);
  if(!match)throw problem('SKILL.md должен начинаться с YAML frontmatter.');
  const lines=match[1].split(/\r?\n/u), fields=new Map();
  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    if(!line.trim()||line.trimStart().startsWith('#'))continue;
    const row=/^([\w-]+):\s*(.*)$/u.exec(line);
    if(!row||fields.has(row[1]))throw problem('Проверьте поля и отступы YAML frontmatter.');
    const [,key,value]=row;
    const nested=[];
    while(/^\s+\S/u.test(lines[i+1]||''))nested.push(lines[++i].trim());
    if(key==='metadata'){
      const entries=nested.filter(text=>!text.startsWith('#')).map(text=>{
        const part=/^([^:]+):\s*(.*)$/u.exec(text);
        if(!part)throw problem('metadata должен содержать пары ключ–значение.');
        return [scalar(part[1]),scalar(part[2])];
      });
      if(value&&value!=='{}')throw problem('Используйте обычный YAML-блок для metadata.');
      fields.set(key,Object.fromEntries(entries));
    }else if(/^[>|][-+]?$/u.test(value))fields.set(key,nested.join(value[0]==='>'?' ':'\n').trim());
    else {
      if(nested.length)throw problem('Для многострочного поля укажите > или |.');
      fields.set(key,scalar(value));
    }
  }
  const name=fields.get('name'),description=fields.get('description'),compatibility=fields.get('compatibility');
  if(!skillName.test(name||'')||name!==folder)throw problem('name должен совпадать с именем папки и соответствовать Agent Skills.');
  if(!description||description.length>1024||compatibility&&compatibility.length>500)throw problem('Проверьте description и compatibility.');
  return {name,description,compatibility,license:fields.get('license'),metadata:fields.get('metadata'),
    allowedTools:fields.get('allowed-tools'),body:match[2].trim()};
}

async function localResource(root,path,limit) {
  const parts=path.split('/');
  if(!parts.length||parts.length>5||parts.some(part=>!resourcePart.test(part)||/[. ]$/u.test(part))){
    throw problem('Укажите относительный путь к файлу навыка.');
  }
  const target=await checkedPath(join(root,...parts)).catch(()=>null);
  if(!target)throw problem('Ресурс навыка недоступен.',404);
  if(target.size>limit)throw problem('Ресурс навыка превышает допустимый размер.',413);
  const handle=await open(target.path,'r');
  try{
    const result=Buffer.alloc(limit+1);
    const {bytesRead}=await handle.read(result,0,result.length,0);
    if(bytesRead>limit)throw problem('Ресурс навыка превышает допустимый размер.',413);
    return result.subarray(0,bytesRead);
  }finally{await handle.close();}
}

function inspectWasm(bytes) {
  if(bytes.length<8||!bytes.subarray(0,8).equals(Buffer.from('0061736d01000000','hex')))throw problem('Требуется модуль WebAssembly v1.');
  let position=8;
  const integer=()=>{
    let value=0;
    for(let i=0;i<5&&position<bytes.length;i++){
      const part=bytes[position++];
      value+=(part&127)*2**(i*7);
      if(!(part&128))return value;
    }
    throw problem('Повреждён заголовок WebAssembly.');
  };
  while(position<bytes.length){
    const type=bytes[position++],length=integer(),end=position+length;
    if(end>bytes.length)throw problem('Повреждён модуль WebAssembly.');
    if([2,4,5].includes(type)){
      const count=integer();
      if(type!==5&&count>0||type===5&&count>1)throw problem('Модуль использует неподдерживаемые импорты или таблицы.');
      if(type===5&&count===1){
        const flags=integer(),minimum=integer(),maximum=integer();
        if(flags!==1||minimum>maximum||maximum>128||position>end)throw problem('Память WebAssembly должна быть ограничена 8 МБ.');
      }
    }
    position=end;
  }
}

const workerSource=`
  const { parentPort, workerData } = require('node:worker_threads');
  try {
    const module = new WebAssembly.Module(workerData.bytes);
    if (WebAssembly.Module.imports(module).length) throw Error();
    const run = new WebAssembly.Instance(module, {}).exports.run;
    if (typeof run !== 'function') throw Error();
    const result = run(workerData.input);
    if (typeof result === 'bigint') parentPort.postMessage({value:String(result)});
    else if (typeof result === 'number' && Number.isFinite(result)) parentPort.postMessage({value:result});
    else throw Error();
  } catch { parentPort.postMessage({error:true}); }
`;

export async function executeSkillModule(bytes,input,signal) {
  if(!Number.isInteger(input)||input<-(2**31)||input>=2**31)throw problem('Аргумент WebAssembly должен быть int32.');
  inspectWasm(bytes);
  signal?.throwIfAborted();
  const worker=new Worker(workerSource,{eval:true,workerData:{bytes,input},resourceLimits:{maxOldGenerationSizeMb:16,stackSizeMb:2}});
  const deadline=AbortSignal.timeout(800);
  const stop=signal?AbortSignal.any([signal,deadline]):deadline;
  try{
    return await new Promise((resolve,reject)=>{
      if(stop.aborted){reject(problem('Скрипт остановлен по тайм-ауту или отмене.',408));return;}
      stop.addEventListener('abort',()=>reject(problem('Скрипт остановлен по тайм-ауту или отмене.',408)),{once:true});
      worker.once('message',result=>result.error?reject(problem('Ожидается функция run(int32) с числовым результатом.')):resolve(result));
      worker.once('error',()=>reject(problem('Не удалось выполнить модуль навыка.')));
      worker.once('exit',()=>reject(problem('Скрипт завершился без результата.')));
    });
  } finally {await worker.terminate();}
}

const permission=(state,name)=>Object.hasOwn(state?.grants||{},name)?state.grants[name]:{};
export function skillService({defaultRoot,current,builtinRoot}) {
  let cache,pending,activeRuns=0;
  const root=()=>current()?.root||defaultRoot;
  const authorized=(row,{external=false,scripts=false,python=false}={})=>{
    const rule=permission(current(),row.name);
    return row.policyRoot===root()&&rule.enabled===true&&(!external||rule.external===true)&&
      (!scripts||rule.scripts===true)&&(!python||rule.python===true);
  };
  async function scan(force=false) {
    const path=root();
    if(!force&&cache?.path===path&&Date.now()<cache.expires)return cache.rows;
    if(!force&&pending?.path===path)return pending.run;
    const run=(async()=>{
      const directories=new Map();
      for (const [location,builtin] of [[builtinRoot,true],[path,false]]){
        if(!location)continue;
        const checked=await checkedPath(location,true).catch(()=>null);
        if(!checked)continue;
        for(const entry of (await readdir(checked.path,{withFileTypes:true})).filter(entry=>entry.isDirectory()&&skillName.test(entry.name)).slice(0,100)){
          directories.set(entry.name,{location:join(checked.path,entry.name),builtin});
        }
      }
      const rows=await Promise.all([...directories].map(async([name,{location,builtin}])=>{
        try {
          const parsed=parseSkill((await localResource(location,'SKILL.md',48_000)).toString('utf8'),name);
          const {body,...details}=parsed;
          const resources=Object.fromEntries(await Promise.all(['scripts','references','assets'].map(async key=>{
            const stat=await lstat(join(location,key)).catch(()=>null);
            return [key,!!stat?.isDirectory()&&!stat.isSymbolicLink()];
          })));
          return {...details,location,resources,policyRoot:path,builtin};
        }catch(error){return {name,error:error.status?error.message:'Не удалось прочитать SKILL.md.'};}
      }));
      cache={path,rows,expires:Date.now()+5000};
      return rows;
    })();
    pending={path,run};
    try{return await run;}finally{if(pending?.run===run)pending=null;}
  }
  async function select(question,{external=false,temporary=false}={}) {
    if(temporary||!Object.values(current()?.grants||{}).some(rule=>rule.enabled))return [];
    const words=searchTerms(question).filter(word=>!idWords.has(word));
    return (await scan()).filter(row=>!row.error&&authorized(row,{external})).map(row=>{
      const title=searchTerms(row.name),description=searchTerms(row.description).filter(word=>!idWords.has(word));
      const exact=question.toLowerCase().includes(row.name);
      const score=Number(exact)*10+words.filter(word=>matchesTerm(word,title)).length*3+
        words.filter(word=>matchesTerm(word,description)).length;
      return {row,score};
    }).filter(row=>row.score>0).sort((a,b)=>b.score-a.score).slice(0,3).map(({row})=>row);
  }
  async function importArchive(base64){
    const destinationRoot=root();
    if(typeof base64!=='string'||base64.length>2_800_000||!/^[a-z0-9+/]+={0,2}$/iu.test(base64))throw problem('Укажите ZIP-архив до 2 МБ.');
    const {unzipSync}=await import('../vendor/fflate.mjs');
    const declared=new Set(),sizes=new Map();
    let total=0, skill;
    let files;
    try{
      files=unzipSync(Buffer.from(base64,'base64'),{filter(entry){
        const path=entry.name, directory=path.endsWith('/');
        const [rootName,...parts]=path.replace(/\/$/u,'').split('/');
        if(!skillName.test(rootName)||skill&&skill!==rootName||parts.length>5||
          parts.some(part=>!resourcePart.test(part)||!safeComponent(part))){
          throw problem('Архив должен содержать один навык и относительные пути.');
        }
        skill=rootName;
        const key=path.replace(/\/$/u,'').toLowerCase();
        if(declared.has(key)||declared.size>=64)throw problem('Повторяющийся путь или слишком много файлов в архиве.');
        declared.add(key);
        if(directory)return false;
        if(parts.join('/')!=='SKILL.md'&&!(parts.length>=2&&['scripts','references','assets'].includes(parts[0])))throw problem('Файл находится вне структуры навыка.');
        total+=entry.originalSize;
        if(!Number.isSafeInteger(entry.originalSize)||entry.originalSize<0||entry.originalSize>262_144||total>2_000_000){
          throw problem('Распакованный архив превышает допустимый размер.');
        }
        sizes.set(path,entry.originalSize);
        return true;
      }});
    }catch(error){if(error.status)throw error;throw problem('Не удалось прочитать ZIP-архив.');}
    const main=files[skill+'/SKILL.md'];
    if(!main||main.length>48_000)throw problem('Архив должен содержать SKILL.md.');
    parseSkill(Buffer.from(main).toString('utf8'),skill);
    if((await scan(true)).some(row=>row.name===skill))throw problem('Навык с таким именем уже существует.',409);
    if(destinationRoot!==root())throw problem('Каталог навыков изменился. Повторите импорт.',409);
    if(destinationRoot===defaultRoot)await mkdir(defaultRoot,{recursive:true});
    const {path}=await checkedPath(destinationRoot,true);
    const staging=await mkdtemp(join(path,'.dd-import-'));
    try{
      for(const [entry,data] of Object.entries(files)){
        if(data.length!==sizes.get(entry))throw problem('Размер файла в архиве не совпадает с заявленным.');
        const parts=entry.split('/').slice(1), filename=parts.pop();
        const folder=join(staging,...parts);
        await mkdir(folder,{recursive:true});
        await writeFile(join(folder,filename),data,{flag:'wx'});
      }
      await rename(staging,join(path,skill));
    } finally {await rm(staging,{recursive:true,force:true});}
    cache=null;
    return skill;
  }
  return {
    async list(force=false){return {root:root(),skills:(await scan(force)).map(({location,policyRoot,...row})=>({...row,permissions:permission(current(),row.name)}))};},
    importArchive,
    async inspect(name){
      const row=(await scan()).find(item=>item.name===name&&!item.error);
      if(!row)throw problem('Навык не найден.',404);
      return {name,content:(await localResource(row.location,'SKILL.md',48_000)).toString('utf8')};
    },
    async saveSource(name,content){
      if(typeof content!=='string'||Buffer.byteLength(content)>48_000)throw problem('Сохраните SKILL.md размером до 48 КБ.');
      const row=(await scan(true)).find(item=>item.name===name&&!item.error&&!item.builtin);
      if(!row||row.policyRoot!==root())throw problem('Пользовательский навык не найден.',404);
      parseSkill(content,name);
      const {path}=await checkedPath(join(row.location,'SKILL.md'));
      const temporary=join(row.location,'.dd-skill-'+Date.now()+'.tmp');
      await writeFile(temporary,content,{flag:'wx'});
      try{await rename(temporary,path);}
      finally{await rm(temporary,{force:true});}
      cache=null;
    },
    async settings(input,previous){
      if(input.action==='root'){
        const requested=typeof input.root==='string'?input.root.trim():'';
        if(!requested)return {root:null,grants:{}};
        if(!isAbsolute(requested))throw problem('Укажите полный путь к каталогу навыков.');
        const checked=await checkedPath(requested,true);
        return {root:checked.path,grants:checked.path===previous?.root?previous.grants||{}:{}};
      }
      if(input.action!=='grant'||!skillName.test(input.name||'')||!(await scan()).some(row=>row.name===input.name&&!row.error)){
        throw problem('Навык не найден или содержит ошибки.');
      }
      const enabled=input.enabled===true;
      return {...previous,grants:{...previous?.grants,[input.name]:{enabled,external:enabled&&input.external===true,
        scripts:enabled&&input.scripts===true,...(enabled&&input.python===true?{python:true}:{})}}};
    },
    select,authorized,
    async read(row,path='SKILL.md',external=false){
      if(!authorized(row,{external}))throw problem('Навык недоступен для этого обращения.',403);
      if(path==='SKILL.md'){
        const content=await localResource(row.location,path,48_000);
        return {name:row.name,content:parseSkill(content.toString('utf8'),row.name).body};
      }
      if(!/^(?:references|assets)\//u.test(path)||!allowedText.test(path))throw problem('Разрешены текстовые ресурсы из references и assets.');
      return {name:row.name,path,content:(await localResource(row.location,path,24_000)).toString('utf8')};
    },
    async run(row,path,input,signal,external=false){
      if(!authorized(row,{external,scripts:true}))throw problem('Скрипты этого навыка отключены.',403);
      if(!/^scripts\/.+\.wasm$/u.test(path))throw problem('Поддерживаются только файлы scripts/*.wasm.');
      if(activeRuns>=2)throw problem('Подождите завершения текущих скриптов.',429);
      activeRuns++;
      try{return await executeSkillModule(await localResource(row.location,path,131_072),input,signal);}
      finally{activeRuns--;}
    },
    async python(row,path,external=false){
      if(!authorized(row,{external,python:true}))throw problem('Python-скрипты этого навыка отключены.',403);
      if(!/^scripts\/.+\.py$/u.test(path))throw problem('Укажите Python-скрипт из scripts/.');
      return (await localResource(row.location,path,20_000)).toString('utf8');
    }
  };
}
