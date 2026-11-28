export const effortNames = Object.freeze({
  auto:'По умолчанию', dabi_auto:'Авто', none:'Выкл', on:'Вкл', adaptive:'Адаптивно',
  minimal:'Минимальное', low:'Низкое', medium:'Среднее', high:'Высокое', xhigh:'Очень высокое', max:'Максимальное'
});

const named = ['minimal','low','medium','high','xhigh','max'];
const systemModes = ['auto','dabi_auto','none','on','adaptive'];
const allModes = [...systemModes,...named];
const choiceKeys = ['reasoningMode','thinkingMode','reasoningBudget'];
const adapterControls = {
  ollama:['ollama'], openai:['reasoning_effort','reasoning','enable_thinking','thinking'],
  polza:['reasoning','polza_adaptive'], anthropic:['thinking','anthropic_effort'],
  gemini:['gemini_level','gemini_budget'], llamacpp:['reasoning_effort']
};

const integer = value => Number.isSafeInteger(value);
const record = value => value && typeof value==='object' && !Array.isArray(value);
const tokenCount = value => integer(value)&&value>=0&&value<=1_048_576;

export function cleanReasoningBudget(value) {
  if (!record(value) || !tokenCount(value.min) || !tokenCount(value.max) || value.max<value.min) return undefined;
  const defaultValue = tokenCount(value.default)&&value.default>=value.min&&value.default<=value.max ? value.default : undefined;
  return {min:value.min,max:value.max,...(defaultValue!==undefined?{default:defaultValue}:{})};
}

export function cleanReasoningChoice(input) {
  if (!record(input)) return {};
  const choice = {};
  if (allModes.includes(input.reasoningMode)) choice.reasoningMode=input.reasoningMode;
  if (['auto','none','adaptive'].includes(input.thinkingMode)) choice.thinkingMode=input.thinkingMode;
  if (tokenCount(input.reasoningBudget)) choice.reasoningBudget=input.reasoningBudget;
  return choice;
}

export function cleanChatReasoning(input) {
  if (!record(input)) return undefined;
  const result = {};
  for (const [key,value] of Object.entries(input).slice(0,100)) {
    if (key.length>1120) continue;
    let parsed;
    try { parsed=JSON.parse(key); } catch { continue; }
    if (!Array.isArray(parsed)||parsed.length!==3||!['api','ollama'].includes(parsed[0])||
        parsed.some(part=>typeof part!=='string')||JSON.stringify(parsed)!==key) continue;
    const choice = cleanReasoningChoice(value);
    if (Object.keys(choice).length) result[key]=choice;
  }
  return Object.keys(result).length ? result : undefined;
}

// Only metadata or an explicitly confirmed per-model configuration can supply a budget.
export function catalogReasoning(raw, adapter, previous) {
  const {top_provider:top={},capabilities={},details={}}=raw;
  const advertised=raw.reasoning||{};
  const thinking=raw.thinking||{};
  const fromAPI=reasoning=>({...previous,...reasoning,source:'provider_metadata'});
  if (adapter==='ollama') {
    if (Array.isArray(thinking.values)||Array.isArray(thinking.supported_values)) {
      const values=(thinking.values??thinking.supported_values).map(value=>value===true?'on':value===false?'none':value);
      const modes=values.filter(mode=>['on','none',...named].includes(mode));
      if (modes.length===1&&modes[0]==='none') return fromAPI({control:'off',modes:[]});
      const defaultMode=thinking.default===true?'on':thinking.default===false?'none':thinking.default;
      return fromAPI({control:modes.length?'ollama':null,modes,default:defaultMode});
    }
    if (Array.isArray(raw.capabilities)) {
      if (!raw.capabilities.includes('thinking')) return fromAPI({control:'off',modes:[]});
      const family=typeof details?.family==='string'?details.family.toLowerCase():'';
      if (family==='gptoss'||family==='gpt-oss') return {...previous,control:'ollama',modes:['low','medium','high'],default:'medium',source:'provider_registry'};
      if (['qwen3','qwen3moe','qwen35','qwen35moe','qwen3.5'].includes(family))
        return {...previous,control:'ollama',modes:['none','on'],source:'provider_registry'};
      // Older versions expose a generic flag. It does not prove that a model accepts Off.
      return {...previous,control:null,modes:[],legacyControl:'ollama',legacyModes:previous.modes};
    }
    return previous;
  }
  const budget=cleanReasoningBudget(advertised.budget??thinking.budget);
  if (adapter==='anthropic') {
    const types=capabilities.thinking?.types;
    const supported = value => value===true||value?.supported===true;
    if (supported(types?.adaptive)) {
      return fromAPI({control:'anthropic_effort',modes:[...previous.modes.filter(mode=>named.includes(mode))],
        adaptive:true,off:types?.disabled!==undefined&&supported(types.disabled),default:advertised.default});
    }
    if (supported(types?.enabled)) return fromAPI({control:'thinking',modes:[],budget:budget??cleanReasoningBudget(types.enabled.budget),
      off:types?.disabled!==undefined&&supported(types.disabled)});
  }
  if (adapter==='gemini') {
    const levels=thinking.levels??advertised.levels;
    if (Array.isArray(levels)) return fromAPI({control:'gemini_level',modes:levels.map(mode=>String(mode).toLowerCase()),default:advertised.default});
    if (budget) return fromAPI({control:'gemini_budget',modes:[],budget,off:budget.min===0});
  }
  if (adapter==='polza') {
    const adaptive=top.reasoning?.adaptive===true||advertised.adaptive===true;
    if (adaptive) return fromAPI({control:'polza_adaptive',adaptive:true,off:previous.modes.includes('none'),
      modes:previous.modes.filter(mode=>['low','medium','high','max'].includes(mode)),default:advertised.default});
    if (previous.control==='reasoning') return fromAPI({...previous,inferredWire:!advertised.control,budget,default:top.capabilities?.reasoning_effort?.default??advertised.default,
      toggle:top.capabilities?.reasoning_toggle===true||
        top.capabilities?.reasoning_toggle?.supported===true||top.capabilities?.reasoning_toggle?.status==='supported'});
  }
  if (previous.control==='off'||raw.thinking===false||capabilities.reasoning===false||advertised.supported===false)
    return fromAPI({control:'off',modes:[]});
  if (previous.control && (previous.modes.length||budget)) {
    const parameters=Array.isArray(raw.supported_parameters)?raw.supported_parameters:[];
    const explicitWire=advertised.control|| (parameters.includes('reasoning_effort')?'reasoning_effort':parameters.includes('reasoning')?'reasoning':null);
    const inferredWire=adapter==='openai'&&!explicitWire;
    return fromAPI({control:explicitWire||previous.control,inferredWire,modes:previous.modes,budget,default:advertised.default});
  }
  return previous;
}

