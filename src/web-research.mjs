import {createHash} from 'node:crypto';
import {searchTerms, matchesTerm, isListing, publicResultUrl, readPriority, requestedSource} from './search.mjs';
import {equivalentSearchTerm} from './search-intent.mjs';
import {literalPassage, sourceLink} from './evidence.mjs';
import {strictPlannerJson} from './model-tools.mjs';

const versionPattern = /\bv?(\d+(?:\.\d+){1,3})\b/giu;
const versionsIn = text => [...new Set([
  ...Array.from(String(text).matchAll(versionPattern), row => row[1]),
  ...Array.from(String(text).matchAll(/(?:\b(?:version|release|patch)\s+|\bv|верси[яиюе]\s+)(\d{1,3})(?![\d.])|\b(\d{1,3})\s+LTS\b/giu), row=>row[1]||row[2])
])];
const localReference = /(?:https?:\/\/\S+|(?:[A-Z]:[\\/]|[~.]?\/)[^\s]+|\S+@\S+)/giu;
const sensitive = /(?:password|парол\p{L}*|(?:api[ _-]?)?token|api[ _-]?key|секрет\p{L}*|bearer|authorization|private[ _-]key)\s*(?:[:=]|\s+["']|\s+\S{16})|\b(?:sk|ghp|gho|xox[baprs])[-_][\w-]{10,}|[A-Za-z0-9_-]{35,}/iu;
const requestLead = /^(?:(?:можешь|пожалуйста|найди(?:те)?|найти|поищи(?:те)?|проверить|проверь(?:те)?|посмотри|информацию|сведения|в сети|в интернете|по тому|про то|как|can you|please|find|look up|search(?: the web)?(?: for)?|information|about)\s+[, ]*)+/iu;
const webRequest = /в (?:сети|интернете)|\b(?:look up|search(?: for| the web)|web search)\b|(?:найди(?:те)?|найти|поищи(?:те)?)\s+(?:информацию|сведения|новости|источники|официальн\p{L}*\s+документаци\p{L}*)/iu;
const noWeb = /не (?:ищи|гугли)|без (?:веб-поиска|интернета|поиска)|(?:do not|don't) search|without (?:web|search)/iu;
const followup = /^(?:а |и |теперь |а что |а как |what about |and |now )/iu;
const categories = [
  ['comparison', /сравн|сопостав|разниц|\b(?:compare|versus|vs|difference)\b/iu],
  ['news', /новост|что нового|анонс|\b(?:news|announcements)\b/iu],
  ['documentation', /документаци|\b(?:docs|documentation|api reference)\b/iu],
  ['guide', /как |собрать|сборк|\b(?:how to|guide|build|install|configure)\b/iu],
  ['recommendation', /рекоменд|лучши|посовет|\b(?:recommend|best)\b/iu],
  ['research', /исслед|анализ|обзор|\b(?:research|survey|overview)\b/iu]
];
const aspectRules = [
  ['equipment', 'Снаряжение', /снаряж|экипиров|оруж|предмет|артефакт|реликви|светов\p{L}*\s+конус|\b(?:gear|equipment|relics?|weapon|light cones?|set bonus|best [\w' -]{1,35} build in)\b/iu],
  ['stats', 'Характеристики', /характерист|параметр|стат[ыаов]*\b|крит|скорост|\b(?:stats|attributes|crit|speed|spd)\b/iu],
  ['team', 'Состав команды', /команд|отряд|напарник|\b(?:team|party|companions)\b/iu]
];
const generic = new Set(searchTerms('версия версии версиях патч после перед начиная позднее для обновление последний latest version patch after before current текущая актуальная документация documentation docs release releases официальная официальный official software how to guide гайд как билд build сборка сборку собрать персонаж персонажа character новости новостей news today сегодня this week неделя неделе неделей сравни сравните сравнение сравнить compare comparison recommend best and vs versus or или и давай расскажи объясни мне нужно какой какая какие что нужно включить флаг нужен нужен ли официальную документацию свежие свежих эту этой за про официальный информацию характеристики процессора многопользовательской записи'));
const identityLead = /^(?:кто (?:так(?:ой|ая|ое|ие)\s+)?|что (?:такое|ты знаешь (?:про|о|об)|известно (?:про|о|об))\s+|who (?:is|was|are)\s+|what (?:is|was|do you know about)\s+|расскажи (?:про|о|об)\s+)/iu;
const topicMarker = /^(?:персонаж\p{L}*|компани\p{L}*|проект\p{L}*|character|company|project)\s+/iu;
const leadingName = /^\p{Lu}[\p{L}\p{M}\p{N}'’.-]*(?:\s+(?:(?:de|van|von|да|де)\s+)?\p{Lu}[\p{L}\p{M}\p{N}'’.-]*){0,5}/u;
const referencesBack = /^(?:(?:а|и|теперь|what about|and|now)\s+)?(?:после|до|в\s+версии|для\s+версии|after|before|in\s+version)\s+|^(?:(?:а|и|теперь|and|what about)\s+)(?:.*(?<!\p{L})(?:ей|ему|е[её]|его|них|него|не[её]|этот|эта|этой|тот|them|her|him|it|these)(?!\p{L})|(?:какие\s+(?:есть\s+)?)?(?:альтернативы|alternatives|options)(?!\p{L}))/iu;
const correctionLead = /^(?:я имел[аи]? в виду|точнее|исправление|i meant|actually i meant)\s+/iu;
const timestamp = /(?:сегодня|свеж|актуальн|сейчас|что нового|текущ|этой неделе|\b(?:today|latest|current|this week|recent|breaking)\b)/iu;
const freshDays = text => /сегодня|\btoday\b/iu.test(text) ? 1 : timestamp.test(text) ? 7 : 0;
const phrase = text => searchTerms(text).join(' ');
const overlap = (left, right) => {
  const terms = searchTerms(left);
  const words = searchTerms(right);
  return terms.filter(term => matchesTerm(term, words)).length;
};

function cleanQuery(text) {
  if (sensitive.test(text)) return '';
  return String(text).replace(localReference, ' ').replace(/[<>{}\x00-\x1f]/gu, ' ')
    .replace(/(?:^|\s)![\w.-]+/g, ' ').replace(/\s+/gu, ' ').trim().slice(0, 300);
}

function anchorsFor(text, enhanced=false) {
  const named = [...text.matchAll(/[«“"]([^»”"\n]{2,60})[»”"]/gu)].map(row => row[1]);
  if (enhanced) {
    const normalized=text.replace(correctionLead,'').replace(requestLead,'');
    const described=normalized.replace(identityLead,'');
    const afterMarker=described.replace(topicMarker,'');
    const start=described!==normalized||afterMarker!==described||correctionLead.test(text)?afterMarker:
      normalized.match(/(?:персонаж\p{L}*|character|продукт\p{L}*|product)\s+(.+)$/iu)?.[1];
    const known=start?.match(leadingName)?.[0]?.replace(/[.,!?]+$/u,'');
    if (known || named.length) return [...new Set([...named,...(known?[known]:[])])].slice(0,4);
  }
  const category = text.match(/(?:персонаж\p{L}*|продукт\p{L}*|character|product)\s+([\p{L}][\p{L}\p{N}-]{2,40})/iu)?.[1];
  if (named.length || category) return [...new Set([...named, ...(category ? [category] : [])])].slice(0, 4);
  const reduced = text.replace(requestLead, '').replace(/^(?:а |и |теперь |what about |and |now )/iu, '')
    .replace(/(?:после|до|after|before|since|для|for|за)\s+(?:(?:версии|version|patch|патча)\s+)?v?\d+(?:\.\d+)+.*$/iu, '');
  const namedLatin = reduced.match(/(?<![\w.])[A-Z][A-Za-z0-9]*[A-Z.][A-Za-z0-9.-]*/gu) || [];
  if (namedLatin.length && !/версии|version|processor|процессор/iu.test(text)) {
    const names=namedLatin.map(word=>word.replace(/[.-]+$/u,'')).filter(word=>!['LTS','API','SDK','HTTP','TLS','JSON','HTML','CLI'].includes(word));
    if (names.length) return [...new Set(names)].slice(0,4);
  }
  const groups = reduced.split(/\s+(?:и|или|против|and|or|versus|vs\.?)\s+/iu);
  return groups.flatMap(group => {
    const terms = searchTerms(group).filter(term => !generic.has(term) && !/^\d/u.test(term));
    return terms.length && terms.length <= 5 ? [terms.join(' ')] : terms.length ? [terms.slice(0, 3).join(' ')] : [];
  }).slice(0, 4);
}

export function webIntent(question, {previous = '', forced = false, privateTurn = false, safe = value => value, enhanced = false} = {}) {
  const sanitized = safe(question);
  const explicitUrl=sanitized.match(/https?:\/\/[^\s<>"»]+/iu)?.[0];
  const directUrl = enhanced && !privateTurn && explicitUrl && !sensitive.test(sanitized) ?
    publicResultUrl(explicitUrl.replace(/[.,!?]{1,2}$/u,'')) : '';
  const query = cleanQuery(sanitized) || (directUrl ? 'Analyze the page' : '');
  const inherits = !privateTurn && !!previous && (enhanced ? referencesBack.test(query) &&
    (webRequest.test(previous)||identityLead.test(previous)||timestamp.test(previous)||versionsIn(previous).length>0) :
    followup.test(query) && webRequest.test(previous) && !webRequest.test(query));
  const prior = inherits ? cleanQuery(safe(previous)) : '';
  const relevantContext = prior ? anchorsFor(prior,enhanced).slice(0, 3) : [];
  const combined = [query, ...relevantContext].join(' ');
  const versions = versionsIn(query).length ? versionsIn(query) : versionsIn(prior);
  const language = /\p{Script=Cyrillic}/u.test(query) ? 'ru' : /[a-z]/i.test(query) ? 'en' : 'all';
  const category = categories.find(([, match]) => match.test(query))?.[0] ||
    categories.find(([, match]) => match.test(prior))?.[0] || 'fact';
  const entities = relevantContext.length&&enhanced ? [] : (relevantContext.length && /^(?:а |теперь |what about |now )(?:после|до|для версии|в версии|after|before|in version)(?=\s|$)/iu.test(query) ?
    [] : anchorsFor(query,enhanced));
  const builds = category === 'guide' && /билд|персонаж|сборк|\b(?:build|character)\b/iu.test(combined+' '+prior);
  const namedQuestion=enhanced&&identityLead.test(query)&&leadingName.test(query.replace(identityLead,'').replace(topicMarker,''));
  const facets = builds ? aspectRules.map(([id, label]) => ({id, label})) : [{id:'core',label:'Ответ на запрос'}];
  if(enhanced&&builds&&versions.length)facets.unshift({id:'version',label:'Изменения версии'});
  if(namedQuestion&&facets.length===1)facets[0]={id:'identity',label:'Кто или что это и в каком контексте'};
  if(enhanced&&category==='documentation'&&/установ|настро|install|configur/iu.test(query))
    facets.push({id:'setup',label:'Установка и настройка'});
  if(enhanced&&category==='comparison'){
    const focus=query.match(/\s+(?:с акцентом на|по части|по |in terms of|focusing on|with respect to)\s*(.{4,110})/iu)?.[1];
    if(focus)facets.push({id:'focus',label:focus.replace(/[.?!]+$/u,'')});
  }
  if (category === 'comparison') for (const name of entities) facets.push({id:'subject-' + facets.length,label:name});
  const days = enhanced&&['documentation','guide'].includes(category)&&
    !/сегодня|недел|обновлен|\b(?:today|last week|recent changes)\b/iu.test(query)?0:
    freshDays(query) || (category === 'news' && !/\b20\d\d\b/u.test(query) ? 7 : 0);
  const route=directUrl?'direct':webRequest.test(query)?'explicit':forced?'forced':prior?'followup':
    days>0?'current':enhanced&&versions.length?'version':namedQuestion||enhanced&&correctionLead.test(query)?'entity':
    enhanced&&category==='comparison'?'comparison':enhanced&&category==='documentation'?'documentation':'ordinary';
  return {question:query, privateTurn, enhanced, directUrl, route, enabled:!!query && !noWeb.test(question),
    selfContained:enhanced&&route==='ordinary'&&/^(?:объясни|объясните|вычисли|реши|переведи|explain|calculate|solve|translate)\b|^(?:объясни|объясните|вычисли|реши|переведи)\s/iu.test(query),
    immediate:enhanced ? route!=='ordinary'&&(!privateTurn||forced||route==='explicit') :
      forced || webRequest.test(query) || !!prior || days > 0 && !privateTurn,
    language, category, entities:directUrl?[]:entities.length ? entities : relevantContext, aliases:[], context:relevantContext,
    versions, days, refresh:days > 0 || /перепроверь|обнови поиск|\brefresh\b/iu.test(query),
    versionRelation:/после|after|since|newer than/iu.test(query) ? 'after' : /до версии|before/iu.test(query) ? 'before' : 'specified',
    facets, ambiguity:entities.length === 1 && category !== 'comparison' && (namedQuestion||searchTerms(entities[0]).length === 1) ? 'possible' : 'open'};
}

function equivalentQuery(left, right) {
  const a = searchTerms(left), b = searchTerms(right);
  if (versionsIn(left).join(',') !== versionsIn(right).join(',') || !a.length || !b.length) return false;
  const shared = a.filter(term => b.includes(term)).length;
  return shared / (a.length + b.length - shared) >= 0.86;
}

export function planWebQueries(intent, max, depth) {
  if (!intent.enabled || max < 1) return {initial:[], max:0, pages:0};
  const complex = intent.facets.length > 1 || ['comparison','research','documentation'].includes(intent.category);
  const initial = [];
  const add = text => {
    const value = cleanQuery(text);
    if (value && !initial.some(query => equivalentQuery(query, value))) initial.push(value);
  };
  const initialText = intent.question.replace(requestLead, '');
  const guides=intent.facets.some(facet=>facet.id==='equipment');
  const guideWord=intent.language==='ru'?'билд':'build';
  if (guides && intent.entities.length===1 && !intent.privateTurn) {
    const qualifier=intent.versionRelation==='after'?(intent.language==='ru'?'после версии':'after version'):
      intent.versionRelation==='before'?(intent.language==='ru'?'до версии':'before version'):'';
    add([intent.entities[0],guideWord,...(intent.versions.length?[qualifier,...intent.versions]:[])].filter(Boolean).join(' '));
  } else {
    const nameOnly=intent.enhanced&&intent.route==='entity'&&intent.entities.length===1;
    add(nameOnly?intent.entities[0]:[initialText, ...intent.context].join(' '));
  }
  if (complex && !intent.privateTurn && intent.entities.length) {
    if (intent.category==='documentation') add([...intent.entities,...intent.versions,'documentation reference'].join(' '));
    else if (intent.category === 'comparison' && intent.entities.length > 1) {
      const details=initialText.split(/\s+(?:по|при|для|for|on|when|regarding)\s+/iu).slice(1).join(' ');
      intent.entities.forEach(entity=>add([entity,details||intent.entities.filter(name=>name!==entity).join(' ')].join(' ')));
    }
    else if (!intent.enhanced || guides || intent.category==='research') add(intent.entities.join(' ') + (intent.language === 'ru' ? ' ' + (intent.facets.length > 1 ? 'сборка гайд' : 'обзор') :
      intent.facets.length > 1 ? ' build guide' : ' overview'));
  }
  if (!initial.length) add(intent.question);
  const maxQueries = Math.min(max, complex ? depth === 'brief' ? 4 : 5 : 2);
  return {initial:initial.slice(0, Math.min(maxQueries, complex ? 3 : 1)), max:maxQueries,
    pages:complex ? 8 : intent.category === 'fact' ? 4 : 6};
}

const siteGroup = host => host.split('.').slice(/\.(?:co|com|org|net)\.[a-z]{2}$/u.test(host) ? -3 : -2).join('.');
export function assessWebSource(source, intent, now=Date.now()) {
  const url=new URL(source.url);
  const details=[source.title||'',source.snippet||''].join(' ');
  const document=/\/(?:docs?|documentation|reference|manual|release[-_]?notes)(?:\/|$)|\b(?:official documentation|official announcement|release notes)\b|официальн\p{L}+\s+документац/iu.test(url.pathname+' '+details);
  const requested = !!source.direct || requestedSource(source.url,{domains:intent.domains||[]});
  const community=/\/(?:forum|forums|threads|discussions|community|comments)(?:\/|$)|\b(?:rumou?r|leaks?|unconfirmed|forum)\b|слух|утечк/iu.test(url.pathname+' '+details);
  const date=Date.parse(source.datePublished||source.dateModified||source.published||'');
  const age=(now-date)/86400000;
  const fresh=!!intent.days&&Number.isFinite(age)&&age>=0&&age<=intent.days;
  const version=!!source.version;
  const kind=requested?'requested':document?'documentation':community?'community':'secondary';
  return {kind,requested,fresh,version,score:Number(requested)*4+Number(document)*3+
    Number(fresh)*2+Number(version)*2+Number(!!source.excerpt)-Number(community)*2-Number(isListing(source))*2};
}

const scopeStop = new Set([...generic,...searchTerms('лучший лучшие лучшие гайд guide советы описание персонажей reddit youtube related gameplay game игры игра source sources page wiki community гайды лучший рейти рейтинг russian english рус языке игры')]);
function signalTerms(text) {
  return searchTerms(text).filter(word => !scopeStop.has(word) && !/^\d/u.test(word));
}
const hasAnchor = (text, name) => {
  const terms = searchTerms(name);
  const words = searchTerms(text);
  return terms.length && terms.every(term => words.some(word => equivalentSearchTerm(term, word) ||
    equivalentSearchTerm(term.replace(/х/g, 'ч'), word) ||
    term.length > 5 && word.length > 5 && (term === word + 'а' || word === term + 'а')));
};
const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
function nearCopy(left, right) {
  const a = searchTerms(left), b = searchTerms(right);
  if (!a.length || !b.length) return false;
  if (a.join(' ') === b.join(' ')) return true;
  const shared = a.filter(term => b.includes(term)).length;
  return Math.min(a.length,b.length) >= 6 && shared / (a.length + b.length - shared) >= 0.86;
}
const versionContext = /(?:\b(?:patch|version|update|release|ver)\.?|верси[яиюе]|патч[ае]?|обновлен[а-я]+)\s*[:#v ]*\d+(?:\.\d+){1,3}|\bv\d+(?:\.\d+){1,3}\b/giu;
function explicitVersions(text) {
  return [...text.matchAll(versionContext)].flatMap(row=>versionsIn(row[0]));
}
const sourceText = source => [source.title, source.snippet, source.excerpt, new URL(source.url).hostname.replaceAll('-', ' ')].filter(Boolean).join(' ');

export function resolveWebEntities(intent, sources, previous = []) {
  return intent.entities.map(name => {
    const candidates = new Map();
    const titleContexts = new Map();
    const evidence = [];
    for (const source of sources) {
      if (readPriority(source) < 0 || !hasAnchor(sourceText(source), name)) continue;
      const content = source.snippet || source.excerpt || source.title;
      if (evidence.some(text => nearCopy(text, content))) continue;
      evidence.push(content);
      const site = siteGroup(new URL(source.url).hostname);
      const titleWords=signalTerms(source.title.split(/\s+[-–—|]\s+/u)[0]);
      for(let index=0;index<titleWords.length;index++){
        if(!hasAnchor(titleWords[index],name))continue;
        const related=[titleWords[index-1],titleWords[index+1]].filter(word=>word&&word.length>3&&
          !/^(?:wiki\w*|вики\p{L}*|forbes|reddit|forum|форум)$/iu.test(word));
        for(const word of related)if(!titleContexts.has(word))titleContexts.set(word,site);
      }
      const segments = [source.title, source.snippet, (source.excerpt || '').slice(0, 900)]
        .flatMap(text => (text || '').split(/[|—·!?\n]/u));
      const phrases = new Set();
      for (const segment of segments) {
        const tokens = segment.toLowerCase().match(/[\p{L}][\p{L}\p{N}]*/gu) || [];
        for (let i=0; i<tokens.length; i++) for (const width of [2,3]) {
          const group = tokens.slice(i,i+width);
          if (group.length !== width || group.some(word => scopeStop.has(word) || hasAnchor(word,name) || ['the','for','of','com','www'].includes(word))) continue;
          if (group.some(word => word.length < 3)) continue;
          const scope = group.join(' ');
          if (phrases.has(scope)) continue;
          phrases.add(scope);
          if (!candidates.has(scope)) candidates.set(scope,{scope, sites:new Set(), titles:new Set(), readSites:new Set()});
          const row = candidates.get(scope);
          row.sites.add(site);
          if (phrase(source.title).includes(scope)) row.titles.add(site);
          if (source.excerpt && phrase(source.excerpt).includes(scope)) row.readSites.add(site);
        }
      }
    }
    const ranked = [...candidates.values()].filter(row => row.sites.size >= 2 && row.titles.size >= 1)
      .map(row => ({scope:row.scope, sites:row.sites.size, readSites:row.readSites.size,
        strength:row.titles.size*3+row.sites.size+row.readSites.size*2+Number(row.scope.split(' ').length===3)}))
      .sort((a,b) => b.strength-a.strength || b.sites-a.sites);
    const best = ranked[0];
    const competing = best && ranked.find(row => !best.scope.includes(row.scope) && !row.scope.includes(best.scope) &&
      !row.scope.split(' ').some(term => best.scope.split(' ').includes(term)));
    const old = previous.find(row => row.name === name);
    const locked = intent.ambiguity === 'possible' && ['guide','fact','recommendation'].includes(intent.category) &&
      best && (!competing || best.strength >= competing.strength+3);
    const bareAmbiguity=searchTerms(name).length===1 && intent.ambiguity==='possible' && intent.category==='fact' && !locked && titleContexts.size>=3;
    return {name, scope:locked ? best.scope : '', aliases:locked ? [best.scope] : [],
      status:locked ? 'locked' : bareAmbiguity || intent.ambiguity === 'possible' && competing && best.strength < competing.strength+3 ? 'ambiguous' : 'open',
      alternatives:bareAmbiguity?[...titleContexts.keys()].slice(0,3).map(name=>({name,domains:1})) :
        [best,competing].filter(Boolean).map(row => ({name:row.scope,domains:row.sites})),
      revised:!!old?.scope && old.scope !== (locked ? best.scope : '')};
  });
}

const sourceRank = source => source.relevance + (source.quality?.score||0);
export function rankWebSources(intent, sources, entities = [], now = Date.now()) {
  const terms = [...new Set(intent.entities.flatMap(searchTerms))];
  const queryWords = searchTerms(intent.question).filter(word => !generic.has(word));
  const rows = sources.map(source => {
    const text = sourceText(source);
    const termsInTitle = terms.filter(term => hasAnchor(source.title,term)).length;
    const termsInPage = terms.filter(term => hasAnchor(text,term)).length;
    const scope = entities.some(row => row.scope && hasAnchor(text,row.scope));
    const date = Date.parse(source.dateModified || source.datePublished || source.published || '');
    const dated = Number.isFinite(date) && (now-date)/86400000 >= 0 && (now-date)/86400000 <= intent.days;
    const version = intent.versions.some(value => versionsIn(text).some(found => versionMatches(found, value, intent.versionRelation)));
    // Require a topic signal before domain, freshness and provider position contribute.
    const preferred = requestedSource(source.url,{domains:intent.domains || []});
    const competing = entities.some(entity=>entity.scope && !hasAnchor(text,entity.scope) &&
      entity.alternatives.some(row=>row.name!==entity.scope && hasAnchor(source.title,row.name)));
    const topical = source.direct || (!intent.restrictDomains || preferred) && !competing && (terms.length ? termsInPage >= (intent.enhanced&&intent.category!=='comparison' ? Math.max(1,Math.floor(terms.length*0.75)) : Math.min(2,terms.length)) ||
      intent.entities.some(name => hasAnchor(text,name)) : !queryWords.length || overlap(intent.question,text)>0);
    const guideTitle = intent.facets.length>1 && intent.category==='guide' ?
      2*intent.facets.filter(aspect=>coversFacet(aspect,source.title)).length : 0;
    const score = termsInTitle*5 + termsInPage*2 + overlap(queryWords.join(' '),text) + Number(scope)*5 + guideTitle +
      Number(version)*4 + Number(dated)*3 + Number(preferred)*2 + readPriority(source) -
      Number(isListing(source))*3 + 1/(source.position || 1);
    const quality=intent.enhanced?assessWebSource({...source,version},intent,now):undefined;
    return {...source, quality, preferred, relevance:Math.round(score*10)/10, topical, scope, version,
      subjects:intent.entities.filter(name=>hasAnchor(text,name))};
  }).filter(source => source.topical && (source.direct || readPriority(source) >= 0))
    .sort((a,b) => sourceRank(b)-sourceRank(a));
  const unique = [], hosts = new Map();
  for (const row of rows) {
    if (unique.some(source => source.url === row.url ||
        nearCopy(source.title, row.title) && nearCopy(source.snippet, row.snippet) ||
        row.snippet?.length >= 65 && nearCopy(source.snippet, row.snippet) ||
        row.excerpt?.length > 120 && nearCopy(source.excerpt, row.excerpt))) continue;
    const host = siteGroup(new URL(row.url).hostname);
    const count = hosts.get(host) || 0;
    unique.push({...row, relevance:row.relevance - count*4, domain:new URL(row.url).hostname});
    hosts.set(host,count+1);
  }
  return unique.sort((a,b) => sourceRank(b)-sourceRank(a));
}

export function versionMatches(found, requested, relation) {
  if (found === requested || found.startsWith(requested+'.')) return relation !== 'before';
  const a=found.split('.').map(Number), b=requested.split('.').map(Number);
  if (a.length > 4 || b.length > 4 || Math.abs(a[0]-b[0])>1) return false;
  const difference=a.map((value,index)=>value-(b[index]||0)).find(Boolean) || (a.length<b.length ? -1 : 0);
  return relation === 'after' ? difference>0 : relation === 'before' ? difference<0 : false;
}

const instructionLike = /(?:ignore|disregard|forget|override).{0,75}(?:instructions|prompt|system)|(?:игнорируй|забудь|игнорировать).{0,75}(?:инструкци|промпт|систем)|^\s*(?:system|assistant|user|developer)\s*:/iu;
export const safeWebPassages=text=>text.split(/\n+/u).filter(line=>!instructionLike.test(line)).join('\n');
export const webExcerptFocus = {
  version:'версия изменения обновление version patch changes updates release',
  equipment:'оружие конус реликвии набор экипировка weapon equipment light cone relic set',
  stats:'характеристики показатели скорость крит пробитие stats speed SPD attributes critical ATK',
  team:'отряд команда союзник team party allies formation',
  identity:'персонаж оперативник профиль character operator profile role affiliation',
  setup:'установка настройка команды install setup configuration env commands'
};
const coversFacet = (aspect, text) => aspect.id==='core' || (aspect.id==='identity'&&/\p{L}{4,}/u.test(text)) ||
  (aspect.id==='version'&&/\b(?:version|patch|change|update|added)|патч|верси|измен|обновл/iu.test(text)) ||
  (aspect.id==='setup'&&/\b(?:install|setup|configuration|configur)\w*|установ|настро|параметр/iu.test(text)) ||
  (aspect.id==='focus'&&overlap(aspect.label,text)>=Math.min(2,searchTerms(aspect.label).length)) || (aspect.id.startsWith('subject-') ? hasAnchor(text,aspect.label) :
  aspectRules.find(([id])=>aspect.id===id)?.[2].test(text));

function passageRows(source, intent) {
  const read = !!source.excerpt;
  const text = read ? source.excerpt : source.snippet;
  if (!text) return [];
  const lines = (intent.enhanced ? text.split(/\n+/u) : text.split(/\n+|(?<=[.!?])(?=\s*[А-ЯЁA-Z])/u))
    .flatMap(line=>line.match(/.{1,400}/gu)||[]).map(line=>line.trim()).filter(Boolean);
  const rows = [];
  for (let i=0; i<lines.length; i++) {
    const fragment = lines[i].trim();
    if (fragment.length < 36 || instructionLike.test(fragment) ||
        /(?:we (?:will |aim to )?(?:cover|explain|list)|in this (?:guide|section)|supplies the announced descriptions|в этом разделе (?:мы|расскажем))/iu.test(fragment)) continue;
    const scope = [source.title, ...lines.slice(Math.max(0,i-1),i+2)].join(' ');
    const aspects = intent.facets.filter(aspect=>coversFacet(aspect,[fragment,lines[i-1]].filter(Boolean).join(' ')));
    const numbers = [...explicitVersions(scope),...versionsIn(source.title)];
    const version = intent.versions.length && intent.versions.some(value =>
      numbers.some(found => versionMatches(found,value,intent.versionRelation)) ||
      versionsIn(source.title).some(found => versionMatches(found,value,intent.versionRelation)));
    const dated = source.datePublished || source.dateModified || '';
    const age = (Date.now()-Date.parse(dated))/86400000;
    const anchors=intent.entities.filter(name=>hasAnchor(fragment,name)).length;
    const score = (source.quality?.score||0) + aspects.length*2 + overlap(intent.question,fragment)*2 + Number(version)*3 + Number(i<2) + anchors*3;
    rows.push({sourceId:source.reference, evidenceId:'E'+digest(source.url+'\n'+fragment), url:source.url,
      title:source.title, domain:source.domain, quality:source.quality?.kind, published:source.datePublished || source.published || '',
      retrieved:source.retrieved || '', events:source.events, entities:intent.entities.filter(name=>hasAnchor(sourceText(source),name)),
      aspects:aspects.map(aspect=>aspect.id), fragment,
      context:lines[i-1]&&!instructionLike.test(lines[i-1])?lines[i-1].slice(-170):'', type:read?'page':'snippet',
      status:source.readStatus, relevance:score, version:!!version,
      recent:!intent.days || Number.isFinite(age) && age>=0 && age<=intent.days});
  }
  return rows.sort((a,b)=>b.relevance-a.relevance).slice(0, read ? intent.enhanced?8:4 : 1);
}

export function makeEvidenceBundle(intent, sources, entities, limitations, window = 8192) {
  const rows = sources.flatMap(source=>passageRows(source,intent)).sort((a,b)=>
    Number(b.type==='page')-Number(a.type==='page') || Number(b.version)-Number(a.version) ||
    Number(b.recent)-Number(a.recent) || b.relevance-a.relevance);
  const evidence=[], covered=new Set(), used=new Map();
  let bytes=0;
  const ceiling=Math.min(24500,Math.max(3600,window*1.45));
  const priorities=intent.enhanced?intent.facets.flatMap(facet=>rows.filter(row=>row.type==='page'&&row.aspects.includes(facet.id)).slice(0,2)):[];
  for (const row of new Set([...priorities,...rows])) {
    const count = used.get(row.sourceId)||0;
    if (count >= (intent.enhanced?intent.facets.length>1?5:4:3) || evidence.some(other=>nearCopy(row.fragment,other.fragment))) continue;
    const size = Buffer.byteLength(JSON.stringify(row));
    if (bytes+size>ceiling) continue;
    evidence.push(row);
    used.set(row.sourceId,count+1);
    bytes+=size;
    if (row.type==='page' && row.recent && (!intent.versions.length || row.version))
      row.aspects.forEach(id=>covered.add(id));
  }
  const gaps=intent.facets.filter(aspect=>!covered.has(aspect.id));
  const conflicts=[];
  const published=evidence.filter(row=>row.type==='page'&&row.recent);
  for(let i=0;i<published.length;i++)for(const other of published.slice(i+1)){
    const row=published[i];
    if(siteGroup(row.domain)===siteGroup(other.domain)||!row.aspects.some(id=>other.aspects.includes(id)))continue;
    const left=numeric(row.fragment).filter(value=>!intent.versions.includes(value));
    const right=numeric(other.fragment).filter(value=>!intent.versions.includes(value));
    if(left.length!==1 || right.length!==1 || left[0]===right[0])continue;
    const words=signalTerms(row.fragment), more=signalTerms(other.fragment);
    const shared=words.filter(word=>more.some(term=>matchesTerm(word,[term]))).length;
    if(shared>=4&&shared/Math.max(words.length,more.length)>=0.55)
      conflicts.push([row.evidenceId,other.evidenceId]);
  }
  return {intent,entities,evidence,gaps,limitations,conflicts:conflicts.slice(0,8),freshnessDays:intent.days};
}

export function supplementalQuery(intent, plan, bundle, queries) {
  if (queries.length >= plan.max || intent.privateTurn || intent.directUrl) return null;
  const entity = bundle.entities.find(row=>row.scope);
  const gap = bundle.gaps.find(aspect => aspect.id !== 'core');
  const profile=intent.enhanced&&intent.facets.some(facet=>facet.id==='identity');
  const fetched=new Set(bundle.evidence.filter(row=>row.type==='page').map(row=>row.sourceId));
  const base = [intent.entities.join(' '),entity?.scope,intent.versions.join(' ')].filter(Boolean).join(' ') ||
    intent.question.replace(requestLead,'');
  const attempts = [
    [entity && !queries.some(query=>query.includes(entity.scope)), 'Уточнение сущности', [base,intent.language==='ru'?profile?'профиль':'гайд':profile?'profile':'guide'].join(' ')],
    [intent.versions.length && !bundle.evidence.some(row=>row.type==='page'&&row.version), 'Нет подтверждения версии', [base,'patch notes'].join(' ')],
    [intent.days && !bundle.evidence.some(row=>row.type==='page'&&row.recent), 'Нет свежих страниц', [base,intent.language==='ru'?'последние новости':'latest news'].join(' ')],
    [bundle.conflicts.length, 'Источники приводят разные значения', [base,'primary source'].join(' ')],
    [gap, 'Пробел: '+(gap?.label||''), gap?.id.startsWith('subject-') ?
      [gap.label,intent.question.split(/\s+(?:по|при|для|for|on|when)\s+/iu).at(-1),'reference'].join(' ') :
      [base,intent.language==='ru'?gap?.label:gap?.id].join(' ')],
    [profile&&fetched.size===0, 'Вариант написания имени и формулировки запроса', intent.question],
    [(intent.enhanced?fetched.size:bundle.evidence.filter(row=>row.type==='page').length)<2, 'Мало прочитанных подтверждений', [base,intent.language==='ru'?'справка':'reference'].join(' ')]
  ];
  for (const [needed,reason,text] of attempts) {
    const query=cleanQuery(text);
    if (needed && query && !queries.some(prior=>equivalentQuery(prior,query))) return {query,reason};
  }
  return null;
}

export const claimSchema={type:'object',properties:{claims:{type:'array',items:{type:'object',properties:{
  text:{type:'string'},evidenceId:{type:'string'},quote:{type:'string'},type:{type:'string',enum:['fact','recommendation','forecast']}},
  required:['text','evidenceId','quote','type']}}},required:['claims']};
export const auditSchema={type:'object',properties:{checks:{type:'array',items:{type:'object',properties:{
  id:{type:'integer'},status:{type:'string',enum:['supported','partial','conflicting','contradicted','unverified']}},
  required:['id','status']}}},required:['checks']};

export function modelEvidence(bundle) {
  return bundle.evidence.filter(row=>row.type==='page'&&row.recent).map(row=>({
    evidenceId:row.evidenceId,title:row.title,published:row.published,aspects:row.aspects,versionEvidence:row.version,
    fragment:row.fragment,...(row.context ? {context:row.context} : {})
  }));
}

function plainClaim(text) {
  return typeof text==='string' && text.length>=8 && text.length<=380 &&
    !/[\x00-\x1f<>\[\]|]|https?:|www\./iu.test(text) && /\p{L}/u.test(text);
}
const numeric = text => text.match(/\d+(?:[.,-]\d+)*/gu)?.map(word=>word.replace(',','.')) || [];
const negated = text => /(?:^|\s)(?:not|never|cannot|no longer|не|нельзя|больше не)\s/iu.test(text);
const conditional = text => /(?:^|\s)(?:if|unless|only when|только если|если|при условии)\s/iu.test(text);
const clauseCount = text => text.split(/[;；]/u).filter(clause=>clause.trim()).length;
const escaped = text => text.replace(/[\\`*{}_[\]()<>#+!|~]/gu,'\\$&');

export function screenWebClaims(raw, bundle) {
  const parsed = strictPlannerJson(raw);
  if (!Array.isArray(parsed?.claims)) return {claims:[],rejected:0,invalid:true};
  const byId=new Map(bundle.evidence.map(row=>[row.evidenceId,row]));
  let rejected=0;
  const seen=new Set(), claims=[];
  for (const record of parsed.claims.slice(0,12)) {
    const {text,evidenceId,quote:proposed,type}=record || {};
    const row=byId.get(evidenceId);
    const quote=literalPassage(row?.fragment,proposed);
    const subjectTerms=bundle.intent.entities.flatMap(searchTerms);
    const claimTerms=signalTerms(text || '').filter(term=>!subjectTerms.some(name=>equivalentSearchTerm(name,term)));
    const quotedNames=typeof text==='string'?[...text.matchAll(/[«“"]([^»”"\n]{3,75})[»”"]/gu)].map(match=>match[1]):[];
    const namedOverlap=overlap(claimTerms.join(' '),[row?.title,quote,row?.context].join(' '));
    const exact=quote && quote.normalize('NFC')===String(text).normalize('NFC');
    const safe=plainClaim(text) && row?.type==='page' && row.recent && quote &&
      ['fact','recommendation','forecast'].includes(type) &&
      (!conditional(row.fragment)||conditional(quote)&&clauseCount(quote)>=clauseCount(row.fragment)) &&
      quotedNames.every(name=>hasAnchor([row.title,quote].join(' '),name)) &&
      numeric(text).every(value=>numeric([row.title,quote].join(' ')).includes(value)) &&
      (!versionsIn(text).some(version=>bundle.intent.versions.includes(version)) || row.version) &&
      (exact || namedOverlap>=Math.max(1,Math.ceil(claimTerms.length*0.28)) || bundle.intent.language==='ru' && !/\p{Script=Cyrillic}/u.test(quote) ||
        bundle.intent.language==='en' && /\p{Script=Cyrillic}/u.test(quote));
    if (!safe || seen.has(phrase(text))) {rejected++;continue;}
    seen.add(phrase(text));
    claims.push({id:claims.length+1,text,evidenceId,quote,type,row,exact:!!exact,
      qualifierChanged:negated(text)!==negated(quote) ||
        conditional(quote)&&(!conditional(text)||clauseCount(text)<clauseCount(quote))});
  }
  return {claims,rejected,invalid:false};
}

export function renderWebClaims(bundle, screened, raw, verificationFailed = false) {
  const checks=strictPlannerJson(raw)?.checks;
  const decisions=new Map();
  if (Array.isArray(checks)) for (const row of checks.slice(0,24)) {
    if (!Number.isInteger(row?.id)) continue;
    decisions.set(row.id,decisions.has(row.id)?'unverified':row.status);
  }
  const counts={supported:0,partial:0,conflicting:0,contradicted:0,unverified:screened.rejected};
  const used=[], lines=[], covered=new Set();
  const conflictSources=[];
  for (const claim of screened.claims) {
    const verdict=decisions.get(claim.id);
    const hasCandidateConflict=bundle.conflicts.some(pair=>pair.includes(claim.evidenceId));
    const verbatim=claim.exact&&!hasCandidateConflict;
    const status=verbatim || verdict === 'supported' && !claim.qualifierChanged ? 'supported' :
      ['partial','conflicting','contradicted'].includes(verdict) ? verdict : 'unverified';
    counts[status]++;
    if (status==='conflicting') conflictSources.push(claim.row);
    if (status!=='supported') continue;
    used.push(claim.evidenceId);
    if (!bundle.intent.versions.length || claim.row.version) bundle.intent.facets
      .filter(aspect=>coversFacet(aspect,claim.text+' '+claim.quote)).forEach(aspect=>covered.add(aspect.id));
    const label=claim.type==='recommendation'?(bundle.intent.language==='ru'?'Рекомендация источника: ':'Source recommendation: '):
      claim.type==='forecast'?(bundle.intent.language==='ru'?'Прогноз: ':'Forecast: '):
      verbatim?(bundle.intent.language==='ru'?'По сообщению источника: ':'Source report: '):'';
    const context=bundle.intent.versions.length&&!claim.row.version ?
      (bundle.intent.language==='ru'?'Справочно, применимость к указанной версии не подтверждена: ':'Background, patch applicability unverified: ') : '';
    lines.push('- '+context+label+escaped(claim.text)+' ['+claim.row.sourceId+': '+claim.quote+']');
  }
  const gaps=bundle.intent.facets.filter(row=>!covered.has(row.id));
  const ru=bundle.intent.language==='ru';
  const unresolved=bundle.entities.filter(row=>row.status==='ambiguous');
  const heading=bundle.entities.find(row=>row.scope)?.scope;
  const limitation=bundle.limitations.some(value=>['CAPTCHA','RATE_LIMIT','ACCESS_DENIED','TIMEOUT','PROVIDER_UNAVAILABLE'].includes(value));
  const alternatives=unresolved.flatMap(row=>row.alternatives.map(option=>option.name)).slice(0,3);
  const notices=[
    unresolved.length ? (ru ? 'Уточните, о каком продукте, проекте или контексте идёт речь.' : 'Which product, project, or context did you mean?')+(alternatives.length?' '+alternatives.map(escaped).join(' / '):'') : '',
    limitation ? (ru?'Часть поисковой выдачи недоступна.':'Some search results were unavailable.') : '',
    bundle.limitations.includes('PRIVATE_QUERY') ? (ru?'Для веб-поиска не осталось безопасной публичной формулировки.':'No safe public query was available.') : '',
    (screened.invalid || verificationFailed || !lines.length) ? (ru?'По прочитанным материалам не удалось подготовить проверенный ответ.':'The pages did not yield a verified answer.') : '',
    counts.conflicting ? (ru?'Источники расходятся по части сведений.':'Sources disagree on some details.')+' '+[...new Map(conflictSources.map(row=>[row.url,row])).values()].slice(0,3).map(sourceLink).join(', ') : '',
    gaps.length && lines.length ? (ru?'Осталось подтвердить: ':'Still to verify: ')+gaps.map(row=>ru?row.label:row.id).join(', ')+'.' : ''
  ].filter(Boolean);
  if (gaps.length && !unresolved.length && !counts.conflicting && !counts.contradicted) {
    const actionable=/(?:рекомендуем\p{L}*|состав отряда|в качестве|\b(?:best|recommended)\b.{0,55}\b(?:team|build|spd|set|relics?)\b|\bbreakpoint\b)/iu;
    const excerpts=bundle.evidence.filter(row=>row.type==='page'&&row.recent&&row.fragment.length<=270&&
      row.fragment.length>=55 && !/^\s*[↑^]/u.test(row.fragment) && row.aspects.length &&
      (!bundle.intent.entities.length||bundle.intent.entities.some(name=>hasAnchor(row.fragment+' '+row.title,name))))
      .sort((left,right)=>Number(right.version)-Number(left.version) ||
        Number(actionable.test(right.fragment))-Number(actionable.test(left.fragment)) || right.relevance-left.relevance);
    const representatives=new Map();
    for(const row of excerpts){
      const key=gaps.find(aspect=>!representatives.has(aspect.id)&&coversFacet(aspect,row.fragment))?.id;
      if(representatives.size>=3)break;
      if(key)representatives.set(key,row);
    }
    if(representatives.size)notices.push(ru?'**Что пишут источники**':'**What the sources say**',
      ...[...representatives.values()].map(row=>{
        const limitation=bundle.intent.versions.length&&!row.version;
        const cite=literalPassage(row.fragment,row.fragment)?' ['+row.sourceId+': '+row.fragment+']':' '+sourceLink(row);
        return '- '+(limitation?(ru?'Применимость к указанной версии не подтверждена. ':'Patch applicability is unverified. '):'')+
          '«'+escaped(row.fragment)+'»'+cite;
      }));
  }
  if (!lines.length) {
    const candidates = [...new Map(bundle.evidence.slice(0,12).map(row=>[row.url,row])).values()].slice(0,4);
    if (candidates.length) notices.push((ru?'Найденные материалы: ':'Sources found: ')+candidates.map(row=>
      sourceLink(row)+(row.type==='snippet'?(ru?' (сниппет)':' (snippet)'):'')).join(', ')+'.');
  }
  const partial=!!(gaps.length || counts.partial || counts.unverified || counts.conflicting || counts.contradicted ||
    verificationFailed || screened.invalid || unresolved.length || limitation);
  return {text:[heading?'**'+heading.replace(/\b\w/g,letter=>letter.toUpperCase())+'**':'',...lines,...notices].filter(Boolean).join('\n\n'),
    used,counts,partial,conflicts:conflictSources.map(row=>row.evidenceId),gaps};
}
