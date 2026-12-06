import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {configuration,containsPrivateFields,executeHttp,extensionError as err,makeHttpRequest,object,requestContainsSecret} from './extension-http.mjs';
import {toolProblem} from './tool-arguments.mjs';
import {toolRegistry} from './tool-registry.mjs';

const builtins={
  web_search:['Веб-поиск','Поиск через настроенного провайдера'],image_search:['Поиск изображений','Поиск публичных изображений'],
  image_generate:['Создать изображение','Генерация через настроенный провайдер'],
  image_edit:['Редактировать изображение','Правка загруженного изображения'],
  skill_read:['Читать навык','Загрузка инструкций и ресурсов выбранного навыка'],
  skill_run:['Выполнить скрипт навыка','Вычисление в ограниченном WebAssembly'],
  read_sources:['Чтение источников','Загрузка страниц исследования'],publish_section:['Публикация части ответа','Проверка и публикация промежуточного результата'],
  workspace_create:['Создать проект','Создание виртуального проекта'],workspace_list:['Список проекта','Список файлов виртуального проекта'],
  workspace_read:['Чтение проекта','Чтение виртуальных файлов'],workspace_write:['Запись проекта','Сохранение виртуальных файлов'],
  workspace_patch:['Правка проекта','Замена фрагмента виртуального файла'],workspace_remove:['Корзина проекта','Перемещение виртуального файла в корзину'],
  workspace_open:['Открыть проект','Выбор проекта или предпросмотра'],workspace_export:['Экспорт проекта','Создание архива виртуального проекта'],
  folder_list:['Список подключённой папки','Чтение дерева с выданным разрешением'],folder_read:['Чтение подключённой папки','Чтение файла с выданным разрешением'],
  folder_search:['Поиск в подключённой папке','Поиск в пределах выданного доступа']
};
const reserved=id=>Object.hasOwn(builtins,id)||['constructor','prototype'].includes(id)||/^(?:workspace_|folder_|dabi_|system_|mcp_|tool_)/u.test(id);
const identifier=/^[a-z][a-z0-9_]{1,47}$/u;
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const authBinding=config=>hash([config.connection.url,config.connection.auth,config.connection.authHeader]);
const responseError=error=>({error:error.code?error.message:'Не удалось выполнить операцию с инструментом.',code:error.code||'EXTENSION_INTERNAL'});
const canRun=(tool,context)=>tool.enabled&&tool.permission!=='deny'&&(
  tool.scope.kind==='all'||tool.scope.kind==='models'&&tool.scope.values.includes(context.model)||
  tool.scope.kind==='chat'&&tool.scope.values.includes(context.chatId)||
  tool.scope.kind==='project'&&tool.scope.values.includes(context.projectId));
const empty=()=>({tools:{},builtin:{},journal:[]});
const disk=async(file,fallback)=>{
  try{return JSON.parse(await readFile(file,'utf8'));}
  catch(error){if(error.code==='ENOENT')return fallback;throw error;}
};
const safeId=id=>{
  if(typeof id!=='string'||!identifier.test(id)||reserved(id)) throw err('EXTENSION_ID','Недопустимый или зарезервированный идентификатор инструмента.');
  return id;
};
const problem=error=>toolProblem(error.code||'EXTENSION_INTERNAL','$','validated extension call','rejected',
  error.code?error.message:'Вызов HTTP-инструмента не выполнен.',false);
const looksPrivate=value=>/(?:[A-Za-z]:[\\/]|(?:^|\s)(?:\.{0,2}[\\/]|~[\\/])|file:\/\/|data:[^,]+,|\bBearer\s+|-----BEGIN [A-Z ]+PRIVATE KEY-----)/iu.test(value);
function valuesOf(data) {
  if (Array.isArray(data)) return data.flatMap(valuesOf);
  if (object(data)) return Object.values(data).flatMap(valuesOf);
  return [String(data)];
}
function displayedRequest(spec) {
  return {url:spec.url.href,method:spec.method,headers:spec.headers,...(spec.body?{body:JSON.parse(spec.body)}:{})};
}

