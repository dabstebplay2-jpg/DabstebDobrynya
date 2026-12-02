import {randomUUID} from 'node:crypto';
import {matchesTerm,searchTerms} from './search.mjs';

const scopes=['user','project'];
const defaultPreferences={enabled:false,shareWithApi:false};
const empty=()=>({version:1,preferences:defaultPreferences,entries:[]});
const problem=(message,status=400)=>Object.assign(new Error(message),{status});
const validId=value=>typeof value==='string'&&/^[\w-]{1,80}$/u.test(value);
const entryValid=entry=>scopes.includes(entry?.scope)&&validId(entry.id)&&
  (entry.scope==='user'?!entry.projectId:validId(entry.projectId))&&
  typeof entry.text==='string'&&entry.text.length>=1&&entry.text.length<=800&&Number.isFinite(entry.updatedAt);
const generic=new Set(searchTerms('пожалуйста подскажи порекомендуй предложи подбери расскажи можно вариантов хочу нужно please recommend suggest could should best'));
const eventTerms=/мероприят|конференц|митап|ивент|выставк|\b(?:event|meetup|conference)s?\b/iu;

export function createPersonalMemory(saved=empty(),{persist,projectExists=()=>false}={}) {
  if(saved?.version!==1||!saved.preferences||!Array.isArray(saved.entries)||saved.entries.length>200||
      !saved.entries.every(entryValid)||new Set(saved.entries.map(entry=>entry.id)).size!==saved.entries.length){
    throw new Error('Invalid memory snapshot');
  }
  let state={version:1,preferences:{enabled:saved.preferences.enabled===true,shareWithApi:saved.preferences.shareWithApi===true},
    entries:saved.entries};
  let pending=Promise.resolve();
  function update(input) {
    const operation=pending.catch(()=>{}).then(async()=>{
      const {action,id}=input||{};
      const current=state.entries.find(item=>item.id===id);
      let next;
      if(action==='preferences'){
        next={...state,preferences:{enabled:input.enabled===true,shareWithApi:input.enabled===true&&input.shareWithApi===true}};
      } else if(action==='delete'){
        if(!current)throw problem('Запись памяти не найдена.',404);
        next={...state,entries:state.entries.filter(item=>item!==current)};
      } else if(action==='save'){
        if(id&&!current)throw problem('Запись памяти не найдена.',404);
        const scope=current?.scope||input.scope;
        const projectId=scope==='project'?(current?.projectId||input.projectId):undefined;
        const text=typeof input.text==='string'?input.text.trim():'';
        if(!scopes.includes(scope)||!text||text.length>800)throw problem('Нужна запись длиной от 1 до 800 символов.');
        if(scope==='project'&&!current&&(!validId(projectId)||!projectExists(input.chatId,projectId))){
          throw problem('Сначала откройте нужный проект в Workspace.');
        }
        if(!current&&state.entries.length>=200)throw problem('Память заполнена. Удалите ненужную запись.',409);
        const matching=state.entries.find(item=>item.scope===scope&&item.projectId===projectId&&item.text===text);
        if(matching&&matching!==current&&!current)return state;
        const entry={id:current?.id||randomUUID(),scope,projectId,text,updatedAt:Date.now()};
        next={...state,entries:[entry,...state.entries.filter(item=>item!==current)]};
      } else throw problem('Неизвестное действие с памятью.');
      await persist(next);
      state=next;
      return state;
    });
    pending=operation;
    return operation;
  }
  function select(question,{projectId,external=false,temporary=false}={}) {
    if(!state.preferences.enabled||temporary||external&&!state.preferences.shareWithApi)return [];
    const query=searchTerms(question).filter(term=>!generic.has(term)).slice(0,40);
    const ranked=state.entries.filter(item=>item.scope==='user'||item.projectId===projectId).map(item=>{
      const words=searchTerms(item.text).filter(term=>!generic.has(term));
      const overlap=query.filter(term=>matchesTerm(term,words)).length;
      const eventMatch=eventTerms.test(question)&&eventTerms.test(item.text);
      return {item,score:overlap*2+Number(eventMatch)};
    }).filter(row=>row.score>0).sort((a,b)=>b.score-a.score||b.item.updatedAt-a.item.updatedAt);
    let remaining=1200;
    return ranked.slice(0,4).flatMap(({item})=>{
      if(remaining<80)return [];
      const text=item.text.slice(0,Math.min(450,remaining));
      remaining-=text.length;
      return [{scope:item.scope,text}];
    });
  }
  return {snapshot:()=>state,update,select};
}
