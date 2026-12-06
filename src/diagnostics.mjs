import {randomUUID} from 'node:crypto';

export const components={backend:'Сервер приложения',frontend:'Интерфейс',provider:'Модель и API',engine:'Локальные движки',
  agent:'Агент',search:'Веб-поиск',reader:'Чтение страниц',verification:'Проверка источников',context:'Контекстное окно',
  resources:'Resource Guard',workspace:'Workspace',folders:'Локальные папки',filesystem:'Файловая система',
  permission:'Разрешения',storage:'Хранилище',tools:'Инструменты'};
const severities=new Set(['ok','warning','partial','error','unavailable','recovering','cancelled']);
const taskStatuses=new Set(['completed','paused','cancelled','failed']);
const identifiers=/^[\w.-]{1,80}$/u;
const codePattern=/^[A-Z][A-Z0-9_]{1,63}$/u;
const safeId=value=>typeof value==='string'&&identifiers.test(value)?value:undefined;
const short=value=>typeof value==='string'?value.replace(/[\r\n\u0000-\u001f]/gu,' ').slice(0,400):'';
const advice={backend:'Проверьте, доступен ли локальный сервер приложения.',frontend:'Обновите страницу приложения.',
  provider:'Проверьте подключение, разрешения или выберите доступную модель.',engine:'Проверьте последнюю ошибку и журнал движка в «Локальных моделях».',
  search:'Проверьте настройки поисковых движков. При временном ограничении дождитесь указанного времени.',
  reader:'Откройте источник вручную или выберите другую доступную страницу.',verification:'Проверьте ключевые утверждения по доступным источникам.',
  context:'Сократите запрос или откройте настройки контекста.',resources:'Освободите ресурсы или выберите более лёгкий профиль.',
  workspace:'Проверьте проект и журнал операции.',folders:'Проверьте подключение и доступ к папке.',filesystem:'Проверьте путь, доступ и свободное место.',
  permission:'Проверьте разрешения в интерфейсе перед новой попыткой.',storage:'Проверьте доступ на запись и свободное место.',
  tools:'Откройте подробности этапа, чтобы выбрать следующее действие.'};
const descriptions={REQUEST_COMPLETED:'Операция завершена.',SERVER_READY:'Приложение отвечает.',FRONTEND_READY:'Интерфейс загружен.',
  FRONTEND_RUNTIME:'В интерфейсе возникла ошибка.',FRONTEND_REQUEST_INTERRUPTED:'Поток ответа был прерван.',
  FRONTEND_STREAM_READY:'Получение ответа восстановлено.',PROVIDER_RESPONSE:'Модель ответила.',
  CONNECTION_UNAVAILABLE:'Связь с компонентом прервалась.',ACCESS_DENIED:'Компонент отклонил доступ.',
  OPERATION_TIMEOUT:'Компонент не ответил вовремя.',NOT_FOUND:'Запрошенный объект недоступен.',
  INVALID_REQUEST:'Компонент не принял параметры операции.',SERVICE_UNAVAILABLE:'Компонент временно недоступен.',
  PROVIDER_RATE_LIMIT:'Провайдер ограничил частоту запросов.',AGENT_FAILED:'Агент завершил задачу с ошибкой.',
  AGENT_COMPLETED:'Агент завершил задачу.',AGENT_CANCELLED:'Выполнение задачи отменено.',
  AGENT_LENGTH:'Генерация приостановлена по лимиту вывода.',AGENT_CONTEXT:'Задача приостановлена по лимиту контекста.',
  TOOL_CALL_UNRESOLVED:'Агент не смог завершить вызов инструмента.',
  FILESYSTEM_DENIED:'Файловая система отклонила операцию.',FILESYSTEM_FULL:'Недостаточно места для файловой операции.',
  FILESYSTEM_BUSY:'Файл занят другой операцией.'};

export const isDiagnosticRecord=raw=>!!raw&&Object.hasOwn(components,raw.component)&&severities.has(raw.severity);

function clean(raw) {
  if(!isDiagnosticRecord(raw))return null;
  const code=typeof raw.code==='string'&&codePattern.test(raw.code)?raw.code:'OPERATION_FAILED';
  const operation=safeId(raw.operation)||'request';
  const retryAt=Number.isSafeInteger(raw.retryAt)&&raw.retryAt>0&&raw.retryAt<=8640000000000000?raw.retryAt:undefined;
  const engineDetails=raw.providers??raw.details?.providers;
  const providers=Array.isArray(engineDetails)?engineDetails.slice(0,20).flatMap(value=>
    value&&typeof value.name==='string'&&/^[-.\w ()]{1,48}$/u.test(value.name)&&typeof value.code==='string'&&codePattern.test(value.code)?
      [{name:value.name,code:value.code}]:[]):[];
  const status=raw.httpStatus??raw.details?.httpStatus;
  const httpStatus=Number.isInteger(status)&&status>=100&&status<=599?status:undefined;
  const taskId=safeId(raw.taskId);
  const taskStatus=taskId&&taskStatuses.has(raw.status)?raw.status:undefined;
  return {id:safeId(raw.id)||randomUUID(),time:Number.isSafeInteger(raw.time)&&raw.time>0?raw.time:Date.now(),
    component:raw.component,operation,code,severity:raw.severity,
    requestId:safeId(raw.requestId),chatId:safeId(raw.chatId),message:short(raw.message)||descriptions[code]||components[raw.component]+' · '+code,
    ...(taskStatus?{taskId,status:taskStatus,committed:typeof raw.committed==='boolean'?raw.committed:undefined}:{}),
    reason:taskStatus?(raw.reason===null?null:safeId(raw.reason)||code):httpStatus?'HTTP '+httpStatus:safeId(raw.reason)||code,
    recommendation:advice[raw.component]||'',
    retryable:raw.retryable===true,retryAt,recovery:raw.severity==='ok'?'restored':raw.severity==='recovering'?'checking':'pending',
    details:{httpStatus,providers}};
}

