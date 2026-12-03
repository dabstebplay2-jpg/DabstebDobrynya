export const statsMode = value => ['hidden','compact','detailed'].includes(value)?value:'compact';
export const phaseLabels = Object.freeze({
  prepare:'Подготовка',context:'Контекст',plan:'Планирование',search:'Веб-поиск',read:'Чтение источников',
  answer:'Вызовы модели для ответа',verify:'Верификация',recovery:'Восстановление Workspace',
  tool:'Инструменты',consent:'Ожидание разрешения',finalize:'Подготовка ответа к показу'
});
const phases = Object.keys(phaseLabels);
const roles = ['answer','plan','verify','recovery'];
const statuses = ['running','completed','partial','failed','cancelled','paused'];
const counts = ['input','output','total','reasoning'];
const timings = ['loadMs','promptMs','decodeMs','promptEvaluated','decodeTokens','generationRate','cachedInput','visibleThoughtMs','visibleAnswerMs'];
const reasons = ['length','steps','context','budget','pricing','timeout','stopped','interrupted','provider',
  'network','protocol','server','internal','storage','reasoning','ollama','gpu','tool','unknown','tool_budget','no_progress','tool_unavailable','tool_protocol','folder_revoked','evidence_partial'];
const issueNames = ['SEARCH_FAILED','SEARCH_PROVIDER_UNAVAILABLE','SEARCH_NETWORK','SEARCH_ACCESS_DENIED','SEARCH_RATE_LIMIT',
  'SEARCH_TIMEOUT','SEARCH_HTTP_ERROR','SEARCH_INVALID_RESPONSE','TOOL_ERROR','INVALID_TOOL_ARGUMENTS','INVALID_TOOL_JSON','TOOL_NOT_AVAILABLE',
  'TOOL_EXECUTION_FAILED','TOOL_RETRY_LIMIT','TOOL_OUTCOME_UNKNOWN','DUPLICATE_TOOL_ARGUMENTS','AGENT_TOOL_BUDGET','AGENT_NO_PROGRESS',
  'FOLDER_OPERATION_BUDGET','FOLDER_RESULT_BUDGET','TOOL_PERMISSION_REQUIRED','FOLDER_PERMISSION_REVOKED',
  'VERIFICATION_TIMEOUT','VERIFICATION_PARSE_ERROR','VERIFICATION_PROVIDER_ERROR','VERIFICATION_CONTEXT_LIMIT',
  'VERIFICATION_SOURCE_MISSING','VERIFICATION_INTERNAL_ERROR','VERIFICATION_ABORTED','VERIFICATION_OUTPUT_LIMIT'];
const number = (value,max=1e12) => typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=max?value:null;
const count = value => Number.isSafeInteger(value)&&value>=0?value:null;
const approximate = ['input','output','answer','tool'];
const ms = value => Math.round(Math.max(0,value));
const label = (value,length) => typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,'').slice(0,length):'';
const id = value => typeof value==='string'&&/^[\w-]{1,80}$/u.test(value)?value:'';
const verificationStates=['verified','partial','unverified','failed','not_run'];
const finishCode = value => typeof value==='string'&&/^[\w-]{1,64}$/u.test(value)?value:undefined;
const pick = (object,keys,parse) => Object.fromEntries(keys.flatMap(key=>{
  const value=parse(object?.[key]);
  return value===null?[]:[[key,value]];
}));

export function unionMs(intervals) {
  let total=0, end=0;
  for (const [from,to] of [...intervals].sort((a,b)=>a[0]-b[0])) {
    total+=Math.max(0,to-Math.max(from,end));
    end=Math.max(end,to);
  }
  return ms(total);
}

export function providerTimings(packet,adapter) {
  if (adapter==='llamacpp') {
    const timing=packet.timings;
    return pick({promptMs:timing?.prompt_ms,decodeMs:timing?.predicted_ms,
      promptEvaluated:timing?.prompt_n,decodeTokens:timing?.predicted_n,
      generationRate:timing?.predicted_per_second,cachedInput:packet.usage?.prompt_tokens_details?.cached_tokens},timings,number);
  }
  if (adapter!=='ollama') return pick({cachedInput:packet.usage?.prompt_tokens_details?.cached_tokens??
    packet.message?.usage?.cache_read_input_tokens??packet.usage?.cache_read_input_tokens??packet.usageMetadata?.cachedContentTokenCount},timings,number);
  const result=Object.fromEntries(Object.entries({loadMs:packet.load_duration,promptMs:packet.prompt_eval_duration,
    decodeMs:packet.eval_duration}).filter(([,value])=>number(value,1e15)!==null)
    .map(([key,value])=>[key,value/1e6]));
  const total=count(packet.prompt_eval_count), cached=count(packet.prompt_eval_cached_count);
  if (total!==null&&cached!==null&&total>=cached){result.promptEvaluated=total-cached;result.cachedInput=cached;}
  return result;
}

