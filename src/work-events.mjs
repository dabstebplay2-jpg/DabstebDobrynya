const labels = {
  resource_guard: 'Resource Guard остановил генерацию',
  extension: 'Внешний HTTP-инструмент',
  request: 'Понимаю запрос', plan: 'Определяю, нужен ли поиск', answer: 'Формирую ответ',
  web_search: 'Ищу информацию в интернете', read_sources: 'Открываю найденные страницы',
  read_pages: 'Открываю найденные страницы', search_batch: 'Ищу информацию в интернете',
  search_result:'Получаю выдачу провайдера',search_entity:'Уточняю предмет поиска',search_resolution:'Определяю предмет поиска',
  search_rank:'Отбираю релевантные результаты',search_read_failure:'Не удалось прочитать страницу',
  search_evidence:'Сопоставляю прочитанные фрагменты',search_verdict:'Результат проверки ответа',
  research_route:'Определяю тему и объём поиска',research_repair:'Перепроверяю исправленный текст',
  image_search: 'Ищу изображения', verify: 'Проверяю источники', publish_section: 'Проверяю часть ответа',
  memory_context: 'Использую память', memory_list: 'Просматриваю память', memory_search: 'Ищу в памяти',
  memory_add: 'Сохраняю запись памяти', memory_update: 'Обновляю запись памяти', memory_delete: 'Удаляю запись памяти',
  python_execute: 'Выполняю Python', execution_files: 'Передаю файлы сессии', execution_status: 'Проверяю среду исполнения',
  skill_python: 'Выполняю Python-скрипт навыка',
  artifact_create: 'Создаю файл',
  folder_list: 'Просматриваю папку', folder_read: 'Читаю файл', folder_search: 'Ищу по файлам',
  coding_progress:'Обновляю план работы', coding_diff:'Проверяю Git diff', coding_create:'Создаю файл', coding_mkdir:'Создаю каталог',
  coding_patch:'Правлю файл', coding_remove:'Удаляю файл', coding_run:'Запускаю команду', coding_finish:'Завершаю задачу',
  workspace_create: 'Создаю проект', workspace_list: 'Просматриваю проект', workspace_read: 'Читаю файл',
  workspace_write: 'Сохраняю изменения', workspace_patch: 'Правлю файл', workspace_remove: 'Перемещаю файл в корзину',
  workspace_open: 'Открываю проект', workspace_export: 'Готовлю архив', consent: 'Ожидаю согласия на передачу данных',
  recovery: 'Уточняю вызов инструмента', finalize:'Подвожу итог по полученным данным', tool: 'Вызываю инструмент'
};
const statuses = new Set(['waiting','running','completed','error','cancelled','partial']);
export const workLabel = kind => Object.hasOwn(labels,kind) ? labels[kind] : labels.tool;
const stages = new Set(['prepare','analyze','plan','execute','permission','process','compact','recover','finalize',
  'completed','partial','cancelled','limited','failed']);
const counters = ['attempted','executed','successful','failed','blocked','usefulRepeats','repeated','finalCalls','remaining'];

export function cleanAgentEvent(raw,clean=String) {
  if (raw?.version!==1 || !stages.has(raw.state) || !Number.isSafeInteger(raw.sequence) || raw.sequence<1) return null;
  const event={version:1,state:raw.state,sequence:raw.sequence};
  for (const key of ['requestId','taskId','operation','tool','callId','code','category','reason']) {
    if (typeof raw[key]!=='string') continue;
    const value=clean(raw[key]);
    if (/^[a-z0-9_:-]{1,160}$/iu.test(value)) event[key]=value;
  }
  if (typeof raw.progressed==='boolean') event.progressed=raw.progressed;
  event.budget=Object.fromEntries(counters.filter(key=>Number.isSafeInteger(raw.budget?.[key])&&raw.budget[key]>=0)
    .map(key=>[key,raw.budget[key]]));
  return event;
}

export function cleanWorkEvent(raw, clean = String) {
  if (!raw || typeof raw.id!=='string' || !/^[\w-]{1,80}$/u.test(raw.id) || !statuses.has(raw.state)) return null;
  return {
    id:raw.id,kind:Object.hasOwn(labels,raw.kind) ? raw.kind : 'tool',state:raw.state,
    ...(Number.isSafeInteger(raw.elapsedMs)&&raw.elapsedMs>=0?{elapsedMs:Math.min(raw.elapsedMs,3600000)}:{}),
    ...(Number.isSafeInteger(raw.count)&&raw.count>1&&raw.count<=100?{count:raw.count}:{}),
    ...(Array.isArray(raw.items)?{items:raw.items.filter(item=>typeof item==='string').slice(0,12).map(item=>clean(item).slice(0,380))}:{}),
    ...(typeof raw.error==='string'?{error:clean(raw.error).slice(0,380)}:{}),
    ...(typeof raw.code==='string'&&/^[A-Z_0-9]{1,60}$/u.test(raw.code)?{code:raw.code}:{})
  };
}

export function workJournal(send, redact, signal) {
  const active = new Map();
  const started = new Map();
  let next = 0;
  function record(id,kind,state,detail={}) {
    const pending=state==='running'||state==='waiting';
    if (pending && !started.has(id)) started.set(id,performance.now());
    const elapsedMs=!pending&&started.has(id)?Math.round(performance.now()-started.get(id)):undefined;
    if (!pending) started.delete(id);
    const event = cleanWorkEvent({...detail,id,kind,state,elapsedMs},redact);
    if (!event) return;
    if (state==='running'||state==='waiting') active.set(id,event);
    else active.delete(id);
    send(event);
  }
  async function run(kind, operation, detail = {}) {
    const id = 'step-'+(++next);
    record(id,kind,'running',detail);
    try {
      const result = await operation();
      const state = signal.aborted?'cancelled':result?.error?'error':result?.warning?'partial':'completed';
      const issue=result?.error||result?.warning;
      record(id,kind,state,{...detail,...(issue?{error:issue.message,code:issue.code}:{})});
      return result;
    } catch (error) {
      record(id,kind,signal.aborted?'cancelled':'error',{...detail,error:'Действие прервано.'});
      throw error;
    }
  }
  function close(state) {
    for (const event of [...active.values()]) record(event.id,event.kind,state,event);
  }
  return {record,run,close};
}

// When the folder is connected, external search terms are limited to the
// user's current public wording, excluding path-like and credential-like tokens.
export function publicFolderQueries(queries, question) {
  const terms = text=>text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu)||[];
  const safeWords = new Set(question.split(/\s+/u).flatMap(word=>{
    const item=word.replace(/^[«“"'\x60(\[{]+|[»”"'\x60)\]}?!,;]+$/gu,'').replace(/\.$/u,'');
    return /[\\/:@=]|\.[\p{L}\p{N}]|(?:^|[-_])(?:token|password|secret|api[-_]?key)(?:$|[-_])|[\p{L}\p{N}]{35}/iu.test(item)?[]:terms(item);
  }));
  return queries.filter(query=>typeof query==='string' && query.length<=350 &&
    /^[\p{L}\p{N}\s.,_?()"' \p{Pd}]+$/u.test(query) && terms(query).length && terms(query).every(word=>safeWords.has(word)));
}
