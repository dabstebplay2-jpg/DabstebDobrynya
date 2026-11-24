const ignoreElements = new Set(['aside','nav','footer','head','header','form','script','style','noscript','svg','iframe','canvas','template']);
const voidElements = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const junk = /(?:^|[\s_-])(?:ad|ads|advert|advertisement|adslot|adunit|banner-ad|sponsor(?:ed)?|promo|cookie|consent|related|recommendations?|sidebar|navigation|paywall)(?:$|[\s_-])/iu;

function excluded(tag, raw) {
  if (ignoreElements.has(tag)) return true;
  if (/\s(?:hidden|inert)(?:\s|=|\/?>)|\baria-hidden\s*=\s*["']true["']/iu.test(raw)) return true;
  return [...raw.matchAll(/\b(?:class|id|data-role|data-testid|role)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu)]
    .some(match=>junk.test(match[1]??match[2]??match[3]));
}

export function cleanResearchHtml(html) {
  // This is text extraction only. Neither fetch resources nor run markup.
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