function providerRegistry(adapter, origin, model) {
  if (adapter==='polza'&&['https://api.polza.ai','https://polza.ai'].includes(origin)&&
      ['anthropic/claude-opus-4.7','anthropic/claude-opus-4.6'].includes(model))
    return {control:'polza_adaptive',adaptive:true,source:'provider_registry'};
  if (adapter==='openai'&&origin==='https://api.openai.com'&&['gpt-5','gpt-5-mini','gpt-5-nano'].includes(model))
    return {control:'reasoning_effort',modes:['minimal','low','medium','high'],default:'medium',source:'provider_registry'};
  if (adapter==='gemini'&&origin==='https://generativelanguage.googleapis.com') {
    const entry={
      'gemini-2.5-flash':{control:'gemini_budget',budget:{min:0,max:24576},off:true},
      'gemini-2.5-flash-lite':{control:'gemini_budget',budget:{min:512,max:24576},off:true},
      'gemini-2.5-pro':{control:'gemini_budget',budget:{min:128,max:32768}},
      'gemini-3-pro-preview':{control:'gemini_level',modes:['low','high'],default:'high'},
      'gemini-3-flash-preview':{control:'gemini_level',modes:['minimal','low','medium','high'],default:'high'}
    };
    if (Object.hasOwn(entry,model)) return {...entry[model],source:'provider_registry'};
  }
  return null;
}

export function reasoningCapability({adapter,baseUrl,model,detail,saved,manual,legacy,reasoningSupported}) {
  let origin;
  try { origin=new URL(baseUrl).origin; } catch {}
  const explicit = [detail,saved].find(item=>item?.source==='provider_metadata');
  const documented = [detail,saved].find(item=>item?.source==='provider_registry') || providerRegistry(adapter,origin,model);
  const user = manual?.control || manual?.modes || manual?.budget || manual?.adaptive ? manual : legacy;
  const candidate = explicit || documented || (user && {...user,source:'user_configuration'});
  let control=candidate?.control??legacy?.control;
  if (candidate?.inferredWire) control=documented?.control||(legacy?.configured ? legacy.control : control);
  if (!adapterControls[adapter]?.includes(control)) control = null;
  const unsupported = candidate?.control==='off'||(!candidate&&reasoningSupported===false);
  const rawModes = control ? candidate.modes??[] : [];
  const allowedLevels = control==='gemini_level'?named.slice(0,4):control==='polza_adaptive'?['low','medium','high','max']:named;
  const levels = ['thinking','gemini_budget','enable_thinking'].includes(control) ? [] : allowedLevels.filter(mode=>rawModes.includes(mode));
  const adaptive = control==='anthropic_effort'||control==='polza_adaptive';
  const budget = ['thinking','gemini_budget','reasoning'].includes(control) ? cleanReasoningBudget(candidate?.budget) : undefined;
  const off = !!(control&&(candidate.off===true||rawModes.includes('none')||budget?.min===0));
  const on = !!(control&&!adaptive&&(!['thinking','gemini_budget'].includes(control)||budget)&&
    (['ollama','enable_thinking'].includes(control)?rawModes.includes('on'):control==='reasoning'&&candidate.toggle===true));
  const modes = [...(off?['none']:[]),...(on?['on']:[]),...levels];
  const available = !!(modes.length||adaptive||budget);
  const defaultMode = modes.includes(candidate?.default) ? candidate.default : undefined;
  const automatic = on||levels.length>0||off&&adaptive;
  return {control,supported:available?true:unsupported?false:null,source:candidate?.source??'unknown',
    kind:adaptive?'adaptive':budget?'budget':levels.length?'levels':available?'toggle':unsupported?'unsupported':'unknown',
    levels,off,on,adaptive,budget,default:defaultMode,automatic,
    modes:['auto',...(adaptive?['adaptive']:[]),...modes]};
}

