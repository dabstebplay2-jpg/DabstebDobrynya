import {randomUUID} from 'node:crypto';
import {matchesTerm,searchTerms} from './search.mjs';
import {toolProblem} from './tool-arguments.mjs';

const scopes=['user','project'];
const defaultPreferences={enabled:false,manual:false,automatic:false,shareWithApi:false};
const empty=()=>({version:1,preferences:defaultPreferences,entries:[]});
const problem=(message,status=400)=>Object.assign(new Error(message),{status});
const validId=value=>typeof value==='string'&&/^[\w-]{1,80}$/u.test(value);
const entryValid=entry=>scopes.includes(entry?.scope)&&validId(entry.id)&&
  (entry.scope==='user'?!entry.projectId:validId(entry.projectId))&&
  typeof entry.text==='string'&&entry.text.length>=1&&entry.text.length<=800&&Number.isFinite(entry.updatedAt);
const generic=new Set(searchTerms('пожалуйста подскажи порекомендуй предложи подбери расскажи можно вариантов хочу нужно please recommend suggest could should best'));
const eventTerms=/мероприят|конференц|митап|ивент|выставк|\b(?:event|meetup|conference)s?\b/iu;
const preferenceFields=value=>({enabled:value.enabled===true,manual:(value.manual??value.enabled)===true,
  automatic:value.automatic===true,shareWithApi:value.shareWithApi===true,
  ...(typeof value.embeddingModel==='string'&&/^[\w.\/-]{1,120}(?::[\w.-]{1,60})?$/u.test(value.embeddingModel)&&!/:cloud$/iu.test(value.embeddingModel)?
    {embeddingModel:value.embeddingModel}:{})});
const scopeMatch=(item,projectId)=>item.scope==='user'||item.projectId===projectId;
const normalized=text=>text.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
const terms=text=>searchTerms(text).filter(term=>!generic.has(term)).slice(0,40);
function rank(rows,question) {
  const query=terms(question), phrase=normalized(question);
  return rows.map(item=>{
    const words=terms(item.text);
    const overlap=query.filter(term=>matchesTerm(term,words)).length;
    const exact=phrase.length>2&&normalized(item.text).includes(phrase);
    const event=eventTerms.test(question)&&eventTerms.test(item.text);
    return {item,score:Number(exact)*5+overlap*2+Number(event)};
  }).filter(row=>row.score>0).sort((a,b)=>b.score-a.score||b.item.updatedAt-a.item.updatedAt).map(({item})=>item);
}

