// The model chooses whether to search and what to search for. The server alone
// enforces the per-answer query budget and executes the selected tool.
export const MAX_SEARCH_QUERIES=20;
export const queryLimit = value => Math.max(0, Math.min(MAX_SEARCH_QUERIES, Number.isFinite(Number(value)) ? Math.floor(Number(value)) : 3));

export function searchTool(remaining, agentic=false) {
  return {
    type: 'function',
    function: {
      name: 'web_search',
      description: agentic?`Search the public web using your own queries. Batch independent queries. ${remaining} distinct queries remain. If evidence is insufficient, narrow the next query to what is missing.`:
        `Search the web when asked, including agreement to an earlier offer to look something up, or when current or uncertain facts need checking. Up to ${remaining} distinct queries remain. Match the latest topic. For fact checks, target known primary sources with a site: filter.`,
      parameters: {
        type: 'object',
        properties: {
          queries: { type: 'array', description: 'Short distinct search queries. Preserve unfamiliar names and versions. The runtime executes only the remaining number of unique queries.', items: { type: 'string' }, minItems: 1, maxItems: 10 },
          purpose: { type: 'string', description: 'Why searching is useful; short explanation, in the user language.' },
          preferredDomains: { type: 'array', items: { type: 'string' }, description: 'Domains of primary sources explicitly requested by the user or known to publish the original material.' },
          freshnessDays: { type: 'integer', minimum: 1, maximum: 365, description: 'Requested age in days for time-sensitive news. Omit for general research.' },
          ...(agentic?{language:{type:'string',maxLength:16,pattern:'^(?:all|[a-z]{2,3}(?:-[A-Za-z]{2,4})?)$'},
            maxResults:{type:'integer',minimum:1,maximum:10},readTopResults:{type:'boolean',description:'Read top results automatically unless false.'}}:{})
        },
        required: ['queries']
      }
    }
  };
}

export function readSourcesTool(agentic=false) {
  return { type:'function', function:{ name:'read_sources',
    description:agentic?'Read public pages by source ID or public URL in a batch. Use focus to find relevant passages, or offset for the next section.':
      'Read pages or retrieve a focused excerpt of a previously read page by its reference. No new search query is issued.',
    parameters:{type:'object',properties:{references:{type:'array',minItems:1,maxItems:6,items:{type:'string'}},
      focus:{type:'string',maxLength:180,description:'Terms or heading for the section to retrieve'},
      ...(agentic?{offset:{type:'integer',minimum:0,maximum:179999}}:{})},required:['references']} } };
}

export function publishSectionTool() {
  return { type:'function', function:{ name:'publish_section',
    description:'For long research only: submit a self-contained section for fact review before further searches. Only supported facts can be shown in the chat. Do not repeat published material in the ending.',
    parameters:{type:'object',properties:{title:{type:'string'},draft:{type:'string'}},required:['title','draft']} } };
}

export function parseToolArguments(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string') return {};
  try { return JSON.parse(value); } catch { return {}; }
}

export function reserveQueries(args, remaining, seen) {
  const raw = parseToolArguments(args);
  const values = Array.isArray(raw.queries) ? raw.queries : typeof raw.query === 'string' ? [raw.query] : [];
  const allocated = [], skipped = [];
  for (const value of values.slice(0, 40)) {
    const query = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 350) : '';
    if (!query) continue;
    const key = query.toLocaleLowerCase();
    if (seen.has(key)) { skipped.push(query); continue; }
    if (allocated.length >= remaining) { skipped.push(query); continue; }
    seen.add(key);
    allocated.push(query);
  }
  return { queries: allocated, skipped, purpose: String(raw.purpose || '').slice(0, 220) };
}

// OpenAI-compatible APIs stream tool_calls as partial function-name/argument fragments.
export class ToolCallCollector {
  constructor() { this.map = new Map(); this.ollama = new Map(); }
  pushOpenAI(parts) {
    for (const [position, part] of (parts || []).entries()) {
      const i = Number.isInteger(part.index) ? part.index : position;
      const v = this.map.get(i) || { id: '', type: 'function', function: { name: '' } };
      if (part.id) {
        if (v.id&&v.id!==part.id) v.invalid=true;
        else v.id=part.id;
      }
      if (part.function?.name) v.function.name += part.function.name;
      const args = part.function?.arguments;
      addArguments(v,args);
      this.map.set(i, v);
    }
  }
  pushOllama(parts) {
    for (const part of parts || []) {
      let i = part.function?.index ?? part.index;
      if (!Number.isInteger(i)) { i=this.ollama.size; while(this.ollama.has(i)) i++; }
      const v = this.ollama.get(i)||{id:part.id,type:'function',function:{name:''}};
      if (part.function?.name) {
        if (v.function.name&&v.function.name!==part.function.name) v.invalid=true;
        else v.function.name=part.function.name;
      }
      addArguments(v,part.function?.arguments,true);
      this.ollama.set(i,v);
    }
  }
  finish(kind) {
    const calls = kind === 'ollama' ? this.ollama : this.map;
    return [...calls.entries()].sort(([a], [b]) => a - b).map(([, value]) => value);
  }
}

function addArguments(call,next,snapshots=false) {
  if (next===undefined||next==='') return;
  const previous=call.function.arguments;
  if (previous===undefined) call.function.arguments=next;
  else if (snapshots&&JSON.stringify(previous)===JSON.stringify(next)) return;
  else if (typeof previous==='string'&&typeof next==='string') call.function.arguments+=next;
  else call.invalid=true;
}

export function strictPlannerJson(value) {
  const text = String(value||'').trim();
  const fenced = text.match(/^~~~(?:json)?\s*\n([\s\S]*?)\n~~~$/i) ||
    text.match(/^\x60{3}(?:json)?\s*\n([\s\S]*?)\n\x60{3}$/i);
  try { return JSON.parse(fenced?.[1]??text); } catch { return undefined; }
}

export function toolCallingUnsupported(message, status) {
  return [400, 404, 422, 501].includes(status) &&
    /\b(?:tools?|tool_choice|function[ _-]?call(?:ing|s)?|functions)\b/i.test(String(message));
}

export function extractPlannerJson(value) {
  const text = String(value || '').trim().replace(/^```(?:json)?\s*/i,'').replace(/```$/,'').trim();
  try { return JSON.parse(text); } catch { /* recover JSON surrounded by model prose */ }
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

export function imageSearchTool() {
  return {
    type:'function',
    function:{
      name:'image_search',
      description:'Find a relevant illustration through the configured SearXNG image search. Uses ONE internet-search request from the same remaining query budget. Only call when an image adds real value, not for ordinary greetings or text questions.',
      parameters:{type:'object',properties:{query:{type:'string',description:'Focused query for a single relevant image'}},required:['query']}
    }
  };
}