export async function extensionStore(folder,write,options={}) {
  const {http=executeHttp}=options;
  const {failClosedWhenUnavailable=false}=options;
  const file=join(folder,'extensions.json'), vaultFile=join(folder,'extension-secrets.json');
  let state=empty(), vault={}, unavailable=false;
  const validators=new Map(), leases=new Map(), approvals=new Map(), inflight=new Map();
  try {
    const saved=await disk(file,empty()), keys=await disk(vaultFile,{});
    if (!object(saved.tools)||!object(saved.builtin)||!Array.isArray(saved.journal)||!object(keys)||
        Object.values(keys).some(key=>typeof key?.value!=='string'||typeof key.binding!=='string')) throw Error('storage');
    for (const [id,entry] of Object.entries(saved.tools)) {
      safeId(id);
      if (!Number.isSafeInteger(entry.current?.version)||!Array.isArray(entry.versions)) throw Error('storage');
      validators.set(id,configuration(entry.current));
    }
    state=saved;
    vault=keys;
  } catch {
    unavailable=true;
    validators.clear();
  }
  let task=Promise.resolve(), journalWrite, activeRequests=0;
  const mutation=work=>{
    const next=task.catch(()=>{}).then(work);
    task=next;
    return next;
  };
  const current=id=>Object.hasOwn(state.tools,id)?state.tools[id]?.current:null;
  const secretValues=()=>Object.values(vault).map(entry=>entry.value);
  const secretFor=(id,tool)=>vault[id]?.binding===authBinding(tool)?vault[id].value:undefined;
  const enabled=name=>(!failClosedWhenUnavailable||!unavailable||!Object.hasOwn(builtins,name))&&state.builtin[name]!==false;
  const last=id=>state.journal.find(event=>event.tool===id)?.at;
  function list() {
    return [...Object.entries(builtins).map(([id,[title,description]])=>({
      id,title,description,type:'builtin',enabled:enabled(id),scope:{kind:'builtin'},permission:'builtin',lastCall:last(id)
    })),...Object.entries(state.tools).map(([id,entry])=>({
      id,...entry.current,hasSecret:!!secretFor(id,entry.current),lastCall:last(id)
    }))];
  }
  function record(event) {
    if (unavailable||!event?.callId||event.tool==='unknown') return;
    state.journal=[{id:event.callId,tool:event.tool,at:new Date().toISOString(),
      durationMs:event.durationMs,outcome:event.outcome,...(event.code?{code:event.code}:{})},...state.journal].slice(0,250);
    if(!journalWrite) {
      journalWrite=setTimeout(()=>{
        journalWrite=null;
        void mutation(()=>write(file,state)).catch(()=>{});
      },100);
      journalWrite.unref();
    }
  }
  function revoke(id) {
    for (const active of inflight.get(id)||[]) active.abort();
    for (const item of approvals.values()) if(item.tool===id)item.finish(false);
  }
  function assertCurrent(id,previous,context) {
    const saved=current(id);
    if(!saved||saved!==previous||!canRun(saved,context)) throw err('EXTENSION_DISABLED','Настройки инструмента изменились или вызов запрещён.',403);
    return saved;
  }
  function assertPublicData(spec,args,otherSecrets=[]) {
    const secrets=[...secretValues(),...otherSecrets];
    if (valuesOf(args).some(looksPrivate)||containsPrivateFields(args)||requestContainsSecret(spec,secrets)||
        secrets.filter(Boolean).some(secret=>JSON.stringify(args).includes(secret))) {
      throw err('EXTENSION_PRIVATE_DATA','Передача секретов и локальных путей этим инструментом запрещена.',403);
    }
  }
  async function network(id,tool,spec,signal,extraSecrets=[]) {
    signal?.throwIfAborted();
    const local=new AbortController();
    const controllers=inflight.get(id)||new Set();
    if (controllers.size>=3||activeRequests>=8) throw err('EXTENSION_BUSY','Слишком много параллельных внешних вызовов.',429);
    inflight.set(id,controllers);
    controllers.add(local);
    activeRequests++;
    const secret=secretFor(id,tool);
    try {
      if (tool.connection.auth!=='none'&&!secret) throw err('EXTENSION_AUTH_REQUIRED','Сначала настройте секрет для этого endpoint.');
      return await http(tool,spec,{secret,redactSecrets:[...secretValues(),...extraSecrets],
        signal:signal?AbortSignal.any([signal,local.signal]):local.signal});
    } finally {
      controllers.delete(local);
      activeRequests--;
      if(!controllers.size)inflight.delete(id);
    }
  }
  function approval(id,tool,args,spec,signal,emit) {
    signal?.throwIfAborted();
    if(approvals.size>=12)throw err('EXTENSION_BUSY','Слишком много ожидающих подтверждений.',429);
    const ticket=randomUUID();
    return new Promise(resolve=>{
      const finish=decision=>{
        clearTimeout(timer);
        signal?.removeEventListener('abort',abort);
        approvals.delete(ticket);
        emit({type:'extension_approval_closed',id:ticket,allowed:decision});
        resolve(decision);
      };
      const abort=()=>finish(false);
      const timer=setTimeout(abort,60_000);
      timer.unref();
      approvals.set(ticket,{tool:id,finish});
      signal?.addEventListener('abort',abort,{once:true});
      emit({type:'extension_approval',id:ticket,tool:id,title:tool.title,target:spec.url.origin+spec.url.pathname,method:spec.method,
        effect:tool.effect,args});
      if(signal?.aborted)abort();
    });
  }
  function entries({context,modelSupports,privateTurn,projectOnly=false,question,signal,emit,otherSecrets=[]}) {
    const result=[];
    let used=0;
    if(!modelSupports||privateTurn&&!projectOnly)return result;
    for(const [id,entry] of Object.entries(state.tools)){
      const tool=entry.current;
      if(!canRun(tool,context))continue;
      if(projectOnly&&(tool.scope.kind!=='project'||tool.permission!=='ask'))continue;
      const parsed=validators.get(id)||configuration(tool);
      validators.set(id,parsed);
      const runValid=()=>used<3&&current(id)===tool&&canRun(tool,context)&&
        (tool.connection.auth==='none'||!!secretFor(id,tool));
      result.push({name:id,permission:'extensions.http',available:runValid,scope:'chat',
        mutates:tool.effect!=='read'||tool.connection.method==='POST',
        describe:()=>({type:'function',function:{name:id,description:[tool.description,tool.instruction].filter(Boolean).join('\n'),parameters:tool.schema}}),
        normalize(raw){try{return parsed.parse(raw);}catch(error){throw problem(error);}},
        async run(args){
          try {
            if(++used>3)throw err('EXTENSION_LIMIT','Лимит внешних вызовов в этом ответе исчерпан.');
            signal?.throwIfAborted();
            assertCurrent(id,tool,context);
            const spec=makeHttpRequest(tool,args);
            assertPublicData(spec,args,otherSecrets);
            if (tool.permission==='ask') {
              const accepted=await approval(id,tool,args,spec,signal,emit);
              if(signal?.aborted)throw err('TOOL_CANCELLED','Вызов отменён.');
              if(!accepted)throw err('EXTENSION_DENIED','Пользователь не подтвердил внешний запрос.',403);
            } else if(valuesOf(args).some(value=>value&&!question.includes(value))) {
              throw err('EXTENSION_PERMISSION','Автоматический вызов использует только явно введённые значения текущего сообщения.',403);
            }
            assertCurrent(id,tool,context);
            const response=await network(id,tool,spec,signal,otherSecrets);
            return {httpStatus:response.status,durationMs:response.durationMs,data:response.data};
          } catch(error){throw problem(signal?.aborted?err('TOOL_CANCELLED','Вызов отменён.'):error);}
        }});
    }
    return result;
  }

  async function save(id,raw,{revision,imported=false,otherSecrets=[]}={}) {
    safeId(id);
    return mutation(async()=>{
      const previous=state.tools[id];
      if ((!previous&&revision!==undefined)||(previous&&previous.current.version!==revision)||imported&&previous) {
        throw err('EXTENSION_CONFLICT','Идентификатор уже занят или редакция изменилась.',409);
      }
      if(!previous&&Object.keys(state.tools).length>=32)throw err('EXTENSION_LIMIT','Достигнут предел в 32 пользовательских инструмента.');
      const next=configuration({...raw,...(imported?{enabled:false,permission:'ask'}:{})});
      const tool=next.config;
      // Reject copying a known credential into any model-visible or exportable field.
      const flattened=JSON.stringify(tool);
      if([...secretValues(),...otherSecrets].filter(Boolean).some(secret=>flattened.includes(secret))) {
        throw err('EXTENSION_PRIVATE_DATA','Уберите секрет из конфигурации и сохраните его в поле авторизации.');
      }
      const currentValue={...tool,version:(previous?.current.version||0)+1};
      const item={current:currentValue,versions:previous?[previous.current,...previous.versions].slice(0,10):[]};
      const updated={...state,tools:{...state.tools,[id]:item}};
      await write(file,updated);
      state={...updated,journal:state.journal};
      validators.set(id,next);
      revoke(id);
      return currentValue;
    });
  }

  function proposal(id,raw,secrets) {
    const original=current(id);
    const proposed=configuration(raw).config;
    if([...secretValues(),...secrets].filter(Boolean).some(secret=>JSON.stringify(proposed).includes(secret))) {
      throw err('EXTENSION_PRIVATE_DATA','Уберите секрет из конфигурации.');
    }
    const changed=Object.keys(proposed).filter(key=>hash(proposed[key])!==hash(original?.[key]??null));
    return {id,revision:original?.version,proposed,changed};
  }

  async function remove(id,revision) {
    return mutation(async()=>{
      if(current(id)?.version!==revision||!current(id))throw err('EXTENSION_CONFLICT','Редакция изменилась.',409);
      const tools={...state.tools};delete tools[id];
      const secrets={...vault};delete secrets[id];
      const updated={...state,tools};
      await write(vaultFile,secrets);
      vault=secrets;
      revoke(id);
      await write(file,updated);
      state={...updated,journal:state.journal};
      validators.delete(id);
    });
  }

  async function setSecret(id,value,revision,otherSecrets) {
    return mutation(async()=>{
      const tool=current(id);
      if(!tool||tool.version!==revision)throw err('EXTENSION_CONFLICT','Сначала сохраните актуальные настройки.',409);
      if(typeof value!=='string'||(value&&(!/^[\x21-\x7e]{6,512}$/u.test(value)||tool.connection.auth==='none'))) {
        throw err('EXTENSION_SECRET','Секрет должен содержать от 6 до 512 видимых ASCII-символов. Сначала выберите авторизацию.');
      }
      if (value&&([...Object.values(state.tools).flatMap(row=>[row.current,...row.versions]),
          ...otherSecrets].some(config=>JSON.stringify(config).includes(value)))) {
        throw err('EXTENSION_SECRET','Секрет уже есть в публичной конфигурации. Уберите его или используйте новый ключ.');
      }
      const next={...vault};
      if(value)next[id]={value,binding:authBinding(tool)};
      else delete next[id];
      await write(vaultFile,next);
      vault=next;
      revoke(id);
      return {hasSecret:!!value};
    });
  }

  async function route(req,res,path,{json,body,secrets=[]}) {
    if(path!=='/api/extensions'&&!path.startsWith('/api/extensions/'))return false;
    if(req.headers['x-dabi-extensions']!=='1') {json(res,403,{error:'Требуется подтверждённый клиент Dabi.',code:'EXTENSION_CLIENT'});return true;}
    if(unavailable){json(res,503,{error:'Не удалось прочитать хранилище инструментов.',code:'EXTENSION_STORAGE'});return true;}
    const method=req.method;
    try {
      const url=new URL(req.url,'http://localhost');
      const section=path.slice('/api/extensions'.length);
      if (method==='GET'&&section==='') {json(res,200,{tools:list()});return true;}
      if (method==='GET'&&section==='/journal') {json(res,200,{calls:state.journal.filter(row=>!url.searchParams.has('tool')||row.tool===url.searchParams.get('tool'))});return true;}
      if (method==='GET'&&section==='/versions') {
        const id=safeId(url.searchParams.get('tool'));
        json(res,200,{versions:state.tools[id]?.versions||[]});return true;
      }
      if (method!=='POST'||String(req.headers['content-type']||'').split(';')[0]!=='application/json') throw err('EXTENSION_ROUTE','Неизвестная операция.',404);
      const data=await body(req,48_000);
      if(!object(data))throw err('EXTENSION_CONFIG','Ожидается объект JSON.');
      let result;
      switch(section) {
        case '/save': result=await save(data.id,data.tool,{revision:data.revision,otherSecrets:secrets});break;
        case '/proposal': result=proposal(safeId(data.id),data.tool,secrets);break;
        case '/import': result=await save(data.id,data.tool,{imported:true,otherSecrets:secrets});break;
        case '/restore': {
          const id=safeId(data.id);
          const previous=state.tools[id]?.versions.find(row=>row.version===data.version);
          if(!previous)throw err('EXTENSION_VERSION','Редакция не найдена.',404);
          result=await save(id,{...previous,enabled:false,permission:'ask'},{revision:data.revision,otherSecrets:secrets});
          break;
        }
        case '/delete': await remove(safeId(data.id),data.revision); result={deleted:true}; break;
        case '/secret': result=await setSecret(safeId(data.id),data.value,data.revision,secrets); break;
        case '/builtin': {
          if(!Object.hasOwn(builtins,data.id)||(!data.reset&&typeof data.enabled!=='boolean'))throw err('EXTENSION_ID','Неизвестный встроенный инструмент.');
          result=await mutation(async()=>{
            const builtin={...state.builtin};
            if(data.reset)delete builtin[data.id];else builtin[data.id]=data.enabled;
            const updated={...state,builtin};await write(file,updated);state={...updated,journal:state.journal};
            return {enabled:enabled(data.id)};
          });break;
        }
        case '/approval': {
          const pending=approvals.get(data.id);
          if(!pending||typeof data.allow!=='boolean')throw err('EXTENSION_APPROVAL','Подтверждение уже недействительно.',409);
          pending.finish(data.allow);result={accepted:data.allow};break;
        }
        case '/validate': {
          const id=safeId(data.id);
          const draft=configuration(data.tool);
          const args=draft.parse(data.args);
          const spec=makeHttpRequest(draft.config,args);
          assertPublicData(spec,args,secrets);
          const prepared=displayedRequest(spec);
          const registered=current(id);
          const eligible=registered?.permission!=='deny'&&draft.config.permission!=='deny'&&(draft.config.connection.auth==='none'||
            registered&&secretFor(id,draft.config));
          const ticket=eligible&&leases.size<48?randomUUID():null;
          if(ticket) {
            const expiry=Date.now()+60_000;
            const timer=setTimeout(()=>leases.delete(ticket),60_000);
            timer.unref();
            leases.set(ticket,{id,tool:draft.config,args,spec,expiry,registered:registered||null});
          }
          result={request:prepared,ticket,canTest:!!ticket,usesSecret:draft.config.connection.auth!=='none'};
          break;
        }
        case '/test': {
          const lease=leases.get(data.ticket); leases.delete(data.ticket);
          if(data.confirm!==true||!lease||Date.now()>lease.expiry||lease.registered!==current(lease.id)||current(lease.id)?.permission==='deny') {
            throw err('EXTENSION_APPROVAL','Требуется новое явное подтверждение тестового запроса.',409);
          }
          const cancel=new AbortController();
          res.once('close',()=>{if(!res.writableEnded)cancel.abort();});
          const tool=lease.tool;
          assertPublicData(lease.spec,lease.args,secrets);
          const entry={name:lease.id,permission:'extensions.test',available:()=>tool.permission!=='deny',
            describe:()=>({function:{parameters:tool.schema}}),normalize:()=>lease.args,
            async run(){try{return await network(lease.id,tool,lease.spec,cancel.signal,secrets);}catch(error){throw problem(error);}}};
          const dtr=toolRegistry([entry],new Set(['extensions.test']),{signal:cancel.signal,provider:'manual-test',log:record});
          const run=await dtr.invoke({name:lease.id,rawArguments:lease.args},dtr.offer());
          result=run.result;break;
        }
        default: throw err('EXTENSION_ROUTE','Неизвестная операция.',404);
      }
      json(res,200,result);
    } catch(error) {json(res,error.status||500,responseError(error));}
    return true;
  }
  return {available:!unavailable,entries,list,enabled,record,route,canUse:context=>Object.values(state.tools).some(row=>canRun(row.current,context)),
    isCustom:id=>!!current(id)&&!reserved(id)};
}
