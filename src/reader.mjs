// Lightweight, one-pass web page reader. Not an agent/browser: reads selected
// public HTTP(S) search results to give the model actual source evidence.
// Public IPv4 pinning and explicit redirect validation protect localhost and LAN.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';
import {cleanExtractedResearchText,cleanResearchHtml} from './research-text.mjs';
import { matchesTerm, searchTerms } from './search.mjs';

function publicIPv4(address) {
  if (net.isIP(address) !== 4) return false;
  const [a,b,c] = address.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 || a === 192 && b === 0 && c === 0 || a === 198 && (b === 18 || b === 19) || a === 192 && b === 0 && c === 2 || a === 198 && b === 51 && c === 100 || a === 203 && b === 0 && c === 113) return false;
  return true;
}
function safeLocation(raw) {
  const u = new URL(raw);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw Error('Недопустимый адрес страницы.');
  // Search results may point to local admin services or nonstandard exposed ports.
  if ((u.port && u.port !== (u.protocol === 'https:' ? '443' : '80')) || net.isIP(u.hostname) || /(^|\.)(localhost|local|internal|lan|test)$/i.test(u.hostname)) throw Error('Локальные адреса и нестандартные порты не открываются.');
  return u;
}
async function fetchPublicPage(address, signal, redirects = 0) {
  if (redirects > 2) throw Error('Слишком много перенаправлений.');
  const u = safeLocation(address);
  const resolved = await dns.lookup(u.hostname, { family: 4, all: true });
  signal?.throwIfAborted();
  if (!resolved.length || resolved.some(v => !publicIPv4(v.address))) throw Error('Недопустимый DNS-адрес страницы.');
  const ip = resolved[0].address;
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const request = lib.get(u, {
      signal, timeout: 7000, family: 4,
      lookup(_host, options, cb) {
        if (options.all) cb(null, [{ address: ip, family: 4 }]);
        else cb(null, ip, 4);
      },
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AetherChat; local research)', Accept: 'text/html,application/xhtml+xml,text/plain;q=0.8', 'Accept-Encoding': 'gzip, deflate, br' }
    }, response => {
      if ([301,302,303,307,308].includes(response.statusCode)) {
        const next = response.headers.location;
        response.resume();
        if (!next) return reject(Error('Перенаправление без адреса.'));
        fetchPublicPage(new URL(next, u).href, signal, redirects + 1).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        return reject(Object.assign(Error(`HTTP ${response.statusCode}`), { unavailable: true }));
      }
      const type = String(response.headers['content-type'] || '').toLowerCase();
      if (!/text\/html|text\/plain|application\/xhtml\+xml/.test(type)) { response.resume(); return reject(Error('Страница не текстовая.')); }

      const max = 850_000; let size = 0; const chunks=[];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > max) { request.destroy(Error('Страница слишком большая.')); return; }
        chunks.push(chunk);
      });
      response.on('end', () => {
        try { let buffer=Buffer.concat(chunks);const coding=String(response.headers['content-encoding']||'').toLowerCase();
          if(coding==='gzip')buffer=gunzipSync(buffer,{maxOutputLength:1_700_000});
          else if(coding==='deflate')buffer=inflateSync(buffer,{maxOutputLength:1_700_000});
          else if(coding==='br')buffer=brotliDecompressSync(buffer,{maxOutputLength:1_700_000});
          else if(coding && coding!=='identity')throw Error('Неизвестное сжатие: '+coding);
          const charset = type.match(/charset\s*=\s*["']?([\w-]+)/)?.[1] ||
            buffer.subarray(0, 2048).toString('latin1').match(/<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i)?.[1] || 'utf-8';
          let decoder;
          try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
          resolve({body:decoder.decode(buffer),type});
        }catch(e){reject(e);}
      });
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(Error('Тайм-аут чтения страницы.')));
    request.on('error', reject);
  });
}
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', bull: '•', hellip: '…', laquo: '«', raquo: '»' };
function decodeEntities(input) { return input.replace(/&(#(?:x[0-9a-f]+|\d+)|[a-z]+);/gi, (_,key) => {
  if (key[0] === '#') {const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1));return n>0&&n<=0x10ffff?String.fromCodePoint(n):' ';}
  return entities[key.toLowerCase()] || ' ';
}); }
function visibleText(fragment) {
  return decodeEntities(fragment.replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(?:p|li|h[1-6]|tr|section|div|dd|dt)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' · ').replace(/<[^>]*>/g, ' ').replace(/\r/g, ''))
    .replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function extractArticleText(html, contentType='text/html') {
  if (contentType.includes('text/plain')) return cleanExtractedResearchText(html.replace(/\r/g,''));
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (!/application\/ld\+json|__NEXT_DATA__|__NUXT_DATA__/i.test(match[1])) continue;
    try {
      const stack=[JSON.parse(match[2])];
      while(stack.length) {
        const part=stack.pop();
        if (!part || typeof part!=='object') continue;
        for (const [key,value] of Object.entries(part)) {
          if (['articleBody','bodyHtml','body_html','articleContent','htmlContent'].includes(key) && typeof value==='string') {
            const text=cleanExtractedResearchText(visibleText(cleanResearchHtml(value)));
            if (text.length>=120) return text;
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
  return cleanExtractedResearchText(text.length>=120?text:visibleText(region));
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

export function pageExcerpt(text, query) {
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
  for (const { passage, index } of ranked) {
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
      let page;
      try {page=await fetcher(s.url,combined);}
      finally {options.onTiming?.('pageDownload',performance.now()-fetching);}
      if (combined.aborted) return;
      const extraction=performance.now();
      const extracted=extractArticleText(page.body,page.type);
      const blocked=/^(?:access denied|attention required|just a moment|verify (?:that )?you are human|checking your browser|доступ запрещ[её]н)\b/iu.test(extracted);
      const readable = !blocked&&extracted.length >= 120 && searchTerms(extracted).length >= 10;
      const dates = page.type?.includes('html') ? pageDates(page.body) : {};
      result[i]={...s,...dates,readStatus:readable?'read':blocked?'unavailable':'short',excerpt:readable?pageExcerpt(extracted, s.query):'',
        readError:readable?'':blocked?'Страница требует подтверждения доступа.':'Слишком мало читаемого текста'};
      options.onTiming?.('pageExtraction',performance.now()-extraction);
      if(result[i].readStatus==='read'){read++;options.onText?.(s.url,extracted.slice(0,100000));}
    }catch(e){
      if(signal?.aborted)return;
      if(!local.signal.aborted)result[i]={...s,readStatus:e?.unavailable || /^HTTP (401|403|404|410|429|451)\b/.test(e?.message)
        || /Локальные адреса/.test(e?.message) ? 'unavailable' : 'error',excerpt:'',readError:String(e?.message||'Ошибка загрузки').slice(0,160)};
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
