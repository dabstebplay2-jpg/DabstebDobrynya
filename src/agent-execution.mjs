import {createHash} from 'node:crypto';

// Preserve the existing ceilings for ordinary turns and reserve their last answer round.
export const agentLimits=Object.freeze({answerRounds:7,toolCalls:24,noProgress:3});
export const agentReasons={tool_budget:'Исчерпан бюджет операций с инструментами.',
  no_progress:'Дальнейшие операции не приносят новых результатов.',
  tool_unavailable:'Нужный инструмент недоступен.',provider:'Модельный вызов не завершился.',
  context:'Достигнут предел рабочего контекста.',length:'Достигнут лимит вывода модели.',
  steps:'Исчерпан бюджет модельных вызовов.',budget:'Исчерпан бюджет расходов.',timeout:'Истекло время выполнения.',
  folder_revoked:'Доступ к локальной папке отозван.',tool:'Часть операций не удалось завершить.'};

export function toolDisposition(error) {
  const code=error?.code||'';
  if(/CANCELLED|ABORTED|REVOKED/u.test(code))return 'cancelled';
  if(/BUDGET|SEARCH_LIMIT|FOLDER_CONTEXT_LIMIT|RETRY_LIMIT/u.test(code))return 'budget';
  if(/PERMISSION|CONSENT|PATH_BLOCKED/u.test(code))return 'permission';
  if(/INVALID_|VALIDATION|NORMALIZATION|DUPLICATE_TOOL_ARGUMENTS/u.test(code))return 'arguments';
  if(error?.retryable===true)return 'transient';
  if(/UNKNOWN_TOOL|UNAVAILABLE|NOT_AVAILABLE/u.test(code))return 'unavailable';
  if(/OUTCOME_UNKNOWN|EXECUTION_FAILED/u.test(code))return 'execution';
  return 'error';
}

export function createAgentExecution(emit,{limits=agentLimits}={}) {
  const seen=new Map();
  let sequence=0,attempted=0,executed=0,successful=0,failed=0,blocked=0,usefulRepeats=0,repeated=0,streak=0,repeatStreak=0,finalCalls=0;
  let stopped;
  const remaining=()=>Math.max(0,limits.toolCalls-attempted);
  const snapshot=()=>({attempted,executed,successful,failed,blocked,usefulRepeats,repeated,finalCalls,remaining:remaining()});
  function event(state,detail={}) {
    const {tool,code,...rest}=detail;
    emit({type:'agent_execution',version:1,sequence:++sequence,state,...rest,
      ...(typeof tool==='string'?{tool:/^[\w-]{1,64}$/u.test(tool)?tool:'unknown_tool'}:{}),
      ...(typeof code==='string'&&/^[A-Z0-9_]{1,64}$/u.test(code)?{code}:{}),budget:snapshot()});
  }
  function admit() {
    if(remaining()>0){attempted++;return null;}
    blocked++;
    return {code:'AGENT_TOOL_BUDGET',message:agentReasons.tool_budget,retryable:false,remaining:0};
  }
  function observe(exchange,{progressed:measuredProgress}={}) {
    const {call,result}=exchange;
    if(result.error?.code==='AGENT_TOOL_BUDGET')return {progressed:false,category:'budget'};
    if(call.dispatched)executed++;
    const key=call.signature;
    const signature=result.ok?createHash('sha256').update(JSON.stringify(result)).digest('hex'):result.error?.code;
    const previous=key?seen.get(key):undefined;
    const duplicate=(previous!==undefined&&previous===signature)||call.outcome==='replayed'||call.outcome==='duplicate'||
      result.error?.code==='DUPLICATE_TOOL_ARGUMENTS';
    if(key&&call.outcome!=='duplicate')seen.set(key,signature);
    if(result.ok)successful++;else failed++;
    if(duplicate)repeated++;
    if(result.ok&&!duplicate&&previous!==undefined)usefulRepeats++;
    const progressed=measuredProgress??(result.ok&&!duplicate);
    streak=progressed?0:streak+1;
    repeatStreak=duplicate?repeatStreak+1:0;
    return {progressed,category:result.ok?(result.warning?'partial':undefined):toolDisposition(result.error)};
  }
  const stagnant=(repeatOnly=false)=>(repeatOnly?repeatStreak:streak)>=limits.noProgress;
  function skipRepeated(call,repeatOnly=false) {
    if(!stagnant(repeatOnly)||!seen.has(call.signature))return null;
    return {code:'AGENT_NO_PROGRESS',message:agentReasons.no_progress,retryable:false};
  }
  function finalize(reason) {
    if(stopped)return false;
    stopped=reason;
    event('finalize',{reason});
    return true;
  }
  return {admit,observe,skipRepeated,remaining,snapshot,event,finalize,stagnant,finalCall:()=>{finalCalls++;}};
}
