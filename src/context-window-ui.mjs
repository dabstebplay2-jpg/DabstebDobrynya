const nf=new Intl.NumberFormat('ru-RU');
const format=value=>Number.isFinite(value)?nf.format(value):'—';
const labels={system:'Системные инструкции',history:'История диалога',draft:'Текущее сообщение',tools:'Инструменты и вызовы',
  results:'Результаты инструментов',attachments:'Вложения',template:'Служебное оформление'};
const roles={answer:'Ответ',plan:'Планирование',verify:'Проверка источников',tool:'Инструменты',recovery:'Повторный вызов',fallback:'Резервный вызов'};
const compression={needed:'Может потребоваться для следующего запроса',summarized:'Ранние реплики заменены выдержками',
  trimmed:'Часть ранних реплик исключена',compacted:'Результаты инструментов сокращены',blocked:'Обязательные данные превышают окно',none:'Не применено'};
const adjustmentReasons={headroom:'Резерв для продолжения',repeated:'Повторная передача результатов',
  history:'Длинная история диалога',limit:'Запрос превышал доступный бюджет',mandatory:'Обязательные данные требуют большего окна'};
const countLabels={provider:'Токены по данным провайдера',tokenizer:'Подсчёт токенизатором llama-server',estimate:'Приблизительный расчёт'};
const row=(label,value)=>'<dt>'+label+'</dt><dd>'+value+'</dd>';

