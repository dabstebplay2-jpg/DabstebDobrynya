const catalog = [
  {name:'Arknights: Endfield',variants:['аркнайтс эндфилд','аркнайт эндфилд','arknights endfield','akrnaite endfil'],domains:['endfield.gryphline.com']},
  {name:'TypeScript',variants:['тайпскрипт','typescript'],domains:['typescriptlang.org']},
  {name:'PostgreSQL',variants:['постгрес','postgres','postgresql'],domains:['postgresql.org']},
  {name:'React',variants:['реакт','react'],domains:['react.dev']},
  {name:'Ollama',variants:['оллама','ollama'],domains:['ollama.com']},
  {name:"Baldur's Gate 3",variants:['балдурс гейт 3','baldurs gate 3','baldur s gate 3'],domains:[]}
];
const words = text=>String(text).normalize('NFKC').toLowerCase().replace(/ё/g,'е')
  .match(/[\p{L}\p{N}]+/gu)||[];
const dialects = [
  {id:'version',label:'Текущая версия',find:/верси|патч|patch|\bversion\b/iu,query:'текущая версия обновление'},
  {id:'current',label:'Текущие мероприятия',find:/баннер|событи|расписан|headhunt|\bbanners?\b/iu,query:'текущие события расписание'},
  {id:'next',label:'Предстоящие события',find:/предстоящ|следующ|выйд|будущ|upcoming|\bnext\b/iu,query:'предстоящие официальные анонсы'},
  {id:'rumor',label:'Слухи и утечки',find:/слив|утеч|слух|\bleaks?\b|\brumou?rs?\b/iu,query:'слухи утечки обсуждение'},
  {id:'news',label:'Последние анонсы',find:/что нового|новост|анонс|релиз|announcement|\bnews\b/iu,query:'официальные новости обновления'},
  {id:'docs',label:'Документация',find:/документаци|справк|\bdocs\b|documentation/iu,query:'официальная документация'}
];
const allowedFuzzy = /^[\p{L}\p{N}][\p{L}\p{N} -]*$/u;
const days = value=>Date.parse(value)/86400000;
const datePattern = /\b\d{4}-\d\d-\d\d\b/gu;
const secretLike = /(?:password|api[-_ ]?key|secret|bearer|парол|ключ\s+api)/iu;

function distance(a,b) {
  let before = Array.from({length:b.length+1},(_,i)=>i);
  let twoBack;
  for (let i=1;i<=a.length;i++) {
    const current=[i];
    for (let j=1;j<=b.length;j++) {
      current[j]=Math.min(before[j]+1,current[j-1]+1,before[j-1]+Number(a[i-1]!==b[j-1]));
      if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1]) current[j]=Math.min(current[j],twoBack[j-2]+1);
    }
    twoBack=before;
    before=current;
  }
  return before[b.length];
}

function resolveEntity(question, {privateTurn = false} = {}) {
  // A path, URL, email, quoted token or credential never becomes a canonical alias.
  const safe = question.split(/\s+/u).flatMap(token=>{
    const value=token.replace(/^[«“"(\[{]+|[»”")\]}!?;,.]+$/gu,'');
    return /[\\/@=]|\.[\p{L}\p{N}]|:[\p{L}\p{N}]|^[-_]/u.test(value)?['']:words(value);
  }).slice(0,80);
  if (privateTurn && secretLike.test(question)) return undefined;
  const ranked=[];
  for (const item of catalog) {
    let best=Infinity;
    for (const variant of item.variants) {
      const expected=words(variant);
      for (let offset=0;offset+expected.length<=safe.length;offset++) {
        const part=safe.slice(offset,offset+expected.length);
        if (part.some(word=>!word||word.length>32) || !allowedFuzzy.test(part.join(' '))) continue;
        const gaps=expected.map((term,index)=>distance(term,part[index]));
        if (privateTurn && gaps.some((gap,index)=>gap>0 && (expected.length<2 || expected[index].length<5))) continue;
        if (gaps.some((gap,index)=>gap>Math.min(2,Math.floor(expected[index].length/4)))) continue;
        const score=gaps.reduce((sum,gap)=>sum+gap,0);
        best=Math.min(best,score);
      }
    }
    if (Number.isFinite(best)) ranked.push({item,best});
  }
  ranked.sort((a,b)=>a.best-b.best);
  return ranked.length && (!ranked[1] || ranked[0].best<ranked[1].best)?ranked[0].item:undefined;
}

