import { isIP } from 'node:net';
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
    return {item,score:score + matched * 2 + sourceWeight(item,options) + Math.min(0,readPriority(item))*6,matched};
  });
  const best = candidates.reduce((max, candidate) => Math.max(max, candidate.matched), 0);
  const minimum = !terms.length ? 0 : best <= 1 ? 1 : Math.max(2, Math.ceil(best * 0.6));
  return candidates.filter(candidate => options.topicFilter || candidate.matched >= minimum ||
      candidate.matched >= Math.min(1, minimum) && requestedSource(candidate.item.url, options))
    .sort((a, b) => b.score - a.score)
    .map(candidate => candidate.item);
}

function sanitizeResults(items, limit, query, options) {
  const seen=new Set(), candidates=[];
  for (const raw of Array.isArray(items)?items:[]) {
    const url = publicResultUrl(raw?.url || raw?.link);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    candidates.push({ title:sanitize(raw.title||new URL(url).hostname).slice(0,200), url,
      snippet:sanitize(raw.snippet||raw.content||raw.description||'').slice(0,550),
      published: /^\d{4}-\d\d-\d\d/.test(String(raw.published||'')) ? String(raw.published).slice(0,10) : '' });
  }
  return rankResults(candidates, query, options).slice(0, limit)
    .map((source, index) => ({ ...source, number: index + 1, readStatus: 'snippet', excerpt: '' }));
}
export const SEARCH_ADAPTERS = {
  searxng: async(settings,query,signal,options)=>{
    const url=new URL(settings.url.replace(/\/$/,'')+'/search');
    url.searchParams.set('q',query);url.searchParams.set('format','json');url.searchParams.set('language',settings.language||'all');
    if (options.freshnessDays > 0) url.searchParams.set('time_range',
      options.freshnessDays <= 1 ? 'day' : options.freshnessDays <= 7 ? 'week' : options.freshnessDays <= 31 ? 'month' : 'year');
    const r=await fetch(url,{signal,headers:{Accept:'application/json'}});
    if(!r.ok)throw Error(`SearXNG: HTTP ${r.status}. Проверьте формат json в settings.yml.`);
    const d=await r.json();if(!Array.isArray(d.results))throw Error('SearXNG не вернул массив results.');
    return d.results.filter(Boolean).map(x=>({title:x.title,url:x.url,snippet:x.content,published:x.publishedDate||x.pubdate}));
  },
  generic: async(settings,query,signal)=>{
    const url=new URL(settings.url);url.searchParams.set(settings.queryParam||'q',query);
    const r=await fetch(url,{signal,headers:{Accept:'application/json'}});if(!r.ok)throw Error(`Поисковый API: HTTP ${r.status}`);
    const d=await r.json(), rows=pick(d,settings.resultsPath||'results');
    if(!Array.isArray(rows))throw Error('В JSON ответа не найден массив результатов.');
    return rows.map(x=>({title:pick(x,settings.titleField||'title'),url:pick(x,settings.urlField||'url'),snippet:pick(x,settings.snippetField||'snippet'),
      published:pick(x,settings.publishedField||'published')}));
  }
};
export async function performSearch(settings, query, signal, options = {}) {
  if(!settings.enabled)throw Error('Поиск выключен в настройках.');
  if(!settings.url)throw Error('Укажите URL поискового сервера в настройках.');
  const u=new URL(settings.url);if(!['http:','https:'].includes(u.protocol))throw Error('Некорректный адрес поиска.');
  const adapter=SEARCH_ADAPTERS[settings.adapter||'searxng'];if(!adapter)throw Error('Неизвестный поисковый адаптер.');
  const policy = {...options, domains:sourceDomains(query, options.domains || [])};
  const rows=await adapter(settings,query.slice(0,350),signal,policy);
  return sanitizeResults(rows,Math.min(10,Math.max(1,Number(settings.maxResults)||5)),query,policy);
}
