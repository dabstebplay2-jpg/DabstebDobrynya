import { adapterFor } from './providers.mjs';
import {taskFields,billingFields} from './context-manager.mjs';

const field = (key, label, min, max, step, defaultValue=null) => ({key,label,min,max,step,defaultValue});
const sampling = [
  field('temperature','Temperature',0,2,0.01),
  field('top_p','Top P',0,1,0.01),
  field('top_k','Top K',0,1000,1),
  field('min_p','Min P',0,1,0.01),
  field('repeat_penalty','Repeat penalty',0,3,0.01),
  field('presence_penalty','Presence penalty',-2,2,0.01),
  field('frequency_penalty','Frequency penalty',-2,2,0.01),
  field('seed','Seed',0,2147483647,1)
];
const geminiFields = {temperature:'temperature',top_p:'topP',top_k:'topK'};

export const settingsKey = (kind, id, model) => JSON.stringify([kind,id||'',model]);
export const defaultGenerationTimeout = provider =>
  ['ollama','llamacpp'].includes(adapterFor(provider))?600:provider?.timeoutSeconds||300;

export function modelSettingsSchema(provider, info) {
  if (info.capabilities?.text===false) return [];
  const adapter = adapterFor(provider), advertised = info.parameters || [];
  const fields = sampling.filter(({key}) => {
    if (adapter==='ollama'||adapter==='llamacpp') return true;
    if (adapter==='gemini') return info.sampling?.includes(geminiFields[key]);
    return ['polza','openai'].includes(adapter) && advertised.includes(key);
  });
  if (adapter==='ollama') {
    fields.push(field('contextWindow','Контекстное окно',128,info.contextWindow || 262144,1));
  }
  if (adapter==='ollama'||adapter==='llamacpp'||adapter==='anthropic'||adapter==='gemini'||
      advertised.includes('max_completion_tokens')||advertised.includes('max_tokens')||
      (adapter==='openai'&&new URL(provider.baseUrl).hostname==='api.openai.com')) {
    const min = adapter==='anthropic'&&info.reasoning?.control==='thinking'?1025:1;
    fields.push(field('maxOutput','Лимит вывода, токенов',min,Math.min(info.maxOutput || 262144,
      adapter==='llamacpp' && info.runtimeContext ? Math.floor(info.runtimeContext/2) : Infinity),1));
  }
  if (info.reasoning?.modes.length>1) {
    fields.push({key:'reasoningMode',label:'Уровень / политика мышления по умолчанию',choices:[...info.reasoning.modes,...(info.reasoning.automatic?['dabi_auto']:[])],defaultValue:'auto'});
  }
  fields.push(field('generationTimeoutSeconds','Тайм-аут генерации, с',1,1800,1,defaultGenerationTimeout(provider)),
    field('streamIdleSeconds','Пауза потока, с (0 — выкл.)',0,1800,1,0));
  if (info.reasoning?.adaptive) {
    fields.push({key:'thinkingMode',label:'Адаптивное мышление по умолчанию',choices:['auto','adaptive',...(info.reasoning.off?['none']:[])],defaultValue:'auto'});
  }
  if (info.reasoning?.budget) {
    const {min,max}=info.reasoning.budget;
    fields.push(field('reasoningBudget','Бюджет мышления по умолчанию, токены',min,max,1));
  }
  if (['ollama','llamacpp'].includes(adapter)&&info.capabilities?.tools!==false) {
    fields.push({key:'tools',label:'Структурированные вызовы инструментов',choices:['enabled','disabled'],defaultValue:'enabled'});
  }
  fields.push({key:'instructions',label:'Дополнительные инструкции',maxLength:5000});
  fields.push(...taskFields,...(['ollama','llamacpp'].includes(adapter)?[]:billingFields));
  return fields;
}

export function cleanModelSettings(input, schema) {
  const result = {};
  for (const spec of schema) {
    const value = input?.[spec.key];
    if (spec.choices?.includes(value)) result[spec.key] = value;
    else if (spec.maxLength && typeof value==='string' && value.trim()) result[spec.key] = value.trim().slice(0,spec.maxLength);
    else if (typeof value==='number' && Number.isFinite(value) && value>=spec.min && value<=spec.max &&
      (spec.step!==1||Number.isInteger(value))) result[spec.key] = value;
  }
  return result;
}

export function applyModelSettings(payload, settings, provider, info) {
  const adapter = adapterFor(provider);
  const wire = Object.fromEntries(sampling.map(({key})=>key)
    .filter(key=>settings[key]!==undefined).map(key=>[key,settings[key]]));
  if (adapter==='ollama') {
    Object.assign(payload.options,wire);
    if (settings.contextWindow) payload.options.num_ctx = settings.contextWindow;
    if (settings.maxOutput) payload.options.num_predict = settings.maxOutput;
    return;
  }
  if (adapter==='gemini') {
    payload.sampling = Object.fromEntries(Object.entries(wire).map(([key,value])=>[geminiFields[key],value]));
  } else Object.assign(payload,wire);
  if (settings.maxOutput) {
    if (adapter==='openai'||adapter==='polza') {
      const parameters = info.parameters || [];
      const currentName = new URL(provider.baseUrl).hostname==='api.openai.com' ||
        parameters.includes('max_completion_tokens') || !parameters.includes('max_tokens');
      payload[currentName?'max_completion_tokens':'max_tokens'] = settings.maxOutput;
    } else if (adapter==='anthropic') {
      payload.totalOutputTokens = settings.maxOutput;
      if (payload.thinking?.budget_tokens) {
        payload.thinking = {...payload.thinking,budget_tokens:Math.min(payload.thinking.budget_tokens,settings.maxOutput-1)};
      }
    } else payload.outputTokens = settings.maxOutput;
  }
}
