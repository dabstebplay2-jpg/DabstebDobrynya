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

export function taskStore(saved=[],persist) {
  const tasks=new Map(saved.filter(task=>task?.chatId&&task.id).map(task=>[task.chatId,task]));
  const running=new Map();
  const ordinary=new Map();
  let pending=Promise.resolve(), timer;
  function save() {
    clearTimeout(timer);timer=null;
    pending=pending.catch(()=>{}).then(()=>persist([...tasks.values()]));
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
    begin(data,controller,existing) {
      if (running.has(data.chatId)||ordinary.has(data.chatId)) {
        throw Object.assign(Error('В этом диалоге уже выполняется запрос.'),{status:409});
      }
      const task=existing||{id:randomUUID(),...data,partial:'',actions:[],reads:[],errors:[],steps:0,elapsed:0,
        usage:{input:0,output:0,reasoning:null,inputEstimated:false,outputEstimated:false},cost:0,mutationStarted:false};
      const start=Date.now(), fromStep=task.steps;
      Object.assign(task,{state:'running',stage:'prepare',reason:null,outcome:undefined,limits:data.limits,updatedAt:start,fromStep});
      tasks.set(task.chatId,task);
      const entry={controller,task,explicitStop:false};
      running.set(task.chatId,entry);
      return {
        task,save,schedule,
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
          if (task.reservation) {
            task.cost+=count.inputEstimated||count.outputEstimated?task.reservation:projectedCost(count.input,count.output,limits);
            task.reservation=0;
          }
          schedule();
        },
        finish(state,reason) {
          return entry.finishing ||= (async()=>{
            if (task.reservation) task.cost+=task.reservation;
            task.reservation=0;
            task.elapsed+=Date.now()-start;
            Object.assign(task,{state,stage:state,reason,updatedAt:Date.now()});
            try {await save();}
            catch (error) {
              Object.assign(task,{state:'failed',stage:'failed',reason:'storage'});
              throw error;
            } finally {
              running.delete(task.chatId);
            }
          })();
        },
        stopped:()=>entry.explicitStop
      };
    },
    stop(chatId,id) {
      const entry=running.get(chatId);
      if (!entry||entry.task.id!==id||entry.finishing) return false;
      entry.explicitStop=true;
      entry.controller.abort();
      return true;
    },
    checkpoint:save
  };
}