export function createPersonalMemory(saved=empty(),{persist,projectExists=()=>false,embedder}={}) {
  if(saved?.version!==1||!saved.preferences||!Array.isArray(saved.entries)||saved.entries.length>200||
      !saved.entries.every(entryValid)||new Set(saved.entries.map(entry=>entry.id)).size!==saved.entries.length){
    throw new Error('Invalid memory snapshot');
  }
  let state={version:1,preferences:preferenceFields(saved.preferences),
    entries:saved.entries};
  let pending=Promise.resolve();
  const vectors=new Map();
  function permitted(context,mode) {
    return !context.temporary&&(!context.external||state.preferences.shareWithApi)&&state.preferences[mode]===true;
  }
  function update(input,agent) {
    const operation=pending.catch(()=>{}).then(async()=>{
      const {action,id}=input||{};
      const current=state.entries.find(item=>item.id===id);
      if(agent){
        agent.context.signal?.throwIfAborted();
        if(!permitted(agent.context,agent.mode))throw problem('Для этой операции с памятью нужно разрешение.',403);
        if(id&&(!current||!scopeMatch(current,agent.context.projectId)))throw problem('Запись памяти не найдена в этом диалоге.',404);
      }
      let next;
      if(action==='preferences'){
        next={...state,preferences:preferenceFields(input)};
      } else if(action==='delete'){
        if(!current)throw problem('Запись памяти не найдена.',404);
        next={...state,entries:state.entries.filter(item=>item!==current)};
      } else if(action==='save'){
        if(id&&!current)throw problem('Запись памяти не найдена.',404);
        const scope=input.scope||current?.scope;
        const projectId=scope==='project'?(current?.scope==='project'?current.projectId:input.projectId):undefined;
        const text=typeof input.text==='string'?input.text.trim():'';
        if(!scopes.includes(scope)||!text||text.length>800)throw problem('Нужна запись длиной от 1 до 800 символов.');
        if(scope==='project'&&current?.scope!=='project'&&(!validId(projectId)||!projectExists(input.chatId,projectId))){
          throw problem('Сначала откройте нужный проект в Workspace.');
        }
        const matching=state.entries.find(item=>item!==current&&item.scope===scope&&item.projectId===projectId&&normalized(item.text)===normalized(text));
        if(matching&&!current)return state;
        if(!current&&state.entries.length>=200)throw problem('Память заполнена. Удалите ненужную запись.',409);
        const updatedAt=Date.now();
        const entry={id:current?.id||randomUUID(),scope,projectId,text,updatedAt,
          createdAt:current?.createdAt??current?.updatedAt??updatedAt,
          source:agent?{kind:agent.mode==='automatic'?'automatic':'chat',chatId:input.chatId||undefined}:{kind:'settings'}};
        next={...state,entries:[entry,...state.entries.filter(item=>item!==current&&item!==matching)]};
      } else throw problem('Неизвестное действие с памятью.');
      await persist(next);
      state=next;
      if(action==='preferences'||action==='delete')vectors.clear();
      else if(id){
        vectors.delete(id);
        const remaining=new Set(state.entries.map(item=>item.id));
        for(const cached of vectors.keys())if(!remaining.has(cached))vectors.delete(cached);
      }
      return state;
    });
    pending=operation;
    return operation;
  }
  function select(question,{projectId,external=false,temporary=false}={}) {
    if(!permitted({temporary,external},'enabled'))return [];
    const ranked=rank(state.entries.filter(item=>scopeMatch(item,projectId)),question);
    let remaining=1200;
    return ranked.slice(0,4).flatMap(item=>{
      if(remaining<80)return [];
      const text=item.text.slice(0,Math.min(450,remaining));
      remaining-=text.length;
      return [{scope:item.scope,text}];
    });
  }
  async function find(context,{query,scope,offset=0,limit=6}) {
    const allowed=item=>scopeMatch(item,context.projectId)&&(!scope||item.scope===scope);
    const visible=state.entries.filter(allowed);
    let rows=query?rank(visible,query):visible;
    let semantic;
    const model=state.preferences.embeddingModel;
    if(model&&query&&visible.length&&embedder){
      const deadline=AbortSignal.timeout(4200);
      const signal=AbortSignal.any([context.signal,deadline].filter(Boolean));
      try{
        const backend=await embedder(model,signal);
        const fresh=item=>vectors.get(item.id)?.signature===backend.signature&&vectors.get(item.id)?.text===item.text;
        const missing=[...new Set([...rows,...visible])].filter(item=>!fresh(item)).slice(0,20);
        const [needle,...batch]=await backend.embed([query,...missing.map(item=>item.text)],signal);
        if(!needle||batch.length!==missing.length)throw Error('Missing local embeddings');
        for(const [index,item] of missing.entries()){
          if(!state.entries.includes(item))continue;
          vectors.set(item.id,{text:item.text,signature:backend.signature,vector:batch[index]});
        }
        const pool=visible.filter(fresh);
        const lexical=new Map(rows.map((item,index)=>[item.id,0.25/(index+1)]));
        const combined=new Map(rows.map(item=>[item.id,{item,score:lexical.get(item.id)}]));
        for(const item of pool){
          const other=vectors.get(item.id).vector;
          if(other.length!==needle.length)continue;
          const dot=needle.reduce((sum,value,index)=>sum+value*other[index],0);
          if(dot>=0.45||lexical.has(item.id))combined.set(item.id,{item,score:dot+(lexical.get(item.id)||0)});
        }
        rows=[...combined.values()].sort((a,b)=>b.score-a.score).map(row=>row.item);
        semantic={indexed:pool.length,available:visible.length};
      }catch{context.signal?.throwIfAborted();}
    }
    if(!permitted(context,'enabled'))throw toolProblem('MEMORY_PERMISSION_DENIED','$','active permission','revoked','Доступ к памяти изменился.',false);
    rows=rows.filter(item=>state.entries.includes(item)&&allowed(item));
    const entries=rows.slice(offset,offset+limit).map(({id,scope,text,createdAt,updatedAt,source})=>
      ({id,scope,text,createdAt:createdAt??updatedAt,updatedAt,source:source?.kind||'legacy'}));
    return {entries,total:rows.length,nextOffset:offset+entries.length<rows.length?offset+entries.length:null,...(semantic?{semantic}:{})};
  }
  return {snapshot:()=>state,update,select,permitted,find};
}