export function makeResearchPlan(question, baseline, limit, {privateTurn = false} = {}) {
  const entity=resolveEntity(question.replace(/Arknights:\s+(?=Endfield\b)/giu,'Arknights '),{privateTurn});
  let topics=dialects.filter(topic=>topic.find.test(question));
  const current=baseline.freshnessDays>0||/\b(?:currently|active)\b|текущ|актуальн|сейчас|сегодня|что нового/iu.test(question);
  const banners=/баннер|headhunt|\bbanners?\b/iu.test(question);
  if (banners) topics=topics.map(topic=>topic.id==='current'?{...topic,label:'Текущие баннеры',query:'текущие баннеры расписание'}:
    topic.id==='next'?{...topic,label:'Предстоящие баннеры',query:'предстоящие баннеры официальный анонс'}:topic);
  if (current&&topics.some(topic=>topic.id==='news')&&topics.some(topic=>topic.id==='current')&&
      !topics.some(topic=>topic.id==='version')) {
    topics=[dialects[0],...topics.filter(topic=>topic.id!=='news')];
  }
  // An explicit version, year, past period or source request stays on the
  // original route to preserve qualifiers and avoid replacing its scope.
  const constrained=/\b(?:v?\d+\.\d+(?:\.\d+)?|20\d{2})\b|https?:\/\/|в прошлом|прошлогод|\blast year\b|только\s+(?:на|из|с)\s|не (?:ищи|гугли)|без (?:поиска|интернета)|(?:do not|don't) search/iu.test(question);
  const requestsSearch=/найди|поищи|проверь|посмотри|сверь|в интернете|\bsearch\b|\blook up\b|\bverify\b/iu.test(question);
  const planned=!!entity&&topics.length>0&&(current||requestsSearch)&&!constrained&&(!privateTurn||!secretLike.test(question));
  const followUps=topics.length>=3&&/подроб|сравн|сопостав|\bcompare\b|\bin-depth\b/iu.test(question)?2:0;
  const count=Math.min(limit,planned?Math.max(2,topics.length+followUps):limit);
  const rumors=topics.filter(topic=>topic.id==='rumor').map(topic=>topic.query);
  const terms=topics.filter(topic=>topic.id!=='rumor').map(topic=>topic.query);
  const factSlots=count-rumors.length;
  while (terms.length>Math.max(1,factSlots)) terms.splice(0,2,terms.slice(0,2).join(' '));
  terms.push(...rumors);
  const queries=planned?terms.slice(0,count).map(term=>entity.name+' '+term):baseline.queries;
  const fixed=new Set(planned?queries:[]);
  return {entity,topics,planned,current,budget:count,queries,days:current?(baseline.freshnessDays||14):0,
    promoted:query=>fixed.has(query), depth:topics.length>=2?6:4,
    accepts(query) {
      if (fixed.has(query)) return true;
      if (!entity) return baseline.accepts(query);
      const resolved=resolveEntity(query);
      return resolved?.name===entity.name;
    },
    relevant(source) {
      if (!entity) return !baseline.filter || baseline.filter(source);
      const title=source.title||'', snippet=source.snippet||source.excerpt||'';
      const site=domain(source);
      return entity.domains.some(host=>site===host||site.endsWith('.'+host))||
        resolveEntity(title+' '+snippet)?.name===entity.name||
        words(title+' '+snippet).join(' ').includes(words(entity.name).join(' '));
    }
  };
}

export function evidenceMessage(label, data) {
  return {role:'assistant',content:label+'\n'+JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e')};
}

export function compactResearchSources(sources, serialize, {local, planned} = {}) {
  const rows=serialize(sources.slice(0,local?8:12),{excerptLimit:local?1500:2300,snippetLimit:local?140:320});
  const limit=local?(planned?8600:9400):20000;
  let used=2;
  return rows.filter(row=>{
    const size=Buffer.byteLength(JSON.stringify(row),'utf8')+1;
    if(used+size>limit) return false;
    used+=size;
    return true;
  });
}

function domain(source) {
  try { return new URL(source.url).hostname.toLowerCase().replace(/^www\./u,''); }
  catch { return ''; }
}

function siteGroup(host) {
  const labels=host.split('.');
  const count=/\.(?:co|com|org|net)\.[a-z]{2}$/u.test(host)?3:2;
  return labels.slice(-count).join('.');
}

const numbers=text=>String(text).match(/\d+(?:[.,-]\d+)*/gu)||[];
function sharesNumbers(text,quote) {
  const cited=new Set(numbers(quote).map(number=>number.replace(',','.')));
  return numbers(text).every(number=>cited.has(number.replace(',','.')));
}

function validity(source, date, freshness, quote) {
  const published=source.datePublished||source.published;
  const age=days(date)-days(published);
  if (!Number.isFinite(age)) return 'unknown';
  if (age<0) return 'future';
  const window=[...String(quote||'').matchAll(datePattern)].map(x=>x[0]);
  if (window.length===2 && window[0]<=window[1] && /(?:до|until|through|to|по|–|—)/iu.test(quote)) {
    return window[0]<=date&&date<=window[1]?'active':window[1]<date?'expired':'future';
  }
  return age<=freshness?'recent':'old';
}

export function factLedger(findings, plan, date) {
  return findings.map(finding=>{
    const sources=finding.sources.map(link=>{
      const site=domain(link.source);
      const primary=!!site&&!!plan.entity?.domains.some(host=>site===host||site.endsWith('.'+host));
      return {...link,site,primary,validity:plan.current?validity(link.source,date,Math.max(plan.days,14),link.quote):'historical'};
    });
    const rumor=finding.state==='rumor'||/слух|слив|утеч|rumou?r|\bleak/iu.test(finding.text);
    const currentClaim=plan.current&&finding.state!=='occurred'&&finding.state!=='planned'&&finding.state!=='forecast';
    const relevant=sources.filter(row=>row.quote&&(!currentClaim||['active','recent'].includes(row.validity)));
    const supporting=relevant.filter(row=>sharesNumbers(finding.text,row.quote));
    const distinct=new Set(supporting.map(row=>siteGroup(row.site)).filter(Boolean));
    const distinctPassages=new Set(supporting.map(row=>words(row.quote).join(' ')));
    const official=supporting.find(row=>row.primary&&(row.validity==='active'||finding.state==='planned')&&
      finding.supportedBy?.source===row.source);
    let status=finding.status, supportedBy=finding.supportedBy;
    if (rumor) {
      status='unverified';
      supportedBy=undefined;
    } else if (status==='supported') {
      if (official) supportedBy=official;
      else if (!(distinct.size>=2&&distinctPassages.size>=2&&supportedBy&&supporting.some(row=>row.source===supportedBy.source))) {
        status=sources.length?'partial':'unverified';
        supportedBy=undefined;
      }
    } else if (status==='conflicting') {
      const active=relevant.find(row=>row.primary&&row.validity==='active');
      const obsolete=sources.filter(row=>row!==active);
      if (active && obsolete.length && obsolete.every(row=>row.validity==='expired')) {
        // The reviewer associated conflicting sources, but did not say which
        // clause the current passage supports. Keep the conflict visible.
        return {...finding,status, supportedBy:undefined,sources:[active,...obsolete],
          state:finding.state,officialSchedule:active};
      }
      if (new Set(sources.filter(row=>row.quote).map(row=>siteGroup(row.site)).filter(Boolean)).size<2) status='unverified';
    } else if (status==='contradicted'&&!sources.some(row=>row.quote&&row.primary&&(!currentClaim||
      ['active','recent'].includes(row.validity)))) {
      status='unverified';
    }
    return {...finding,status,supportedBy,sources:status==='contradicted'?
      sources.filter(row=>row.primary&&row.quote&&(!currentClaim||['active','recent'].includes(row.validity))):sources,
      state:rumor?'rumor':finding.state};
  });
}

export function researchCoverage(plan, findings, draft) {
  if (!plan.planned || plan.topics.length<2) return '';
  const pending=plan.topics.filter(topic=>!findings.some(finding=>
    draft.includes(finding.text)&&topic.find.test(finding.text)&&
    (topic.id==='rumor'?finding.state==='rumor'&&finding.sources.some(link=>link.quote):
      finding.state!=='rumor'&&(finding.status==='supported' || finding.status==='conflicting'&&finding.officialSchedule) &&
      (topic.id!=='next'||finding.state==='planned'||finding.state==='forecast'||/предстоящ|следующ|выйд|upcoming/iu.test(finding.text)))));
  return pending.length?'**Требует проверки:** '+pending.map(topic=>topic.label.toLowerCase()).join(', ')+'.':'';
}

export function createResearchMetrics() {
  const phases = {};
  const operations = {};
  const tokens={};
  let inputBytes=0, modelCalls=0;
  function model(payload) {
    modelCalls++;
    inputBytes+=Buffer.byteLength(JSON.stringify(payload.messages),'utf8');
  }
  function usage(info) {
    for (const name of ['input','output','reasoning']) {
      if (Number.isFinite(info?.[name])) tokens[name+'Tokens']=(tokens[name+'Tokens']||0)+info[name];
    }
  }
  function add(phase,milliseconds) { phases[phase]=(phases[phase]||0)+Math.round(milliseconds); }
  function operation(phase,milliseconds) { operations[phase]=(operations[phase]||0)+Math.round(milliseconds); }
  async function measure(phase,work) {
    const at=performance.now();
    try { return await work(); }
    finally { add(phase,performance.now()-at); }
  }
  function snapshot(counts) {
    return {phasesMs:{...phases},operationMs:{...operations},modelCalls,modelInputBytes:inputBytes,...tokens,...counts};
  }
  return {model,usage,add,operation,measure,snapshot};
}
