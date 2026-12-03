import {cleanAgentEvent,workLabel} from './work-events.mjs';
import {showMascot} from './dabi-mascot.mjs';
import {verificationLabel} from './chat-presentation.mjs';

const stageLabels={
  prepare:'Подготавливаю запрос',analyze:'Анализирую запрос',plan:'Планирую действия',
  execute:'Выполняю действие',permission:'Ожидаю разрешения',process:'Обрабатываю результаты',
  compact:'Сжимаю контекст',recover:'Уточняю следующий шаг',finalize:'Формирую итог',
  completed:'Работа завершена',partial:'Выполнено частично',cancelled:'Работа отменена',
  limited:'Достигнут лимит',failed:'Работа прервана'
};
const reasons={tool_budget:'Бюджет инструментов исчерпан',no_progress:'Повторные действия не дали новых данных',
  tool_unavailable:'Инструмент недоступен',provider:'Сбой модели',context:'Предел контекста',
  length:'Лимит вывода',steps:'Лимит модельных вызовов',timeout:'Время выполнения истекло',
  budget:'Бюджет расходов исчерпан',folder_revoked:'Доступ к папке отозван',tool:'Ошибки инструментов',
  evidence_partial:'Подтверждена часть сведений',stopped:'Остановлено пользователем',interrupted:'Поток прерван',pricing:'Требуются тарифы'};
const workStates={waiting:'Ожидание разрешения',running:'Выполняется',completed:'Завершено',
  partial:'Частично',error:'Ошибка',cancelled:'Отменено'};
const outcomes=new Set(['completed','partial','cancelled','limited','failed']);
const working=event=>event.state==='running'||event.state==='waiting';
const executionPhase={answer:'Формирую ответ',plan:'Планирую действия',verify:'Сверяю источники',
  recovery:'Восстанавливаю выполнение',fallback:'Подготавливаю ответ по доступным данным'};
const numbers=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1});
const duration=ms=>ms<1000?numbers.format(ms)+' мс':numbers.format(ms/1000)+' с';

export function keepAgentEvent(message,incoming) {
  const event=cleanAgentEvent(incoming);
  if (!event) return;
  const trace=message.agentTrace ||= [];
  if (trace.length && event.sequence<=trace.at(-1).sequence) return;
  trace.push(event);
  if (trace.length>256) trace.shift();
  message.workSignal={agent:event};
}

export function noteWork(message,event) {
  if (event && working(event)) message.workSignal={event};
}

function workEntries(message) {
  if (message.work?.length) return message.work;
  const names={search:'web_search',read:'read_pages',verify:'verify',answer:'answer'};
  const state=message.activity||{};
  return (state.stages||[]).flatMap((item,index)=>names[item.type]?
    [{id:'old-'+index,kind:names[item.type],state:'completed',items:item.items}]:[]);
}

export function hasActivity(message) {
  return message.role==='assistant' && !!(message.work?.length || message.agentTrace?.length ||
    message.activity?.stages?.length || message.activity?.searchError || message.error ||
    message.warning || message.completion || message.generationStats);
}

function toolSprite(kind) {
  if (['web_search','search_batch','image_search'].includes(kind)) return 'searching';
  if (['read_sources','read_pages','folder_read','folder_list','folder_search','workspace_read','workspace_list'].includes(kind)) return 'reading';
  if (['workspace_create','workspace_write','workspace_patch','workspace_remove'].includes(kind)) return 'coding';
  return 'thinking';
}

function liveAction(message) {
  const signal=message.workSignal||{};
  if (signal.answer) return {label:'Формирую ответ',sprite:'thinking'};
  const {agent,event}=signal;
  if (event) return {
    label:['folder_read','workspace_read'].includes(event.kind)&&event.items?.[0]?'Читаю '+event.items[0]:workLabel(event.kind),
    sprite:toolSprite(event.kind)
  };
  if (!agent || outcomes.has(agent.state)) return {label:'Ожидаю ответ',sprite:'idle'};
  if (agent.state==='compact') return {label:stageLabels.compact,sprite:'compacting'};
  if (agent.state==='execute') return {label:agent.tool?workLabel(agent.tool):executionPhase[agent.operation]||stageLabels.execute,
    sprite:toolSprite(agent.tool)};
  return {label:stageLabels[agent.state],sprite:'thinking'};
}

function result(message) {
  const agent=message.agentTrace?.findLast(event=>outcomes.has(event.state));
  if (message.completion==='stopped') return 'cancelled';
  if (message.completion==='limit') return 'limited';
  if (message.generationStats?.reason==='evidence_partial'&&message.generationStats.search?.answerStatus==='completed') return 'completed';
  if (agent && agent.state!=='completed') return agent.state;
  if (message.error) return 'failed';
  if (agent) return agent.state;
  if (['partial','interrupted','unavailable'].includes(message.completion)||message.provisionalAnswer) return 'partial';
  const status=message.generationStats?.status;
  if (status==='running'||status==='cancelled') return 'cancelled';
  if (status==='failed') return 'failed';
  if (status==='partial') return 'partial';
  if (status==='paused') return 'limited';
  if (message.activity?.searchError || message.warning || workEntries(message).some(event=>event.state==='partial'||
    event.kind==='verify'&&['error','cancelled'].includes(event.state))) return 'partial';
  return 'completed';
}

function workResult(message,status) {
  const search=message.generationStats?.search;
  const reason=message.generationStats?.reason;
  if(reason==='tool_protocol')return 'Вызов инструмента не завершён';
  if(status==='failed'&&['tool','tool_unavailable'].includes(reason))return 'Ошибка инструмента';
  if(status==='failed'&&['provider','network','protocol','reasoning'].includes(reason))return 'Ошибка модели';
  return status==='completed'&&search?.answerStatus==='completed'?'Ответ готов':stageLabels[status];
}

