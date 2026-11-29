const chartFences = new Set(['dabi-chart','chart','chart-json','json-chart']);
const fileFences = new Set(['dabi-file','aether-file']);
const fileLabels = Object.freeze({
  txt:'Текст',md:'Markdown',csv:'CSV',tsv:'TSV',json:'JSON',html:'HTML',htm:'HTML',
  css:'CSS',js:'JavaScript',mjs:'JavaScript',ts:'TypeScript',xml:'XML',svg:'SVG',yaml:'YAML',yml:'YAML'
});
const windowsDevice = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu;

export const isResponseFileFence = info => fileFences.has(String(info||'').trim().split(/\s/u,1)[0].toLowerCase());

export function responseFenceClosed(raw) {
  const opening=raw.match(/^ {0,3}(`{3,}|~{3,})/u)?.[1];
  if(!opening)return false;
  const last=raw.trimEnd().split(/\r?\n/u).at(-1)?.trim();
  return last?.length>=opening.length&&[...last].every(character=>character===opening[0]);
}

export function normalizeChart(input) {
  const type = input?.type || input?.chartType;
  if (!['bar','line','pie'].includes(type)||!Array.isArray(input.data)||!input.data.length||input.data.length>40) return null;
  const data = [];
  for (const [index, item] of input.data.entries()) {
    const label = item?.label??item?.x??item?.name??index+1;
    const raw = item?.value??item?.y;
    const value = typeof raw==='string' && raw.trim() ? Number(raw) : raw;
    if (!item || !['string','number'].includes(typeof label) || !Number.isFinite(value) ||
      Math.abs(value)>1e100 || (type==='pie'&&value<0)) return null;
    data.push({label:String(label).slice(0,120),value});
  }
  if (type==='pie'&&!data.some(point=>point.value>0)) return null;
  return {
    type,data,title:typeof input.title==='string' ? input.title.slice(0,160) : 'График',
    unit:typeof input.unit==='string' ? input.unit.slice(0,40) : ''
  };
}

export function decodeResponseBlock(language, source) {
  if (!chartFences.has(language) && !fileFences.has(language) && language!=='dabi') return null;
  let item;
  try { item=JSON.parse(source); } catch { return null; }
  if (chartFences.has(language) || item?.type==='chart'&&language==='dabi') {
    const chart = normalizeChart(language==='dabi'?item.chart:item);
    return chart ? {type:'chart',chart} : null;
  }
  if (fileFences.has(language) || item?.type==='file'&&language==='dabi') {
    const {filename,content} = item||{};
    const extension=typeof filename==='string'&&filename.split('.').at(-1)?.toLowerCase();
    const format=Object.hasOwn(fileLabels,extension)?fileLabels[extension]:null;
    if (format&&/^[\p{L}\p{N}_-][\p{L}\p{N} ._-]{0,77}\.[a-z0-9]{1,8}$/iu.test(filename)&&!windowsDevice.test(filename)&&
        typeof content==='string'&&content.length<=100000) return {type:'file',filename,content,format};
  }
  return null;
}