export function validReasoningChoice(choice, capability) {
  if (!capability || !record(choice)) return false;
  const clean=cleanReasoningChoice(choice);
  return Object.keys(choice).every(key=>choiceKeys.includes(key)&&clean[key]===choice[key]) &&
    (clean.reasoningMode===undefined||capability.modes.includes(clean.reasoningMode)||clean.reasoningMode==='dabi_auto'&&capability.automatic) &&
    (clean.thinkingMode===undefined||capability.adaptive&&(clean.thinkingMode!=='none'||capability.off)) &&
    (clean.reasoningBudget===undefined||capability.budget&&clean.reasoningBudget>=capability.budget.min&&clean.reasoningBudget<=capability.budget.max);
}

export function currentReasoning(chatChoice, profile, capability) {
  if (chatChoice&&validReasoningChoice(chatChoice,capability)) return chatChoice;
  const saved=cleanReasoningChoice(profile);
  return Object.fromEntries(Object.entries(saved).filter(([key,value])=>validReasoningChoice({[key]:value},capability)));
}

function autoMode(capability, latest, task) {
  const content = typeof latest?.content==='string'?latest.content.trim():'';
  const simple = !task&&!latest?.attachments?.length&&/^(?:привет(?:ик)?|здравствуй(?:те)?|спасибо(?: большое)?|благодарю|как дела|добрый (?:день|вечер)|доброе утро|hello|hi|hey|thanks|thank you)(?:[\s.,!?]+(?:как дела|how are you))?[\s.,!?]*$/iu.test(content);
  const complex = task||latest?.attachments?.length||content.length>=750||
    /(?:программ|реализуй|отлад|рефактор|вычисл|уравн|докажи|сравни|исследуй|проанализируй|подробный анализ|\b(?:debug|implement|refactor|proof|analy[sz]e|research|derive)\b)/iu.test(content);
  if (simple) return capability.off?'none':capability.levels[0]||'auto';
  if (complex) return [...capability.levels].reverse().find(mode=>!['max','xhigh'].includes(mode))||
    capability.levels[0]||(capability.on?'on':capability.adaptive?'adaptive':'auto');
  return 'auto';
}

export function resolveReasoning(capability, choice, latest, task=false) {
  const chosen = currentReasoning(choice,{},capability);
  let mode = chosen.reasoningMode||'auto';
  if (mode==='dabi_auto') mode=autoMode(capability,latest,task);
  if (mode==='none'||chosen.thinkingMode==='none') return {mode:'none'};
  const effort = capability.levels.includes(mode)?mode:undefined;
  const budget = chosen.reasoningBudget;
  if (capability.adaptive && (effort||mode==='adaptive'||chosen.thinkingMode==='adaptive'))
    return {mode,effort,adaptive:true};
  return {mode:budget===0&&capability.off?'none':mode,effort,budget};
}

// The caller also handles legacy stored settings and provider-specific payload preparation.
export function resolvedParameters(control, setting, legacyParameters, adapter) {
  const {mode,effort,adaptive,budget}=setting;
  if (adaptive) {
    if (control==='anthropic_effort') return {thinking:{type:'adaptive'},...(effort?{output_config:{effort}}:{})};
    if (control==='polza_adaptive') return {reasoning:{type:'adaptive',...(effort?{effort_level:effort}:{})}};
  }
  if (mode==='none'&&control==='reasoning'&&adapter==='polza') return {reasoning:{enabled:false}};
  if (mode==='on'&&control==='reasoning') return {reasoning:{enabled:true}};
  if (budget!==undefined) {
    if (control==='gemini_budget') return {thinkingConfig:{thinkingBudget:budget,includeThoughts:budget!==0}};
    if (control==='thinking') return budget ? {thinking:{type:'enabled',budget_tokens:budget}} : {thinking:{type:'disabled'}};
    if (control==='reasoning') return {reasoning:{max_tokens:budget,...(effort?{effort}:{})}};
  }
  return legacyParameters(control,mode);
}

export const capabilityControlsFor = adapter => [...(adapterControls[adapter]||[]),'off'];