function workBudget(message) {
  const budget=message.agentTrace?.at(-1)?.budget;
  if (!budget?.attempted) return '';
  const {successful,remaining,failed}=budget;
  return [
    successful==null?null:'Успешных операций: '+successful,
    failed? 'Отказов: '+failed:null,
    remaining==null?null:'Осталось в бюджете: '+remaining
  ].filter(Boolean).join(' · ');
}

function setText(node,value) {
  if (value!==node.textContent) node.textContent=value;
}

export function compactWork(button,message,live,{celebrate=false,quotes=false}={}) {
  button.hidden=!live&&!hasActivity(message);
  if (button.hidden) return;
  const status=live?'running':result(message);
  const stage=live?liveAction(message):{label:workResult(message,status),sprite:status==='completed'?'success':status==='failed'?'error':'idle'};
  button.dataset.state=status;
  setText(button.querySelector('[data-work-status]'),stage.label);
  const secondary=button.querySelector('[data-work-progress]');
  const detail=live?workBudget(message):[
    verificationLabel[message.generationStats?.search?.verification]||
      reasons[message.agentTrace?.at(-1)?.reason || message.generationStats?.reason],
    quotes&&status==='failed'?'«У меня же лапки»':null
  ].filter(Boolean).join(' · ');
  secondary.hidden=!detail;
  setText(secondary,detail);
  showMascot(button.querySelector('.dabi-sprite'),stage.sprite,
    live||celebrate&&['completed','failed'].includes(status));
}

export function timelineView(root,message,live,esc) {
  const outcome=live?'running':result(message);
  setText(root.querySelector('[data-work-result]'),live?liveAction(message).label:workResult(message,outcome));
  const time=message.generationStats?.totalMs??message.metrics?.totalMs;
  setText(root.querySelector('[data-work-time]'),Number.isFinite(time)?duration(time):'');
  const budget=root.querySelector('[data-work-budget]'), budgetText=workBudget(message);
  budget.hidden=!budgetText;
  setText(budget,budgetText);
  const warning=root.querySelector('[data-work-warning]');
  const warningText=[message.warning,message.activity?.searchError,message.error].filter(Boolean).join('\n');
  warning.hidden=!warningText;
  setText(warning,warningText);
  const agent=message.agentTrace||[], list=root.querySelector('ol');
  const entries=workEntries(message).map(event=>{
    const status=live||!working(event)?event.state:'cancelled';
    const label=event.kind==='search_batch'&&event.count?'Поиск ('+event.count+')':workLabel(event.kind);
    const items=(event.items||[]).map(item=>'<li>'+esc(item)+'</li>').join('');
    const details=[workStates[status],Number.isFinite(event.elapsedMs)?duration(event.elapsedMs):'',event.code].filter(Boolean);
    return {id:event.id,label,status,details,items,error:event.error};
  });
  const phases=agent.map((event,index)=>{
    const {sequence,state,tool,operation,category,code,reason}=event;
    const outcome={completed:'completed',partial:'partial',cancelled:'cancelled',failed:'error',limited:'partial'}[state];
    const status=outcome||(live&&index===agent.length-1?'running':'logged');
    const details=[workStates[status],tool,executionPhase[operation]||operation,category,code,reasons[reason]].filter(Boolean);
    return {id:'agent-'+sequence,label:stageLabels[state],status,details,items:''};
  });
  const row=({id,label,status,details,items,error})=>{
    const line='<span class="work-step-name">'+esc(label)+'</span>'+(details[0]?'<small>'+esc(details[0])+'</small>':'');
    const body=(details.length>1?'<p class="work-meta">'+details.slice(1).map(esc).join(' · ')+'</p>':'')+
      (items?'<ul class="work-items">'+items+'</ul>':'')+(error?'<p class="work-error">'+esc(error)+'</p>':'');
    return '<li class="work-row" data-state="'+status+'">'+(body?
      '<details data-work-detail="'+esc(id)+'"><summary class="work-line">'+line+'</summary>'+body+'</details>':
      '<div class="work-line">'+line+'</div>')+'</li>';
  };
  const read=(message.sources||[]).filter(source=>source.readStatus==='read');
  const markup=entries.map(row).join('')+(phases.length?
    '<li class="work-agent"><details data-work-detail="agent"><summary>События Agent Harness · '+phases.length+
    '</summary><ol class="work-timeline">'+phases.map(row).join('')+'</ol></details></li>':'')+(read.length?
    '<li class="work-agent"><details data-work-detail="sources"><summary>Прочитанные источники · '+read.length+
    '</summary><ul class="work-items">'+read.map(source=>'<li>'+esc(source.title||source.domain||source.url)+'</li>').join('')+'</ul></details></li>':'');
  if (list.lastMarkup===markup && list.messageId===message.id) return;
  const same=list.messageId===message.id;
  const expanded=same?new Set([...list.querySelectorAll('details[open]')].map(item=>item.dataset.workDetail)):new Set();
  const selected=same&&list.contains(document.activeElement)?document.activeElement.closest('[data-work-detail]')?.dataset.workDetail:null;
  list.innerHTML=markup;
  for (const item of list.querySelectorAll('[data-work-detail]')) {
    item.open=expanded.has(item.dataset.workDetail);
    if (item.dataset.workDetail===selected) item.querySelector('summary').focus({preventScroll:true});
  }
  list.lastMarkup=markup;
  list.messageId=message.id;
}
