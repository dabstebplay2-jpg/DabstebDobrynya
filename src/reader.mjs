// Public transport is separate from the configured search API.
import {fetchPublicPage} from './public-page.mjs';
import {cleanExtractedResearchText,cleanResearchHtml} from './research-text.mjs';
import {matchesTerm, searchTerms} from './search.mjs';
import {structuredEvents} from './event-research.mjs';

const pageCache = new Map();
const PAGE_CACHE_LIMIT = 40;
function readCached(url, refresh, now) {
  const record=pageCache.get(url);
  if (!record || refresh || record.until<=now) return null;
  pageCache.delete(url);
  pageCache.set(url,record);
  return record;
}
function storePage(url, payload, ttl) {
  pageCache.delete(url);
  pageCache.set(url,{...payload,until:Date.now()+ttl});
  if(pageCache.size>PAGE_CACHE_LIMIT) pageCache.delete(pageCache.keys().next().value);
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', bull: '•', hellip: '…', laquo: '«', raquo: '»' };
function decodeEntities(input) { return input.replace(/&(#(?:x[0-9a-f]+|\d+)|[a-z]+);/gi, (_,key) => {
  if (key[0] === '#') {const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1));return n>0&&n<=0x10ffff?String.fromCodePoint(n):' ';}
  return entities[key.toLowerCase()] || ' ';
}); }
function visibleText(fragment) {
  return decodeEntities(fragment.replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(?:p|li|h[1-6]|tr|section|div|dd|dt|pre|blockquote|figcaption)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' · ').replace(/<[^>]*>/g, ' ').replace(/\r/g, ''))
    .replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function visibleArticle(html) {
  html=html.slice(0,1_700_000);
  const structured=[];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (match[2].length>350_000) continue;
    if (!/application\/ld\+json|__NEXT_DATA__|__NUXT_DATA__/i.test(match[1])) continue;
    try {
      const stack=[JSON.parse(match[2])];
      while(stack.length) {
        const part=stack.pop();
        if (!part || typeof part!=='object') continue;
        for (const [key,value] of Object.entries(part)) {
          if (['articleBody','bodyHtml','body_html','articleContent','htmlContent'].includes(key) && typeof value==='string') {
            const text=cleanExtractedResearchText(visibleText(cleanResearchHtml(value)));
            if (text.length>=120&&structured.length<4) structured.push(text);
          }
          if (value && typeof value==='object') stack.push(value);
        }
      }
    } catch { /* Fall back to the visible HTML. */ }
  }
  const clean = cleanResearchHtml(html);
  const main = clean.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i);
  const region = main?.[1] || clean;
  const articles = [...region.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/gi)];
  const text = articles.length === 1 ? visibleText(articles[0][1]) : '';
  const visible=cleanExtractedResearchText(text.length>=120?text:visibleText(region));
  const substantial=structured.sort((left,right)=>right.length-left.length)[0]||'';
  if(substantial.length>visible.length*1.5) return {text:substantial,method:'structured'};
  if(visible.length>=120 && searchTerms(visible.slice(0,1200)).length>=10) return {text:visible,method:'html'};
  if(substantial) return {text:substantial,method:'structured'};
  const following=region!==clean?cleanExtractedResearchText(visibleText(clean)):'';
  return following.length>visible.length?{text:following,method:'body'}:{text:visible,method:'html'};
}

export function extractArticleText(html, contentType='text/html') {
  return contentType.includes('text/plain')?cleanExtractedResearchText(html.replace(/\r/g,'')):visibleArticle(html).text;
}

