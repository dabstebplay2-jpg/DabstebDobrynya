import {cleanWorkEvent,workLabel} from './work-events.mjs';

const stateText={waiting:'Ожидание',running:'Выполняется',completed:'Завершено',partial:'Частично',error:'Ошибка',cancelled:'Отменено'};
const active = event=>event.state==='running'||event.state==='waiting';

export function keepWorkEvent(message, incoming) {
  const event=cleanWorkEvent(incoming);
  if (!event) return;
  message.work ||= [];
  const pos=message.work.findIndex(row=>row.id===event.id);
  if (pos<0) message.work.push(event);
  else message.work[pos]=event;
}
export function settleWork(message) {
  for (const event of message.work||[]) {
    if (active(event)) event.state=message.completion==='stopped'?'cancelled':message.error?'error':'cancelled';
  }
}

export function workView(article,message,live,sourceList,esc,detailState) {
  const log=article.querySelector('.work-log'), reason=article.querySelector('.model-thought');
  reason.hidden=!message.reasoning;
  if (!reason.hidden) {
    const pre=reason.querySelector('pre');
    if (pre.textContent!==message.reasoning) {
      const stick=pre.scrollHeight-pre.clientHeight-pre.scrollTop<28;
      pre.textContent=message.reasoning;
      if(stick) pre.scrollTop=pre.scrollHeight;
    }
  }
  const sources=message.sources||[];
  const sourcePanel=article.querySelector('.response-sources');
  sourcePanel.hidden=!sources.length;
  if (sourcePanel.records!==sources) {
    sourcePanel.records=sources;
    const read=sources.filter(source=>source.readStatus==='read');
    const found=sources.filter(source=>source.readStatus!=='read');
    sourcePanel.querySelector('summary span').textContent='Источники · '+sources.length;
    sourcePanel.querySelector('[data-source-groups]').innerHTML=
      (read.length?'<p>Прочитано</p><ul class="source-list">'+sourceList(read)+'</ul>':'')+
      (found.length?'<p>Найдено или недоступно</p><ul class="source-list">'+sourceList(found)+'</ul>':'');
  }
  const a=message.activity||{};
  const oldNames={search:'web_search',read:'read_pages',verify:'verify',answer:'answer'};
  const legacy=(a.stages||[]).flatMap((item,i)=>oldNames[item.type]?[{
    id:'old-'+i,kind:oldNames[item.type],state:'completed',items:item.items
  }]:[]);
  const events=message.work?.length?message.work:legacy;
  log.hidden=!live&&!events.length&&!message.warning&&!a.searchError;
  const current=events.filter(active);
  const eventTitle=event=>event.kind==='search_batch'&&event.count?'Поиск · '+event.count+' запроса':workLabel(event.kind);
  const verification=events.filter(event=>event.kind==='verify');
  const failedReview=verification.findLast(event=>event.state==='error');
  const reviewStatus=failedReview?(failedReview.error||'Проверка источников не завершилась'):
    verification.some(event=>event.state==='partial')?'Проверка источников завершена частично':
    verification.some(event=>event.state==='cancelled')?'Проверка источников отменена':'';
  const label=live
    ? current.length?eventTitle(current.at(-1)):'Ожидаю следующий шаг'
    : message.completion==='stopped'?'Работа остановлена':message.error?'Работа прервана':reviewStatus|| (message.completion==='limit'?'Достигнут лимит ответа':'Работа завершена');
  const status=log.querySelector('[data-work-status]');
  if (status.textContent!==label) status.textContent=label;
  log.classList.toggle('running',live&&current.some(event=>event.state==='running'));
  const warning=log.querySelector('[data-work-warning]');
  const warningText=[message.warning,a.searchError].filter(Boolean).join('\n');
  if(warning.textContent!==warningText) warning.textContent=warningText;
  warning.hidden=!warningText;
  const list=log.querySelector('ol');
  const markup=events.map(event=>{
    const status=live||!active(event)?event.state:'cancelled';
    const title=eventTitle(event);
    const extra=(event.items||[]).map(item=>'<li>'+esc(item)+'</li>').join('');
    const error=event.error?'<p class="work-error">'+esc(event.error)+(event.code?' · '+esc(event.code):'')+'</p>':'';
    const info=extra||error;
    const line='<span class="work-step-name">'+esc(title)+'</span><small>'+stateText[status]+'</small>';
    return '<li class="work-row" data-state="'+status+'">'+(info?
      '<details data-work-detail="'+esc(event.id)+'"><summary class="work-line">'+line+'</summary>'+
        (extra?'<ul class="work-items">'+extra+'</ul>':'')+error+'</details>':
      '<div class="work-line">'+line+'</div>')+'</li>';
  }).join('');
  if (list.lastMarkup!==markup) {
    const expanded=new Set([...list.querySelectorAll('details[open]')].map(item=>item.dataset.workDetail));
    const selected=document.activeElement?.closest('[data-work-detail]')?.dataset.workDetail;
    list.innerHTML=markup;
    for (const item of list.querySelectorAll('[data-work-detail]')) {
      item.open=expanded.has(item.dataset.workDetail)||detailState.has(message.id+':'+item.dataset.workDetail);
      if (item.dataset.workDetail===selected) item.querySelector('summary').focus();
    }
    list.lastMarkup=markup;
  }
}

export function resizePanel({handle,panel,property,key,start,min,max,side}) {
  let desired=Number(localStorage.getItem(key))||start;
  const render = ()=>{
    const upper=Math.max(min,max());
    const width=Math.max(min,Math.min(upper,desired));
    panel.style.setProperty(property,width+'px');
    handle.setAttribute('aria-valuemin',String(min));
    handle.setAttribute('aria-valuemax',String(upper));
    handle.setAttribute('aria-valuenow',String(width));
  };
  const save=()=>localStorage.setItem(key,String(desired));
  handle.onpointerdown=event=>{
    if(event.button!==0) return;
    event.preventDefault();
    panel.classList.add('resizing');
    handle.setPointerCapture(event.pointerId);
  };
  handle.onpointermove=event=>{
    if(!handle.hasPointerCapture(event.pointerId)) return;
    desired=Math.max(min,Math.min(max(),side==='left'?event.clientX:innerWidth-event.clientX));
    render();
  };
  handle.onlostpointercapture=()=>{
    panel.classList.remove('resizing');
    save();
  };
  handle.onkeydown=event=>{
    if(!['ArrowLeft','ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const direction=event.key==='ArrowRight'?1:-1;
    desired=Math.max(min,Math.min(max(),Number(handle.getAttribute('aria-valuenow'))+direction*(side==='left'?24:-24)));
    render();
    save();
  };
  window.addEventListener('resize',render,{passive:true});
  render();
}
