// Optional one-shot image lookup via the user's own SearXNG. No image generation.
// Results are untrusted URLs; only HTTP(S) public-looking hosts are passed to the UI.
import { publicResultUrl, rankResults } from './search.mjs';
const stripHtml = s => String(s||'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
export const safeMediaUrl = publicResultUrl;
export async function searchImage(settings,query,signal,fetcher=fetch){
  if(settings.adapter!=='searxng')return null;
  const u=new URL(settings.url.replace(/\/$/,'')+'/search');
  u.searchParams.set('q',query);u.searchParams.set('format','json');u.searchParams.set('categories','images');u.searchParams.set('language',settings.language||'all');
  const res=await fetcher(u,{headers:{Accept:'application/json'},signal});
  if(!res.ok)throw new Error(`Поиск изображений: HTTP ${res.status}`);
  const data=await res.json();
  if(Array.isArray(data.unresponsive_engines)&&data.unresponsive_engines.length&&!data.results?.length)
    throw Object.assign(Error('Движки поиска изображений временно недоступны.'),{code:'SEARCH_PROVIDER_UNAVAILABLE'});
  const candidates = [];
  for(const item of (Array.isArray(data.results)?data.results:[]).slice(0,18).filter(Boolean)){
    const url=safeMediaUrl(item.img_src||item.thumbnail_src||item.thumbnail);
    const sourceUrl=safeMediaUrl(item.url);
    if(!url||!sourceUrl)continue;
    const title=stripHtml(item.title||'').slice(0,160);
    candidates.push({title,snippet:stripHtml(item.content),url,sourceUrl});
  }
  const result = rankResults(candidates, query)[0];
  return result ? { id:'search-image-1',kind:'image',url:result.url,sourceUrl:result.sourceUrl,
    alt:result.title||query.slice(0,100),label:'Изображение из поиска' } : null;
}
