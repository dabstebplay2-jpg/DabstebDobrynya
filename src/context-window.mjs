import {estimateTokens} from './context-manager.mjs';
import {headersFor,llamaServerEndpoint} from './providers.mjs';

export function launchContextWindow(profile,reported) {
  const configured=Math.max(1,Math.floor((profile?.context||4096)/(profile?.parallel||1)));
  return Number.isSafeInteger(reported)&&reported>0?Math.min(configured,reported):configured;
}

const hasMedia=messages=>messages.some(message=>message.images?.length||
  Array.isArray(message.content)&&message.content.some(part=>part.type!=='text'));
const localLlama=provider=>provider?.baseUrl&&['127.0.0.1','localhost','[::1]'].includes(new URL(provider.baseUrl).hostname);

async function tokenize(provider,text,options,fetcher,parseSpecial) {
  const response=await fetcher(llamaServerEndpoint(provider,'/tokenize'),{...options,body:JSON.stringify({
    content:text,add_special:false,parse_special:parseSpecial})});
  if(!response.ok)return null;
  const {tokens}=await response.json();
  return Array.isArray(tokens)&&tokens.length>0?tokens.length:null;
}

const tokenizerOptions=(provider,signal)=>{
  const deadline=AbortSignal.timeout(2200);
  return {method:'POST',headers:headersFor(provider),signal:signal?AbortSignal.any([signal,deadline]):deadline,redirect:'error'};
};

export async function countLlamaDraft(provider,text,signal) {
  if(!provider?.managerModel||!provider.online||!localLlama(provider)||!text)return null;
  try {return await tokenize(provider,text,tokenizerOptions(provider,signal),fetch,false);}
  catch {return null;}
}

export async function countLlamaPrompt(provider,body,{fetcher=fetch,signal}={}) {
  if(!localLlama(provider)||!Array.isArray(body.messages)||hasMedia(body.messages))return null;
  const options=tokenizerOptions(provider,signal);
  try {
    const template=await fetcher(llamaServerEndpoint(provider,'/apply-template'),{...options,body:JSON.stringify(body)});
    if(!template.ok)return null;
    const {prompt}=await template.json();
    if(typeof prompt!=='string'||prompt.length>4_000_000)return null;
    return await tokenize(provider,prompt,options,fetcher,true);
  } catch {return null;}
}

export function contextBreakdown(messages,tools,{attachments,results,draft}={}) {
  const categories={system:0,history:0,draft:0,tools:estimateTokens(tools),results:0,attachments:0,template:16};
  for(const message of messages) {
    const key=message.role==='tool'||results?.has(message)?'results':
      ['system','developer'].includes(message.role)?'system':message===draft?'draft':'history';
    const attachment=attachments?.get(message)||{};
    const {images,tool_calls,...part}=message;
    const base=estimateTokens(part)+2;
    categories.attachments+=(attachment.text||0)+(attachment.media||0);
    categories[key]+=Math.max(0,base-(attachment.text||0)-(Array.isArray(message.content)?attachment.media||0:0));
    if(tool_calls)categories.tools+=estimateTokens(tool_calls);
  }
  return categories;
}

export function contextSnapshot({categories,count,source,output=0,generated=null,generatedExact=false,window,modelWindow,serverWindow,
  configuredWindow,compression,omitted=0,role,phase,guard,outputEnforced,toolReserve=0,adjustment,compressionCount,
  cumulativeInput,cumulativeInputEstimated}) {
  const estimate=Object.values(categories).reduce((sum,item)=>sum+item,0);
  const input=count??estimate;
  // BPE boundaries can cross fields. Apportion the exact total, while labeling the split approximate.
  const distribution={};let cumulative=0,allocated=0;
  for(const [key,value] of Object.entries(categories)) {
    cumulative+=value;
    const end=estimate?Math.round(cumulative*input/estimate):0;
    distribution[key]=end-allocated;allocated=end;
  }
  const reserved=Math.max(output,generated||0)+toolReserve;
  return {input,output,generated,generatedExact,window,modelWindow:modelWindow??null,serverWindow:serverWindow??null,
    configuredWindow:configuredWindow??null,free:Math.max(0,window-input-reserved),toolReserve,
    percent:Math.round((input+reserved)*100/window),source:source||'estimate',outputEnforced,
    categories:distribution,compression,omitted,role,phase,guard,compressionCount,cumulativeInput,cumulativeInputEstimated,
    adjustment:adjustment?{before:adjustment.before,after:adjustment.after,reason:adjustment.reason,
      freed:adjustment.after==null?null:Math.max(0,adjustment.before-adjustment.after)}:undefined};
}
