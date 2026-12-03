const labels={unknown:'Не проверено',ok:'Работает',warning:'Ограничения',partial:'Частично доступно',error:'Ошибка',
  unavailable:'Недоступно',recovering:'Ожидает проверки',cancelled:'Отменено'};
const engineCodes={CAPTCHA_REQUIRED:'CAPTCHA',RATE_LIMIT:'Лимит запросов',ACCESS_DENIED:'Доступ отклонён',
  TIMEOUT:'Тайм-аут',ENGINE_CONFIGURATION:'Ошибка настроек',ENGINE_UNAVAILABLE:'Недоступен'};
const time=value=>new Date(value).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'});

export function diagnosticsUI({openHistory,copy}) {
  const $=id=>document.getElementById(id);
  const button=$('diagnosticTrigger'),dialog=$('diagnosticModal'),list=$('diagnosticComponents'),history=$('diagnosticHistory');
  const component=$('diagnosticComponentFilter'),severity=$('diagnosticSeverityFilter');
  let snapshot, refreshing=false, online=false;
  for(const [key,label] of Object.entries(labels))if(key!=='unknown')severity.add(new Option(label,key));
  function node(tag,text,cls) {
    const el=document.createElement(tag);el.textContent=text||'';if(cls)el.className=cls;return el;
  }
  function row(name,status,event,showSuccess=false) {
    const section=node('article','','diagnostic-row');section.dataset.level=status;
    const head=node('div','','diagnostic-row-head');head.append(node('strong',name),node('span',labels[status]));section.append(head);
    if(!event||status==='ok'&&!showSuccess)return section;
    section.append(node('p',event.message));
    const facts=[event.code,event.reason!==event.code?event.reason:'',time(event.time)].filter(Boolean);
    section.append(node('p',facts.join(' · '),'diagnostic-meta'));
    if(event.retryAt) section.append(node('p','Проверка доступности после '+time(event.retryAt),'diagnostic-meta'));
    if(event.details?.providers?.length){
      const engines=node('ul','');
      for(const p of event.details.providers)engines.append(node('li',p.name+' · '+(engineCodes[p.code]||p.code)));
      section.append(engines);
    }
    if(status!=='ok'&&event.recommendation)section.append(node('p',event.recommendation,'diagnostic-meta'));
    return section;
  }
  function renderHistory() {
    const rows=(snapshot?.history||[]).filter(e=>(!component.value||e.component===component.value)&&(!severity.value||e.severity===severity.value));
    history.replaceChildren(...(rows.length?rows.map(e=>row(snapshot.components.find(item=>item.id===e.component)?.name,e.severity,e,true)):
      [node('p',online?'Событий для выбранных фильтров пока нет.':'Журнал недоступен.','help')]));
  }
  function render() {
    const status=online?snapshot.status:'unknown';
    button.dataset.level=status;
    const affected=online?snapshot.components.filter(row=>['warning','partial','error','unavailable'].includes(row.status)):[];
    const title=status==='warning'&&affected.length===1?affected[0].name+' · '+labels[affected[0].status]:labels[status];
    button.setAttribute('aria-label','Состояние приложения · '+title);
    button.title=affected.length?affected.map(row=>row.name+' · '+labels[row.status]).join('\n'):title;
    $('diagnosticLabel').textContent=status==='unknown'?'Состояние':status==='warning'?'Есть ограничения':labels[status];
    if(dialog.open){
      const rows=online?snapshot.components:[];
      const priority={unavailable:0,error:1,partial:2,warning:2,recovering:3,ok:4,unknown:5};
      const sorted=[...rows].sort((a,b)=>priority[a.status]-priority[b.status]);
      if(list.dataset.snapshot!==JSON.stringify(sorted)){
        list.dataset.snapshot=JSON.stringify(sorted);
        list.replaceChildren(...(sorted.length?sorted.map(item=>row(item.name,item.status,item.event)):
          [node('p','Сервер диагностики не отвечает.','help')]));
      }
    }
    if($('settingsModal').open&&!history.closest('[data-pane]').classList.contains('hidden'))renderHistory();
  }
  async function refresh() {
    if(refreshing||document.hidden)return;
    refreshing=true;
    try {
      const r=await fetch('/api/diagnostics',{headers:{'X-Dabi-Diagnostics':'1'},signal:AbortSignal.timeout(2500)});
      if(!r.ok)throw Error('diagnostics');
      snapshot=await r.json();online=true;
      if(component.options.length===1)for(const item of snapshot.components)component.add(new Option(item.name,item.id));
    } catch {online=false;}
    finally {refreshing=false;render();}
  }
  const emit=code=>fetch('/api/diagnostics',{method:'POST',headers:{'X-Dabi-Diagnostics':'1','Content-Type':'application/json'},
    body:JSON.stringify({code})}).then(()=>refresh(),()=>{});
  button.onclick=()=>{dialog.showModal();render();void refresh();};
  $('diagnosticClose').onclick=()=>dialog.close();
  $('diagnosticHistoryButton').onclick=()=>{dialog.close();openHistory();renderHistory();void refresh();};
  component.onchange=severity.onchange=renderHistory;
  $('diagnosticCopy').onclick=()=>void copy(JSON.stringify(snapshot||{status:'unknown',history:[]},null,2));
  window.addEventListener('error',()=>void emit('FRONTEND_RUNTIME'));
  window.addEventListener('unhandledrejection',()=>void emit('FRONTEND_RUNTIME'));
  document.addEventListener('visibilitychange',()=>void refresh());
  setInterval(()=>void refresh(),3000);
  void emit('FRONTEND_READY');
  return {refresh,emit};
}