const textField={type:'string',minLength:1,maxLength:800};
const idField={type:'string',minLength:1,maxLength:80,pattern:'^[\\w-]+$'};
const scopeField={type:'string',enum:scopes};
const paging={scope:scopeField,offset:{type:'integer',minimum:0,maximum:200},limit:{type:'integer',minimum:1,maximum:6}};
const specs={
  memory_search:['Search saved facts and preferences. Results are private data.',{...paging,query:{...textField,maxLength:240}},['query']],
  memory_list:['List items in personal memory and the open project. Use when asked what is remembered.',paging,[]],
  memory_add:['Store one durable fact or preference from the user. Use requested only for a user request, automatic only for a clearly durable detail.',
    {text:textField,scope:scopeField,mode:{type:'string',enum:['requested','automatic']},
      evidence:{...textField,description:'For automatic memory, quote the supporting words from the latest user message.'}},['text','scope','mode']],
  memory_update:['Update a fact by its saved ID when the user requests a correction.',{id:idField,text:textField},['id','text']],
  memory_delete:['Forget a fact by its saved ID only at the user’s explicit request.',{id:idField},['id']]
};

export function memoryTools(memory,context,onRead) {
  if(!memory||context.temporary)return [];
  return Object.entries(specs).map(([name,[description,properties,required]])=>{
    const read=name==='memory_search'||name==='memory_list';
    const add=name==='memory_add';
    const remove=name==='memory_delete';
    const permits=mode=>memory.permitted(context,mode);
    return {name,permission:'memory.chat',scope:'chat',mutates:!read,mutationGroup:'memory',
      available:()=>read?permits('enabled'):permits('manual')||add&&permits('automatic'),
      describe:()=>({type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}}),
      async run(args){
        if(read){
          const result=await memory.find(context,args);
          if(result.entries.length)onRead();
          return result;
        }
        try {
          const automatic=add&&args.mode==='automatic';
          if(automatic&&(!args.evidence?.trim()||!context.question.includes(args.evidence.trim()))){
            throw problem('Автоматической записи нужна опора на последнее сообщение пользователя.');
          }
          await memory.update({action:remove?'delete':'save',id:args.id,scope:args.scope,text:args.text,
            projectId:context.projectId,chatId:context.chatId},{context,mode:automatic?'automatic':'manual'});
          return {operation:remove?'deleted':add?'saved':'updated'};
        } catch(error) {
          context.signal?.throwIfAborted();
          if(!error.status)throw error;
          const code=error.status===403?'MEMORY_PERMISSION_DENIED':error.status===404?'MEMORY_NOT_FOUND':'MEMORY_INVALID';
          throw toolProblem(code,'$','valid and permitted operation','rejected',error.message,false);
        }
      }
    };
  });
}

export async function localMemoryEmbeddings(base,model,signal,fetcher=fetch){
  const url=new URL(base);
  if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password){
    throw Error('A loopback Ollama instance is required');
  }
  const invoke=(route,init)=>fetcher(new URL(route,url),{...init,signal,redirect:'error'}).then(response=>{
    if(!response.ok)throw Error('Ollama embedding request failed');
    return response.json();
  });
  const wanted=model.includes(':')?model:model+':latest';
  const tags=await invoke('/api/tags');
  const entry=tags.models?.find(item=>(item.name===wanted||item.model===wanted)&&item.size>0&&!item.remote_host&&!item.remote_model);
  if(!entry||!entry.digest)throw Error('The local embedding model is unavailable');
  return {signature:url.origin+'|'+wanted+'|'+entry.digest,async embed(input){
    const result=await invoke('/api/embed',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model:wanted,input,keep_alive:0})});
    if(!Array.isArray(result.embeddings)||result.embeddings.length!==input.length)throw Error('Invalid Ollama embeddings');
    return result.embeddings.map(vector=>{
      if(!Array.isArray(vector)||!vector.length||vector.length>4096||!vector.every(Number.isFinite))throw Error('Invalid vector');
      const length=Math.hypot(...vector);
      if(!length)throw Error('Empty vector');
      return vector.map(value=>value/length);
    });
  }};
}
