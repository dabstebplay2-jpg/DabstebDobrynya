const stateLabels={installed:'Установлена',unavailable:'Недоступна',incompatible:'Несовместима',loading:'Загружается',
  ready:'Готова',generating:'Генерирует',unloading:'Выгружается',stopped:'Остановлен',external:'Внешний процесс',
  downloading:'Скачивается',running:'Выполняется',completed:'Завершена',error:'Ошибка',cancelled:'Отменена'};
const ownership={reference:'Файл пользователя',managed:'Хранилище My AI Hub',ollama:'Хранилище Ollama'};
const engineNames={llama:'llama.cpp',prism:'llama.cpp · Prism ML',ollama:'Ollama'};
const numeric=new Intl.NumberFormat('ru',{maximumFractionDigits:1});
const size=value=>Number.isFinite(value)?value>=1024**3?numeric.format(value/1024**3)+' ГиБ':
  value>=1024**2?numeric.format(value/1024**2)+' МиБ':value>=1024?numeric.format(value/1024)+' КиБ':value+' Б':'Неизвестно';
const count=value=>value==null?'Неизвестно':numeric.format(value);
const yes=value=>typeof value==='boolean'?(value?'Да':'Нет'):'Неизвестно';
const profileAdvanced=new Set(['flash','cacheK','cacheV','mtp','draftMax','mmap','mlock','promptCacheRam','checkpoints','extra']);
const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]);
const attr=(name,value)=>' '+name+'="'+esc(value)+'"';
const wrappers=(type,content,cls)=>'<'+type+(cls?attr('class',cls):'')+'>'+content+'</'+type+'>';
const placeholder=message=>wrappers('p',esc(message),'lmm-muted');
const button=(title,action,fields={},kind='secondary')=>'<button type="button" class="button small '+kind+'" data-lmm-act="'+action+'"'+
  Object.entries(fields).map(([key,value])=>attr('data-'+key,value)).join('')+'>'+esc(title)+'</button>';
const actions=(...buttons)=>wrappers('div',buttons.filter(Boolean).join(''),'horizontal-actions');
const pill=state=>'<span class="lmm-pill"'+attr('data-state',state)+'>'+esc(stateLabels[state]||state||'Не установлена')+'</span>';
const options=(items,current)=>items.map(([value,text])=>'<option'+attr('value',value)+(value===current?' selected':'')+'>'+esc(text)+'</option>').join('');
const facts=rows=>'<dl class="lmm-dl">'+rows.map(([key,value,wide])=>'<div'+(wide?' class="lmm-wide"':'')+'><dt>'+esc(key)+
  '</dt><dd>'+esc(value??'Неизвестно')+'</dd></div>').join('')+'</dl>';
const heading=(name,badge)=>wrappers('div',wrappers('h4',esc(name))+(badge?pill(badge):''),'lmm-row');
const card=content=>wrappers('article',content,'lmm-card');
const field=(name,input)=>wrappers('label',esc(name)+input);
const check=(name,id,value)=>'<label class="lmm-check"><input type="checkbox"'+attr('id',id)+(value?' checked':'')+'>'+esc(name)+'</label>';
const input=(id,value,kind='text',extra='')=>'<input'+attr('id',id)+attr('value',value??'')+attr('type',kind)+extra+'>';
const select=(id,choice,current)=>'<select'+attr('id',id)+'>'+options(choice,current)+'</select>';
const pick=(label,kind,target)=>button(label,'pick',{kind,target});
const discoveryLabels={ready:'Готова к импорту',added:'Уже добавлена',engine:'Требуется совместимый движок',
  unknown:'Совместимость не определена',invalid:'Файл повреждён или недоступен',duplicate:'Возможный дубликат'};
const fileName=path=>String(path||'').split(/[\\/]/u).at(-1);
const compatibilityList=rows=>rows?.length?'<ul class="lmm-compatibility">'+rows.map(item=>
  '<li><strong>'+esc(engineNames[item.id])+'</strong><span>'+esc((item.compatible===true?'Проверено':item.compatible===false?
    'Несовместимо':item.installed?'Не проверено':'Не найден')+(item.version?' · '+item.version:'')+' · '+item.reason)+'</span></li>').join('')+'</ul>':'';
const pct=value=>Number.isFinite(value)?numeric.format(value)+' %':'Неизвестно';

