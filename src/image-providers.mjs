import {randomUUID,randomInt} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const sizes={'1:1':[1024,1024],'3:2':[1536,1024],'2:3':[1024,1536]};
const maxBytes=16_000_000;
const id=value=>typeof value==='string'&&/^[\w-]{1,80}$/u.test(value);
const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu;
const problem=(message,status=400)=>Object.assign(new Error(message),{status});
function png(bytes) {return bytes?.length>20&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));}
function imageType(bytes) {
  if(png(bytes))return 'image/png';
  if(bytes?.length>20&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
  if(bytes?.length>20&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return 'image/webp';
  return '';
}
const extensions={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'};
const mimeByExtension={png:'image/png',jpg:'image/jpeg',webp:'image/webp'};
export const imageFilePattern=/^\/api\/images\/files\/([\w-]{1,80})\/([a-f\d-]{36})\.(png|jpg|webp)$/iu;
function workflow(value,editing) {
  if(value==null||value==='')return null;
  let graph;
  try {graph=typeof value==='string'?JSON.parse(value):value;} catch {throw problem('Workflow должен быть JSON в формате API.');}
  if(!graph||typeof graph!=='object'||Array.isArray(graph)||Object.keys(graph).length>120||
      !Object.values(graph).every(node=>typeof node?.class_type==='string'&&node.inputs&&typeof node.inputs==='object')){
    throw problem('Сохраните workflow ComfyUI в формате API.');
  }
  const raw=JSON.stringify(graph);
  if(raw.length>150_000||!raw.includes('"$DD_PROMPT"')||editing&&!raw.includes('"$DD_IMAGE"')){
    throw problem(editing?'Workflow правки требует $DD_PROMPT и $DD_IMAGE.':'Workflow генерации требует $DD_PROMPT.');
  }
  return graph;
}

export function imageSettings(raw={},previous={}) {
  const provider=['comfyui','openai'].includes(raw.provider)?raw.provider:'off';
  const ratio=Object.hasOwn(sizes,raw.ratio)?raw.ratio:'1:1';
  if(provider==='off')return {...previous,provider,ratio};
  if(provider==='openai'){
    const model=typeof raw.model==='string'?raw.model.trim().slice(0,120):'';
    const apiKey=raw.clearKey?'':typeof raw.apiKey==='string'&&raw.apiKey.trim()?raw.apiKey.trim():previous.apiKey||'';
    if(!/^gpt-image-[\w.-]+$/u.test(model)||apiKey.length>400||/[\x00-\x20]/u.test(apiKey)){
      throw problem('Укажите модель GPT Image и корректный API-ключ.');
    }
    return {...previous,provider,ratio,model,apiKey,quality:['low','medium','high','auto'].includes(raw.quality)?raw.quality:'auto'};
  }
  let url;
  try {url=new URL(raw.url||'http://127.0.0.1:8188');}catch {throw problem('Укажите HTTP-адрес ComfyUI.');}
  if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||
      url.username||url.password||url.search||url.hash)throw problem('ComfyUI должен быть доступен по локальному адресу.');
  return {...previous,provider,ratio,url:url.href.replace(/\/$/u,''),checkpoint:typeof raw.checkpoint==='string'?raw.checkpoint.trim().slice(0,250):'',
    generateWorkflow:workflow(raw.generateWorkflow,false),editWorkflow:workflow(raw.editWorkflow,true)};
}

export function publicImageSettings(value={}) {
  const {provider='off',ratio='1:1',url='http://127.0.0.1:8188',checkpoint='',model='',quality='auto',generateWorkflow,editWorkflow}=value;
  return {provider,ratio,url,checkpoint,model,quality,generateWorkflow,editWorkflow,hasKey:!!value.apiKey};
}

async function bytes(response,limit) {
  if(!response.body||Number(response.headers.get('content-length'))>limit)throw problem('Ответ провайдера слишком большой.',502);
  const chunks=[];
  let length=0;
  for await (const chunk of response.body){
    length+=chunk.byteLength;
    if(length>limit)throw problem('Ответ провайдера слишком большой.',502);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks,length);
}
const readJson=async(response,limit=1_000_000)=>JSON.parse((await bytes(response,limit)).toString('utf8'));
const jsonBody=data=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
async function http(fetcher,url,init={},signal) {
  let response;
  try {response=await fetcher(url,{...init,signal,redirect:'error'});}
  catch(error){signal?.throwIfAborted();throw problem('Сервер изображений недоступен.',503);}
  if(response.ok)return response;
  await response.body?.cancel().catch(()=>{});
  const status=response.status;
  throw problem(status===429?'Провайдер ограничил частоту или квоту генерации.':
    status===402?'Провайдер отклонил запрос из-за оплаты.':
    [401,403].includes(status)?'Проверьте ключ и разрешения провайдера.':
    'Провайдер изображений отклонил запрос (HTTP '+status+').',status>=400&&status<500?status:502);
}

function renderWorkflow(graph,replacements) {
  return JSON.parse(JSON.stringify(graph),(_key,value)=>typeof value==='string'&&Object.hasOwn(replacements,value)?replacements[value]:value);
}

async function openAi({settings,prompt,source,dimensions,signal,fetcher,progress}) {
  if(!settings.apiKey)throw problem('Добавьте ключ API изображений в настройках.',503);
  const data={prompt,model:settings.model,quality:settings.quality,size:dimensions.join('x'),n:1,output_format:'png'};
  let request=jsonBody(data);
  if(source){
    const form=new FormData();
    for(const [key,value] of Object.entries(data))form.append(key,String(value));
    const type=imageType(source);
    form.append('image[]',new Blob([source],{type}),'input.'+extensions[type]);
    request={method:'POST',body:form};
  }
  request.headers={...request.headers,Authorization:'Bearer '+settings.apiKey};
  progress('Генерация изображений через API');
  const response=await http(fetcher,'https://api.openai.com/v1/images/'+(source?'edits':'generations'),request,signal);
  const result=await readJson(response,23_000_000);
  const encoded=result?.data?.[0]?.b64_json;
  if(typeof encoded!=='string'||encoded.length>22_000_000)throw problem('API не вернул файл изображения.',502);
  return Buffer.from(encoded,'base64');
}

async function comfyui({settings,prompt,source,dimensions,signal,fetcher,progress,interval}) {
  const graph=source?settings.editWorkflow:settings.generateWorkflow;
  if(!graph)throw problem('Настройте соответствующий workflow ComfyUI.',503);
  const call=(path,init)=>http(fetcher,settings.url+path,init,signal);
  let image='';
  if(source){
    progress('Загрузка исходного изображения в ComfyUI');
    const form=new FormData(),type=imageType(source);
    form.append('image',new Blob([source],{type}),'dd-'+randomUUID()+'.'+extensions[type]);
    form.append('type','input');
    const result=await readJson(await call('/upload/image',{method:'POST',body:form}));
    if(typeof result.name!=='string'||!/^[\w.-]{1,120}$/u.test(result.name))throw problem('ComfyUI не вернул имя загруженного файла.',502);
    image=result.name;
  }
  const input=renderWorkflow(graph,{'$DD_PROMPT':prompt,'$DD_IMAGE':image,'$DD_WIDTH':dimensions[0],'$DD_HEIGHT':dimensions[1],
    '$DD_SEED':randomInt(0,2**32),'$DD_MODEL':settings.checkpoint});
  progress('Постановка изображения в очередь ComfyUI');
  const queued=await readJson(await call('/prompt',jsonBody({prompt:input,client_id:randomUUID()})));
  if(typeof queued.prompt_id!=='string'||!uuid.test(queued.prompt_id))throw problem('ComfyUI не подтвердил постановку в очередь.',502);
  const promptId=queued.prompt_id;
  try {
    progress('Выполнение workflow ComfyUI');
    for(;;){
      await delay(interval,undefined,{signal});
      const state=(await readJson(await call('/history/'+promptId)))[promptId];
      if(!state)continue;
      const file=Object.values(state.outputs||{}).flatMap(output=>output?.images||[])
        .find(item=>['output','temp'].includes(item?.type)&&typeof item.filename==='string'&&item.filename.length<=240&&
          typeof item.subfolder==='string'&&item.subfolder.length<=240);
      if(!file)throw problem('Workflow ComfyUI завершился без выходного изображения.',502);
      const query=new URLSearchParams({filename:file.filename,subfolder:file.subfolder,type:file.type});
      return bytes(await call('/view?'+query),maxBytes);
    }
  } finally {
    if(signal.aborted)void http(fetcher,settings.url+'/queue',jsonBody({delete:[promptId]}),AbortSignal.timeout(2500))
      .then(response=>response.body?.cancel()).catch(()=>{});
  }
}

const providers={comfyui,openai:openAi};
export function imageService({directory,guard=()=>false,fetcher=fetch,interval=900}){
  let running=false;
  async function file(url) {
    const parts=imageFilePattern.exec(url);
    if(!parts||!uuid.test(parts[2]))throw problem('Изображение не найдено.',404);
    const [,chatId,key,extension]=parts;
    const content=await readFile(join(directory,chatId,key+'.'+extension)).catch(()=>null);
    if(!content||imageType(content)!==mimeByExtension[extension])throw problem('Изображение не найдено.',404);
    return {content,type:mimeByExtension[extension],chatId};
  }
  return {
    file,
    async check(settings,signal) {
      if(settings.provider==='comfyui'&&settings.url){
        const info=await http(fetcher,settings.url+'/system_stats',{},signal).then(response=>readJson(response));
        if(!info?.system)throw problem('По этому адресу нет ответа ComfyUI.',502);
        return {provider:'ComfyUI',generate:!!settings.generateWorkflow,edit:!!settings.editWorkflow};
      }
      if(settings.provider==='openai'&&settings.model&&settings.apiKey){
        const model=await http(fetcher,'https://api.openai.com/v1/models/'+encodeURIComponent(settings.model),
          {headers:{Authorization:'Bearer '+settings.apiKey}},signal).then(response=>readJson(response));
        return {provider:'OpenAI Images',model:model.id};
      }
      throw problem('Сохраните настройки провайдера изображений.',400);
    },
    async discover(settings,signal) {
      if(settings.provider!=='comfyui'||!settings.url)throw problem('Сначала настройте адрес ComfyUI.',503);
      const call=path=>http(fetcher,settings.url+path,{},signal).then(response=>readJson(response));
      const [models,workflows]=await Promise.allSettled([call('/object_info/CheckpointLoaderSimple'),call('/userdata?dir=workflows&recurse=true')]);
      if(models.status==='rejected'&&workflows.status==='rejected')throw models.reason;
      const checkpoints=models.value?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
      return {models:Array.isArray(checkpoints)?checkpoints.filter(value=>typeof value==='string').slice(0,300):[],
        workflows:Array.isArray(workflows.value)?workflows.value.filter(value=>typeof value==='string').slice(0,250):[],
        ...(workflows.status==='rejected'?{workflowError:'Сервер не предоставил список workflows.'}:{})};
    },
    async run(settings,{chatId,prompt,ratio,source,approved=false,signal:parent,progress=()=>{}}) {
      const adapter=Object.hasOwn(providers,settings?.provider)?providers[settings.provider]:null;
      if(!adapter)throw problem('Настройте провайдера изображений в DD.',503);
      if(!id(chatId)||typeof prompt!=='string'||!prompt.trim()||prompt.length>4000)throw problem('Укажите описание изображения до 4000 символов.');
      if(source&&(!imageType(source)||source.length>maxBytes))throw problem('Для редактирования нужен файл PNG, JPEG или WebP до 16 МБ.');
      if(settings.provider==='openai'&&!approved)throw problem('Подтвердите платный запрос к API изображений.',403);
      if(settings.provider==='comfyui'&&guard())throw problem('Недостаточно свободной памяти для безопасного старта ComfyUI.',503);
      if(running)throw problem('Уже выполняется генерация изображения.',409);
      const signal=AbortSignal.any([parent,AbortSignal.timeout(330_000)].filter(Boolean));
      const dimensions=Object.hasOwn(sizes,ratio)?sizes[ratio]:sizes[settings.ratio]||sizes['1:1'];
      running=true;
      try {
        const content=await adapter({settings,prompt:prompt.trim(),source,dimensions,signal,fetcher,progress,interval});
        signal.throwIfAborted();
        const extension=extensions[imageType(content)];
        if(!extension||content.length>maxBytes)throw problem('Провайдер вернул неподдерживаемый или слишком большой файл.',502);
        const key=randomUUID();
        const folder=join(directory,chatId);
        await mkdir(folder,{recursive:true,mode:0o700});
        await writeFile(join(folder,key+'.'+extension),content,{flag:'wx',mode:0o600});
        return {id:key,kind:'image',url:'/api/images/files/'+chatId+'/'+key+'.'+extension,generated:true,alt:prompt.slice(0,160),
          label:settings.provider==='comfyui'?'ComfyUI':'OpenAI Images'};
      } finally {running=false;}
    }
  };
}

export function decodeImageAttachment(attachment) {
  const match=typeof attachment?.data==='string'&&/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/iu.exec(attachment.data);
  return match?Buffer.from(match[1],'base64'):null;
}
