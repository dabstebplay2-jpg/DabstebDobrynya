import {randomUUID} from 'node:crypto';
import {actualUsage,projectedCost,taskError} from './context-manager.mjs';

export const taskReasons={
  length:'Достигнут лимит вывода.',context:'Недостаточно контекста.',steps:'Лимит запросов за запуск исчерпан.',
  timeout:'Лимит времени исчерпан.',budget:'Бюджет расходов исчерпан.',pricing:'Для бюджета нужны тарифы и поддерживаемый лимит вывода.',
  stopped:'Остановлено пользователем.',interrupted:'Соединение прервано.',tool:'Нужна повторная проверка операции.',
  unsafe:'Для удаления требуется новая явная команда.',paid:'Для автопродолжения через API установите бюджет расходов.',
  provider:'Запрос к модели завершился ошибкой.', internal:'Приложение DD не смогло завершить задачу.',
  storage:'Не удалось сохранить состояние задачи.'
};

export function taskStore(saved=[],persist,repository) {
  const tasks=new Map(saved.filter(task=>task?.chatId&&task.id).map(task=>[task.chatId,task]));
  let committed=new Map(structuredClone([...tasks]));
  const running=new Map();
  const pendingCommands=new Map();
  const ordinary=new Map();
  let pending=Promise.resolve(), timer;
  function save(finishing,update) {
    clearTimeout(timer);timer=null;
    pending=pending.catch(()=>{}).then(async()=>{
      const snapshot=structuredClone([...tasks.values()].flatMap(task=>{
        if(task===finishing)return [{...task,...update}];
        if(task.committed!==false)return [task];
        // A later checkpoint of another chat must not persist a local write failure.
        return committed.has(task.chatId)?[committed.get(task.chatId)]:[];
      }));
      await persist(snapshot);
      committed=new Map(snapshot.map(task=>[task.chatId,task]));
      if(finishing)Object.assign(finishing,update);
    });
    return pending;
  }
  function schedule() {
    timer ||= setTimeout(()=>{void save().catch(error=>console.error('Task checkpoint:',error.code||error.name));},350);
  }
  for (const task of tasks.values()) {
    if (task.state==='running') {
      task.state='paused';task.reason='interrupted';task.stage='paused';
      if (task.reservation) task.cost=(task.cost||0)+task.reservation;
      task.reservation=0;
      schedule();
    }
  }
  return {
    get:chatId=>tasks.get(chatId),
    pendingCommand:commandId=>pendingCommands.get(commandId),
    list:()=>[...tasks.values()].map(({chatId,state,id})=>({chatId,state,id})),
    running:chatId=>running.has(chatId),
    enterOrdinary(chatId) {
      ordinary.set(chatId,(ordinary.get(chatId)||0)+1);
      return () => {
        const left=ordinary.get(chatId)-1;
        if (left) ordinary.set(chatId,left);
        else ordinary.delete(chatId);
      };
    },
    begin(data,controller,existing,command) {
      if (running.has(data.chatId)||ordinary.has(data.chatId)) {
        throw Object.assign(Error('В этом диалоге уже выполняется запрос.'),{status:409});
      }
      const task=(repository&&existing?structuredClone(existing):existing)||{id:randomUUID(),...data,partial:'',actions:[],reads:[],errors:[],steps:0,elapsed:0,
        usage:{input:0,output:0,reasoning:null,inputEstimated:false,outputEstimated:false},cost:0,mutationStarted:false};
      if(existing?.pendingWorkspaceKey){
        task.mutationStarted=false;
        delete task.pendingWorkspaceKey;
      }
      const start=Date.now(), fromStep=task.steps;
      Object.assign(task,{state:'running',stage:'prepare',reason:null,outcome:undefined,requestId:undefined,committed:undefined,checkpoint:undefined,
        limits:data.limits,updatedAt:start,fromStep,eventSeq:0,cancelRequestedAt:undefined,phaseDeadline:undefined,
        fromCost:task.cost,attemptActualCost:null,attemptUsage:{input:0,output:0,reasoning:null},
        attemptEstimatedUsage:{input:0,output:0}});
      if(!repository)tasks.set(task.chatId,task);
      const entry={controller,task,explicitStop:false};
      running.set(task.chatId,entry);
      let ready, identity, checkpointTimer;
      if(repository){
        ready=Promise.resolve().then(()=>existing?
          repository.beginAttempt({taskId:task.id,revision:task.revision,attemptId:task.attemptId,ownerEpoch:task.ownerEpoch},task):
          repository.create(command,task)).then(result=>{
          if(result.duplicate)running.delete(task.chatId);
          else {
            remember(result,task);
            tasks.set(task.chatId,task);
          }
          return result;
        },error=>{
          running.delete(task.chatId);
          throw error;
        }).finally(()=>{if(command)pendingCommands.delete(command.commandId);});
        if(command)pendingCommands.set(command.commandId,{...command,ready});
      }
      function remember(result,row) {
        const {revision,lastAttemptId:attemptId}=result.task, {ownerEpoch}=result.attempt;
        identity={taskId:task.id,revision,attemptId,ownerEpoch};
        Object.assign(task,{revision,attemptId,ownerEpoch});
        committed.set(task.chatId,{id:task.id,state:row.state,reason:row.reason,requestId:row.requestId});
      }
      let checkpointQueue=ready;
      function checkpoint(update) {
        if(!repository)return update?save(task,update):save();
        clearTimeout(checkpointTimer);checkpointTimer=null;
        checkpointQueue=checkpointQueue.catch(()=>{}).then(async()=>{
          const row={...task,...update};
          const result=await (update?repository.finishAttempt(identity,row):repository.commit(identity,row));
          remember(result,row);
          if(update)Object.assign(task,update);
        });
        return checkpointQueue;
      }
      function scheduleProgress() {
        if(!repository)return schedule();
        if(!entry.finishing)checkpointTimer ||= setTimeout(()=>{
          void checkpoint().catch(error=>console.error('Task checkpoint:',error.code||error.name));
        },350);
      }
      entry.checkpoint=checkpoint;
      return {
        task,ready,save:()=>checkpoint(),schedule:scheduleProgress,
        beforeStep(context) {
          const limits=task.limits;
          if (task.steps-fromStep>=limits.maxSteps) throw taskError('steps',taskReasons.steps);
          if (Date.now()-start>=limits.seconds*1000) throw taskError('timeout',taskReasons.timeout);
          if (limits.budget!==undefined) {
            if (![limits.inputPrice,limits.outputPrice].every(Number.isFinite)||!limits.outputEnforced)
              throw taskError('pricing',taskReasons.pricing);
            const reserve=projectedCost(limits.window,context.outputLimit??limits.output,limits);
            if (task.cost+reserve>limits.budget+1e-12) throw taskError('budget',taskReasons.budget);
            task.reservation=reserve;
          }
          task.steps++;
          task.stage='model';
          task.context=context;
        },
        skipStep() {
          task.steps--;
          task.reservation=0;
        },
        usage(measured,estimates) {
          const count=actualUsage(measured,estimates), limits=task.limits;
          task.lastUsage=count;
          task.usage.input+=count.input;
          task.usage.output+=count.output;
          if (count.reasoning!==null) task.usage.reasoning=(task.usage.reasoning||0)+count.reasoning;
          task.usage.inputEstimated ||= count.inputEstimated;
          task.usage.outputEstimated ||= count.outputEstimated;
          task.attemptUsage.input+=count.input;
          task.attemptUsage.output+=count.output;
          if(count.reasoning!==null)task.attemptUsage.reasoning=(task.attemptUsage.reasoning||0)+count.reasoning;
          if(count.inputEstimated)task.attemptEstimatedUsage.input+=count.input;
          if(count.outputEstimated)task.attemptEstimatedUsage.output+=count.output;
          const measuredCost=!count.inputEstimated&&!count.outputEstimated&&[limits.inputPrice,limits.outputPrice].every(Number.isFinite)?
            projectedCost(count.input,count.output,limits):null;
          if(measuredCost!==null)task.attemptActualCost=(task.attemptActualCost??0)+measuredCost;
          if (task.reservation) {
            task.cost+=measuredCost??task.reservation;
            task.reservation=0;
          }
          scheduleProgress();
        },
        finish(select,reason) {
          if(entry.finishing)return entry.finishing;
          let resolve,reject;
          entry.finishing=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
          settle().then(resolve,reject);
          return entry.finishing;

          async function settle() {
            try {
              // Claim the attempt and select its result synchronously before any checkpoint I/O.
              let selected, selectionFailure;
              try {
                selected={...Object.freeze(typeof select==='function'?select():{state:select,reason})};
                if(!['completed','paused','cancelled','failed'].includes(selected.state))throw Error('Invalid terminal task state');
              } catch {
                selected={state:'failed',reason:'internal'};
                selectionFailure={selectionFailed:true};
              }
              const {state,reason:finalReason,outcome,requestId=data.requestId}=selected;
              if (task.reservation) task.cost+=task.reservation;
              task.reservation=0;
              task.elapsed+=Date.now()-start;
              try {
                await checkpoint({state,stage:state,reason:finalReason,outcome,requestId,updatedAt:Date.now(),phaseDeadline:null});
                entry.result=Object.freeze({...selected,requestId,committed:true,...selectionFailure});
              } catch (error) {
                const last=committed.get(task.chatId);
                const checkpoint=last?Object.freeze({id:last.id,state:last.state,reason:last.reason,requestId:last.requestId}):null;
                const failed={state:'failed',reason:'storage',requestId,committed:false,checkpoint};
                Object.assign(task,failed,{stage:'failed',outcome:undefined});
                entry.result=Object.freeze({...failed,...selectionFailure});
                throw error;
              }
              return entry.result;
            } finally {
              running.delete(task.chatId);
            }
          }
        },
        get result() {return entry.result;},
        stopped:()=>entry.explicitStop
      };
    },
    stop(chatId,id) {
      const entry=running.get(chatId);
      if (!entry||entry.task.id!==id||entry.finishing) return false;
      if(!entry.explicitStop){
        entry.explicitStop=true;
        if(repository){
          entry.task.cancelRequestedAt=Date.now();
          entry.stopWrite=entry.checkpoint();
        }
        entry.controller.abort();
      }
      return entry.stopWrite||true;
    },
    checkpoint:save
  };
}