export function createGenerationStats(start,clock=()=>performance.now()) {
  const calls=[], intervals=new Map(), active=new Map(), issues={};
  const tools={calls:0,success:0,errors:0,retries:0};
  const search={};
  let firstProviderMs=null, firstAnswerMs=null, firstPublishedMs=null, modelFinishReason;
  const elapsed=()=>Math.max(0,clock()-start);
  function span(phase,from,to=elapsed()) {
    if (!intervals.has(phase)) intervals.set(phase,[]);
    intervals.get(phase).push([from,to]);
  }
  async function measure(phase,work) {
    const from=elapsed();
    try { return await work(); }
    finally { span(phase,from); }
  }
  function note(code) {
    if (issueNames.includes(code)) issues[code]=(issues[code]||0)+1;
  }
  function work(event) {
    const phase={plan:'plan',search_batch:'search',read_pages:'read',verify:'verify',consent:'consent'}[event.kind];
    if (event.state==='running'||event.state==='waiting') {
      if (phase&&!active.has(event.id)) active.set(event.id,[phase,elapsed()]);
      return;
    }
    const interval=active.get(event.id);
    if (interval) {
      active.delete(event.id);
      span(...interval);
    }
    if (event.kind==='verify') note(event.code);
  }
  function tool(record) {
    tools.calls++;
    if (['succeeded','replayed'].includes(record.outcome)) tools.success++;
    else {
      tools.errors++;
      note(issueNames.includes(record.code)?record.code:'TOOL_ERROR');
    }
    if (record.retry>0) tools.retries++;
  }
  async function model(role,retry,run,progress,{input,window,inputPrice,outputPrice}={}) {
    const from=elapsed();
    const call={role,retry:!!retry,offsetMs:ms(from),firstFragmentMs:null,usage:{},timing:{},estimated:pick({input},['input'],count),
      ...(count(window)!==null?{window}:{}),status:'running'};
    const bytes={answer:0,thought:0,tool:0}, first={}, last={};
    let updated=from;
    const refresh=()=>{
      const now=elapsed();
      if(now-updated>=400){updated=now;progress?.();}
    };
    function observe(type,text){
      if(typeof text!=='string'||!text)return;
      bytes[type]+=Buffer.byteLength(text);
      call.estimated.output=Math.ceil((bytes.answer+bytes.thought+bytes.tool)/3);
      if(type!=='thought')call.estimated[type]=Math.ceil(bytes[type]/3);
      if(type!=='tool'&&text.trim()){
        last[type]=elapsed();first[type]??=last[type];
        call.timing[type==='answer'?'visibleAnswerMs':'visibleThoughtMs']=ms(last[type]-first[type]);
      }
      refresh();
    }
    const cost=()=>{
      const input=call.usage.input??call.estimated.input,output=call.usage.output??call.estimated.output;
      if([input,output,inputPrice,outputPrice].every(value=>number(value)!==null)){
        call.costUsd=(input*inputPrice+output*outputPrice)/1e6;
      }
    };
    calls.push(call);
    progress?.();
    try {
      const result=await run({
        text(text) {
          observe('answer',text);
          if(role==='answer'&&firstAnswerMs===null){firstAnswerMs=ms(elapsed());progress?.();}
        },
        thought(text){observe('thought',text);},
        tool(text){observe('tool',text);},
        fragment() {
          if (call.firstFragmentMs!==null) return;
          const at=elapsed();
          call.firstFragmentMs=ms(at-from);
          if (firstProviderMs===null) {
            firstProviderMs=ms(at);
            progress?.();
          }
        },
        usage(value) {Object.assign(call.usage,pick(value,counts,count));cost();refresh();},
        timing(value) {Object.assign(call.timing,value);}
      });
      call.status='completed';
      call.finishReason=finishCode(result?.finishReason);
      if (role==='answer'&&call.finishReason) modelFinishReason=call.finishReason;
      return result;
    } catch (error) {
      call.status=['AbortError','ClientDisconnected'].includes(error.name)?'cancelled':'failed';
      throw error;
    } finally {
      cost();
      call.durationMs=ms(elapsed()-from);
      span(role,from);
      if (call.usage.total===undefined&&call.usage.input!==undefined&&call.usage.output!==undefined) {
        call.usage.total=call.usage.input+call.usage.output;
        call.totalCalculated=true;
      }
      progress?.();
    }
  }
  function snapshot(identity,status='running',reason) {
    return {version:1,...identity,status,reason,modelFinishReason,totalMs:ms(elapsed()),firstProviderMs,firstAnswerMs,firstPublishedMs,calls:[...calls],
      phases:Object.fromEntries([...intervals].map(([key,rows])=>[key,unionMs(rows)])),
      tools:{...tools},issues:{...issues},search:{...search}};
  }
  return {elapsed,span,measure,model,tool,work,note,snapshot,
    published:()=>{
      if(firstPublishedMs!==null)return false;
      firstPublishedMs=ms(elapsed());
      return true;
    },search:counts=>Object.assign(search,counts)};
}