export function inspectPage(page) {
  const html=!page.type?.includes('text/plain');
  const body=String(page.body||'').slice(0,1_700_000);
  const {text,method}=html?visibleArticle(body):{text:extractArticleText(body,'text/plain'),method:'plain'};
  const prefix=text.slice(0,300);
  const title=html?body.match(/<title\b[^>]*>([^<]{0,160})/iu)?.[1]||'':'';
  const challenge=/^(?:access denied|attention required|just a moment|verify (?:that )?you are human|checking your browser|доступ запрещ[её]н)\b/iu;
  const blocked=challenge.test(prefix)||challenge.test(title)||text.length<500&&
    /(?:captcha|enable cookies to continue|security check|подтвердите, что вы не робот)/iu.test(prefix);
  const sample=text.slice(0,6000);
  const unreadableEncoding=(sample.match(/\uFFFD/gu)||[]).length>Math.max(4,sample.length/50);
  const readable=!blocked&&!unreadableEncoding&&text.length>=120&&searchTerms(text).length>=10;
  const shell=html&&body.length>=120 &&
    /(?:__NEXT_DATA__|__NUXT__|<script\b[^>]+src=|id=["'](?:app|root|__next)["']|enable javascript)/iu.test(body);
  const readCode=readable?'':blocked?'PAGE_CHALLENGE':unreadableEncoding?'PAGE_ENCODING':!body.trim()?'PAGE_EMPTY':
    shell?'PAGE_DYNAMIC':html&&body.length>=120&&text.length<40?'PAGE_EXTRACT_EMPTY':'PAGE_SHORT';
  const descriptions={PAGE_CHALLENGE:'Страница требует подтверждения доступа.',PAGE_ENCODING:'Не удалось надёжно декодировать текст.',
    PAGE_EMPTY:'Сервер вернул пустое тело ответа.',PAGE_DYNAMIC:'В доступном HTML есть оболочка приложения без читаемой статьи.',
    PAGE_EXTRACT_EMPTY:'HTML загружен, содержательный текст не извлечён.',PAGE_SHORT:'Полученный текст слишком короткий.'};
  return {text:readable?text:'',readStatus:readable?'read':blocked?'unavailable':'short',
    readError:descriptions[readCode]||'',readCode,extractMethod:method};
}

export function pageDates(html) {
  const fields = {};
  for (const name of ['datePublished', 'dateModified']) {
    const alias = name === 'datePublished' ? 'published_time' : 'modified_time';
    const meta = [...html.matchAll(/<meta\b[^>]*>/gi)].find(match => new RegExp(
      '(?:property|name|itemprop)\\s*=\\s*["\'](?:article:' + alias + '|' + name + ')["\']', 'i').test(match[0]));
    const date = meta?.[0].match(/\bcontent\s*=\s*["'](\d{4}-\d\d-\d\d)/i)?.[1] ||
      html.match(new RegExp('"' + name + '"\\s*:\\s*"(\\d{4}-\\d\\d-\\d\\d)', 'i'))?.[1];
    if (date && Number.isFinite(Date.parse(date))) fields[name] = date;
  }
  return fields;
}

export function pageExcerpt(text, query, focuses = []) {
  const limit = 3200, terms = searchTerms(query || '');
  if (text.length <= limit || !terms.length) return text.slice(0, limit);
  // Keep the opening for orientation and select later passages grounded in the query.
  const passages = text.match(/[^\n]{1,540}/gu) || [];
  const ranked = passages.map((passage, index) => {
    const words = searchTerms(passage);
    return { passage, index, score: terms.filter(term => matchesTerm(term, words)).length };
  }).sort((a, b) => b.score - a.score || a.index - b.index);
  const picked = new Set([0, 1].filter(index => index < passages.length));
  let length = [...picked].reduce((sum, index) => sum + passages[index].length + 1, 0);
  const candidates=focuses.flatMap(focus=>{
    const keys=searchTerms(focus);
    return ranked.map(row=>({...row,focus:keys.filter(key=>matchesTerm(key,searchTerms(row.passage))).length}))
      .filter(row=>row.focus>0).sort((left,right)=>right.focus-left.focus||right.score-left.score).slice(0,2);
  });
  for (const { passage, index } of [...candidates,...ranked]) {
    if (picked.has(index) || length + passage.length + 1 > limit) continue;
    picked.add(index);
    length += passage.length + 1;
  }
  return [...picked].sort((a, b) => a - b).map(index => passages[index]).join('\n');
}

export function readSearchPages(sources, signal, count = 4, fetcher = fetchPublicPage) {
  return readSearchPagesFast(sources, signal, count, { fetcher, minRead: Infinity, budgetMs: 9500 });
}

// Fast reader: shows progressive diagnostics and begins model generation as soon
// as enough pages are available OR the explicit short budget expires.
// Pending reads are cancelled; their results must not mutate the model evidence.
export async function readSearchPagesFast(sources,signal,count=4,options={}) {
  const fetcher=options.fetcher||fetchPublicPage;
  const budgetMs=options.budgetMs??4800;
  const minRead=options.minRead??2;
  const selected=sources.slice(0,Math.min(5,Math.max(0,count)));
  const result=sources.map((s,i)=>({...s,readStatus:i<selected.length?'pending':'snippet',excerpt:''}));
  if(!selected.length)return result;
  const local=new AbortController();
  const combined=signal?AbortSignal.any([signal,local.signal]):local.signal;
  let completed=0,read=0,settled=false;
  let notify;
  const ready=new Promise(resolve=>{notify=resolve;});
  const report=()=>{
    options.onProgress?.(result.map(s=>({...s})),{completed,read,total:selected.length});
    if(!settled&&((read>=minRead && result[0].readStatus!=='pending')||completed>=selected.length)) {settled=true;notify();}
  };
  const tasks=selected.map(async(s,i)=>{
    try{
      const fetching=performance.now();
      const cached=!options.fetcher && readCached(s.url,options.refresh,Date.now());
      if(cached) {
        const {until,text,...fields}=cached;
        result[i]={...s,...fields,pageCached:true,excerpt:text?pageExcerpt(text,s.query,options.focuses):''};
        if(text){read++;options.onText?.(s.url,text);}
        return;
      }
      let page;
      try {page=await fetcher(s.url,combined);}
      finally {options.onTiming?.('pageDownload',performance.now()-fetching);}
      if (combined.aborted) return;
      const extraction=performance.now();
      const inspected=inspectPage(page);
      const {text:extracted,...quality}=inspected;
      const readable=!!extracted;
      const html=page.type?.includes('html')?page.body.slice(0,350_000):'';
      const dates=html?pageDates(html):{};
      const events=readable&&html?structuredEvents(html):[];
      if(events.length)dates.events=events;
      const retrieved = new Date().toISOString();
      if(!options.fetcher) storePage(s.url,{...dates,retrieved,finalUrl:page.finalUrl,
        ...quality,text:extracted.slice(0,180000)},
      readable?(options.fresh?120_000:600_000):60_000);
      result[i]={...s,...dates,...quality,retrieved,finalUrl:page.finalUrl,excerpt:readable?pageExcerpt(extracted,s.query,options.focuses):''};
      options.onTiming?.('pageExtraction',performance.now()-extraction);
      if(result[i].readStatus==='read'){read++;options.onText?.(s.url,extracted.slice(0,180000));}
    }catch(e){
      if(signal?.aborted)return;
      if(!local.signal.aborted)result[i]={...s,readCode:e?.code||'PAGE_FETCH_ERROR',readStatus:e?.unavailable || /^HTTP (401|403|404|410|429|451)\b/.test(e?.message)
        || /Локальные адреса/.test(e?.message) ? 'unavailable' : 'error',excerpt:'',readError:String(e?.message||'Ошибка загрузки').slice(0,160)};
      if(!options.fetcher&&!local.signal.aborted&&e?.unavailable)
        storePage(s.url,{readStatus:result[i].readStatus,readError:result[i].readError,readCode:result[i].readCode},60_000);
    }finally{
      completed++;
      if(!local.signal.aborted)report();
    }
  });
  let timeout, expired = false;
  const onAbort = () => notify();
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  await Promise.race([ready,new Promise(resolve=>{timeout=setTimeout(()=>{expired=true;resolve();},budgetMs);})]);
  signal?.removeEventListener('abort', onAbort);
  clearTimeout(timeout);
  local.abort();
  // The caller can keep its task lock until cancelled reads have drained.
  const drain = Promise.allSettled(tasks);
  options.onDrain?.(drain);
  if(signal?.aborted)throw signal.reason||Error('Поиск остановлен');
  return result.map(s=>s.readStatus==='pending'?
    {...s,readStatus:expired?'timeout':'snippet',readError:expired?'Превышен лимит ожидания чтения':''}:s);
}
