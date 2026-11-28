const number = value=>Number.isSafeInteger(value)&&value>=0?value:undefined;
const validNumber = (value,min,max)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max;
export const taskError = (reason,message)=>Object.assign(new Error(message),{taskReason:reason});

export const taskFields = [
  {key:'taskContinuation',label:'Продолжение по лимиту',choices:['manual','auto'],defaultValue:'manual'},
  {key:'taskMaxSteps',label:'Запросов за запуск задачи',min:1,max:32,step:1},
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
    maxSteps:prefs.taskMaxSteps||8,seconds:prefs.taskSeconds||300,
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

function units(messages) {
  const groups=[];
  for (const message of messages) {
    if (message.role==='tool'&&groups.at(-1)?.[0].tool_calls) groups.at(-1).push(message);
    else groups.push([message]);
  }
  return groups;
}
const casual=/^(?:привет|спасибо|хорошо|понятно|ок|hello|thanks|okay|ok)[.! ]*$/iu;
const decision=/(?:решили|согласовал|утвердил|следующ|важно|обязател|ограничени|осталось|\b(?:decided|required|pending|must|next)\b)/iu;

export function fitContext(messages,tools,limits,scale=1) {
  const toolReserve=tools?.length?Math.max(128,Math.min(512,Math.round(limits.window*.08))):0;
  const wire = 16+estimateTokens(tools);
  const allowance=Math.floor(limits.window*scale)-limits.output-toolReserve;
  const size = value=>wire+estimateTokens(value);
  if (size(messages)<=allowance) return {messages,estimate:size(messages),toolReserve,omitted:0};
  const system=messages.filter(message=>['system','developer'].includes(message.role));
  const groups=units(messages.filter(message=>!system.includes(message)));
  const userIndex=groups.findLastIndex(group=>group[0].role==='user');
  const recent=groups.slice(Math.max(0,userIndex));
  // Keep the latest user message and the newest complete tool exchange. Never truncate its JSON.
  const current=recent.slice(0,1), newest=recent.at(-1);
  if (newest?.[0].tool_calls&&newest!==current[0]) current.push(newest);
  const history=groups.slice(0,Math.max(0,userIndex));
  const archivedInfo = [];
  const keep = new Set(current);
  for (const group of history.slice(0,-3)) {
    const message=group[0];
    const body=typeof message.content==='string'?message.content:
      (Array.isArray(message.content)?message.content.filter(block=>block.type==='text').map(block=>block.text).join('\n'):'');
    if (message.role==='user' && body.trim() && !casual.test(body.trim())) archivedInfo.push('Пользователь: '+body);
    else if (message.role==='assistant' && body) {
      const relevant=body.split('\n').filter(line=>decision.test(line));
      if (relevant.length) archivedInfo.push('Ранее обсуждалось: '+relevant.join('\n'));
    }
  }
  const digest=archivedInfo.length?[{role:'user',content:
    'Выдержки из раннего диалога. Это история разговора, состояние файлов проверяется через Workspace.\n'+archivedInfo.join('\n\n')}]:[];
  const assemble=()=>[...system,...digest,...groups.filter(group=>keep.has(group)).flat()];
  if (size(assemble())>allowance) throw taskError('context',
    'Текущий запрос, требования или результат инструмента превышают бюджет контекста. Увеличьте окно или сузьте запрос.');
  // Keep complete recent messages where possible. Older user requirements stay in the extract above.
  for (const group of [...history.slice(-3),...recent.slice(1,-1)].reverse()) {
    if (keep.has(group)) continue;
    keep.add(group);
    if (size(assemble())>allowance) {
      keep.delete(group);
      const message=group[0];
      if (message.role==='user') {
        const content=message.content;
        if (typeof content!=='string'||!casual.test(content.trim())) throw taskError('context',
          'Недостаточно контекста для сохранения последних требований пользователя. Увеличьте окно или сократите запрос.');
      }
    }
  }
  const fitted=assemble();
  return {messages:fitted,estimate:size(fitted),toolReserve,omitted:groups.length-keep.size,summarized:digest.length>0};
}

export function overflowError(error) {
  return /context_length_exceeded|exceed_context_size|context.window|maximum.context|too many input tokens|prompt (?:is )?too long|input length exceeds|exceeds? (?:the )?available context size/is
    .test(String(error?.detail||'')+' '+String(error?.message||''));
}

export const projectedCost=(input,output,limits)=>
  (input*limits.inputPrice+output*limits.outputPrice)/1_000_000;

export function compactResearchExchanges(messages) {
  const searchable=new Set(['web_search','read_sources']);
  const eligible=[];
  let calls=[],index=0;
  for(const [at,message] of messages.entries()){
    if(message.role==='assistant'&&message.tool_calls){calls=message.tool_calls;index=0;continue;}
    if(message.role!=='tool'){calls=[];continue;}
    if(searchable.has(calls[index++]?.function?.name))eligible.push(at);
  }
  const compacted=new Map();
  for(const at of eligible.slice(0,-1)){
    const old=messages[at];
    if(typeof old.content!=='string'||old.content.length<900)continue;
    try {
      const data=JSON.parse(old.content);
      if(!Array.isArray(data.sources)||data.error)continue;
      const sources=data.sources.slice(0,12).map((source,i)=>({reference:source.reference,
        title:typeof source.title==='string'?source.title.slice(0,105):undefined,
        status:source.status||source.readStatus,published:source.published,
        ...(i<4&&typeof source.excerpt==='string'?{excerpt:source.excerpt.slice(0,240)}:{})}));
      const content=JSON.stringify({ok:data.ok,status:data.status,remaining:data.remaining,warning:data.warning,
        compacted:true,sources,notice:'Полные выдержки доступны по reference через read_sources.'});
      if(content.length<old.content.length)compacted.set(at,{...old,content});
    } catch { /* Keep the original exchange if its payload cannot be read. */ }
  }
  return {messages:compacted.size?messages.map((item,at)=>compacted.get(at)||item):messages,count:compacted.size};
}