export function cleanGenerationStats(raw) {
  if (raw?.version!==1||!statuses.includes(raw.status)) return null;
  const calls = (Array.isArray(raw.calls)?raw.calls:[]).slice(0,64).filter(call=>roles.includes(call?.role)).map(call=>({
    role:call.role,retry:call.retry===true,status:['running','completed','cancelled'].includes(call.status)?call.status:'failed',
    ...(finishCode(call.finishReason)?{finishReason:call.finishReason}:{}),
    ...(call.totalCalculated===true?{totalCalculated:true}:{}),
    ...pick(call,['offsetMs','durationMs','firstFragmentMs','costUsd','window'],number),usage:pick(call.usage,counts,count),
    ...(call.estimated?{estimated:pick(call.estimated,approximate,count)}:{}),
    timing:pick(call.timing,timings,number)
  }));
  return {version:1,status:raw.status,...(reasons.includes(raw.reason)?{reason:raw.reason}:{}),
    ...(finishCode(raw.modelFinishReason)?{modelFinishReason:raw.modelFinishReason}:{}),
    ...pick(raw,['totalMs','clientTotalMs','firstProviderMs','firstAnswerMs','firstPublishedMs','firstReceivedMs','firstVisibleMs','renderLagMs'],number),
    requestId:id(raw.requestId),taskId:id(raw.taskId),modelId:label(raw.modelId,180),
    modelName:label(raw.modelName,120),provider:label(raw.provider,120),
    phases:pick(raw.phases,phases,number),calls,tools:pick(raw.tools,['calls','success','errors','retries'],count),
    ...(raw.execution?{execution:pick(raw.execution,['attempted','executed','successful','failed','blocked','usefulRepeats','repeated','finalCalls','remaining'],count)}:{}),
    issues:pick(raw.issues,issueNames,count),search:{
      ...pick(raw.search,['searchQueries','found','read','used','reused','retries','webRequests','foundRaw','filtered',
        'failedReads','searchCacheHits','pageCacheHits','evidence','verified','rejected','firstSearchMs','firstToolMs',
        'iterations','resultBytes','publishedBlocks','repaired','direct','unavailable','unverified'],count),
      ...(verificationStates.includes(raw.search?.verification)?{verification:raw.search.verification}:{}),
      ...(['completed','partial','failed'].includes(raw.search?.answerStatus)?{answerStatus:raw.search.answerStatus}:{})
    }};
}

export function summarizeGeneration(stats) {
  const calls=stats?.calls||[];
  const tokens=Object.fromEntries(counts.map(key=>{
    let sum=0,known=0,estimated=false,partial=false;
    for (const call of calls) {
      const exact=call.usage[key];
      const input=call.usage.input??call.estimated?.input,output=call.usage.output??call.estimated?.output;
      const fallback=key==='total'&&input!==undefined&&output!==undefined?input+output:call.estimated?.[key];
      const value=exact??fallback;
      if(count(value)===null)continue;
      sum+=value;known++;estimated ||= exact===undefined;partial ||= call.status!=='completed';
    }
    return [key,{value:known?sum:null,partial:known>0&&(known<calls.length||partial),...(estimated?{estimated:true}:{})}];
  }));
  const amounts=calls.flatMap(call=>number(call.costUsd)===null?[]:[call.costUsd]);
  const streamed=Object.fromEntries(['answer','tool'].map(key=>{
    const values=calls.flatMap(call=>count(call.estimated?.[key])===null?[]:[call.estimated[key]]);
    return [key,{value:values.length?values.reduce((sum,value)=>sum+value,0):null,estimated:true}];
  }));
  const rate=(tokenCount,timeKey)=>{
    const known=calls.filter(call=>count(tokenCount(call))>0&&call.timing[timeKey]>0);
    const duration=known.reduce((sum,call)=>sum+call.timing[timeKey],0);
    const tokens=known.reduce((sum,call)=>sum+tokenCount(call),0);
    return {value:duration?1000*tokens/duration:null,partial:known.length>0&&known.length<calls.length,ms:duration||null};
  };
  const load=calls.filter(call=>number(call.timing.loadMs)!==null);
  const generation=rate(call=>call.timing.decodeTokens??call.usage.output,'decodeMs');
  const nativeRates=calls.filter(call=>call.timing.generationRate>0);
  const generationNative=nativeRates.length===1&&(calls.length===1||generation.value===null);
  if (generationNative) {
    generation.value=nativeRates[0].timing.generationRate;
    generation.partial=calls.length>1;
  }
  return {tokens,streamed,cost:{value:amounts.length?amounts.reduce((sum,value)=>sum+value,0):null,
    partial:amounts.length!==calls.length||calls.some(call=>call.status!=='completed')},
    generation,generationNative,totalCalculated:calls.some(call=>call.totalCalculated),
    prompt:rate(call=>call.timing.promptEvaluated,'promptMs'),
    loadMs:load.length?load.reduce((sum,call)=>sum+call.timing.loadMs,0):null,
    loadPartial:load.length>0&&load.length<calls.length,modelRetries:calls.filter(call=>call.retry).length};
}

export function clockText(milliseconds) {
  const seconds=Math.floor(Math.max(0,milliseconds)/1000);
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(part=>String(part).padStart(2,'0')).join(':');
}
