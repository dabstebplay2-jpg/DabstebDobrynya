import {catalogReasoning,reasoningCapability,cleanReasoningBudget} from './model-control.mjs';

export const ADAPTERS = ['openai', 'polza', 'anthropic', 'gemini', 'ollama', 'llamacpp'];
export const REASONING_CONTROLS = ['auto','off','reasoning_effort','reasoning','polza_adaptive','thinking','enable_thinking','anthropic_effort','gemini_level','gemini_budget','ollama'];
export const REASONING_MODES = ['none','minimal','low','medium','high','xhigh','max','on'];
export const CAPABILITIES = ['text','imageInput','imageOutput','audioInput','audioOutput','videoInput','videoOutput','tools','reasoning'];

export const cleanModels = value => [...new Set((Array.isArray(value) ? value : String(value || '').split(/[\n,]+/))
  .filter(item => typeof item === 'string').map(item => item.trim()).filter(item => item && item.length <= 500))];
const modesOf = value => cleanModels(value).filter(mode => REASONING_MODES.includes(mode));
const supported = value => typeof value === 'boolean' ? value : typeof value?.supported === 'boolean' ? value.supported : null;
const firstKnown = (...values) => values.find(value => value !== undefined && value !== null) ?? null;
const tokens = value => Number.isSafeInteger(value) && value > 0 ? value : null;
const listOrNull = value => Array.isArray(value) ? value : null;

export function adapterFor(connection) {
  if (ADAPTERS.includes(connection?.adapter)) return connection.adapter;
  try {
    if (['polza.ai','api.polza.ai'].includes(new URL(connection.baseUrl).hostname)) return 'polza';
  } catch {}
  return 'openai';
}

export function endpoint(base, path) {
  const url = new URL(base);
  url.hash = '';
  url.pathname = url.pathname.replace(/\/$/, '') + path;
  return url.href;
}

export function providerBaseUrl(value, adapter) {
  const url = typeof value==='string' && URL.canParse(value) ? new URL(value) : null;
  if (!url || !['http:','https:'].includes(url.protocol) || url.username || url.password)
    throw Error('Требуется HTTP(S) URL без логина и пароля.');
  if (adapter==='llamacpp') return llamaBaseUrl(url.href);
  url.hash = '';
  if (!url.search) url.search = '';
  if (url.pathname !== '/' && !url.pathname.endsWith('//')) url.pathname = url.pathname.replace(/\/$/u, '');
  return url.pathname==='/'&&!url.search ? url.origin : url.href;
}

const authorizationHeader = adapter => adapter==='anthropic' ? 'x-api-key' : adapter==='gemini' ? 'x-goog-api-key' : 'Authorization';

export function providerBoundary(provider) {
  const adapter = adapterFor(provider);
  const header = authorizationHeader(adapter);
  return JSON.stringify([endpoint(provider.baseUrl,''),adapter,header,header==='Authorization'?'Bearer':null]);
}

export function providerApiKey(value) {
  if(value!=null&&typeof value!=='string')throw Error('Введите API-ключ в текстовом виде.');
  const key=value?.trim()||'';
  if(/[^\x20-\x7e\xa0-\xff]/u.test(key))throw Error('API-ключ содержит недопустимые символы.');
  return key;
}

export function llamaBaseUrl(base) {
  const url = new URL(base);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Error('Укажите HTTP(S) адрес llama-server без учётных данных, параметров и фрагмента.');
  }
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith('/v1') ? path : path + '/v1';
  return url.href;
}

export function llamaServerEndpoint(provider,path) {
  const url = new URL(provider.baseUrl);
  url.pathname = url.pathname.replace(/\/v1\/?$/, '') + path;
  return url;
}

export async function checkProvider(provider, {fetcher=fetch,signal=AbortSignal.timeout(6500)}={}) {
  if (adapterFor(provider)==='llamacpp') {
    const response = await fetcher(llamaServerEndpoint(provider,'/health'),
      {headers:headersFor(provider),signal,redirect:'error'});
    // A proxy may expose only the OpenAI API.
    if (![404,405].includes(response.status)) {
      if (response.status===503) throw Error('llama-server ещё загружает модель или временно недоступен (HTTP 503).');
      if (!response.ok) throw Error('Проверка llama-server · HTTP '+response.status);
      if ((await response.json().catch(()=>null))?.status!=='ok') throw Error('llama-server вернул неизвестный статус готовности.');
    }
  }
  return fetchCatalog(provider,{fetcher,signal});
}

