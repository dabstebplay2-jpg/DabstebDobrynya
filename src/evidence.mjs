import { createHash } from 'node:crypto';
import { publicResultUrl } from './search.mjs';

export const MAX_SOURCES = 40;

export function storedSources(values) {
  if (!Array.isArray(values)) return [];
  return values.slice(0, MAX_SOURCES + 10).flatMap((source, index) => {
    const url = publicResultUrl(source?.url);
    if (!url) return [];
    const reference = 'S' + createHash('sha256').update(url).digest('hex').slice(0, 8);
    const statuses = ['snippet', 'read', 'short', 'unavailable', 'timeout', 'error'];
    const readStatus = statuses.includes(source.readStatus) ? source.readStatus : 'snippet';
    const excerpt = readStatus === 'read' ? String(source.excerpt || '').slice(0, 3200) : '';
    const quote = typeof source.quote === 'string' && excerpt ? source.quote.slice(0, 300) : '';
    return [{
      url, number: index + 1, reference, title: String(source.title || new URL(url).hostname).slice(0, 200),
      snippet: String(source.snippet || '').slice(0, 550), excerpt, readStatus,
      readError: String(source.readError || '').slice(0, 160),
      ...(typeof source.readCode==='string' && /^PAGE_[A-Z0-9_]{1,32}$/u.test(source.readCode) ? {readCode:source.readCode} : {}),
      published: String(source.published || '').slice(0, 10),
      ...(source.datePublished ? { datePublished: String(source.datePublished).slice(0, 10) } : {}),
      ...(source.dateModified ? { dateModified: String(source.dateModified).slice(0, 10) } : {}),
      ...(source.preferred ? { preferred: true } : {}),
      ...(source.used===true&&excerpt?{used:true}:{}),
      ...(normalizedQuote(quote).length >= 12 && normalizedQuote(excerpt).includes(normalizedQuote(quote)) ? { cited: true, quote } : {}),
      ...(source.fromContext === true ? { fromContext: true } : {})
    }];
  });
}

export function recentSources(messages) {
  const byUrl = new Map();
  for (const message of messages.toReversed()) {
    if (message.role !== 'assistant') continue;
    for (const source of storedSources(message.sources)) {
      const previous = byUrl.get(source.url);
      if (!previous || (!previous.excerpt && source.excerpt)) byUrl.set(source.url, source);
    }
  }
  return [...byUrl.values()].sort((a, b) =>
    Number(!!(b.used||b.cited)) - Number(!!(a.used||a.cited)) || Number(!!b.excerpt) - Number(!!a.excerpt) ||
    Number(!!b.preferred) - Number(!!a.preferred)).slice(0, 10);
}

export function evidenceForModel(sources, {excerptLimit = 3200, snippetLimit = 550} = {}) {
  return sources.map(({ reference, title, url, snippet, excerpt, readStatus, readError, published, datePublished, dateModified, preferred }) => ({
    reference, title, url, status: excerpt ? 'read' : readStatus === 'read' ? 'snippet' : readStatus,
    ...(excerpt ? {excerpt:excerpt.slice(0,excerptLimit)} : {snippet:snippet.slice(0,snippetLimit), ...(readError ? { readError } : {})}),
    ...(published ? { indexedPublicationDate:published } : {}),
    ...(datePublished ? { datePublished } : {}),
    ...(dateModified ? { dateModified } : {}),
    ...(preferred ? { preferredByRequest: true } : {})
  }));
}

const normalizedQuote = text => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

export function literalPassage(excerpt, value) {
  if (typeof value !== 'string') return '';
  const passage = value.trim().replace(/^["«“]|["»”]$/g, '');
  const literal = normalizedQuote(passage);
  return excerpt && literal.length >= 12 && passage.length <= 300 && !/[\[\]]/.test(passage) &&
    normalizedQuote(excerpt).includes(literal) ? passage : '';
}

export function mapProse(content, transform) {
  let fence;
  return content.split('\n').map(line => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (marker && !fence) {
      fence = marker[1];
      return line;
    }
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      return line;
    }
    return transform(line);
  }).join('\n');
}

export function sanitizeResearchDraft(content, evidence = new Map()) {
  // Only the server adds references to research answers. Keep link labels and preserve code.
  const links = /(`+)(?=[^`])(.+?)\1(?!`)|!?\[([^\]\n]*)\]\(<?(?:https?:|\/\/)(?:[^\s<>()]|\([^()\n]*\))+>?(?:[ \t]+["'][^"']*["'])?\)|[ \t]*\[[SС][a-f\d]{8}(?::[^\]]*)?\]|[ \t]*\[\d{1,2}\](?![(:])|<?(?:https?:\/\/|\/\/|www\.)[^\s<>]+>?/gi;
  return mapProse(content, line => {
    if (/^ {0,3}\[[^\]]+\]:\s*<?(?:https?:\/\/|\/\/)/i.test(line)) return '';
    // Remove the quotation treatment from unsourced excerpts. Verified quotations are added after review.
    const prose = line.replace(/^ {0,3}(?:>\s*)+(.*)/, (_, quote) =>
      quote.replace(/^[«“"]|[»”"]$/g,'') + (quote ? ' *(дословность не сверена)*' : ''));
    return prose.replace(links, (match, code, _body, label) => code ? match : (label || '').replace(/^[SС][a-f\d]{8}$/i, ''))
      .replace(/(`+)(?=[^`])(.+?)\1(?!`)|(:\s*)(?:«([^»]+)»|“([^”]+)”|"([^"]+)")/g,
        (match, code, _body, prefix, russian, curly, straight) => {
          if (code) return match;
          const quote = russian || curly || straight;
          if (quote.length < 12 || [...evidence.values()].some(source=>literalPassage(source.excerpt,quote))) return match;
          return prefix + quote + ' *(дословность не сверена)*';
        });
  });
}

export function sourceLink(source) {
  const title = source.title?.replace(/[\\\[\]`*_|<>]/g, ' ').replace(/\s+/g, ' ').trim() || new URL(source.url).hostname;
  const href = source.url.replace(/[()]/g, char => char === '(' ? '%28' : '%29');
  return `[${title}](${href})`;
}

export function referencedPages(content, evidence) {
  const pages = new Set();
  mapProse(content,line => {
    for (const match of line.matchAll(/(`+)(?=[^`])(.+?)\1(?!`)|\[(S[a-f\d]{8})(?::[^\]]*)?\]/gi)) {
      if (!match[3]) continue;
      const source = evidence.get('S'+match[3].slice(1).toLowerCase());
      if (source?.excerpt) pages.add(source);
    }
    return line;
  });
  return [...pages];
}

export function validateCitations(content, evidence) {
  const cited = new Map();
  const replaceCitation = (_, id, quote) => {
    const key = 'S' + id.slice(1).toLowerCase();
    const source = evidence.get(key);
    const passage = literalPassage(source?.excerpt, quote);
    if (!passage) return '';
    if (!cited.has(key)) cited.set(key, passage);
    return `[${key}]`;
  };
  const text = mapProse(content, line => line.replace(/(`+)(?=[^`])(.+?)\1(?!`)|([ \t]*)\[(S[a-f0-9]{8})(?::\s*([^\]]*))?\](?!\()|[ \t]*\[S[a-f0-9]{8}:[^\]]*$/gi,
      (match, code, _codeText, space, id, quote) => {
        if (code) return match;
        const link = id ? replaceCitation(match, id, quote) : '';
        return link ? space + link : '';
      }));
  return { text, cited };
}
