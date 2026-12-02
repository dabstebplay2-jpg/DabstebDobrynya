import { isIP } from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
const pick = (obj, path) => String(path || '').split('.').reduce((v, key) => v?.[key], obj);
const sanitize = value => String(value ?? '').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
const STOP_WORDS = new Set('на по из для об до от под или как что это мне где при the and for from with about what where'.split(' '));
export function searchTerms(text) {
  const words = String(text).normalize('NFKC').toLowerCase().replace(/ё/g, 'е')
    .match(/\p{N}+(?:[.,]\p{N}+)+|[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words.filter(word => (word.length >= 2 || /^\d$/.test(word)) && !STOP_WORDS.has(word)))];
}

export function matchesTerm(term, words) {
  return words.some(word => word === term || (/^\d+(?:\.\d+)+$/.test(term) && word.startsWith(term + '.')) ||
    (term.length >= 5 && word.length >= 5 &&
    !/\d/.test(term + word) && (word.startsWith(term) || term.startsWith(word) ||
      word.length >= 6 && term.length >= 6 && word.slice(0, -2) === term.slice(0, -2))));
}

export function readPriority(source) {
  const {hostname, pathname} = new URL(source.url);
  if (/(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|vimeo\.com)$/.test(hostname) ||
      /\/(watch|videos?|shorts)\b|\.(pdf|mp4|webm)$/i.test(pathname)) return -1;
  if (/(^|\.)(docs|documentation|developer|developers)\./.test(hostname) ||
      /\/(docs|documentation|manual|reference)\b/i.test(pathname)) return 1;
  return 0;
}

export function sourceDomains(text, explicit = []) {
  const mentioned = String(text || '').matchAll(/(?:https?:\/\/|\bsite:)([a-z0-9.-]+\.[a-z]{2,})(?![a-z0-9.-])/gi);
  return [...new Set([...explicit, ...Array.from(mentioned, match => match[1])]
    .filter(host => typeof host === 'string' && /^[\w-]+(?:\.[\w-]+)+$/i.test(host))
    .map(host => host.toLowerCase().replace(/^www\./, '')))].slice(0, 12);
}

export function matchesDomain(url, domains) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  return domains.some(domain => host === domain || host.endsWith('.' + domain));
}

export function requestedSource(url, { domains = [], organizationWords = [] } = {}) {
  if (matchesDomain(url,domains)) return true;
  const labels=new URL(url).hostname.split('.');
  const commonSuffix=labels.at(-1)?.length===2 && ['co','com','org','net','gov','ac','edu'].includes(labels.at(-2));
  const organization=labels.at(commonSuffix?-3:-2);
  return !!organization && organization.length>=5 && organizationWords.includes(organization);
}

export function isListing(source) {
  const {pathname,searchParams}=new URL(source.url);
  return pathname==='/' || searchParams.has('page') ||
    /\/(?:tag|tags|tegi|theme|topics?|category|archive|calendar|lists)\b|\/(?:news|articles|research|blog)\/?$/i.test(pathname);
}

export function sourceWeight(source, { domains = [], organizationWords = [], freshnessDays = 0, now = Date.now() } = {}) {
  const date = Date.parse(source.published || '');
  const age = (now - date) / 86400000;
  const fresh = freshnessDays && Number.isFinite(age) ? age < -1 ? -4 : age <= freshnessDays ? 3 : -2 : 0;
  return (requestedSource(source.url,{domains,organizationWords}) ? 12 : 0) + readPriority(source) + fresh -
    (freshnessDays && isListing(source) ? 7 : 0);
}

