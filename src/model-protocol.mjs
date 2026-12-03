import { randomUUID } from 'node:crypto';
import { adapterFor, endpoint, headersFor } from './providers.mjs';
import { parseToolArguments } from './model-tools.mjs';
import { objectArguments } from './tool-arguments.mjs';

const budgetTokens = { minimal:1024, low:2048, medium:4096, high:8192, xhigh:16384, max:24000, on:4096 };
const list = value => Array.isArray(value) ? value : [];
const dataUrl = value => typeof value==='string' && value.match(/^data:([^;,]+);base64,(.+)$/s);
const finishReason = reason => ['max_tokens','MAX_TOKENS','length'].includes(reason) ? 'length' : reason;
const dsmlStarts = Object.fromEntries(['｜DSML｜','|DSML|'].flatMap(prefix=>
  ['',' '].flatMap(space=>['calls','tool_calls','function_calls','invoke','parameter'].map(tag=>{
    const name=prefix+space+tag;
    return ['<'+name+(['invoke','parameter'].includes(tag)?' ':'>'),'</'+name+'>'];
  }))));
const dsmlEndToken='<｜end▁of▁sentence｜>';

// Reserved call markers can leak into text fields even when the transport supports
// tool_calls. Drop their spans before forwarding text. Only structured calls may run.
export function toolMarkupFilter(emit,{toolNames=[]}={}) {
  const starts={'<|tool_call_start|>':'<|tool_call_end|>','<tool_call>':'</tool_call>',
    '<tool_calls>':'</tool_calls>','<function_call>':'</function_call>'};
  const thoughtStarts={'<think>':'</think>','<thinking>':'</thinking>'};
  const hidden={...starts,...thoughtStarts,...dsmlStarts};
  const endings=[...Object.values(hidden),dsmlEndToken];
  const fences=['```','~~~'];
  let pending='', closing='', seen=false, dsml=false, fence='', first=true, possibleJson='', discardJson=false;
  const names=new Set(toolNames);
  const namedCall = value => {
    const match=value.match(/^\s*\{\s*(?:"function"\s*:\s*\{\s*)?"(?:name|tool)"\s*:\s*"([^"]*)"(?:\s*,\s*"arguments"\s*:\s*)?/u);
    return !!match&&names.has(match[1])&&(/"arguments"\s*:/u.test(value)||value.trimEnd().endsWith(match[0].trimEnd()));
  };
  function text(chunk) {
    pending += chunk;
    let visible='';
    while (pending) {
      const markers=closing?[closing]:fence?[fence]:[...Object.keys(hidden),...endings,...fences];
      const next=markers.map(marker=>({marker,at:pending.indexOf(marker)})).filter(item=>item.at>=0).sort((a,b)=>a.at-b.at)[0];
      if(next){
        if(!closing&&next.at>0)visible+=pending.slice(0,next.at);
        if(fences.includes(next.marker)){visible+=next.marker;fence=fence?'':next.marker;}
        else {
          if(next.marker.includes('DSML'))dsml=true;
          if(next.marker!==dsmlEndToken&&!Object.hasOwn(thoughtStarts,next.marker)&&!Object.values(thoughtStarts).includes(next.marker))seen=true;
          closing=hidden[next.marker]||'';
        }
        pending=pending.slice(next.at+next.marker.length);
        continue;
      }
      let keep = Math.min(pending.length,Math.max(...markers.map(marker=>marker.length))-1);
      while (keep && !markers.some(marker=>marker.startsWith(pending.slice(-keep)))) keep--;
      const safeLength = pending.length-keep;
      if (!closing && safeLength) visible+=pending.slice(0,safeLength);
      pending = pending.slice(safeLength);
      break;
    }
    if(visible)emit(visible);
  }
  function push(chunk) {
    if(discardJson)return;
    if(first&&names.size&&chunk.trimStart().startsWith('{'))possibleJson=chunk;
    else if(possibleJson)possibleJson+=chunk;
    else text(chunk);
    if(chunk.trim())first=false;
    if(possibleJson.length>16000){
      discardJson=names.size>0&&namedCall(possibleJson);
      if(discardJson)seen=true;else text(possibleJson);
      possibleJson='';
    }
  }
  function finish() {
    if(possibleJson){
      let internal=namedCall(possibleJson);
      try {
        const value=JSON.parse(possibleJson.trim());
        const call=value?.function||value;
        internal ||= !!call&&names.has(call.name||call.tool)&&Object.hasOwn(call,'arguments')&&
          Object.keys(call).every(key=>['name','tool','arguments','type','id'].includes(key));
      } catch {/* Keep ordinary text and JSON examples. */}
      if(internal)seen=true;else text(possibleJson);
      possibleJson='';
    }
    if (!fence&&pending.startsWith('<')&&[...Object.keys(hidden),...endings].some(marker=>marker.startsWith(pending))) {
      seen=true;
      if(pending.includes('DSML'))dsml=true;
    }
    else if (!closing && pending) emit(pending);
    pending = '';
    return seen;
  }
  return {push,finish,get dsml(){return dsml;}};
}

export function reasoningParameters(control, mode) {
  if (!control || control==='off' || mode==='auto') return {};
  const effort = mode==='on'?'medium':mode;
  const tokens = budgetTokens[mode];
  switch (control) {
    case 'ollama': return {think:mode==='none'?false:mode==='on'?true:mode};
    case 'reasoning_effort': return {reasoning_effort:effort};
    case 'reasoning': return {reasoning:{effort}};
    case 'polza_adaptive': return {reasoning:mode==='none'?{type:'disabled'}:{type:'adaptive',effort_level:effort}};
    case 'enable_thinking': return {enable_thinking:mode!=='none'};
    case 'thinking': return {thinking:mode==='none'?{type:'disabled'}:{type:'enabled',budget_tokens:tokens}};
    case 'anthropic_effort': return mode==='none'?{thinking:{type:'disabled'}}:{thinking:{type:'adaptive'},output_config:{effort}};
    case 'gemini_level': return ['minimal','low','medium','high'].includes(mode)
      ? {thinkingConfig:{thinkingLevel:mode.toUpperCase(),includeThoughts:true}} : {};
    case 'gemini_budget': return {thinkingConfig:{thinkingBudget:mode==='none'?0:tokens,includeThoughts:mode!=='none'}};
    default: return {};
  }
}

function messageParts(content, adapter) {
  const items = typeof content==='string' ? [{type:'text',text:content}] : list(content);
  return items.flatMap(item => {
    if (item.type==='text') return item.text ? [adapter==='gemini'?{text:item.text}:{type:'text',text:item.text}] : [];
    const value = item.image_url?.url || item.file?.file_data;
    const parsed = dataUrl(value);
    if (!parsed) return [];
    const [,mime,data] = parsed;
    return [adapter==='gemini' ? {inlineData:{mimeType:mime,data}} :
      {type:item.type==='file'?'document':'image',source:{type:'base64',media_type:mime,data}}];
  });
}

function nativeConversation(messages, adapter) {
  const system = messages.filter(message=>['system','developer'].includes(message.role)).map(message=>message.content).join('\n\n');
  const result = [];
  const kind = adapter==='gemini'?'parts':'content';
  const append = (role,parts) => {
    if (!parts.length) return;
    const existing = result.at(-1);
    if (existing?.role===role) existing[kind].push(...parts);
    else result.push({role,[kind]:[...parts]});
  };
  for (const message of messages) {
    if (['system','developer'].includes(message.role)) continue;
    if (message.role==='tool') {
      const native = adapter==='gemini' ?
        {functionResponse:{name:message.tool_name,response:parseToolArguments(message.content),...(message.nativeId?{id:message.nativeId}:{})}} :
        {type:'tool_result',tool_use_id:message.tool_call_id,content:message.content,
          ...(message.toolError?{is_error:true}:{})};
      append('user',[native]);
    } else {
      const role=message.role==='assistant'?(adapter==='gemini'?'model':'assistant'):'user';
      append(role,message.nativeParts?.length ? message.nativeParts : messageParts(message.content,adapter));
    }
  }
  return {system,result};
}

export function prepareModelRequest(payload, provider, target, kind) {
  const adapter = kind==='ollama'?'ollama':adapterFor(provider);
  const headers = headersFor(provider);
  if (adapter==='ollama') return {adapter,url:target,headers,body:payload};
  if (!['anthropic','gemini'].includes(adapter)) {
    const {outputTokens,format,...body}=payload;
    if (provider.systemRole==='developer' && adapter!=='llamacpp') body.messages=body.messages.map(message=>message.role==='system'?{...message,role:'developer'}:message);
    if (outputTokens) body[adapter==='polza'||(adapter!=='llamacpp'&&new URL(provider.baseUrl).hostname==='api.openai.com')?'max_completion_tokens':'max_tokens']=outputTokens;
    if (['llamacpp','polza'].includes(adapter) && payload.stream) body.stream_options={include_usage:true};
    if (adapter==='llamacpp' && format) {
      body.response_format = format==='json' ? {type:'json_object'} :
        {type:'json_schema',json_schema:{name:'dabi_result',schema:format}};
    }
    return {adapter,url:target,headers,body};
  }
  const {system,result}=nativeConversation(payload.messages,adapter);
  if (adapter==='anthropic') {
    const maxTokens = payload.outputTokens || 4096;
    const thinkingTokens = payload.thinking?.budget_tokens || 0;
    return {adapter,headers,url:endpoint(provider.baseUrl,'/messages'),body:{
      model:payload.model,system,messages:result,stream:payload.stream,max_tokens:payload.totalOutputTokens||maxTokens+thinkingTokens,
      ...(payload.thinking?{thinking:payload.thinking}:{}),...(payload.output_config?{output_config:payload.output_config}:{}),
      ...(payload.tools?.length?{tools:payload.tools.map(({function:f})=>({name:f.name,description:f.description,input_schema:f.parameters}))}:{})
    }};
  }
  const name=payload.model.replace(/^models\//,'');
  const method=payload.stream?':streamGenerateContent':':generateContent';
  const url=new URL(endpoint(provider.baseUrl,'/models/'+encodeURIComponent(name)+method));
  if (payload.stream) url.searchParams.set('alt','sse');
  return {adapter,headers,url,body:{
    contents:result,...(system?{systemInstruction:{parts:[{text:system}]}}:{}),
    generationConfig:{...(payload.thinkingConfig?{thinkingConfig:payload.thinkingConfig}:{}),
      ...payload.sampling,
      ...(payload.format?{responseMimeType:'application/json'}:{}),
      ...(objectArguments(payload.format)?{responseJsonSchema:payload.format}:{}),
      ...(payload.outputTokens?{maxOutputTokens:payload.outputTokens}:{})},
    ...(payload.tools?.length?{tools:[{functionDeclarations:payload.tools.map(({function:f})=>({
      name:f.name,description:f.description,parametersJsonSchema:f.parameters
    }))}]}:{})
  }};
}

export function createNativeDecoder(adapter) {
  const blocks = [], partial = new Map(), started = new Set(), closed = new Set();
  const observe = (part,out) => {
    if (!part) return;
    if (part.type==='text' || (part.text && !part.thought)) out.content += part.text || '';
    if (part.type==='thinking') out.thought += part.thinking || '';
    if (part.thought === true) out.thought += part.text || '';
  };
  return {
    consume(packet) {
      const out={content:'',thought:'',finishReason:'',reasoningTokens:undefined};
      if (adapter==='gemini') {
        const choice=packet.candidates?.[0];
        for (const part of list(choice?.content?.parts)) {
          blocks.push(part);
          observe(part,out);
        }
        out.finishReason=finishReason(choice?.finishReason);
        out.reasoningTokens=packet.usageMetadata?.thoughtsTokenCount;
      } else if (packet.type==='message') {
        blocks.push(...list(packet.content));
        for (const part of blocks) observe(part,out);
        out.finishReason=finishReason(packet.stop_reason);
        out.reasoningTokens=packet.usage?.output_tokens_details?.reasoning_tokens;
      } else if (packet.type==='content_block_start') {
        blocks[packet.index]={...packet.content_block};
        started.add(packet.index);
        observe(blocks[packet.index],out);
      } else if (packet.type==='content_block_delta') {
        const block=blocks[packet.index], delta=packet.delta||{};
        if (block && delta.type==='text_delta') {out.content=delta.text||'';block.text=(block.text||'')+out.content;}
        if (block && delta.type==='thinking_delta') {out.thought=delta.thinking||'';block.thinking=(block.thinking||'')+out.thought;}
        if (block && delta.type==='signature_delta') block.signature=(block.signature||'')+(delta.signature||'');
        if (block && delta.type==='input_json_delta') partial.set(packet.index,(partial.get(packet.index)||'')+delta.partial_json);
      } else if (packet.type==='content_block_stop') {
        closed.add(packet.index);
      } else if (packet.type==='message_delta') {
        out.finishReason=finishReason(packet.delta?.stop_reason);
        out.reasoningTokens=packet.usage?.output_tokens_details?.reasoning_tokens;
      }
      return out;
    },
    finish() {
      const nativeParts=[], calls=[];
      for (const [index,part] of blocks.entries()) {
        if (!part) continue;
        let replay=part;
        if (part.type==='tool_use') {
          const raw=partial.get(index)??part.input;
          const decoded=typeof raw==='string'?parseToolArguments(raw):raw;
          replay={...part,input:objectArguments(decoded)?decoded:{}};
          calls.push({id:part.id,type:'function',invalid:started.has(index)&&!closed.has(index),
            function:{name:part.name,arguments:raw}});
        }
        if (part.functionCall) calls.push({
          id:part.functionCall.id||randomUUID(),nativeId:part.functionCall.id,type:'function',
          function:{name:part.functionCall.name,arguments:part.functionCall.args??{}}
        });
        if (part.functionCall && !objectArguments(part.functionCall.args)) {
          replay={...part,functionCall:{...part.functionCall,args:{}}};
        }
        nativeParts.push(replay);
      }
      return {nativeParts,calls};
    }
  };
}

export function inboundToolCalls(answer) {
  const counts = new Map();
  for (const {id} of answer.calls) if (id) counts.set(id,(counts.get(id)||0)+1);
  return answer.calls.map(call=>{
    const supplied=typeof call.id==='string'&&/^[\w-]{1,200}$/.test(call.id)?call.id:'';
    const collision=!!supplied&&counts.get(supplied)>1;
    const id=collision||!supplied?'call_'+randomUUID().replaceAll('-',''):supplied;
    return {id,nativeId:call.nativeId,name:call.function?.name,rawArguments:call.function?.arguments,
      invalid:call.invalid||collision||answer.finishReason==='length'};
  });
}

export function toolExchange(answer,exchanges,kind) {
  const toolName=name=>typeof name==='string'&&/^[\w-]{1,64}$/.test(name)?name:'unknown_tool';
  const nativeParts=answer.nativeParts?.map(part=>({...part}));
  let nativeIndex=0;
  for(const part of nativeParts||[]) {
    if (part.type!=='tool_use'&&!part.functionCall) continue;
    const {call}=exchanges[nativeIndex++];
    if (part.type==='tool_use') {
      part.id=call.wireId;
      part.name=toolName(call.name);
    }
  }
  const tools=exchanges.map(({call})=>{
    const args=call.arguments||{};
    return {...(kind==='ollama'?{}:{id:call.wireId}),type:'function',function:{name:toolName(call.name),
      arguments:kind==='ollama'?args:JSON.stringify(args)}};
  });
  const assistant={role:'assistant',content:kind==='ollama'?answer.content:answer.content||null,tool_calls:tools};
  if (nativeParts) assistant.nativeParts=nativeParts;
  else if ((answer.replayThought||answer.thought) && (kind==='ollama'||answer.reasoningField)) {
    assistant[kind==='ollama'?'thinking':answer.reasoningField]=answer.replayThought??answer.thought;
  }
  return [assistant,...exchanges.map(({call,result,nativeId})=>({
    role:'tool',...(kind==='ollama'?{tool_name:toolName(call.name)}:{tool_call_id:call.wireId}),
    ...(nativeParts?{tool_name:toolName(call.name),nativeId,toolError:!result.ok}:{}),content:JSON.stringify(result)
  }))];
}

export function extractChatPacket(packet) {
  const choice=packet.choices?.[0] || {};
  const part=choice.delta || choice.message || packet.message || {};
  const content=typeof part.content==='string'?part.content:list(part.content).filter(item=>!['reasoning','thinking'].includes(item.type)).map(item=>item.text||'').join('');
  const candidates=[['reasoning_content',part.reasoning_content],['thinking',part.thinking],['reasoning',part.reasoning]];
  const visible=candidates.find(([,value])=>typeof value==='string'&&value.length);
  const details=list(part.reasoning_details).filter(item=>!String(item?.type).includes('encrypted'));
  const thought=visible?.[1] || details.map(detail=>typeof detail.text==='string'?detail.text:typeof detail.summary==='string'?detail.summary:'').join('') ||
    list(part.content).filter(item=>['reasoning','thinking'].includes(item.type)).map(item=>item.text||'').join('');
  return {content,thought,reasoningField:visible?.[0],calls:part.tool_calls,finishReason:finishReason(packet.done_reason||choice.finish_reason),
    reasoningTokens:packet.usage?.completion_tokens_details?.reasoning_tokens ?? packet.usage?.reasoning_tokens};
}

export function validLlamaChatPacket(packet) {
  if (packet?.error) return true;
  if (!Array.isArray(packet?.choices)) return false;
  if (!packet.choices.length) return !!(objectArguments(packet.usage)||objectArguments(packet.timings));
  const [choice]=packet.choices;
  if (!objectArguments(choice)) return false;
  if (choice.finish_reason!=null && (typeof choice.finish_reason!=='string'||!choice.finish_reason)) return false;
  const part=choice.delta??choice.message;
  if (part==null) return !!choice.finish_reason;
  return !!objectArguments(part) && (part.content==null || typeof part.content==='string') &&
    (part.tool_calls==null || Array.isArray(part.tool_calls));
}