export function localManagerUI({dialog,onCatalog,onChoose,isBusy}) {
  const $=id=>dialog.querySelector('#'+id);
  let view,tab='models',modelKey='',engineKey='ollama',ollamaInfo=null,repo=null,releaseList=null,log=null;
  let interval,reading,loading=false,working=false,scan=null,resultsLimit=40;
  const selected=new Set(),projectors=new Map();
  $('lmm-scan-status').innerHTML=options([['','Все состояния'],...Object.entries(discoveryLabels)],'');
  const visible=()=>dialog.open;
  const call=async (action,params={},subview='')=>{
    const r=await fetch('/api/local-models'+(subview?'?view='+subview:''),{credentials:'same-origin',
      headers:{'X-Dabi-Local-Manager':'1',...(action?{'Content-Type':'application/json'}:{})},
      ...(action?{method:'POST',body:JSON.stringify({action,...params})}:{})});
    const data=await r.json();
    if(!r.ok)throw Error(data.error||'Ошибка менеджера локальных моделей.');
    return data;
  };
  function status(message,error=false) {
    const node=$('lmm-status');
    node.hidden=!message;node.textContent=message||'';node.dataset.error=String(error);
  }
  const engineFor=id=>view?.engines.find(item=>item.id===id);
  const rowKey=item=>(item.engine==='ollama'?'ollama:':'')+item.id;
  const rows=()=>[...view?.models||[],...view?.ollama||[]];
  const currentModel=()=>rows().find(item=>rowKey(item)===modelKey);
  const inputValue=id=>$(id)?.value.trim()||'';
  function renderModels(drawDetail=true) {
    const needle=inputValue('lmm-filter').toLowerCase(), source=inputValue('lmm-source');
    const models=rows().filter(model=>(!source||(source==='ollama')===(model.engine==='ollama'))&&
      [model.name,model.id,model.meta?.quantization,engineNames[model.engine]].some(x=>x?.toLowerCase().includes(needle)));
    if (!models.some(item=>rowKey(item)===modelKey))modelKey=models.length?rowKey(models[0]):'';
    const list=$('lmm-model-list'), focused=list.contains(document.activeElement)?document.activeElement.dataset.key:'';
    list.innerHTML=models.length?models.map(model=>'<button type="button" data-lmm-act="show-model"'+attr('data-key',rowKey(model))+
      attr('aria-pressed',String(rowKey(model)===modelKey))+'>'+wrappers('div','<strong>'+esc(model.name)+'</strong>'+pill(model.status),'lmm-row')+
      '<small>'+esc(engineNames[model.engine]+' · '+([model.meta?.quantization,model.meta?.format].find(x=>x&&x.toLowerCase()!=='unknown')||'Формат неизвестен'))+'</small></button>').join(''):
      placeholder(view?'Модели не найдены. Импортируйте GGUF или откройте загрузки.':'Читаем локальный каталог…');
    if(focused)Array.from(list.querySelectorAll('button')).find(btn=>btn.dataset.key===focused)?.focus({preventScroll:true});
    if(drawDetail) renderModelDetail();
  }
  function profileFields(engine,values) {
    const group={basic:[],advanced:[]};
    for(const [key,spec] of Object.entries(engine?.profiles||{})) {
      const id='lmm-profile-'+key;
      const fieldInput=!spec.supported?'<input type="text" value="Не поддерживается" disabled>':spec.choices?
        select(id,[['','По умолчанию'],...spec.choices.map(value=>[value,value])],values[key]||''):
        input(id,values[key],'number',attr('min',spec.min)+attr('max',spec.max)+' step="1" placeholder="По умолчанию"');
      group[profileAdvanced.has(key)?'advanced':'basic'].push(field(spec.label,fieldInput));
    }
    return wrappers('div',group.basic.join(''),'lmm-fields-grid')+
      '<details class="lmm-extra"><summary>Расширенные параметры</summary>'+wrappers('div',group.advanced.join(''),'lmm-fields-grid')+'</details>';
  }
  function renderModelDetail() {
    const model=currentModel(), root=$('lmm-model-detail');
    if(!model){root.innerHTML='';return;}
    const isOllama=model.engine==='ollama';
    const detailed=isOllama&&ollamaInfo?.id===model.id?ollamaInfo:model;
    const info=detailed.meta||{}, observed=model.observed||{};
    const format=[info.format,info.quantization].filter(Boolean).join(' · ')||null;
    const modelBytes=model.bytes==null?null:size(model.bytes);
    const compatibility=detailed.compatibleEngines||model.compatibleEngines;
    const rows=[['ID',model.id,true],['Источник',model.source],['Владелец файлов',ownership[model.ownership]],['Архитектура',info.architecture],
      ['Семейство',info.family],['Параметры',info.parameters?count(info.parameters):null],['Метка размера',info.parameterLabel],['Формат и квантизация',format],
      ['Размер файлов',modelBytes],['Контекст модели',count(info.context)],['Контекст сервера',count(observed.runtimeContext)],
      ['Рассуждения',yes(observed.reasoning??info.reasoning)],['Инструменты',yes(observed.tools??info.tools)],
      ['Изображения',yes(observed.imageInput??info.images)],['MTP',yes(info.mtp)],
      ['Путь',model.files?.join('\n')||model.path,true]];
    if(model.projector)rows.push(['mmproj',model.projector,true]);
    if(model.duplicateOf)rows.push(['Те же веса',model.duplicateOf,true]);
    if(model.hash)rows.push(['SHA-256',model.hash,true]);
    const problem=model.error?wrappers('p',esc(model.error),'lmm-muted'):'';
    const control=isOllama?[
      button('В чат','choose',{kind:'ollama'},'primary'),button('Сведения','ollama-info'),
      model.status==='ready'?button('Выгрузить','ollama-unload'):button('Загрузить','ollama-load'),
      model.importable&&button('Импортировать как GGUF','import-ollama'),button('Удалить из Ollama','ollama-delete',{},'secondary danger')
    ]:[
      button('В чат','choose',{kind:'api'},'primary'),
      model.status==='unavailable'?button('Указать новый файл','relink-file'):
        !['ready','generating','loading'].includes(model.status)&&button('Запустить','engine-start',{engine:model.engine,id:model.id}),
      button('Настроить модель','profile-view'),
      ['ready','generating','loading'].includes(model.status)&&button('Выгрузить','engine-stop',{engine:model.engine}),
      model.status==='ready'&&engineFor(model.engine)?.canClearCache&&button('Очистить слоты','engine-clear-cache',{engine:model.engine}),
      !model.hash&&model.files.length===1&&button('Вычислить SHA-256','hash'),
      button('Убрать из каталога','remove-link',{},'secondary danger')
    ];
    root.innerHTML=card(heading(model.name,model.status)+problem+actions(...control)+
      '<details class="lmm-extra"><summary>Совместимость и сведения</summary>'+compatibilityList(compatibility)+facts(rows)+'</details>');
    if(isOllama)return;
    const recommendation=compatibility?.find(item=>item.id===model.engine&&item.recommended);
    if(recommendation&&(!recommendation.verified||model.meta?.architecture==='inkling2_loop')) {
      const docs=model.meta?.architecture==='inkling2_loop'?'https://github.com/ggml-org/llama.cpp/releases/tag/v1.1.0':
        model.engine==='prism'?'https://github.com/PrismML-Eng/llama.cpp/releases':null;
      if(docs)root.innerHTML+=card(heading('Рекомендуемая сборка')+placeholder(recommendation.reason)+
        '<a href="'+docs+'" target="_blank" rel="noopener noreferrer">Версии и примечания разработчика</a>'+actions(button('Настроить движок','open-recommended-engine',{engine:model.engine})));
    }
    const network=model.network||{}, engine=engineFor(model.engine);
    root.innerHTML+='<details class="lmm-card" id="lmm-profile"><summary>Настройка запуска</summary>'+
      placeholder('Изменения применяются при следующем запуске. Параметры запроса находятся в «Модели и пресеты».')+
      field('Движок',select('lmm-profile-engine',[['llama','llama.cpp'],['prism','llama.cpp · Prism ML']],model.engine))+
      field('Режим профиля',select('lmm-profile-mode',[['auto','Автоматический'],['advanced','Расширенный']],model.profileMode||'advanced'))+
      check('Автоматически запускать при первом запросе','lmm-auto',model.auto!==false)+
      '<div id="lmm-profile-advanced"'+(model.profileMode==='auto'?' hidden':'')+'>'+wrappers('div',field('Адрес сервера',select('lmm-profile-host',[['','Из настроек движка'],['127.0.0.1','127.0.0.1'],['::1','::1']],network.host||''))+
        field('Порт',input('lmm-profile-port',network.port,'number',' min="1024" max="65535" placeholder="Из настроек движка"')),'lmm-fields-grid')+
      '<div id="lmm-profile-values">'+profileFields(engine,model.profile||{})+'</div></div>'+
      actions(button('Оценить запуск','profile-recommend'),button('Сохранить профиль','profile',{},'primary'),button('Посмотреть команду','command'),
        button('По умолчанию','profile-reset'),model.status==='ready'&&button('Перезапустить','engine-restart',{engine:model.engine,id:model.id}))+
      '<div id="lmm-command"></div></details>';
    if(model.ownership==='managed')root.innerHTML+=card(heading('Управляемые файлы')+field('Директория назначения',
      select('lmm-move-root',[['','Основная директория'],...view.directories.map(path=>[path,path])],''))+
      actions(button('Переместить','move'),button('Удалить файлы и запись','remove-files',{},'secondary danger')));
  }

  function renderEngines() {
    const root=$('lmm-engine-list');
    root.innerHTML=(view?.engines||[]).map(engine=>'<button type="button" data-lmm-act="show-engine"'+attr('data-key',engine.id)+
      attr('aria-pressed',String(engine.id===engineKey))+'>'+wrappers('div','<strong>'+esc(engine.name)+'</strong>'+pill(engine.state),'lmm-row')+
      '<small>'+esc(engine.version|| (engine.path?'Найдена копия':'Установка не обнаружена'))+'</small></button>').join('');
    const item=engineFor(engineKey), detail=$('lmm-engine-detail');
    if(!item){detail.innerHTML=placeholder('Проверяем состояние движков…');return;}
    const models=view.models.filter(model=>model.engine===item.id);
    const launchField=item.id==='ollama'?'':field('Модель для запуска',select('lmm-engine-model',
      [['','Выберите GGUF'],...models.map(model=>[model.id,model.name])],item.modelId||models[0]?.id||''));
    const capabilities=item.id==='ollama'?'Каталог, загрузка весов, Keep Alive':Object.values(item.profiles).filter(x=>x.supported).map(x=>x.label).join(', ');
    detail.innerHTML=card(heading(item.name,item.state)+facts([
      ['Версия',item.version],['API',item.api?'Доступен':'Недоступен'],
      ['Процесс',item.owner==='app'?'Управляется My AI Hub, PID '+item.pid:item.owner==='external'?'Внешний процесс':'Не запущен'],
      ['Сервер',item.baseUrl],['Установка',item.verified?'Проверена':item.pending?'Скачана. Требуется проверка запуска':item.path?'Требуется проверка':'Не найдена'],
      ['Параметры и возможности',capabilities||null,true],['Последняя ошибка запуска',item.error||'Нет',true]
    ])+
      wrappers('div',field('Исполняемый файл',input('lmm-executable',item.path))+pick('Выбрать файл','engine','lmm-executable'),'lmm-fields')+
      actions(button('Проверить запуск файла','engine-verify',{engine:item.id}),
        button('Проверить API','engine-check',{engine:item.id}),button('Журнал','engine-log',{engine:item.id}),
        !item.path&&button('Доступные сборки','engine-releases',{engine:item.id}))+
      wrappers('div',field('Адрес',select('lmm-engine-host',[['127.0.0.1','127.0.0.1'],['::1','::1']],item.host==='[::1]'?'::1':item.host))+
        field('Порт',input('lmm-engine-port',item.port,'number',' min="1024" max="65535"'))+launchField,'lmm-fields-grid')+
      actions(button('Сохранить адрес','engine-settings',{engine:item.id}),
        item.owner!=='external'&&button('Запустить','engine-start',{engine:item.id},'primary'),
        item.owner==='app'&&button('Перезапустить','engine-restart',{engine:item.id}),
        item.owner==='app'&&button('Остановить','engine-stop',{engine:item.id}))+
      (log?.key===item.id?'<pre>'+esc(log.text||'Журнал управляемого процесса пока пуст.')+'</pre>':'')+
      (releaseList?.key===item.id?field('Сборка',select('lmm-release',releaseList.items.map(item=>[item.id,
        item.version+' · '+item.variant+' · '+size(item.size)+(item.verified?' · SHA-256':'')]),releaseList.items[0]?.id))+
        actions(releaseList.items.length&&button('Скачать и распаковать','engine-install',{engine:item.id},'primary')):''));
    if(item.id==='ollama')detail.innerHTML+=card(heading('Загрузка модели Ollama')+field('Keep Alive, секунд',
      input('lmm-keepalive',view.keepAlive,'number',' min="0" max="86400" placeholder="По умолчанию Ollama"'))+
      check('Запускать Ollama при первом запросе, если API недоступен','lmm-auto-ollama',view.autoOllama)+
      actions(button('Сохранить','ollama-settings',{},'primary')));
  }
  function renderStorage(data) {
    const locations=new Map((data?.locations||[]).map(item=>[item.path,item.free]));
    const paths=[...new Set([view?.primary,...view?.directories||[]].filter(Boolean))];
    $('lmm-storage-list').innerHTML=paths.map(path=>card(heading(path===view.primary?'Библиотека для загрузок':fileName(path))+
      placeholder(Number.isFinite(locations.get(path))?size(locations.get(path))+' свободно':'Свободное место неизвестно')+
      '<details class="lmm-extra"><summary>Расположение</summary>'+placeholder(path)+'</details>'+
      actions(button('Сканировать','library-scan',{path}), path!==view.primary&&button('Выбрать для загрузок','storage-primary',{path}),
        view.directories.includes(path)&&button('Убрать из списка','storage-remove',{path})))).join('');
    const storage=view?.storage;
    $('lmm-ollama-location').textContent=storage?storage.source+(storage.available?'':' · Папка недоступна'):'Каталог не обнаружен.';
    if(!$('lmm-ollama-location-path').closest('details').open)$('lmm-ollama-location-path').value=storage?.path||'';
  }
  async function refreshLibraries() {
    const data=await call(null,{},'library');
    if(visible()&&tab==='libraries'&&view)renderStorage(data);
  }
  function updateSelected() {
    $('lmm-scan-selected').textContent='Выбрано '+selected.size+' из '+(scan?.found||0);
    $('lmm-scan-add').disabled=!selected.size;
  }
  function filteredResults() {
    const needle=inputValue('lmm-scan-query').toLocaleLowerCase();
    const status=inputValue('lmm-scan-status'),sort=inputValue('lmm-scan-sort');
    return (scan?.results||[]).filter(row=>(!status||status===row.status)&&
      (row.name+' '+row.path+' '+row.source).toLocaleLowerCase().includes(needle)).sort((a,b)=>
        sort==='size'?(b.bytes||0)-(a.bytes||0):sort==='source'?a.source.localeCompare(b.source):a.name.localeCompare(b.name));
  }
  function renderScanResults() {
    const rows=filteredResults();
    $('lmm-scan-results').innerHTML=rows.length?rows.slice(0,resultsLimit).map(row=>{
      const ready=!['invalid','added'].includes(row.status);
      const meta=row.meta||{}, estimate=row.estimate;
      const title='<label class="lmm-scan-title">'+(ready?'<input type="checkbox"'+attr('data-scan-choice',row.key)+
        (selected.has(row.key)?' checked':'')+'>':'')+'<strong>'+esc(row.name)+'</strong></label>';
      const specs=[row.source,meta.architecture,meta.quantization,size(row.bytes)].filter(Boolean).join(' · ');
      const candidates=row.projectorPaths||[];
      const details=facts([['Расположение',(row.locations||[row.alias||row.path]).join(' · '),true],['Параметры',meta.parameters?count(meta.parameters):null],
        ['Данные тензоров',meta.tensorDataVerified===true?'Структура проверена':meta.tensorDataVerified===false?'Для части типов нужен тест движком':null],
        ['Метка размера',meta.parameterLabel],['Оценка RAM',estimate&&size(estimate.ram)],['Оценка VRAM при offload',estimate&&size(estimate.vram)],
        ['Оценка commit',estimate&&size(estimate.commit)],['Кандидаты mmproj',candidates.length?count(candidates.length)+' · запуск не проверен':'Не обнаружены']]);
      return card('<div class="lmm-scan-result-head">'+title+'<span class="lmm-pill"'+attr('data-state',row.status)+'>'+esc(discoveryLabels[row.status])+'</span></div>'+
        (specs?placeholder(specs):'')+(row.error?placeholder(row.error):'')+
        '<details class="lmm-extra"><summary>Движки и сведения о файле</summary>'+compatibilityList(row.compatibility)+details+'</details>'+
        (candidates.length&&ready?field('Проектор для импорта','<select'+attr('data-scan-projector',row.key)+'>'+
          options([['','Без проектора'],...candidates.map(path=>[path,fileName(path)])],projectors.get(row.key)||'')+'</select>'):''));
    }).join('')+(rows.length>resultsLimit?button('Показать ещё','scan-more'):''):scan?.results?placeholder(scan.results.length?'По текущему фильтру ничего не найдено.':'Модели в проверенных папках не найдены.'):'';
    $('lmm-scan-filter').hidden=!scan?.results?.length;
    $('lmm-scan-selection').hidden=!scan?.results?.some(row=>!['invalid','added'].includes(row.status));
    updateSelected();
  }
  function renderScanProgress() {
    $('lmm-scan-progress').hidden=!scan;
    if(!scan)return;
    const running=scan.state==='running';
    const paused=['paused','limited'].includes(scan.state);
    const stages={running:'Поиск выполняется',done:'Поиск завершён',paused:'Поиск приостановлен',limited:'Порция проверки завершена',cancelled:'Поиск отменён',error:'Поиск прерван'};
    $('lmm-scan-heading').textContent=stages[scan.state];
    $('lmm-scan-moving').hidden=!running;
    $('lmm-scan-stop').hidden=!running&&!paused;
    $('lmm-scan-pause').hidden=!running;
    $('lmm-scan-resume').hidden=!paused;
    if(!working)$('lmm-scan-stop').disabled=false;
    const counts=count(scan.files)+' файлов проверено · '+count(scan.found)+' найдено · '+Math.floor(scan.elapsed/1000)+' с';
    if($('lmm-scan-counts').textContent!==counts)$('lmm-scan-counts').textContent=counts;
    $('lmm-scan-current').textContent=scan.error||[scan.directory,scan.skipped?count(scan.skipped)+' папок или ссылок пропущено':''].filter(Boolean).join(' · ');
    for(const key of ['scan-quick','scan-folder','scan-folder-path','scan-disks-start']) {
      const button=dialog.querySelector('[data-lmm-act="'+key+'"]');
      if(button)button.disabled=running||paused;
    }
  }
  async function refreshDiscovery() {
    const {scan:latest}=await call(null,{},'discovery');
    if(!visible()||tab!=='discovery')return;
    if(scan?.id!==latest?.id){selected.clear();projectors.clear();resultsLimit=40;}
    const redraw=scan?.id!==latest?.id||scan?.state!==latest?.state||!!scan?.results!==!!latest?.results;
    if(redraw||latest?.state==='running')scan=latest;
    renderScanProgress();
    if(redraw)renderScanResults();
  }
  async function startScan(params) {
    await call('scan-start',{...params,exclude:inputValue('lmm-scan-exclude').split(',').map(value=>value.trim()).filter(Boolean)});
    $('lmm-drive-picker').hidden=true;
    await refreshDiscovery();
    $('lmm-scan-progress').scrollIntoView({block:'nearest'});
  }
  async function renderResources() {
    const data=await call(null,{},'resources');
    if(!visible()||tab!=='resources')return;
    const cardCPU=card(heading('CPU')+facts([['Процессор',data.cpu.name,true],['Загрузка',pct(data.cpu.utilization)],['Потоки',data.cpu.threads]]));
    const cardRAM=card(heading('Память Windows')+facts([['RAM доступно',size(data.ram.available)],['RAM используется',size(data.ram.used)+' / '+size(data.ram.total)],
      ['Commit Charge / Limit',size(data.commit?.used)+' / '+size(data.commit?.limit)],['Системный кэш',size(data.cache)],['Standby',size(data.standby)]]));
    const gpus=data.gpus.length?data.gpus.map(gpu=>card(heading(gpu.name)+facts([['Загрузка GPU',pct(gpu.utilization)],
      ['Температура',gpu.temperature==null?null:gpu.temperature+' °C'],['VRAM используется',size(gpu.used)+' / '+size(gpu.total)],['VRAM доступно',size(gpu.free)]]))).join(''):
      card(heading('GPU')+placeholder('Телеметрия GPU недоступна.'));
    const {settings:guard,history,forecast,level,reasons}=data.guard;
    const state={normal:'Норма',warning:'Дефицит',critical:'Критический дефицит'};
    const forecastRows=forecast?[
      ['Источник прогноза',forecast.source,true],['RAM / VRAM',size(forecast.ram)+' / '+size(forecast.vram)],['Commit',size(forecast.commit)],
      ['Контекст запуска',count(forecast.context)]]:[];
    const historyOpen=$('lmm-resources-detail').querySelector('#lmm-guard-history')?.open;
    const guardCard=card(heading('Resource Guard')+facts([['Состояние',guard.enabled?state[level]:'Выключен'],
      ['Режим',guard.mode==='auto'?'Автоматический':'Ручной'],['Целевой запас RAM / VRAM',size(guard.ramReserve*1048576)+' / '+size(guard.vramReserve*1048576)],
      ...(reasons.length?[['Ограничения',reasons.join(', ')]]:[]),...forecastRows])+ (history.length?
      '<details id="lmm-guard-history"'+(historyOpen?' open':'')+'><summary>История действий</summary>'+facts(history.slice(0,15)
        .map(item=>[new Date(item.at).toLocaleTimeString('ru-RU'),item.text,true]))+'</details>':''));
    $('lmm-resources-detail').innerHTML=placeholder('Показатели всей системы')+
      wrappers('div',guardCard+cardRAM+gpus+cardCPU+card(heading('Диски')+facts([['Учтённые веса в каталогах',size(data.bytes),true],
        ...data.disks.map(disk=>[disk.root,size(disk.free)+' свободно из '+size(disk.total),true])]))+
        card(heading('Активные модели и серверы')+facts([...data.engines.map(item=>[item.name,item.baseUrl]),
          ...data.models.map(item=>[item.name,stateLabels[item.status]||item.status])])+
          (!data.engines.length&&!data.models.length?placeholder('Серверы и модели сейчас не активны.'):''))+
        (data.processes?.length?card(heading('Процессы My AI Hub')+facts(data.processes.map(item=>[
          (item.name||'Процесс')+' · PID '+item.pid,'Working Set '+size(item.ram)+' · Private WS '+size(item.privateRam)+
          ' · Private Bytes '+size(item.privateBytes)+' · VRAM '+size(item.vram)+' · Shared GPU '+size(item.sharedGpu),true]))):''),'lmm-res-grid');
    if(!$('lmm-guard-settings').childElementCount) {
      const number=(title,key,min,max)=>field(title,input('lmm-guard-'+key,guard[key],'number',' min="'+min+'" max="'+max+'" step="1" required'));
      $('lmm-guard-settings').innerHTML=card('<details><summary>Настройки Resource Guard</summary>'+
        check('Защита включена','lmm-guard-enabled',guard.enabled)+
        wrappers('div',field('Режим',select('lmm-guard-mode',[['auto','Автоматический'],['manual','Ручной']],guard.mode))+
        field('Автовыгрузка',select('lmm-guard-policy',[['both','При дефиците и простое'],['pressure','При дефиците'],['idle','При простое'],['off','Выключена']],guard.policy))+
        number('Запас RAM, МиБ','ramReserve',256,1048576)+number('Запас VRAM, МиБ','vramReserve',0,1048576)+
        number('Предупреждение, %','warning',65,95)+number('Аварийный порог, %','critical',67,99)+number('Выгрузка при простое, с','idle',0,86400),'lmm-fields-grid')+
        check('Отменять генерацию при критическом дефиците','lmm-guard-cancelActive',guard.cancelActive)+
        actions(button('Сохранить защиту','guard-settings',{},'primary'))+'</details>');
    }

  }
  async function renderJobs() {
    const {jobs}=await call(null,{},'jobs');
    if(!visible()||tab!=='jobs')return;
    const root=$('lmm-job-list');
    const content=jobs.length?jobs.map(job=>card(heading(job.title,job.state)+placeholder(job.error||job.stage)+
      (job.state==='running'?'<progress aria-label="Ход загрузки"'+(job.total?attr('max',job.total)+attr('value',job.received):'')+'></progress>':'')+
      facts([['Получено',size(job.received)],['Осталось',job.total==null?null:size(Math.max(0,job.total-job.received))],
        ['Скорость',job.speed==null?null:size(job.speed)+'/с']])+actions(job.state==='running'&&button('Отменить','job-cancel',{id:job.id}),
        job.canDiscard&&['cancelled','error'].includes(job.state)&&button('Удалить временные файлы','job-discard',{id:job.id})))).join(''):
      placeholder('Операций пока нет.');
    if(root.innerHTML===content)return;
    const focused=root.contains(document.activeElement)?document.activeElement.dataset:null;
    root.innerHTML=content;
    if(focused) {
      const match=[...root.querySelectorAll('button')].find(item=>item.dataset.id===focused.id&&item.dataset.lmmAct===focused.lmmAct);
      (match||$('lmm-tab-jobs')).focus({preventScroll:true});
    }
  }
  function drawHuggingFace() {
    if(!repo)return;
    const fileLabel=item=>item.name+' · '+size(item.bytes);
    $('lmm-hf-files').innerHTML=field('Файл или квантизация',select('lmm-hf-file',repo.files.map(item=>[item.name,fileLabel(item)]),repo.file))+
      field('Проектор mmproj (необязательно)',select('lmm-hf-projector',[['','Без проектора'],
        ...repo.files.map(item=>[item.name,fileLabel(item)])],''))+ '<p class="lmm-muted" id="lmm-hf-size"></p>'+
      actions(button('Скачать или возобновить','hf-download',{},'primary'));
    showHfSize();
  }
  function hfPackage() {
    const name=inputValue('lmm-hf-file'), projector=inputValue('lmm-hf-projector');
    const split=name.match(/^(.*)-\d{5}-of-(\d{5})\.gguf$/i);
    const files=repo.files.filter(item=>item.name===name||item.name===projector||
      (split&&item.name.match(/^(.*)-\d{5}-of-(\d{5})\.gguf$/i)?.slice(1,3).join()===split.slice(1,3).join()));
    const bytes=files.every(item=>item.bytes!==null)?files.reduce((sum,item)=>sum+item.bytes,0):null;
    return {name,projector,files,bytes};
  }
  function showHfSize() {
    const {files,bytes}=hfPackage();
    $('lmm-hf-size').textContent=files.length+' файлов · '+size(bytes);
  }
  async function refresh({details=true}={}) {
    if(loading)return;
    loading=true;
    try {
      view=await call();
      onCatalog(view.selection||[]);
      if(!visible())return;
      if(tab==='models')renderModels(details);
      else if(tab==='engines'&&details)renderEngines();
      else if(tab==='resources')await renderResources();
      else if(tab==='libraries')await refreshLibraries();
      else if(tab==='discovery')await refreshDiscovery();
      else if(tab==='jobs')await renderJobs();
    } catch(error){status(error.message,true);} finally{loading=false;}
  }
  function selectTab(next) {
    tab=next;status('');
    for(const el of dialog.querySelectorAll('[data-lmm-tab]')) {
      const current=tab===el.dataset.lmmTab;
      el.setAttribute('aria-selected',String(current));el.tabIndex=current?0:-1;$('lmm-'+el.dataset.lmmTab).hidden=!current;
    }
    if(tab==='models'&&view)renderModels();
    else if(tab==='engines'&&view)renderEngines();
    else if(tab==='discovery')renderScanProgress();
    void refresh();
  }
  function readProfile(model) {
    const engine=inputValue('lmm-profile-engine');
    const values=Object.fromEntries(Object.entries(engineFor(engine).profiles).flatMap(([key,spec])=>{
      const value=inputValue('lmm-profile-'+key);
      return value?[[key,spec.choices?value:Number(value)]]:[];
    }));
    const host=inputValue('lmm-profile-host'),port=inputValue('lmm-profile-port'), base=engineFor(engine);
    const network=host||port?{host:host||(base.host==='[::1]'?'::1':base.host),port:port?Number(port):base.port}:null;
    return {id:model.id,engine,values,network,profileMode:inputValue('lmm-profile-mode'),auto:$('lmm-auto').checked};
  }
  function jumpJobs(reply) {
    if(reply.id&&!reply.reused){selectTab('jobs');return true;}
    return false;
  }
  async function run(action,trigger) {
    const fields=trigger.dataset, model=currentModel(), key=fields.engine||engineKey;
    if(action==='show-model'){modelKey=fields.key;ollamaInfo=null;renderModels();return;}
    if(action==='show-engine'){engineKey=fields.key;releaseList=null;log=null;renderEngines();return;}
    if(action==='find-view'){selectTab('discovery');$('lmm-tab-discovery').focus();return;}
    if(action==='downloads-view'){selectTab('jobs');$('lmm-tab-jobs').focus();return;}
    if(action==='import-view'){
      $('lmm-import').open=true;
      $('lmm-import').querySelector('[data-kind="weights"]').focus();
      return;
    }
    if(action==='open-recommended-engine'){engineKey=fields.engine;selectTab('engines');return;}
    if(action==='profile-view'){$('lmm-profile').open=true;$('lmm-profile-mode').focus();return;}
    if(action==='catalog-refresh'){
      view=await call(action);onCatalog(view.selection||[]);renderModels();status('Каталог обновлён.');return;
    }
    if(action==='scan-quick'){await startScan({mode:'quick'});return;}
    if(action==='library-scan'){selectTab('discovery');await startScan({mode:'folder',path:fields.path});return;}
    if(action==='scan-folder'||action==='scan-folder-path'){
      const path=action==='scan-folder'?(await call('pick',{kind:'folder'})).path:inputValue('lmm-scan-folder');
      if(path)await startScan({mode:'folder',path});
      return;
    }
    if(action==='scan-drives'){
      const {drives}=await call(null,{},'drives'),root=$('lmm-drive-picker');
      root.hidden=false;
      root.innerHTML=heading('Локальные накопители')+(drives.length?drives.map(drive=>
        '<label class="lmm-check"><input type="checkbox" data-lmm-drive'+attr('value',drive.path)+(drive.available?'':' disabled')+'>'+
        esc([drive.path,drive.name,drive.available?size(drive.free)+' свободно из '+size(drive.total):'Недоступен'].filter(Boolean).join(' · '))+'</label>').join('')+
        button('Проверить выбранные диски','scan-disks-start',{},'primary'):placeholder('Локальные накопители не обнаружены.'));
      return;
    }
    if(action==='scan-disks-start'){
      const drives=[...$('lmm-drive-picker').querySelectorAll('[data-lmm-drive]:checked')].map(item=>item.value);
      if(!drives.length)throw Error('Выберите один или несколько доступных дисков.');
      if(confirm('Запустить полный поиск на выбранных дисках?'))await startScan({mode:'disks',drives,confirm:true});
      return;
    }
    if(['scan-stop','scan-pause','scan-resume'].includes(action)){await call(action,{id:scan.id});await refreshDiscovery();return;}
    if(action==='scan-more'){resultsLimit+=40;renderScanResults();return;}
    if(action==='scan-select-visible'){
      for(const row of filteredResults().slice(0,resultsLimit))if(selected.size<100&&!['invalid','added'].includes(row.status))selected.add(row.key);
      renderScanResults();return;
    }
    if(action==='scan-import'){
      const {imported}=await call(action,{id:scan.id,items:[...selected].map(key=>({key,projector:projectors.get(key)||undefined}))});
      for(const result of imported) {
        const row=scan.results.find(item=>item.key===result.key);
        if(result.error)row.error=result.error;
        else {row.status='added';row.error='';selected.delete(result.key);}
      }
      renderScanResults();await refresh();
      const failures=imported.filter(row=>row.error).length;
      status('Добавлено '+(imported.length-failures)+(failures?' · Не добавлено '+failures:''),!!failures);
      return;
    }
    if(action==='library-pick'){
      const {path}=await call('pick',{kind:'folder'});
      if(path){await call('storage-add',{path});await refresh();status('Библиотека добавлена.');}
      return;
    }
    if(action==='ollama-location-save'||action==='ollama-location-auto'){
      const path=action==='ollama-location-auto'?'':inputValue('lmm-ollama-location-path');
      if(action==='ollama-location-save'&&!path)throw Error('Выберите папку Ollama.');
      view=await call('ollama-storage',{path});
      $('lmm-ollama-location-path').value=view.storage.path;
      await refreshLibraries();status('Расположение обновлено.');return;
    }
    if(action==='relink-file'){
      const {path}=await call('pick',{kind:'weights'});
      if(path){await call('relink',{id:model.id,path,projector:model.projector});await refresh();status('Связь с моделью восстановлена.');}
      return;
    }
    if(action==='profile-reset') {
      $('lmm-profile-values').innerHTML=profileFields(engineFor(inputValue('lmm-profile-engine')),{});
      $('lmm-profile-port').value='';$('lmm-profile-host').value='';$('lmm-auto').checked=true;return;
    }
    if(action==='choose') {
      if(isBusy())throw Error('Дождитесь завершения текущего ответа.');
      dialog.close();
      onChoose(fields.kind==='ollama'?{kind:'ollama',model:model.id}:{kind:'api',model:model.id,providerId:model.id});
      return;
    }
    if(action==='pick') {
      const result=await call('pick',{kind:fields.kind});
      if(!result.path)return;
      $(fields.target).value=result.path;
      if(fields.target==='lmm-file'){
        $('lmm-projector').value='';
        $('lmm-picked-file').textContent=result.path.split(/[\\/]/u).at(-1);
        const inspected=await call('inspect-file',{path:result.path});
        $('lmm-import-projectors').innerHTML=inspected.projectorPaths.length?field('Найденные проекторы',
          select('lmm-pick-associated',[['','Без проектора'],...inspected.projectorPaths.map(path=>[path,path.split(/[\\/]/u).at(-1)])],'')):'';
      } else if(fields.target==='lmm-projector')status('Проектор выбран.');
      return;
    }
    if(action==='resource-refresh'){await renderResources();return;}
    if(action==='guard-settings') {
      const root=$('lmm-guard-settings');
      for(const element of root.querySelectorAll('input'))if(!element.reportValidity())return;
      const settings=Object.fromEntries(['enabled','cancelActive','mode','policy','ramReserve','vramReserve','warning','critical','idle'].map(key=>{
        const element=$('lmm-guard-'+key);return [key,element.type==='checkbox'?element.checked:element.type==='number'?element.valueAsNumber:element.value];
      }));
      if(settings.critical<settings.warning+2)throw Error('Аварийный порог должен быть хотя бы на два пункта выше порога предупреждения.');
      await call(action,{settings});await renderResources();status('Защита настроена.');return;
    }
    if(action==='detect'){view=await call('detect');renderEngines();status('Поиск установленных движков завершён.');return;}
    if(action==='import'||action==='import-ollama') {
      const mode=action==='import'?(inputValue('lmm-import-mode')||'reference'):'reference';
      const result=await call('import',{mode,
        ...(action==='import'?{path:inputValue('lmm-file'),projector:inputValue('lmm-projector')}:{ollamaId:model.id})});
      if(mode==='copy'){jumpJobs(result);return;}
      modelKey=result.id;$('lmm-import').open=false;$('lmm-filter').value='';$('lmm-source').value='';
      $('lmm-file').value='';$('lmm-projector').value='';$('lmm-picked-file').textContent='Файл модели ещё не выбран.';
      $('lmm-import-projectors').replaceChildren();
      await refresh();status(result.reused?'Эти веса уже есть в каталоге.':'Модель добавлена в каталог.');return;
    }
    if(action==='ollama-info'){ollamaInfo=await call(action,{model:model.id});renderModelDetail();return;}
    if(action==='profile-recommend') {
      const result=await call(action,{id:model.id,engine:inputValue('lmm-profile-engine')});
      const f=result.forecast;
      $('lmm-command').innerHTML=facts([['Контекст',count(f.context)],['Слои GPU',result.profile.gpuLayers===999?'Все доступные':count(result.profile.gpuLayers)],
        ['KV-кэш',result.profile.cacheK||'По умолчанию'],['RAM',size(f.ram)],['VRAM',f.vram?size(f.vram):'CPU'],['Commit',size(f.commit)],['Источник оценки',f.source,true]]);
      return;
    }
    if(action==='profile'||action==='command') {
      const result=await call(action,readProfile(model));
      if(action==='command'){$('lmm-command').innerHTML=facts([['Рабочая папка',result.cwd,true],...(result.forecast?[
        ['Прогноз RAM',size(result.forecast.ram)],['Прогноз VRAM',size(result.forecast.vram)],['Источник',result.forecast.source,true]]:[])])+
        '<pre>'+esc([result.file,...result.args].map(x=>JSON.stringify(x)).join(' '))+'</pre>';return;}
      await refresh();status('Профиль сохранён.');return;
    }
    if(action==='engine-releases') {
      const result=await call(action,{engine:key});releaseList={key,items:result.releases};renderEngines();
      status(result.releases.length?'Выберите сборку для этого компьютера.':'Подходящие сборки в официальных релизах не найдены.');return;
    }
    if(action==='engine-log'){log={key,text:(await call(action,{engine:key})).log};renderEngines();return;}
    if(action==='hf-files') {
      repo=await call(action,{url:inputValue('lmm-hf-url'),token:inputValue('lmm-hf-token')});
      if(!repo.files.length){$('lmm-hf-files').innerHTML=placeholder('В репозитории отсутствуют GGUF-файлы.');return;}
      drawHuggingFace();return;
    }
    if(action==='hf-download') {
      const pkg=hfPackage();
      if(!pkg.name||!confirm('Загрузить выбранные веса? Размер '+size(pkg.bytes)+'.'))return;
      const result=await call(action,{url:inputValue('lmm-hf-url'),token:inputValue('lmm-hf-token'),commit:repo.commit,
        file:pkg.name,projector:pkg.projector,confirm:true});
      $('lmm-hf-token').value='';
      if(result.reused){status('Уже имеющиеся веса добавлены в каталог.');await refresh();}
      else jumpJobs(result);
      return;
    }
    let fieldsFor;
    if(action==='engine-settings')fieldsFor={engine:key,host:inputValue('lmm-engine-host'),port:Number(inputValue('lmm-engine-port'))};
    else if(['engine-start','engine-stop','engine-restart','engine-check','engine-clear-cache'].includes(action)) {
      fieldsFor={engine:key,id:fields.id||inputValue('lmm-engine-model')};
      if(action==='engine-start'||action==='engine-restart')status('Запускаем сервер и ждём загрузки модели…');
    } else if(action==='engine-verify') {
      if(!confirm('Запустить проверку выбранного файла движка?'))return;
      fieldsFor={engine:key,path:inputValue('lmm-executable'),confirm:true};
    } else if(action==='engine-install') {
      const release=inputValue('lmm-release');
      if(!release||!confirm('Скачать и распаковать сборку из официального релиза?'))return;
      fieldsFor={engine:key,release,confirm:true};
    } else if(action==='ollama-settings') {
      fieldsFor={keepAlive:inputValue('lmm-keepalive')?Number(inputValue('lmm-keepalive')):null,auto:$('lmm-auto-ollama').checked};
    } else if(['ollama-pull','ollama-load','ollama-unload','ollama-delete'].includes(action)) {
      const value=action==='ollama-pull'?inputValue('lmm-ollama-tag'):model?.id;
      const instruction={'ollama-pull':'Загрузить модель','ollama-load':'Загрузить модель в память',
        'ollama-unload':'Выгрузить модель из памяти. При внешнем сервере учитывайте другие клиенты',
        'ollama-delete':'Удалить модель через Ollama'}[action];
      if(!value||!confirm(instruction+' · '+value+'?'))return;
      fieldsFor={model:value,confirm:true};
    } else if(action.startsWith('storage-'))fieldsFor={path:fields.path||inputValue('lmm-storage-path')};
    else if(['remove-link','remove-files','move'].includes(action)) {
      const original=action;
      const ask=action==='move'?'Переместить управляемые файлы в выбранный каталог?':
        action==='remove-files'?'Удалить принадлежащие My AI Hub файлы? Проверьте, что их не использует другой сервер.':
        'Убрать запись из каталога и сохранить исходные файлы?';
      if(!confirm(ask))return;
      action=original.startsWith('remove-')?'remove':action;
      fieldsFor={id:model.id,root:inputValue('lmm-move-root'),deleteFiles:original==='remove-files',confirm:true};
    } else if(action==='hash')fieldsFor={id:model.id};
    else if(action==='job-cancel'||action==='job-discard') {
      if(action==='job-discard'&&!confirm('Удалить незавершённые файлы этой загрузки?'))return;
      fieldsFor={id:fields.id,confirm:true};
    } else return;
    const result=await call(action,fieldsFor);
    if(action==='engine-check'){status(result.api?'API доступен.':'API недоступен.',!result.api);return;}
    if(action==='engine-clear-cache'){status('Слоты очищены · '+count(result.tokens)+' токенов было в кэше.');return;}
    if (['ollama-pull','ollama-load','ollama-unload','engine-install','hash'].includes(action)&&result.id&&jumpJobs(result))return;
    await refresh();status(result.warning||'Готово.');
  }
  dialog.addEventListener('click',event=>{
    const tabButton=event.target.closest('[data-lmm-tab]');
    if(tabButton){selectTab(tabButton.dataset.lmmTab);return;}
    const btn=event.target.closest('[data-lmm-act]');
    if(!btn||working)return;
    working=true; btn.disabled=true;status('');
    void run(btn.dataset.lmmAct,btn).catch(error=>status(error.message,true)).finally(()=>{btn.disabled=false;working=false;});
  });
  dialog.addEventListener('input',event=>{
    if (['lmm-filter','lmm-source'].includes(event.target.id))renderModels();
    if (['lmm-scan-query','lmm-scan-status','lmm-scan-sort'].includes(event.target.id)){resultsLimit=40;renderScanResults();}
    if(event.target.id==='lmm-pick-associated')$('lmm-projector').value=event.target.value;
    if(event.target.id==='lmm-profile-mode')$('lmm-profile-advanced').hidden=event.target.value==='auto';
    if(event.target.dataset.scanChoice){
      const key=event.target.dataset.scanChoice;
      if(event.target.checked && selected.size<100)selected.add(key);
      else {selected.delete(key);event.target.checked=false;}
      updateSelected();
    }
    if(event.target.dataset.scanProjector)projectors.set(event.target.dataset.scanProjector,event.target.value);
    if (event.target.id==='lmm-profile-engine')$('lmm-profile-values').innerHTML=profileFields(engineFor(event.target.value),{});
    if (['lmm-hf-file','lmm-hf-projector'].includes(event.target.id))showHfSize();
  });
  dialog.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight'].includes(event.key)||!event.target.matches('[data-lmm-tab]'))return;
    event.preventDefault();
    const items=[...dialog.querySelectorAll('[data-lmm-tab]')], index=items.indexOf(event.target)+(event.key==='ArrowLeft'?-1:1);
    const next=items[(index+items.length)%items.length];selectTab(next.dataset.lmmTab);next.focus();
  });
  dialog.addEventListener('close',()=>{clearInterval(interval); $('lmm-hf-token').value='';$('lmm-guard-settings').replaceChildren();});
  return {open(){
    if(!dialog.open)dialog.showModal();
    selectTab(tab);clearInterval(interval);
    interval=setInterval(()=>{
      if(working||reading||document.hidden)return;
      if(tab==='models'&&view){void refresh({details:false});return;}
      const work=tab==='jobs'?renderJobs:tab==='resources'?renderResources:tab==='discovery'?refreshDiscovery:null;
      if(work){reading=true;void work().catch(()=>{}).finally(()=>{reading=false;});}
    },3000);
  }};
}
