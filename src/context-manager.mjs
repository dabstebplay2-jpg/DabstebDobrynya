const number = value=>Number.isSafeInteger(value)&&value>=0?value:undefined;
const validNumber = (value,min,max)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max;
export const taskError = (reason,message)=>Object.assign(new Error(message),{taskReason:reason});

export const taskFields = [
  {key:'taskContinuation',label:'Продолжение по лимиту',choices:['manual','auto'],defaultValue:'manual'},
  {key:'taskMaxSteps',label:'Запросов за запуск задачи',min:1,max:32,step:1},
  {key:'taskMaxTools',label:'Вызовов инструментов за запуск',min:1,max:96,step:1},
  {key:'taskSeconds',label:'Время запуска, с',min:5,max:1800,step:1},
  {key:'taskContext',label:'Бюджет контекста, токенов',min:128,max:2000000,step:1},
  {key:'taskOutput',label:'Вывод за запрос, токенов',min:16,max:262144,step:1}
];
export const billingFields = [
  {key:'taskBudget',label:'Бюджет задачи, USD',min:0.000001,max:1000,step:0.000001},
  {key:'inputPrice',label:'Вход, USD за 1 млн токенов',min:0,max:10000,step:.000001},
  {key:'outputPrice',label:'Вывод, USD за 1 млн токенов',min:0,max:10000,step:.000001}
];

export function taskPreferences(raw,fields=[...taskFields,...billingFields]) {
  const result={};
  for (const {key,choices,min,max,step} of fields) {
    const value=raw?.[key];
    if (choices?.includes(value)||validNumber(value,min,max)&&(step!==1||Number.isSafeInteger(value))) result[key]=value;
  }
  return result;
}

export function resolveLimits({local,runtimeWindow,serverWindow,modelWindow,profile,dialog,maxOutput,canLimitOutput}) {
  const prefs={...taskPreferences(profile),...taskPreferences(dialog)};
  const configured=prefs.taskContext||profile.contextWindow;
  const baseline=number(serverWindow)||number(runtimeWindow)|| (local?4096:(number(modelWindow)||16384));
  const window=Math.min(configured||baseline,number(serverWindow)||2000000,number(modelWindow)||2000000);
  const requested=prefs.taskOutput||profile.maxOutput||(local?2048:4096);
  const output=Math.min(requested,number(maxOutput)||262144,Math.max(16,Math.floor(window/2)));
  return {window,windowSource:local?(serverWindow&&window!==configured?'llamacpp':configured?'configured':runtimeWindow?'ollama':'local-default'):
      configured?'policy':modelWindow?'metadata':'estimate',
    output,outputEnforced:!!canLimitOutput,auto:prefs.taskContinuation==='auto',
    maxSteps:prefs.taskMaxSteps||8,maxTools:prefs.taskMaxTools||24,seconds:prefs.taskSeconds||300,
    budget:local?undefined:prefs.taskBudget,inputPrice:local?undefined:profile.inputPrice,
    outputPrice:local?undefined:profile.outputPrice};
}

export function estimateTokens(value) {
  if (value==null) return 0;
  if (typeof value==='string') {
    const encoded=value.match(/^data:[^;,\s]+;base64,/i);
    if (encoded) return Math.min(8192,512+Math.ceil(value.length/2048));
    return Math.ceil(Buffer.byteLength(value)/3);
  }
  if (Array.isArray(value)) return value.reduce((sum,item)=>sum+estimateTokens(item)+2,0);
  if (typeof value==='object') return Object.entries(value).reduce((sum,[key,item])=>sum+estimateTokens(key)+estimateTokens(item)+2,0);
  return 1;
}

export function providerUsage(packet,adapter) {
  if (adapter==='ollama') return {input:number(packet.prompt_eval_count),output:number(packet.eval_count)};
  if (adapter==='gemini') {
    const usage=packet.usageMetadata||{}, reasoning=number(usage.thoughtsTokenCount);
    const visible=number(usage.candidatesTokenCount);
    return {input:number(usage.promptTokenCount),output:visible===undefined?undefined:visible+(reasoning||0),reasoning};
  }
  const usage=packet.usage||packet.message?.usage||{};
  if (adapter==='anthropic') {
    const input=number(usage.input_tokens);
    return {input:input===undefined?undefined:input+(number(usage.cache_read_input_tokens)||0)+(number(usage.cache_creation_input_tokens)||0),
      output:number(usage.output_tokens),reasoning:number(usage.output_tokens_details?.reasoning_tokens)};
  }
  return {input:number(usage.prompt_tokens),output:number(usage.completion_tokens) ??
      (adapter==='llamacpp'?number(packet.timings?.predicted_n):undefined),
    reasoning:number(usage.completion_tokens_details?.reasoning_tokens??usage.reasoning_tokens)};
}

export function actualUsage(provider,estimate) {
  return {input:provider.input??estimate.input,output:provider.output??estimate.output,
    reasoning:provider.reasoning??null,inputEstimated:provider.input===undefined,outputEstimated:provider.output===undefined};
}

export function overflowError(error) {
  return /context_length_exceeded|exceed_context_size|context.window|maximum.context|too many input tokens|prompt (?:is )?too long|input length exceeds|exceeds? (?:the )?available context size/is
    .test(String(error?.detail||'')+' '+String(error?.message||''));
}

export const projectedCost=(input,output,limits)=>
  (input*limits.inputPrice+output*limits.outputPrice)/1_000_000;
