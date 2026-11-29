import { matchesTerm, searchTerms } from './search.mjs';

const transliteration = Object.fromEntries([...('абвгдеёжзийклмнопрстуфхцчшщъыьэюя')]
  .map((letter,index)=>[letter,'a b v g d e e zh z i i k l m n o p r s t u f kh ts ch sh shch _ y _ e yu ya'.split(' ')[index]]));
const romanize = word => [...word].map(letter=>transliteration[letter]??letter).join('').replaceAll('_','');
export const equivalentSearchTerm = (left,right) => {
  const a = romanize(left), b = romanize(right);
  if (matchesTerm(left,[right]) || matchesTerm(a,[b])) return true;
  const width = Math.min(a.length,b.length);
  if (width<6||Math.abs(a.length-b.length)>1) return false;
  const swaps=[...a.slice(0,width)].filter((letter,index)=>letter!==b[index]).length;
  return swaps<=1 || width>=8 && a.slice(0,3)===b.slice(0,3) && swaps<=2;
};
const anchorsMatch = (groups, candidates) => groups.some(group=>group.every(term=>
  /^\d/.test(term)?matchesTerm(term,candidates):candidates.some(word=>equivalentSearchTerm(term,word))));

export function searchIntent(request) {
  const question = request.trim().replace(/\s+/g,' ');
  const greeting = /^(?:привет(?:ствую)?|здравствуй(?:те)?|доброе утро|добрый (?:день|вечер)|как дела|спасибо|hello|hi|hey)[!.?\s]*$/iu.test(question);
  if (!question || greeting) return {greeting,recheck:false,queries:[],accepts:()=>true};
  const current = /(?:свеж\p{L}*|актуальн\p{L}*|сейчас|сегодня|что нового|на этой неделе|\b(?:latest|today|this week|current(?:ly)?)\b)/iu.test(question);
  const versions = Array.from(question.matchAll(/(?<![\p{L}\d])([A-Za-z][\w-]{1,40})\s+[vV]?(\d+(?:\.\d+){1,3})(?![\d.])/gu),
    ([,name,version])=>name+' '+version);
  const topic = current && question.length<=180 ?
    question.match(/(?:что нового|новости|обновления)\s+(?:в|у|про|об?)\s+([\p{L}][\p{L}\p{N}+' .-]{1,48}?)(?=\s+(?:сейчас|сегодня|за |на этой|вышло)|[?!.]|$)/iu)?.[1]?.trim() : '';
  const concrete = topic && !/^(?:мире|городе|стране|интернете|игре|программе|проекте|этом|новостях)$/iu.test(topic) ? topic : '';
  const subjects = versions.length ? [...new Set(versions)].slice(0,5) : concrete ? [concrete] : [];
  const anchors = subjects.map(searchTerms).filter(terms=>terms.length);
  const genericNews = /^(?:что (?:нового )?произошло|главные новости|новости)\s+(?:сегодня|за сегодня)[?!. ]*$/iu.test(question);
  const freshnessDays = current ? (/сегодня|\btoday\b/iu.test(question)?1:7) : 0;
  const queries = subjects.map(subject=>subject+(current?' новости':''));
  if (genericNews && !queries.length) queries.push(question);
  const accepts = text => !anchors.length || anchorsMatch(anchors,searchTerms(text));
  return {
    greeting:false, recheck:current || versions.length>0 || /(?:найди|поищи|проверь|посмотри|\blook up\b|\bsearch for\b)/iu.test(question),
    queries, freshnessDays, accepts,
    filter: anchors.length ? source=>accepts([source.title,source.snippet,source.url].join(' ')) : undefined
  };
}