export function contextWindowUI({root,read,preview,openSettings,reset,onChange=()=>{}}) {
  const button=root.querySelector('#contextMeterButton'), percent=root.querySelector('#contextMeterPercent');
  const tip=root.querySelector('#contextMeterTip'), panel=root.querySelector('#contextMeterPanel');
  const details=root.querySelector('#contextMeterDetails');
  const resetButton=root.querySelector('#contextMeterReset');
  const composer=root.closest('.composer');
  let key='',revision=0,timer,request,projected,current,last,failed=false,refreshRuntime=false;

  function layout() {
    if(panel.classList.contains('hidden'))return;
    const anchor=matchMedia('(max-width:560px)').matches?composer:root;
    const available=anchor.getBoundingClientRect().top-(window.visualViewport?.offsetTop||0)-16;
    root.style.setProperty('--meter-available',Math.max(54,available)+'px');
  }
  new ResizeObserver(layout).observe(composer);
  window.addEventListener('resize',layout);
  window.visualViewport?.addEventListener('resize',layout);

  function render() {
    const data=current||projected||last;
    percent.textContent=data?(data.source==='estimate'?'≈':'')+format(data.percent)+'%':'—';
    root.style.setProperty('--meter-fill',(data?Math.min(100,data.percent):0)+'%');
    const level=data?.compression==='blocked'||data?.percent>=100||data?.guard?.level==='critical'?'critical':
      data?.percent>=80||data?.guard?.level==='warning'?'warning':'normal';
    root.dataset.level=level;
    tip.textContent=data?percent.textContent+' контекста · '+format(data.free)+' токенов свободно':failed?'Не удалось оценить контекст':'Расчёт контекста';
    onChange();
    if(panel.classList.contains('hidden'))return;
    layout();
    if(!data){details.textContent=tip.textContent;return;}
    const open=new Set([...details.querySelectorAll('details[open]')].map(element=>element.dataset.part));
    const active=document.activeElement?.closest('details')?.dataset.part;
    const section=(name,label,body,defaultOpen=false)=>'<details data-part="'+name+'"'+(open.has(name)||!details.childElementCount&&defaultOpen?' open':'')+'><summary>'+label+'</summary>'+body+'</details>';
    const maximum=data.compression==='blocked'||data.percent>=100?'Достигнут предел рабочего окна.':data.percent>=80?'Контекст приближается к пределу.':'';
    const guard=data.guard?.level==='critical'?'Resource Guard сообщает о критическом дефиците памяти.':
      data.guard?.level==='warning'?'Resource Guard сообщает о дефиците памяти.':'';
    const facts=value=>row('Вход',format(value.input))+row('Свободно после резерва',format(value.free))+
      row('Резерв вывода'+(value.outputEnforced?'':' (расчётный)'),format(value.output))+
      (value.toolReserve?row('Резерв инструментов',format(value.toolReserve)):'')+
      (value.generated!=null?row('Сгенерировано',(value.generatedExact?'':'≈')+format(value.generated)):'');
    const categories=value=>'<dl>'+Object.entries(labels).map(([id,label])=>row(label,format(value.categories[id]))).join('')+'</dl>';
    const adjustment=value=>{
      const change=value.adjustment;
      const totals=Number.isFinite(value.cumulativeInput)?row('Вход за все завершённые вызовы',
        (value.cumulativeInputEstimated?'≈':'')+format(value.cumulativeInput)):'';
      return '<dl>'+(value.compressionCount!=null?row('Операций сжатия',format(value.compressionCount)):'')+
        (change?row('Причина',adjustmentReasons[change.reason]||'—')+row('Вход до сжатия · оценка',format(change.before))+
        (change.after==null?'':row('Вход после · оценка',format(change.after))+row('Освобождено · оценка',format(change.freed))):'')+totals+'</dl>';
    };
    details.innerHTML='<p>'+(!current&&projected?'Следующий запрос':(data.phase==='running'?'Текущий вызов':'Последний вызов')+
      ' · '+(roles[data.role]||'Модель'))+
      ' · '+countLabels[data.source]+'</p>'+(maximum?'<p class="context-meter-warning">'+maximum+'</p>':'')+
      (guard?'<p class="context-meter-warning">'+guard+'</p>':'')+'<dl>'+facts(data)+row('Рабочее окно',format(data.window))+
      row('Заявленный максимум модели',format(data.modelWindow))+row('Фактическое окно сервера',format(data.serverWindow))+
      (data.configuredWindow?row('Окно в профиле запуска',format(data.configuredWindow)):'')+'</dl>'+
      '<p>Сжатие · '+(compression[data.compression]||compression.none)+(data.omitted?' · '+format(data.omitted)+' исключено':'')+'</p>'+
      (data.compressionCount!=null||data.adjustment?section('adjustment','Сжатие и суммарный вход',adjustment(data),!!data.adjustment):'')+
      section('categories','Распределение · приблизительно',categories(data),true)+
      (!current&&projected&&last?section('last','Последний вызов · '+(roles[last.role]||'Модель'),
        '<p>'+countLabels[last.source]+' · '+format(last.percent)+'%</p><dl>'+facts(last)+'</dl><p>Сжатие · '+
        (compression[last.compression]||compression.none)+'</p>'+adjustment(last)+categories(last)):'');
    if(['adjustment','categories','last'].includes(active))details.querySelector('details[data-part="'+active+'"] > summary')?.focus({preventScroll:true});
  }

  function schedule({runtime=false}={}) {
    const input=read(), newKey=input?JSON.stringify([input.chatId,input.kind,input.providerId,input.model]):'';
    root.hidden=!input;
    resetButton.hidden=!input?.canReset;
    resetButton.disabled=!!input?.busy;
    if(key!==newKey){key=newKey;current=projected=last=null;failed=false;render();}
    refreshRuntime||=runtime;
    clearTimeout(timer);request?.abort();
    const ticket=++revision;
    if(!input||input.busy)return;
    timer=setTimeout(async()=>{
      request=new AbortController();
      try {
        const data=await preview({...input,refreshRuntime},request.signal);
        if(ticket!==revision)return;
        projected=data;failed=false;refreshRuntime=false;
      } catch {
        if(ticket!==revision)return;
        failed=true;
      }
      render();
    },260);
  }

  root.querySelector('#contextMeterClose').onclick=()=>button.click();
  root.querySelector('#contextMeterSettings').onclick=openSettings;
  resetButton.onclick=()=>{projected=last=null;render();void reset();};
  return {schedule,render,snapshot:()=>current||projected||last,
    receive(value){current=value;last=value;render();},
    finish(){current=null;projected=null;schedule({runtime:true});render();}
  };
}
