import {createHash,randomUUID} from 'node:crypto';
import {argumentType,normalizeToolArguments,toolProblem} from './tool-arguments.mjs';

const serializable = value=>JSON.stringify(value,(_key,value)=>{
  if (value && typeof value==='object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]));
  }
  return value;
});
const fingerprint = value=>createHash('sha256').update(serializable(value)??'missing').digest('hex');
const fixedError = (code,message,extra={}) => ({code,message,retryable:false,...extra});
const CORRECTIONS = 2;

export function toolRegistry(entries, permissions, {chatId=null,provider,model,log=()=>{},notify=()=>{},observe=()=>{},signal,lookupMutation}={}) {
  const tools = new Map(entries.map(entry=>[entry.name,entry]));
  if (tools.size!==entries.length) throw new Error('Duplicate DTR tool identifier.');
  const failures = new Map(), executions = new Map(), uncertain = new Set(), blockedPaths = new Map();
  const unavailable = entry => !permissions.has(entry.permission)?fixedError('TOOL_PERMISSION_REQUIRED','Для инструмента требуется действующее разрешение.'):
    entry.availability?.()||(!entry.available()?fixedError('TOOL_NOT_AVAILABLE','Инструмент недоступен для этого шага.'):null);
  function offer(include=()=>true) {
    return new Map([...tools.values()].filter(entry=>!unavailable(entry)&&include(entry.name))
      .map(entry=>[entry.name,entry.describe()]));
  }
  function reason(name) {const entry=tools.get(name);return entry?unavailable(entry):fixedError('UNKNOWN_TOOL','Неизвестный инструмент.');}
  async function invoke(inbound,offered,{projectId=null,block,skip}={}) {
    const started=performance.now(), entry=tools.get(inbound.name);
    const call={id:randomUUID(),wireId:inbound.id||null,name:inbound.name,rawArguments:inbound.rawArguments,
      arguments:null,chatId,projectId,state:'received'};
    const tool=entry?.name||'unknown';
    const scope=JSON.stringify([tool,entry?.scope==='chat'?chatId:projectId]);
    const changes=[], previous=failures.get(scope)||{count:0,keys:new Set()};
    let validation='skipped', normalization='skipped', rejectedPath;
    const retry=previous.count;
    const finish=(state,result,outcome=state)=>{
      call.state=state;call.outcome=outcome;
      log({event:'dtr.tool',provider,model,tool,callId:call.id,argumentType:argumentType(call.rawArguments),
        normalization,conversions:changes,validation,code:result.error?.code,field:result.error?.field,
        received:result.error?.received,retry,durationMs:Math.round(performance.now()-started),outcome});
      observe({id:call.id,tool,phase:result.ok?'completed':'error',args:call.arguments,result});
      if (!result.ok) notify({phase:'failed',tool,error:result.error});
      return {call,result};
    };
    const reject=(error,state='rejected')=>finish(state,{ok:false,error:{...error,tool}});
    const duplicate=problem=>reject({...problem,...fixedError('DUPLICATE_TOOL_ARGUMENTS',
      'Этот ошибочный вызов уже отклонён.'+(problem.code==='FOLDER_PATH_BLOCKED'?' '+problem.message:''),
      {originalCode:problem.code})});
    const definition=offered.get(inbound.name);
    if (block) return reject(block,'budget_blocked');
    if (!entry) return reject(fixedError('UNKNOWN_TOOL','Неизвестный инструмент.'));
    const availability=unavailable(entry);
    if (availability) return reject(availability);
    if (!definition) return reject(fixedError('TOOL_NOT_AVAILABLE','Инструмент недоступен для этого шага.'));
    if (retry>CORRECTIONS) return reject(fixedError('TOOL_RETRY_LIMIT','Лимит исправлений аргументов исчерпан.'));
    try {
      if (inbound.invalid) throw toolProblem('INVALID_TOOL_CALL','$','complete, unambiguous tool input',
        'incomplete or conflicting stream','Провайдер передал неполный или неоднозначный вызов.');
      call.arguments=entry.normalize ? entry.normalize(call.rawArguments) : normalizeToolArguments(call.rawArguments,definition.function.parameters,changes);
      normalization=changes.length?'converted':'unchanged';
      if (entry.rejectionPath) {
        rejectedPath=fingerprint([scope,entry.rejectionPath(call.arguments)]);
        if (blockedPaths.has(rejectedPath)) return duplicate(blockedPaths.get(rejectedPath));
      }
      entry.validate?.(call.arguments);
      call.signature=fingerprint([scope,entry.progressKey?.(call.arguments)??call.arguments]);
      validation='valid';
    } catch (error) {
      const problem=error.toolProblem;
      if (!problem) return reject(fixedError('TOOL_VALIDATION_FAILED','Проверка аргументов не завершилась.'));
      const parseError=['INVALID_TOOL_CALL','INVALID_TOOL_JSON','TOOL_NORMALIZATION_FAILED','TOOL_ARGUMENT_LIMIT'].includes(problem.code);
      normalization=parseError?'failed':changes.length?'converted':'unchanged';
      validation=parseError?'skipped':'invalid';
      const parsedRoot=changes.some(change=>change.field==='$');
      const signature=fingerprint([problem.code,problem.field,rejectedPath??call.arguments??
        (parsedRoot?JSON.parse(call.rawArguments):call.rawArguments)]);
      call.signature=signature;
      previous.count++;
      failures.set(scope,previous);
      if (previous.keys.has(signature)) return duplicate(problem);
      previous.keys.add(signature);
      return reject({...problem,retryable:problem.retryable&&previous.count<=CORRECTIONS});
    }
    const key=entry.mutates?fingerprint([scope,call.arguments]):null;
    call.ledgerKey=key;
    if (key && executions.has(key)) {
      const result=await executions.get(key);
      return finish(result.ok?'succeeded':'failed',result,result.ok?'replayed':'duplicate_execution_failure');
    }
    const committed=key&&lookupMutation?.(call);
    if (committed) return finish('succeeded',{ok:true,...committed,replayed:true},'replayed');
    const mutationGroup=entry.mutationGroup||tool;
    if (key&&uncertain.has(mutationGroup)) return reject(fixedError('TOOL_OUTCOME_UNKNOWN',
      'Сначала проверьте состояние операции. Запись приостановлена.'));
    if (signal?.aborted) return reject(fixedError('TOOL_CANCELLED','Операция отменена.'));
    const repeated=skip?.(call);
    if(repeated)return reject(repeated,'duplicate');
    const execute=async()=>{
      if(signal?.aborted)return {ok:false,error:{...fixedError('TOOL_CANCELLED','Операция отменена.'),tool}};
      call.state='running';call.dispatched=true;
      observe({id:call.id,tool,phase:'running',args:call.arguments});
      notify({phase:'running',tool});
      try {
        const data=await entry.run(call.arguments,call);
        if (data?.ok===false) return data;
        return {ok:true,...data};
      } catch (error) {
        const problem=error.toolProblem;
        if (key&&!problem) uncertain.add(mutationGroup);
        return {ok:false,error:{...(problem||fixedError('TOOL_EXECUTION_FAILED','Операцию не удалось завершить.')),tool}};
      }
    };
    const pending=Promise.resolve().then(execute);
    if (key) executions.set(key,pending);
    const result=await pending;
    if (rejectedPath && result.error?.code==='FOLDER_PATH_BLOCKED') blockedPaths.set(rejectedPath,result.error);
    if (key && result.error?.retryable) executions.delete(key);
    return finish(result.ok?'succeeded':'failed',result);
  }
  return {offer,invoke,reason,budget:name=>tools.get(name)?.budget?.()};
}
