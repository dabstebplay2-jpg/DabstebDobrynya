import {matchesTerm,searchTerms} from './search.mjs';

const eventTopic=/мероприят|конференц|митап|ивент|афиш|выставк|фестивал|хакатон|вебинар|\b(?:events?|meetups?|conferences?|festivals?|hackathons?|webinars?)\b/iu;
const followup=/^(?:а\s+)?(?:что\s+(?:ещ[её]|из\s+этого)|какие\s+из\s+(?:них|этого)|что\s+есть\s+интересного|что\s+посовету|what\s+(?:else|would you recommend)|which\s+of\s+these)/iu;
const eventStates=new Set(['scheduled','cancelled','postponed','rescheduled','movedonline']);
const validDate=value=>{
  const raw=typeof value==='string'?value.slice(0,10):'';
  return /^\d{4}-\d\d-\d\d$/u.test(raw)&&
    Number.isFinite(Date.parse(raw))&&new Date(raw).toISOString().slice(0,10)===raw?raw:'';
};

export function researchClock(value, now=new Date()) {
  let timeZone;
  try {timeZone=new Intl.DateTimeFormat('en',{timeZone:typeof value==='string'&&value.length<=80?value:undefined}).resolvedOptions().timeZone;}
  catch {timeZone=new Intl.DateTimeFormat().resolvedOptions().timeZone;}
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const part=key=>parts.find(row=>row.type===key)?.value;
  return {date:[part('year'),part('month'),part('day')].join('-'),time:part('hour')+':'+part('minute'),timeZone};
}

export function eventRequest(question, previous) {
  const continuing=question.length<=180&&followup.test(question.trim())&&eventTopic.test(previous||'');
  if(!eventTopic.test(question)&&!continuing)return null;
  const topic=continuing?previous.slice(0,350)+' — '+question:question;
  const upcoming=!/(?:прошл[оы]|проводил|состоял|прош[лёе]|истори|\b(?:past|history|previous|last year)\b)/iu.test(topic);
  return {question:topic,continuing,upcoming};
}

export function structuredEvents(html) {
  const events=[];
  function collect(value, depth=0) {
    if(!value||typeof value!=='object'||depth>6||events.length>=12)return;
    if(Array.isArray(value)){for(const item of value.slice(0,60))collect(item,depth+1);return;}
    const type=[value['@type']].flat().filter(item=>typeof item==='string');
    const name=typeof value.name==='string'?value.name.replace(/[\x00-\x1f<>]/gu,' ').trim().slice(0,140):'';
    const start=validDate(value.startDate);
    if(name&&start&&type.some(item=>/(?:^|[/#])(?:[A-Z][a-z]+)*Event$/u.test(item))){
      const state=String(value.eventStatus||'').split(/[\/#]/u).at(-1).replace(/^Event/u,'').toLowerCase();
      events.push({name,start,end:validDate(value.endDate)||start,state:eventStates.has(state)?state:'unknown'});
    }
    for (const key of ['@graph','mainEntity','subEvent','itemListElement','item']) collect(value[key],depth+1);
  }
  for(const [,,json] of html.matchAll(/<script\b[^>]*\btype\s*=\s*(["'])application\/ld\+json\1[^>]*>([\s\S]*?)<\/script>/giu)){
    if(json.length>100_000)continue;
    try {collect(JSON.parse(json));} catch {}
    if(events.length>=12)break;
  }
  return events;
}

export function eventEvidence(markdown, records, today) {
  const terms=searchTerms(markdown);
  const matched=new Map();
  for(const record of records)for(const event of record.view.events||[]){
    const name=searchTerms(event.name);
    if(!name.length||name.filter(term=>matchesTerm(term,terms)).length<Math.ceil(name.length*.75))continue;
    matched.set(JSON.stringify(event),event);
  }
  const events=[...matched.values()];
  const acknowledged=/отмен|перен[её][сш]|отлож|прош[её]л|состоял|заверш|\b(?:cancelled|canceled|postponed|rescheduled|took place|ended|past)\b/iu.test(markdown);
  const dates=new Set(events.map(event=>event.start));
  const inactive=events.filter(event=>['cancelled','postponed'].includes(event.state)||event.end<today);
  if(acknowledged||!inactive.length&&dates.size<2)return '';
  return inactive.length===events.length?'contradicted':'conflicting';
}
