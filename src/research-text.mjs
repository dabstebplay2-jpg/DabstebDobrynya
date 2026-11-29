const ignoreElements = new Set(['aside','nav','footer','head','header','form','script','style','noscript','svg','iframe','canvas','template']);
const voidElements = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const junk = /(?:^|[\s_-])(?:ad|ads|advert|advertisement|adslot|adunit|banner-ad|sponsor(?:ed)?|promo|cookie|consent|related|recommendations?|sidebar|navigation|paywall)(?:$|[\s_-])/iu;

function excluded(tag, raw) {
  if (ignoreElements.has(tag)) return true;
  if (/\s(?:hidden|inert)(?:\s|=|\/?>)|\baria-hidden\s*=\s*["']true["']/iu.test(raw)) return true;
  const attributes=[...raw.matchAll(/\b(?:class|id|data-role|data-testid|role)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu)]
    .map(match=>match[1]??match[2]??match[3]);
  // Layout names such as "sidebar-right" on a document root describe placement.
  const documentRegion=['html','body','main','article'].includes(tag);
  return attributes.some(value=>documentRegion?/(?:^|[\s_-])paywall(?:$|[\s_-])/iu.test(value):junk.test(value));
}

function restoreStreamedMarkup(html) {
  // React streaming HTML pairs inert placeholders with server-rendered public fragments.
  const placeholders=new Set(Array.from(html.matchAll(/<template\s+id="B:([\da-f]{1,12})"\s*>/gu),row=>row[1]));
  if(!placeholders.size)return html;
  const shown=new Set();
  for(const block of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/giu)){
    for(const call of block[1].matchAll(/\$RC\("B:([\da-f]{1,12})","S:\1"\)/gu)){
      if(placeholders.has(call[1]))shown.add(call[1]);
    }
  }
  return html.replace(/<div\s+hidden\s+id="S:([\da-f]{1,12})"\s*>/gu,(tag,key)=>shown.has(key)?'<div>':tag);
}

export function cleanResearchHtml(html) {
  // HTML raw-text elements may contain strings resembling opening tags.
  // Remove their bodies before scanning structural tags.
  html=restoreStreamedMarkup(html).replace(/<(script|style|textarea)\b(?:[^<>"']|"[^"]*"|'[^']*')*>(?:[\s\S]*?<\/\1\s*>|[\s\S]*$)/giu,'\n');
  const tags=/<!--[\s\S]*?-->|<\/?([a-z][\w:-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/giu;
  const ignored=[], parts=[];
  let position=0;
  for (const match of html.matchAll(tags)) {
    const [raw,name]=match;
    const tag=name?.toLowerCase();
    if (!ignored.length) parts.push(html.slice(position,match.index));
    position=match.index+raw.length;
    if (!tag) continue;
    const close=raw.startsWith('</');
    if (ignored.length) {
      if (close && tag===ignored.at(-1)) ignored.pop();
      else if (!close && tag===ignored.at(-1) && !/\/>$/u.test(raw)) ignored.push(tag);
    } else if (!close && excluded(tag,raw)) {
      if (!voidElements.has(tag)&&!/\/>$/u.test(raw)) ignored.push(tag);
      parts.push('\n');
    } else {
      parts.push(raw);
    }
  }
  if (!ignored.length) parts.push(html.slice(position));
  return parts.join('');
}

export function cleanExtractedResearchText(text) {
  const seen=new Set();
  return text.split(/\n/u).filter(row=>{
    const compact=row.trim();
    if (/^(?:реклама(?:\s|[:.]|$)|advertisement(?:\s|[:.]|$)|sponsored content(?:\s|[:.]|$)|cookie settings\b|настройки cookie\b)/iu.test(compact)) return false;
    if (compact.length<55) return true;
    const key=compact.replace(/\s+/gu,' ').toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join('\n').replace(/\n{3,}/gu,'\n\n').trim();
}