export function headersFor(provider) {
  const headers = {'Content-Type':'application/json'};
  const adapter = adapterFor(provider);
  if (adapter==='anthropic') headers['anthropic-version'] = '2023-06-01';
  const apiKey=providerApiKey(provider?.apiKey);
  if (apiKey) {
    const header = authorizationHeader(adapter);
    headers[header] = header==='Authorization' ? 'Bearer '+apiKey : apiKey;
  }
  return headers;
}

export function catalogRecord(raw, adapter) {
  if (!raw) return null;
  if (typeof raw === 'string') return {id:raw,capabilities:{},reasoning:{}};
  const id = adapter==='gemini' ? raw.name?.replace(/^models\//,'') : adapter==='ollama' ? raw.name || raw.model : raw.id;
  if (typeof id !== 'string' || !id) return null;
  const cap = raw.capabilities || {};
  const top = raw.top_provider || {};
  const tc = top.capabilities || {};
  const parameters = listOrNull(top.supported_parameters ?? raw.supported_parameters);
  const input = listOrNull(raw.architecture?.input_modalities ?? raw.input_modalities ?? raw.inputModalities)?.map(value=>String(value).toLowerCase());
  const output = listOrNull(raw.architecture?.output_modalities ?? raw.output_modalities ?? raw.outputModalities)?.map(value=>String(value).toLowerCase());
  const methods = listOrNull(raw.supportedGenerationMethods);
  const flags = listOrNull(raw.capabilities);
  const effort = top.capabilities?.reasoning_effort;
  const reasoningModes = modesOf(firstKnown(effort?.values, top.reasoning?.supported_efforts,
    raw.supported_reasoning_efforts, raw.reasoning_efforts, raw.reasoning?.supported_efforts, cap.reasoning_efforts));
  let control = REASONING_CONTROLS.includes(raw.reasoning?.control) ? raw.reasoning.control : null;
  let reasoning = firstKnown(supported(raw.thinking), supported(cap.thinking), supported(cap.reasoning),
    supported(tc.reasoning_toggle), reasoningModes.length ? true : null, parameters ? parameters.includes('reasoning') || parameters.includes('reasoning_effort') : null);
  let visible = firstKnown(supported(raw.reasoning?.visible), supported(cap.reasoning_content));
  if (adapter === 'anthropic') {
    const levels = ['low','medium','high','xhigh','max'].filter(mode => supported(cap.effort?.[mode]));
    if (supported(cap.thinking?.types?.adaptive) && levels.length) {
      control = 'anthropic_effort';
      reasoningModes.push(...levels);
    } else if (supported(cap.thinking?.types?.enabled)) {
      control = 'thinking';
      reasoningModes.push('on');
    }
  }
  if (adapter === 'polza' && (reasoningModes.length || supported(tc.reasoning_toggle))) {
    if (supported(tc.reasoning_toggle) && top.reasoning?.mandatory!==true) reasoningModes.unshift('none');
    control ||= 'reasoning';
  }
  if (adapter === 'openai' && reasoningModes.length) control ||= 'reasoning_effort';
  if (adapter === 'ollama' && flags) {
    reasoning = flags.includes('thinking');
    visible = reasoning;
    const documented = raw.thinking?.values || raw.thinking?.supported_values;
    if (Array.isArray(documented)) {
      if (documented.some(value=>value!==false)) {
        reasoningModes.push(...modesOf(documented.map(value => value === true ? 'on' : value === false ? 'none' : value)));
      } else {
        reasoning=false;
        visible=false;
      }
    } else if (reasoning) reasoningModes.push('on','none');
    if (reasoningModes.length) control = 'ollama';
  }
  const developer = raw.developer || raw.organization || (adapter==='polza' ? raw.icon_provider_slug || id.split('/')[0] :
    adapter==='anthropic' ? 'Anthropic' : adapter==='gemini' ? 'Google' : raw.owned_by);
  const chatEndpoint = adapter==='polza' && Array.isArray(raw.endpoints) ? raw.endpoints.some(path=>String(path).endsWith('/chat/completions')) : null;
  return {
    id, name:String(raw.displayName || raw.display_name || (adapter!=='gemini' && raw.name) || id).slice(0,160),
    developer:typeof developer === 'string' ? developer.slice(0,100) : '',
    ...(adapter==='ollama' && typeof raw.details?.family==='string' ? {family:raw.details.family} : {}),
    ...(parameters ? {parameters:parameters.filter(value=>typeof value==='string')} : {}),
    ...(adapter==='llamacpp' ? {runtimeContext:tokens(raw.meta?.n_ctx),
      ...(typeof raw.status?.value==='string'?{loaded:raw.status.value==='loaded'}:{})} : {}),
    ...(adapter==='ollama' && typeof raw.parameters==='string' ?
      {runtimeContext:tokens(Number(raw.parameters.match(/^\s*num_ctx\s+(\d+)/m)?.[1]))}:{}),
    ...(adapter==='gemini' ? {sampling:Object.keys({temperature:0,topP:0,topK:0}).filter(key=>typeof raw[key]==='number')} : {}),
    capabilities:{
      text:firstKnown(chatEndpoint,supported(cap.text),flags?.includes('completion'),output?.includes('text'),methods?.includes('generateContent'),adapter==='anthropic'?true:null),
      imageInput:firstKnown(supported(cap.image_input), supported(cap.image_input?.support), supported(cap.vision), supported(raw.vision), flags?.includes('vision'), input?.includes('image'), supported(tc.input_image)),
      imageOutput:firstKnown(supported(cap.image_generation), output?.includes('image'), methods?.includes('predict') && raw.outputModalities?.includes('IMAGE') ? true : null),
      audioInput:firstKnown(supported(cap.audio_input), input?.includes('audio')),
      audioOutput:firstKnown(supported(cap.audio_output), output?.includes('audio')),
      videoInput:firstKnown(supported(cap.video_input), input?.includes('video')),
      videoOutput:firstKnown(supported(cap.video_output), output?.includes('video')),
      tools:firstKnown(supported(cap.tools), supported(tc.tools), flags?.includes('tools'), parameters?.includes('tools')),
      reasoning
    },
    contextWindow:tokens(firstKnown(raw.context_length, raw.context_window, raw.inputTokenLimit, raw.max_input_tokens,
      adapter==='llamacpp'?raw.meta?.n_ctx_train:null,
      Object.entries(raw.model_info || {}).find(([key]) => key.endsWith('.context_length'))?.[1])),
    maxOutput:tokens(firstKnown(raw.max_completion_tokens, raw.outputTokenLimit, raw.max_tokens)),
    reasoning:catalogReasoning(raw,adapter,{control,modes:[...new Set(reasoningModes)],visible})
  };
}

export function cleanOverrides(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw Error('Переопределения моделей должны быть объектом JSON.');
  return Object.fromEntries(Object.entries(value).map(([id, info]) => {
    if (!id || !info || typeof info !== 'object' || Array.isArray(info)) throw Error('Ожидается объект настроек для каждого ID модели.');
    const cap = Object.fromEntries(CAPABILITIES.filter(key => typeof info.capabilities?.[key] === 'boolean')
      .map(key => [key,info.capabilities[key]]));
    const control = info.reasoning?.control;
    return [id,{
      ...(typeof info.developer==='string'?{developer:info.developer.slice(0,100)}:{}),
      ...(tokens(info.contextWindow)?{contextWindow:info.contextWindow}:{}),
      ...(tokens(info.maxOutput)?{maxOutput:info.maxOutput}:{}),
      ...(Array.isArray(info.parameters)?{parameters:cleanModels(info.parameters)}:{}),
      capabilities:cap,
      reasoning:{
        ...(REASONING_CONTROLS.includes(control)?{control}:{}),
        ...(Array.isArray(info.reasoning?.modes)?{modes:modesOf(info.reasoning.modes)}:{}),
        ...(typeof info.reasoning?.visible==='boolean'?{visible:info.reasoning.visible}:{})
      ,
        ...(cleanReasoningBudget(info.reasoning?.budget)?{budget:cleanReasoningBudget(info.reasoning.budget)}:{}),
        ...(typeof info.reasoning?.toggle==='boolean'?{toggle:info.reasoning.toggle}:{})
      }
    }];
  }));
}

export function effectiveModel(provider, model, detail) {
  const adapter = adapterFor(provider);
  const saved = provider.catalog?.find(item => item.id === model);
  const manual = Object.hasOwn(provider.modelOverrides || {},model) ? provider.modelOverrides[model] : {};
  const known = Object.fromEntries(Object.entries(detail?.capabilities || {}).filter(([,v])=>v!=null));
  const capabilities = { ...saved?.capabilities,...known,...manual.capabilities };
  if (adapter==='llamacpp' && known.tools===false) capabilities.tools=false;
  const manualModes = modesOf(provider.modeOverrides);
  const modes = manual.reasoning?.modes ?? (manualModes.length?manualModes:null) ??
    (detail?.reasoning?.modes?.length ? detail.reasoning.modes : saved?.reasoning?.modes) ?? [];
  const configured = provider.modeParam && provider.modeParam!=='auto' ? provider.modeParam : null;
  const control = manual.reasoning?.control ?? (adapter==='polza' && configured==='reasoning_effort' ? 'reasoning' : configured) ??
    detail?.reasoning?.control ?? saved?.reasoning?.control ?? (manualModes.length && adapter==='openai' ? 'reasoning_effort' : null);
  if (modes.length && control && control!=='off' && capabilities.reasoning==null) capabilities.reasoning=true;
  const reasoning = {
    ...reasoningCapability({adapter,baseUrl:provider.baseUrl,model,detail:detail?.reasoning,saved:saved?.reasoning,
      manual:manual.reasoning ? {...manual.reasoning,control:manual.reasoning.control??control} : undefined,
      legacy:control ? {control,configured:!!configured,modes,budget:saved?.reasoning?.budget} : undefined,reasoningSupported:capabilities.reasoning}),
    visible:firstKnown(manual.reasoning?.visible,detail?.reasoning?.visible,saved?.reasoning?.visible),
    configured:!!(manual.reasoning?.control || manual.reasoning?.modes || manualModes.length),
    legacy:detail?.reasoning?.legacyControl && !control ? {control:detail.reasoning.legacyControl,modes:detail.reasoning.legacyModes} : undefined
  };
  return {...saved,...detail,...manual,id:model,capabilities,reasoning,
    contextWindow:firstKnown(manual.contextWindow, detail?.contextWindow,saved?.contextWindow),
    maxOutput:firstKnown(manual.maxOutput,detail?.maxOutput,saved?.maxOutput)};
}

function nextPage(document, link, current, adapter) {
  const query = new URL(current);
  const next = document.next || document.pagination?.next || document.links?.next ||
    link?.split(/,(?=\s*<)/).find(item => /rel=["']?next\b/i.test(item))?.match(/<([^>]+)>/)?.[1];
  if (typeof next === 'string' && next) return new URL(next,current);
  if (document.nextPageToken) query.searchParams.set('pageToken', document.nextPageToken);
  else if (document.next_cursor || document.pagination?.next_cursor) query.searchParams.set('cursor', document.next_cursor || document.pagination.next_cursor);
  else if (document.has_more === true) {
    if (!document.last_id) throw Error('Каталог сообщил о следующей странице без идентификатора.');
    query.searchParams.set(adapter==='anthropic'?'after_id':'after', document.last_id);
  } else {
    const page = Number(document.pagination?.current_page ?? document.current_page);
    const total = Number(document.pagination?.total_pages ?? document.total_pages);
    if (!(page < total)) return null;
    query.searchParams.set('page',page+1);
  }
  return query;
}

export async function fetchCatalog(provider, {fetcher=fetch, signal=AbortSignal.timeout(45_000)}={}) {
  const adapter = adapterFor(provider);
  const first = new URL(endpoint(provider.baseUrl,adapter==='ollama'?'/api/tags':'/models'));
  const origin = first.origin, path = first.pathname.replace(/\/$/,'');
  const visited=new Set(), models=new Map();
  const headers = adapter==='polza' ? {'Content-Type':'application/json'} : headersFor(provider);
  let page = first;
  while (page) {
    signal.throwIfAborted();
    if (page.origin!==origin || page.pathname.replace(/\/$/,'')!==path || page.username || page.password) throw Error('Каталог указал адрес следующей страницы вне подключения.');
    if (visited.has(page.href)) throw Error('API повторяет страницу каталога.');
    visited.add(page.href);
    const reply = await fetcher(page,{headers,signal,redirect:'error'});
    if (!reply.ok) throw Object.assign(Error('Не удалось получить каталог · HTTP '+reply.status),{upstreamStatus:reply.status});
    const document = await reply.json().catch(()=>null);
    const records = Array.isArray(document)?document:document?.data??document?.models;
    if (!Array.isArray(records) || (adapter==='llamacpp' &&
        (!Array.isArray(document?.data) || records.some(raw=>typeof raw?.id!=='string'||!raw.id.trim()||raw.id.length>500)))) {
      throw Error('API вернул каталог в неизвестном формате.');
    }
    for (const raw of records) {
      const model = catalogRecord(raw,adapter);
      if (model) models.set(model.id,model);
    }
    page = nextPage(document,reply.headers.get('link'),page,adapter);
  }
  return [...models.values()];
}

export async function fetchModelInfo(provider, id, {fetcher=fetch,signal=AbortSignal.timeout(6500)}={}) {
  const adapter = adapterFor(provider);
  if (adapter==='llamacpp') {
    const url=llamaServerEndpoint(provider,'/props');
    url.searchParams.set('model',id);
    const [models,props] = await Promise.all([
      fetchCatalog(provider,{fetcher,signal}),
      fetcher(url,{headers:headersFor(provider),signal,redirect:'error'}).then(async response=>{
        if([401,403].includes(response.status))
          throw Object.assign(Error('Метаданные модели · HTTP '+response.status),{upstreamStatus:response.status});
        return response.ok?response.json():null;
      }).catch(error=>{
        if(error.upstreamStatus)throw error;
        return null;
      })
    ]);
    const record=models.find(model=>model.id===id);
    if (!record || !props || (props.model_alias && props.model_alias!==id)) return record;
    const caps=props.chat_template_caps || {};
    const tools=caps.supports_tools===false||caps.supports_tool_calls===false ? false :
      caps.supports_tools===true&&caps.supports_tool_calls===true ? true : record.capabilities.tools;
    const levels=modesOf(caps.reasoning_effort_levels).filter(mode=>!['none','on'].includes(mode));
    const rejected=listOrNull(caps.reasoning_effort_rejected) || [];
    const efforts=[...(caps.supports_reasoning_effort===true&&!rejected.includes('none')?['none']:[]),
      ...levels.filter(level=>!rejected.includes(level))];
    return {...record,
      runtimeContext:tokens(props.default_generation_settings?.n_ctx) ?? record.runtimeContext,
      capabilities:{...record.capabilities, tools,
        imageInput:firstKnown(supported(props.modalities?.vision),record.capabilities.imageInput),
        reasoning:efforts.length?true:record.capabilities.reasoning},
      reasoning:efforts.length?{...record.reasoning,source:'provider_metadata',control:'reasoning_effort',modes:efforts}:record.reasoning
    };
  }
  if (adapter!=='ollama' && (id==='.' || id==='..')) throw Error('Некорректный идентификатор модели.');
  const path = (adapter==='polza'?id.split('/').map(encodeURIComponent).join('/'):encodeURIComponent(id));
  const response = await fetcher(endpoint(provider.baseUrl,adapter==='ollama'?'/api/show':'/models/'+path),{
    headers:adapter==='polza'?{'Content-Type':'application/json'}:headersFor(provider),signal,redirect:'error',
    ...(adapter==='ollama'?{method:'POST',body:JSON.stringify({model:id})}:{})
  });
  if (!response.ok) throw Object.assign(Error('Метаданные модели · HTTP '+response.status),{upstreamStatus:response.status});
  const document = await response.json().catch(()=>null);
  if(!document || typeof document!=='object')throw Error('API вернул метаданные в неизвестном формате.');
  const raw = document.data || document;
  return catalogRecord(adapter==='ollama'?{...raw,name:id}:raw,adapter);
}

export async function ollamaRunningModels(provider, signal=AbortSignal.timeout(1800)) {
  try {
    const response = await fetch(endpoint(provider.baseUrl,'/api/ps'),{headers:headersFor(provider),signal,redirect:'error'});
    if (!response.ok) return null;
    const {models} = await response.json();
    if (Array.isArray(models)) return models;
  } catch { /* Installed models remain selectable if runtime status is unavailable. */ }
  return null;
}

export async function ollamaLoadedModels(provider) {
  const models=await ollamaRunningModels(provider);
  return models?new Set(models.map(entry=>entry.name||entry.model)):null;
}
