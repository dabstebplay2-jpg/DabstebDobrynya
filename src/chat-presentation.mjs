import {cleanWorkEvent} from './work-events.mjs';

const active = event=>event.state==='running'||event.state==='waiting';
export const verificationLabel={
  verified:'Проверено',partial:'Проверка частичная',unverified:'Не подтверждено',
  failed:'Проверка прервана',not_run:'Проверка не выполнена'
};

export function compactViewport(layoutHeight,visualViewport) {
  const {height,scale}=visualViewport||{};
  if(!Number.isFinite(layoutHeight)||!Number.isFinite(height)||height<=0||Math.abs(scale-1)>.02)return null;
  return layoutHeight-height>=80?Math.floor(height):null;
}

export function keepWorkEvent(message, incoming) {
  const event=cleanWorkEvent(incoming);
  if (!event) return;
  message.work ||= [];
  const pos=message.work.findIndex(row=>row.id===event.id);
  if (pos<0) message.work.push(event);
  else message.work[pos]=event;
  return event;
}
export function settleWork(message) {
  for (const event of message.work||[]) {
    if (active(event)) event.state=message.completion==='stopped'?'cancelled':message.error?'error':'cancelled';
  }
}

export function responseDetails(article,message,sourceList) {
  const reason=article.querySelector('.model-thought');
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
  const verification=message.generationStats?.search?.verification;
  const sourcePanel=article.querySelector('.response-sources');
  sourcePanel.hidden=!sources.length&&!verification;
  if (sourcePanel.records!==sources||sourcePanel.verification!==verification) {
    sourcePanel.records=sources;
    sourcePanel.verification=verification;
    const used=sources.filter(source=>source.used===true&&source.readStatus==='read');
    const read=sources.filter(source=>!source.used&&source.readStatus==='read');
    const found=sources.filter(source=>source.readStatus!=='read');
    sourcePanel.querySelector('summary span').textContent=['Источники · '+sources.length,verificationLabel[verification]].filter(Boolean).join(' · ');
    sourcePanel.querySelector('[data-source-groups]').innerHTML=
      (used.length?'<p>Использовано в ответе · '+used.length+'</p><ul class="source-list">'+sourceList(used)+'</ul>':'')+
      (read.length?'<p>Прочитано · '+read.length+'</p><ul class="source-list">'+sourceList(read)+'</ul>':'')+
      (found.length?'<p>Без прочитанного текста · '+found.length+'</p><ul class="source-list">'+sourceList(found)+'</ul>':'');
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