// Public descriptions are supplied by callers from fixed application vocabulary.
// The store deliberately ignores exception messages, URLs, tool arguments and provider content.
export function createDiagnostics(saved=[],{write,onWriteError}={}) {
  let writer=write;
  const history=(Array.isArray(saved)?saved:[]).slice(0,240).map(clean).filter(Boolean);
  const current=new Map();
  const scope=e=>e.component+':'+e.operation;
  for(const entry of history.toReversed())if(entry.severity!=='cancelled')current.set(scope(entry),entry);
  let pending=Promise.resolve();
  function report(event) {
    const entry=clean(event);if(!entry)return null;
    const key=scope(entry),previous=current.get(key);
    const same=previous&&['code','severity','retryAt','reason'].every(field=>previous[field]===entry[field])&&
      JSON.stringify(previous.details)===JSON.stringify(entry.details);
    if(same&&entry.severity==='ok'&&!entry.taskId)return previous;
    if(same&&entry.time-previous.time<5000&&!entry.requestId)return previous;
    if(entry.severity!=='cancelled')current.set(key,entry);
    if(entry.severity==='ok'&&(!previous||previous.severity==='ok'))return entry;
    history.unshift(entry);if(history.length>240)history.pop();
    if(writer)pending=pending.catch(()=>{}).then(async()=>{
      if(!writer)return;
      try {await writer(history.slice());}
      catch(error){writer=undefined;onWriteError?.(error);}
    });
    return entry;
  }
  function snapshot() {
    const weight={unknown:0,ok:1,recovering:2,cancelled:2,partial:3,warning:3,error:4,unavailable:5};
    const operationOutcome=event=>/VERSION_CONFLICT|(?:^|_)BUDGET(?:_|$)|INVALID_(?:REQUEST|TOOL)|TOOL_NO_PROGRESS|TOOL_CALL_UNRESOLVED/u.test(event.code);
    const result=Object.entries(components).map(([id,name])=>{
      const values=[...current.values()].filter(event=>event.component===id&&!operationOutcome(event)).map(event=>event.retryAt<=Date.now()&&event.severity==='unavailable'?
        {...event,severity:'recovering',recovery:'checking'}:event);
      values.sort((a,b)=>weight[b.severity]-weight[a.severity]||b.time-a.time);
      return {id,name,status:values[0]?.severity||'unknown',event:values[0]};
    });
    const status=result.reduce((top,item)=>{
      const critical=['backend','frontend'].includes(item.id);
      const level=!critical&&weight[item.status]>=4?'warning':item.status;
      return weight[level]>weight[top]?level:top;
    },'unknown');
    return {status,components:result,history:history.slice()};
  }
  return {report,snapshot,flushed:()=>pending};
}

export function diagnosticFailure(error) {
  const status=error?.upstreamStatus||error?.status;
  const filesystem={EACCES:'FILESYSTEM_DENIED',EPERM:'FILESYSTEM_DENIED',ENOSPC:'FILESYSTEM_FULL',EBUSY:'FILESYSTEM_BUSY'};
  const code=Object.hasOwn(filesystem,error?.code)?filesystem[error.code]:typeof error?.code==='string'&&codePattern.test(error.code)?error.code:
    error?.taskReason==='context'?'CONTEXT_LIMIT':error?.name==='TimeoutError'?'OPERATION_TIMEOUT':
    error?.type==='network'?'CONNECTION_UNAVAILABLE':error?.type==='protocol'?'PROVIDER_STREAM_PROTOCOL':
    error?.type==='interrupted'?'PROVIDER_STREAM_INTERRUPTED':status===429?'PROVIDER_RATE_LIMIT':status===403||status===401?'ACCESS_DENIED':
    status===503?'SERVICE_UNAVAILABLE':status===404?'NOT_FOUND':status===400?'INVALID_REQUEST':'OPERATION_FAILED';
  const reason=error?.name==='TimeoutError'?'TimeoutError':safeId(error?.code);
  return {code,reason,httpStatus:status,retryable:status===429||status>=500||error?.type==='network'||error?.name==='TimeoutError'||error?.code==='EBUSY'};
}