export function publicResultUrl(raw) {
  if (!/^https?:\/\/[^/\s\\]/i.test(String(raw || ''))) return '';
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (url.username || url.password || url.port || isIP(host) || !host.includes('.') || /\.(local|internal|lan|test)$/i.test(host)) return '';
    url.hostname = host;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (/^utm_|^(fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    return url.href;
  } catch {
    return '';
  }
}

// Keep citation URLs stable while grouping tracking variants and query order.
export function resultUrlKey(url) {
  const parsed=new URL(url);
  for(const key of [...parsed.searchParams.keys()]){
    if(/^(?:yclid|msclkid|mc_cid|mc_eid|_ga|_gl)$/iu.test(key))parsed.searchParams.delete(key);
  }
  parsed.searchParams.sort();
  return parsed.href;
}

export function rankResults(items, query, options = {}) {
  if (options.topicFilter) items = items.filter(options.topicFilter);
  const terms = searchTerms(query.replace(/\b(?:site|filetype|after|before|intitle|inurl):\S+/gi, ' '));
  const documents = items.map(item => ({item,titleWords:searchTerms(item.title),snippetWords:searchTerms(item.snippet)}));
  const titleRarity = new Map(terms.map(term => {
    const frequency = documents.filter(({titleWords}) => matchesTerm(term,titleWords)).length;
    return [term,Math.log1p(documents.length / (frequency + 1))];
  }));
  const candidates = documents.map(({item,titleWords,snippetWords}, index) => {
    let matched = 0, score = 1 / (index + 1);
    for (const term of terms) {
      const title = matchesTerm(term, titleWords);
      const snippet = matchesTerm(term, snippetWords);
      if (title || snippet) matched++;
      score += (title ? 3 + 2 * titleRarity.get(term) : 0) + (snippet ? 1 : 0);
    }
    const contextual=(options.contextTerms||[]).filter(term=>matchesTerm(term,titleWords)||matchesTerm(term,snippetWords)).length;
    return {item,score:score + matched * 2 + Math.min(contextual,7)*.35 + sourceWeight(item,options) + Math.min(0,readPriority(item))*6,matched};
  });
  const best = candidates.reduce((max, candidate) => Math.max(max, candidate.matched), 0);
  const minimum = !terms.length ? 0 : best <= 1 ? 1 : Math.max(2, Math.ceil(best * 0.6));
  const seen=new Set();
  return candidates.filter(candidate => options.topicFilter || candidate.matched >= minimum ||
      candidate.matched >= Math.min(1, minimum) && requestedSource(candidate.item.url, options))
    .sort((a, b) => b.score - a.score)
    .map(candidate => candidate.item)
    .filter(item=>{
      const key=resultUrlKey(item.url);
      if(seen.has(key))return false;
      seen.add(key);
      return true;
    });
}

function sanitizeResults(items, limit, query, options) {
  const seen=new Set(), candidates=[];
  for (const raw of Array.isArray(items)?items:[]) {
    const url = publicResultUrl(raw?.url || raw?.link);
    if (!url) continue;
    const key=resultUrlKey(url);
    if(seen.has(key))continue;
    seen.add(key);
    candidates.push({ title:sanitize(raw.title||new URL(url).hostname).slice(0,200), url,
      snippet:sanitize(raw.snippet||raw.content||raw.description||'').slice(0,550),
      published: /^\d{4}-\d\d-\d\d/.test(String(raw.published||'')) ? String(raw.published).slice(0,10) : '' });
  }
  return rankResults(candidates, query, options).slice(0, limit)
    .map((source, index) => ({ ...source, number: index + 1, readStatus: 'snippet', excerpt: '' }));
}
function normalizedProviderRows(rows, provider) {
  return rows.slice(0,100).flatMap((raw,index)=>{
    const url=publicResultUrl(raw?.url);
    if(!url)return [];
    const published=String(raw.published||'').slice(0,10);
    return [{url,canonicalUrl:url,title:sanitize(raw.title||new URL(url).hostname).slice(0,200),
      snippet:sanitize(raw.snippet).slice(0,620),domain:new URL(url).hostname,provider,
      engines:(Array.isArray(raw.engines)?raw.engines:[]).filter(engine=>typeof engine==='string'&&/^[-.\w ()]{1,48}$/u.test(engine)).slice(0,12),
      published:/^\d{4}-\d\d-\d\d$/u.test(published)&&Number.isFinite(Date.parse(published))?published:'',
      position:index+1,readStatus:'snippet',excerpt:''}];
  });
}

function cacheableRows(rows) {
  return rows.slice(0,100).map(row=>({title:String(row.title||'').slice(0,240),
    url:typeof row.url==='string'&&row.url.length<=3500?row.url:'',snippet:String(row.snippet||'').slice(0,650),
    published:String(row.published||'').slice(0,40),engines:Array.isArray(row.engines)?
      row.engines.filter(item=>typeof item==='string'&&item.length<=48).slice(0,12):[]}));
}

function providerFailure(code, engines=[]) {
  const mapping={SEARCH_RATE_LIMIT:'RATE_LIMIT',SEARCH_ACCESS_DENIED:'ACCESS_DENIED',SEARCH_TIMEOUT:'TIMEOUT'};
  if(mapping[code])return mapping[code];
  for(const [engine,outcome] of [['CAPTCHA_REQUIRED','CAPTCHA'],['RATE_LIMIT','RATE_LIMIT'],['TIMEOUT','TIMEOUT'],['ACCESS_DENIED','ACCESS_DENIED']])
    if(engines.some(row=>row.code===engine))return outcome;
  return 'PROVIDER_UNAVAILABLE';
}

const searchMessages={SEARCH_PROVIDER_UNAVAILABLE:'Поисковые движки временно недоступны.',SEARCH_RATE_LIMIT:'Поисковый сервис ограничил частоту запросов.',
  SEARCH_ACCESS_DENIED:'Поисковый сервис отклонил доступ к JSON API.',SEARCH_TIMEOUT:'Поисковый сервис не ответил вовремя.',
  SEARCH_INVALID_RESPONSE:'Поисковый сервис вернул ответ неподдерживаемого формата.',SEARCH_NETWORK:'Нет связи с поисковым сервисом.',
  SEARCH_HTTP_ERROR:'Поисковый сервис вернул ошибку HTTP.'};
const issue=(code,options={})=>({code,message:searchMessages[code],retryable:false,...options});
const upstreamError=problem=>Object.assign(Error(problem.message),{code:problem.code,problem});
const retryTime=(value,now)=>{
  if(!value)return null;
  const time=/^\d+$/u.test(value)?now+Number(value)*1000:Date.parse(value);
  return Number.isSafeInteger(time)&&time>=now&&time<=8640000000000000?time:null;
};
async function searchJson(url,signal,fetcher,now) {
  let r;
  try {r=await fetcher(url,{signal,headers:{Accept:'application/json'}});}
  catch(error){
    signal?.throwIfAborted();
    throw upstreamError(issue(error.name==='TimeoutError'?'SEARCH_TIMEOUT':'SEARCH_NETWORK',{retryable:true}));
  }
  if(!r.ok){
    const code=r.status===429?'SEARCH_RATE_LIMIT':[401,403].includes(r.status)?'SEARCH_ACCESS_DENIED':'SEARCH_HTTP_ERROR';
    await r.body?.cancel().catch(()=>{});
    throw upstreamError(issue(code,{httpStatus:r.status,retryable:r.status>=500||r.status===429,
      retryAt:retryTime(r.headers.get('Retry-After'),now)}));
  }
  try {
    let bytes=0,text='';const decoder=new TextDecoder();
    for await(const chunk of r.body||[]){
      bytes+=chunk.byteLength;if(bytes>2_000_000)throw Error('size');
      text+=decoder.decode(chunk,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }catch{signal?.throwIfAborted();throw upstreamError(issue('SEARCH_INVALID_RESPONSE'));}
}
function engineIssues(raw,now) {
  if(!Array.isArray(raw))return [];
  return raw.slice(0,20).flatMap(row=>{
    const [name,reason]=Array.isArray(row)?row:[];
    if(typeof name!=='string'||!/^[-.\w ()]{1,48}$/u.test(name)||typeof reason!=='string')return [];
    const code=/captcha|unusual traffic/i.test(reason)?'CAPTCHA_REQUIRED':/too many|rate.limit|429/i.test(reason)?'RATE_LIMIT':
      /403|denied|forbidden/i.test(reason)?'ACCESS_DENIED':/timeout/i.test(reason)?'TIMEOUT':
      /config|contact_url/i.test(reason)?'ENGINE_CONFIGURATION':'ENGINE_UNAVAILABLE';
    const cooldown=['CAPTCHA_REQUIRED','RATE_LIMIT','ACCESS_DENIED'].includes(code)?180000:30000;
    return [{name,code,retryAt:now+cooldown}];
  });
}
export const SEARCH_ADAPTERS = {
  searxng: async(settings,query,signal,options)=>{
    const url=new URL(settings.url.replace(/\/$/,'')+'/search');
    url.searchParams.set('q',query);url.searchParams.set('format','json');url.searchParams.set('language',options.language||settings.language||'all');
    if (options.freshnessDays > 0) url.searchParams.set('time_range',
      options.freshnessDays <= 1 ? 'day' : options.freshnessDays <= 7 ? 'week' : options.freshnessDays <= 31 ? 'month' : 'year');
    if(options.engines?.length)url.searchParams.set('engines',options.engines.join(','));
    const d=await searchJson(url,signal,options.fetcher,options.now);
    if(!Array.isArray(d?.results))throw upstreamError(issue('SEARCH_INVALID_RESPONSE'));
    const providers=engineIssues(d.unresponsive_engines,options.now);
    const healthy=[...new Set(d.results.flatMap(row=>row?.engines||row?.engine||[]))]
      .filter(name=>typeof name==='string'&&/^[-.\w ()]{1,48}$/u.test(name)).slice(0,12);
    return {providers,healthy,rows:d.results.filter(Boolean).slice(0,160).map(x=>({title:x.title,url:x.url,snippet:x.content,published:x.publishedDate||x.pubdate,engines:x.engines||[x.engine]}))};
  },
  generic: async(settings,query,signal,options)=>{
    const url=new URL(settings.url);url.searchParams.set(settings.queryParam||'q',query);
    const d=await searchJson(url,signal,options.fetcher,options.now), rows=pick(d,settings.resultsPath||'results');
    if(!Array.isArray(rows))throw upstreamError(issue('SEARCH_INVALID_RESPONSE'));
    return rows.slice(0,160).map(x=>({title:pick(x,settings.titleField||'title'),url:pick(x,settings.urlField||'url'),snippet:pick(x,settings.snippetField||'snippet'),
      published:pick(x,settings.publishedField||'published')}));
  }
};
function searchAdapter(settings) {
  if(!settings.enabled)throw Error('Поиск выключен в настройках.');
  if(!settings.url)throw Error('Укажите URL поискового сервера в настройках.');
  const u=new URL(settings.url);if(!['http:','https:'].includes(u.protocol))throw Error('Некорректный адрес поиска.');
  const adapter=Object.hasOwn(SEARCH_ADAPTERS,settings.adapter||'searxng')?SEARCH_ADAPTERS[settings.adapter||'searxng']:null;
  if(!adapter)throw Error('Неизвестный поисковый адаптер.');
  return adapter;
}

export function createSearchService({fetcher=fetch,clock=Date.now,pause=delay}={}) {
  const endpoints=new Map();
  const key=settings=>JSON.stringify([settings.adapter||'searxng',settings.url]);
  const endpoint=settings=>{
    const id=key(settings);
    if(!endpoints.has(id)){
      if(endpoints.size>=16)endpoints.delete(endpoints.keys().next().value);
      endpoints.set(id,{pending:Promise.resolve(),gate:Promise.resolve(),lanes:[Promise.resolve(),Promise.resolve()],
        nextLane:0,last:0,healthy:new Map(),engines:new Map(),cache:new Map(),health:null});
    }
    return endpoints.get(id);
  };
  async function request(state,adapter,settings,query,signal,options) {
    const now=clock();
    const engines=state.engines.size?[...state.healthy].filter(([name,at])=>!state.engines.has(name)&&at>now-600000).map(([name])=>name):[];
    for(let attempt=0;;attempt++){
      const slot=state.gate.catch(()=>{}).then(async()=>{
        signal?.throwIfAborted();
        const remaining=Math.max(0,state.last+120-clock());
        if(remaining)await pause(remaining,null,{signal});
        state.last=clock();
      });
      state.gate=slot;
      await slot;
      options.onRequest?.();
      try {
        const timeout=AbortSignal.timeout(4200);
        const raw=await adapter(settings,query.slice(0,350),signal?AbortSignal.any([signal,timeout]):timeout,{...options,fetcher,now:clock(),engines});
        return Array.isArray(raw)?{rows:raw,providers:[],healthy:[]}:raw;
      } catch(error){
        signal?.throwIfAborted();
        const failure=error.problem||issue(error.name==='TimeoutError'?'SEARCH_TIMEOUT':'SEARCH_NETWORK',{retryable:true});
        if(options.managed||attempt||!failure.retryable||failure.retryAt||failure.code==='SEARCH_RATE_LIMIT')throw upstreamError(failure);
        await pause(300,null,{signal});
      }
    }
  }
  return {
    health(settings){
      if(!settings.enabled)return {status:'disabled'};
      const value=endpoints.get(key(settings))?.health;
      return value?.retryAt&&value.retryAt<=clock()?{...value,status:'recovering'}:value||{status:'unknown'};
    },
    search(settings,query,signal,options={}){
      const adapter=searchAdapter(settings), state=endpoint(settings);
      const lane=options.independent?state.nextLane++%state.lanes.length:null;
      const run=(lane===null?state.pending:state.lanes[lane]).catch(()=>{}).then(async()=>{
        signal?.throwIfAborted();
        const now=clock();
        const signature=JSON.stringify([query.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' '),options.language||settings.language||'all',options.freshnessDays||0,
          settings.queryParam,settings.resultsPath,settings.titleField,settings.urlField,settings.snippetField,settings.publishedField]);
        const blocked=state.health?.status==='failed'&&state.health.retryAt>now;
        const cache=state.cache.get(signature);
        if(blocked&&!cache?.raw.rows.length)return {...state.health,items:[],blocked:true};
        for(const [name,problem] of state.engines)if(problem.retryAt<=now)state.engines.delete(name);
        let raw=!options.refresh&&cache?.until>now?cache.raw:null;
        if(raw){state.cache.delete(signature);state.cache.set(signature,cache);}
        const cached=!!raw;
        if(!raw&&blocked)return {...state.health,items:[],blocked:true};
        try {
          raw||=await request(state,adapter,settings,query,signal,options);
          if(!cached)raw={...raw,rows:cacheableRows(raw.rows),rawCount:raw.rows.length};
          const {rows,providers,healthy}=raw;
          if(!cached){
            for(const provider of providers)state.engines.set(provider.name,provider);
            for(const name of healthy)if(!state.engines.has(name))state.healthy.set(name,clock());
            while(state.engines.size>32)state.engines.delete(state.engines.keys().next().value);
            while(state.healthy.size>32)state.healthy.delete(state.healthy.keys().next().value);
            if(rows.length||!providers.length){
              state.cache.delete(signature);
              state.cache.set(signature,{raw,until:clock()+(options.freshnessDays?45_000:120_000)});
              while(state.cache.size>32)state.cache.delete(state.cache.keys().next().value);
            }
          }
          const policy={...options,domains:sourceDomains(query,options.domains||[])};
          const items=options.managed?normalizedProviderRows(rows,settings.adapter||'searxng'):sanitizeResults(rows,Math.min(10,Math.max(1,Number(settings.maxResults)||5)),query,policy);
          if(!rows.length&&providers.length){
            const retryAt=Math.min(...providers.map(p=>p.retryAt));
            const alternatives=options.managed||[...state.healthy].some(([name,at])=>!state.engines.has(name)&&at>now-600000);
            const problem=issue('SEARCH_PROVIDER_UNAVAILABLE',{providers,retryAt,retryable:true});
            const result={status:'failed',outcome:providerFailure(undefined,providers),error:problem,providers,retryAt,items,canContinue:alternatives,rawCount:rows.length};
            state.health={...result,items:undefined,status:alternatives?'partial':'failed'};
            return result;
          }
          const unavailable=cached?providers:[...state.engines.values()];
          if(!cached)state.health={status:unavailable.length?'partial':'ok',providers:unavailable};
          return {status:unavailable.length||blocked?'partial':items.length?'ok':'empty',
            outcome:items.length?(unavailable.length||blocked?'PARTIAL':'SUCCESS'):'EMPTY',
            items,providers:unavailable,cached,rawCount:raw.rawCount??rows.length};
        } catch(error){
          signal?.throwIfAborted();
          const failure=error.problem||issue('SEARCH_NETWORK',{retryable:true});
          const retryAt=failure.retryAt??clock()+(['SEARCH_RATE_LIMIT','SEARCH_ACCESS_DENIED'].includes(failure.code)?180000:30000);
          const result={status:'failed',outcome:providerFailure(failure.code),error:{...failure,retryAt},retryAt,providers:[]};
          state.health=result;
          return {...result,items:[]};
        }
      });
      if(lane===null)state.pending=run;
      else state.lanes[lane]=run;
      return run;
    }
  };
}

const sharedSearch=createSearchService();
export const searchHealth=settings=>sharedSearch.health(settings);
export const searchOutcome=(settings,query,signal,options)=>sharedSearch.search(settings,query,signal,options);
export async function performSearch(settings,query,signal,options){
  const result=await searchOutcome(settings,query,signal,options);
  if(result.error)throw upstreamError(result.error);
  return result.items;
}
