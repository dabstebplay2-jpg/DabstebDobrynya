const stateLabels={installed:'Установлена',unavailable:'Недоступна',incompatible:'Несовместима',loading:'Загружается',
  ready:'Готова',generating:'Генерирует',unloading:'Выгружается',stopped:'Выгружена',external:'Внешний процесс',
  downloading:'Скачивается',running:'Выполняется',completed:'Завершена',error:'Ошибка',cancelled:'Отменена',
  not_found:'Не найден',detected:'Обнаружен',configured:'Настроен',starting:'Запускается',checking:'Проверяется',degraded:'Требует внимания'};
const engineStates={...stateLabels,ready:'Готов',loading:'Запускается',stopped:'Остановлен'};
const processLabels={starting:'Запускается',running:'Работает',stopping:'Останавливается',stopped:'Не запущен',unknown:'Связь потеряна'};
const compactVersion=version=>version?.split(' · ')[0].replace(/^(?:version:\s*|(?:Warning:\s*)?(?:ollama |client )version is\s*)/iu,'');
const ownership={reference:'Файл пользователя',managed:'Хранилище My AI Hub',ollama:'Хранилище Ollama'};
const engineNames={llama:'llama.cpp',prism:'llama.cpp · Prism ML',ollama:'Ollama'};
const numeric=new Intl.NumberFormat('ru',{maximumFractionDigits:1});
const size=value=>Number.isFinite(value)?value>=1024**3?numeric.format(value/1024**3)+' ГиБ':
  value>=1024**2?numeric.format(value/1024**2)+' МиБ':value>=1024?numeric.format(value/1024)+' КиБ':value+' Б':'Неизвестно';
const count=value=>value==null?'Неизвестно':numeric.format(value);
const yes=value=>typeof value==='boolean'?(value?'Да':'Нет'):'Неизвестно';
const profileAdvanced=new Set(['flash','cacheK','cacheV','mtp','draftMax','mmap','mlock','lazy','fit','repack',
  'cpuMoeLayers','moeCache','promptCacheRam','checkpoints','extra']);
const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]);
const attr=(name,value)=>' '+name+'="'+esc(value)+'"';
const wrappers=(type,content,cls)=>'<'+type+(cls?attr('class',cls):'')+'>'+content+'</'+type+'>';
const placeholder=message=>wrappers('p',esc(message),'lmm-muted');
const button=(title,action,fields={},kind='secondary')=>'<button type="button" class="button small '+kind+'" data-lmm-act="'+action+'"'+
  Object.entries(fields).map(([key,value])=>attr('data-'+key,value)).join('')+'>'+esc(title)+'</button>';
const actions=(...buttons)=>wrappers('div',buttons.filter(Boolean).join(''),'horizontal-actions');
const pill=(state,labels=stateLabels)=>'<span class="lmm-pill"'+attr('data-state',state)+'>'+esc(labels[state]||state||'Не установлена')+'</span>';
const options=(items,current)=>items.map(([value,text])=>'<option'+attr('value',value)+(value===current?' selected':'')+'>'+esc(text)+'</option>').join('');
const facts=rows=>'<dl class="lmm-dl">'+rows.map(([key,value,wide])=>'<div'+(wide?' class="lmm-wide"':'')+'><dt>'+esc(key)+
  '</dt><dd>'+esc(value??'Неизвестно')+'</dd></div>').join('')+'</dl>';
const heading=(name,badge,labels)=>wrappers('div',wrappers('h4',esc(name))+(badge?pill(badge,labels):''),'lmm-row');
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
const startupStages={initializing:'Инициализация процесса',reading_weights:'Чтение и размещение весов',warming:'Прогрев модели',
  runtime_loading:'Движок загружает модель',checking_model:'API отвечает. Проверяем готовность модели'};
const terminationLabels={manual:'Остановлена вручную',idle:'Выгружена после простоя',resource_pressure:'Выгружена из-за дефицита памяти',
  startup_pressure:'Загрузка остановлена защитой ресурсов',startup_timeout:'Истекло время загрузки',
  process_exit:'Движок завершился неожиданно',api_lost:'Связь с моделью потеряна',switch:'Выгружена при смене модели или профиля',
  shutdown:'Выгружена при завершении DD',admission:'Запуск отклонён до создания процесса'};
const launchProgress=progress=>progress?[
  startupStages[progress.stage],count(Math.floor(progress.elapsedMs/1000))+' с',
  progress.readRate>0?size(progress.readRate)+'/с чтения с диска':null
].filter(Boolean).join(' · '):'';

export function localManagerUI({dialog,onCatalog,onChoose,isBusy}) {
  const $=id=>dialog.querySelector('#'+id);
  let view,tab='models',modelKey='',engineKey='ollama',ollamaInfo=null,repo=null,releaseList=null,log=null;
  let interval,reading,loading=false,working=false,launching=false,scan=null,resultsLimit=40;
  const selected=new Set(),projectors=new Map();
  const engineModels=new Map();
  let recommendation, profileDirty=false;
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
    renderModelDetail(!drawDetail);
  }
  function profileFields(engine,values) {
    const group={basic:[],advanced:[]};
    for(const [key,spec] of Object.entries(engine?.profiles||{})) {
      if(key==='idle')continue;
      const id='lmm-profile-'+key;
      const fieldInput=!spec.supported?'<input type="text" value="Не поддерживается" disabled>':spec.choices?
        select(id,[['','По умолчанию'],...spec.choices.map(value=>[value,value])],values[key]||''):
        input(id,values[key],'number',attr('min',spec.min)+attr('max',spec.max)+' step="1" placeholder="По умолчанию"');
      group[profileAdvanced.has(key)?'advanced':'basic'].push(field(spec.label,fieldInput));
    }
    return wrappers('div',group.basic.join(''),'lmm-fields-grid')+
      '<details class="lmm-extra"><summary>Расширенные параметры</summary>'+wrappers('div',group.advanced.join(''),'lmm-fields-grid')+'</details>';
  }
  function renderModelDetail(summaryOnly=false,{open=false}={}) {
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
      ['Размер файлов',modelBytes],['Контекст модели',count(info.context)],['Контекст сервера',count(model.runtimeContext)],
      ['Рассуждения',yes(observed.reasoning??info.reasoning)],['Инструменты',yes(observed.tools??info.tools)],
      ['Изображения',yes(observed.imageInput??info.images)],['MTP',yes(info.mtp)],
      ['Путь',model.files?.join('\n')||model.path,true]];
    if(model.projector)rows.push(['mmproj',model.projector,true]);
    if(model.duplicateOf)rows.push(['Те же веса',model.duplicateOf,true]);
    if(model.hash)rows.push(['SHA-256',model.hash,true]);
    const active=['ready','generating','starting','loading','checking','unloading'].includes(model.status);
    const stateMessage=model.error||launchProgress(model.progress)||(!active?terminationLabels[model.lastTermination?.reason]:null);
    const problem=stateMessage?wrappers('p',esc(stateMessage),'lmm-muted'):'';
    const control=isOllama?[
      button('В чат','choose',{kind:'ollama'},'primary'),button('Сведения','ollama-info'),
      model.status==='ready'?button('Выгрузить','ollama-unload'):button('Загрузить','ollama-load'),
      model.importable&&button('Импортировать как GGUF','import-ollama'),button('Удалить из Ollama','ollama-delete',{},'secondary danger')
    ]:[
      button('В чат','choose',{kind:'api'},'primary'),
      model.status==='unavailable'?button('Указать новый файл','relink-file'):
        !active&&button('Загрузить','engine-start',{engine:model.engine,id:model.id}),
      button('Настроить модель','profile-view'),
      ['ready','generating','degraded','checking'].includes(model.status)&&button('Выгрузить','engine-stop',{engine:model.engine}),
      model.status==='ready'&&engineFor(model.engine)?.canClearCache&&button('Очистить слоты','engine-clear-cache',{engine:model.engine}),
      !model.hash&&model.files.length===1&&button('Вычислить SHA-256','hash'),
      button('Убрать из каталога','remove-link',{},'secondary danger')
    ];
    const current=root.querySelector('[data-model-summary]');
    const keepDetail=current?.dataset.modelSummary===modelKey&&(summaryOnly||profileDirty);
    const summary=heading(model.name,model.status)+problem+actions(...control)+
      '<details class="lmm-extra"><summary>Совместимость и сведения</summary>'+compatibilityList(compatibility)+facts(rows)+'</details>';
    if(keepDetail) {
      if(current.dataset.state!==model.status||current.dataset.message!==(stateMessage||'')){
        current.dataset.state=model.status;current.dataset.message=stateMessage||'';current.innerHTML=summary;
      }
      return;
    }
    profileDirty=false;recommendation=null;
    root.innerHTML='<article class="lmm-card"'+attr('data-model-summary',modelKey)+attr('data-state',model.status)+
      attr('data-message',stateMessage||'')+'>'+summary+'</article>';
    if(isOllama)return;
    const compatibleBuild=compatibility?.find(item=>item.id===model.engine&&item.recommended);
    if(compatibleBuild&&(!compatibleBuild.verified||model.meta?.architecture==='inkling2_loop')) {
      const docs=model.meta?.architecture==='inkling2_loop'?'https://github.com/ggml-org/llama.cpp/releases/tag/v1.1.0':
        model.engine==='prism'?'https://github.com/PrismML-Eng/llama.cpp/releases':null;
      if(docs)root.innerHTML+=card(heading('Рекомендуемая сборка')+placeholder(compatibleBuild.reason)+
        '<a href="'+docs+'" target="_blank" rel="noopener noreferrer">Версии и примечания разработчика</a>'+actions(button('Настроить движок','open-recommended-engine',{engine:model.engine})));
    }
    const network=model.network||{}, engine=engineFor(model.engine);
    root.innerHTML+='<details class="lmm-card" id="lmm-profile"'+(open?' open':'')+'><summary>Настройка запуска</summary>'+
      placeholder('Изменения применяются при следующем запуске. Параметры запроса находятся в «Модели и пресеты».')+
      field('Движок',select('lmm-profile-engine',[['llama','llama.cpp'],['prism','llama.cpp · Prism ML']],model.engine))+
      field('Режим профиля',select('lmm-profile-mode',[['auto','Автоматический'],['advanced','Расширенный']],model.profileMode||'advanced'))+
      check('Автоматически запускать при первом запросе','lmm-auto',model.auto!==false)+
      '<div id="lmm-auto-context-field"'+(model.profileMode==='auto'?'':' hidden')+'>'+
      field('Целевой контекст',input('lmm-auto-context',model.profile?.context||4096,'number',
        ' min="512" max="2097152" step="1"'))+'</div>'+
      wrappers('div',field('Адрес сервера',select('lmm-profile-host',[['','По умолчанию'],['127.0.0.1','127.0.0.1'],['::1','::1']],network.host||''))+
        field('Порт',input('lmm-profile-port',network.port,'number',' min="1024" max="65535" placeholder="По умолчанию"'))+
        field('Выгрузка при простое, с',input('lmm-profile-idle',model.profile?.idle,'number',
          ' min="0" max="86400" step="1" placeholder="Общий таймер" title="0 — не выгружать по таймеру"')),'lmm-fields-grid')+
      '<div id="lmm-profile-advanced"'+(model.profileMode==='auto'?' hidden':'')+'><div id="lmm-profile-values">'+profileFields(engine,model.profile||{})+'</div></div>'+
      actions(button('Оценить настройки формы','profile-recommend'),button('Сохранить профиль','profile',{},'primary'),
        button('Команда сохранённого профиля','command'),
        button('По умолчанию','profile-reset'),model.status==='ready'&&button('Перезапустить','engine-restart',{engine:model.engine,id:model.id}))+
      '<div id="lmm-command"></div></details>';
    if(model.runtimeTiming) {
      const {context,promptMs,promptEvaluated,cachedInput,generationRate,firstAnswerMs,microBatch,checkpoints}=model.runtimeTiming;
      const seconds=ms=>Number.isFinite(ms)?numeric.format(ms/1000)+' с':null;
      root.innerHTML+=card(heading('Последний замер в этом сеансе')+facts([
        ['Рабочее окно',count(context)],['Микропакет',count(microBatch)],['Контрольные точки',count(checkpoints)],
        ['Обработка промпта',seconds(promptMs)],['Обработано входных токенов',count(promptEvaluated)],
        ['Токены из кэша',count(cachedInput)],['До первого текста ответа',seconds(firstAnswerMs)],
        ['Генерация',numeric.format(generationRate)+' токенов/с']
      ]));
    }
    if(model.ownership==='managed')root.innerHTML+=card(heading('Управляемые файлы')+field('Директория назначения',
      select('lmm-move-root',[['','Основная директория'],...view.directories.map(path=>[path,path])],''))+
      actions(button('Переместить','move'),button('Удалить файлы и запись','remove-files',{},'secondary danger')));
  }

  function renderEngines() {
    const root=$('lmm-engine-list');
    const list=(view?.engines||[]).map(engine=>'<button type="button" data-lmm-act="show-engine"'+attr('data-key',engine.id)+
      attr('aria-pressed',String(engine.id===engineKey))+'>'+wrappers('div','<strong>'+esc(engine.name)+'</strong>'+pill(engine.state,engineStates),'lmm-row')+
      '<small>'+esc(compactVersion(engine.version)|| (engine.path?'Найдена копия':'Установка не обнаружена'))+'</small></button>').join('');
    if(root.lastMarkup!==list){
      const focused=root.contains(document.activeElement)?document.activeElement.dataset.key:null;
      root.innerHTML=list;root.lastMarkup=list;
      if(focused)root.querySelector('[data-key="'+focused+'"]')?.focus({preventScroll:true});
    }
    const item=engineFor(engineKey), detail=$('lmm-engine-detail');
    if(!item){detail.innerHTML=placeholder('Проверяем состояние движков…');return;}
    const external=item.owner==='external', managed=item.owner==='app';
    const models=view.models.filter(model=>model.engine===item.id&&model.status!=='unavailable');
    const choice=engineModels.get(item.id);
    const current=item.modelId&&view.models.find(model=>model.id===item.modelId);
    const launchField=item.id==='ollama'||external?'':models.length?field('Модель для запуска',select('lmm-engine-model',
      models.map(model=>[model.id,model.name]),models.some(model=>model.id===choice)?choice:item.modelId||models[0].id)):
      actions(button('Добавить GGUF','engine-import'));
    const onlineModels=view.selection.filter(model=>model.external&&model.id==='local-engine-'+item.id);
    const modelList=item.models?.length?'<ul class="lmm-engine-models">'+item.models.map(model=>{
      const launch=current?.id===model.id&&model.ready?{id:model.id,model:model.id}:onlineModels.find(row=>row.model===model.id);
      return '<li><span><strong>'+esc(current?.id===model.id?current.name:model.name)+'</strong><small>'+
        esc(model.ready?'Готова к запросам':model.loaded===true?'Загружена':model.loaded===false?'Не загружена':'Загрузка не подтверждена')+
        '</small></span>'+(launch?button('В чат','engine-chat',{provider:launch.id,model:launch.model}):'')+'</li>';
    }).join('')+'</ul>':current?facts([['Текущая модель',current.name],['Готовность',item.modelReady?'Готова к запросам':'Ожидание API']]):
      placeholder(item.models===null&&item.api?'Сведения о моделях недоступны.':'Сервер не сообщил о загруженных моделях.');
    const capabilities=item.id==='ollama'?'Каталог, загрузка весов, Keep Alive':Object.values(item.profiles).filter(x=>x.supported).map(x=>x.label).join(', ');
    const process=processLabels[item.process]+(managed?' · DD, PID '+item.pid:external?' · внешний':'');
    const advanced='<details class="lmm-extra" data-engine-advanced><summary>Настройки движка</summary>'+
      wrappers('div',field('Исполняемый файл',input('lmm-executable',item.path))+
        (view.windows?pick('Выбрать файл','engine','lmm-executable'):''),'lmm-fields')+
      actions(button('Проверить и сохранить файл','engine-verify',{engine:item.id}),
        !item.installed&&button('Доступные сборки','engine-releases',{engine:item.id}))+
      wrappers('div',field('Адрес',select('lmm-engine-host',[['127.0.0.1','127.0.0.1'],['::1','::1']],
        item.configuredHost==='[::1]'?'::1':item.configuredHost))+
        field('Порт',input('lmm-engine-port',item.configuredPort,'number',' min="1024" max="65535"')),'lmm-fields-grid')+
      actions(button('Сохранить адрес','engine-settings',{engine:item.id}))+
      (capabilities?placeholder(capabilities):'')+'</details>';
    let markup=card(heading(item.name,item.state,engineStates)+facts([
      ['Версия',compactVersion(item.version)],['Установка',item.verified?'Проверена':item.installed?'Файл найден, требуется проверка':'Не найдена'],
      ['Процесс',process],['API',item.api?'Доступен':'Недоступен'],['Сервер',item.baseUrl],
      ['Исполняемый файл',item.path||'Не найден',true]
    ])+(item.progress?placeholder(launchProgress(item.progress)):'')+
      (item.error||item.lastLaunchError?'<p class="lmm-engine-error">'+esc(item.error||item.lastLaunchError)+'</p>':'')+
      (!managed&&item.operation?.termination?placeholder(terminationLabels[item.operation.termination.reason]||''):'')+
      launchField+actions(!item.verified&&!managed&&button('Настроить файл','engine-configure',{}),
        !external&&!managed&&item.verified&&(item.id==='ollama'||models.length)&&button('Запустить','engine-start',{engine:item.id},'primary'),
        button('Проверить','engine-check',{engine:item.id}),
        managed&&button('Остановить','engine-stop',{engine:item.id}),
        managed&&button('Перезапустить','engine-restart',{engine:item.id}),
        button('Журнал','engine-log',{engine:item.id}))+
      '<div class="lmm-engine-catalog"><h5>Модели сервера</h5>'+modelList+'</div>'+advanced+
      (log?.key===item.id?'<pre>'+esc(log.text||'Журнал управляемого процесса пока пуст.')+'</pre>':'')+
      (releaseList?.key===item.id?field('Сборка',select('lmm-release',releaseList.items.map(item=>[item.id,
        item.version+' · '+item.variant+' · '+size(item.size)+(item.verified?' · SHA-256':'')]),releaseList.items[0]?.id))+
        actions(releaseList.items.length&&button('Скачать и распаковать','engine-install',{engine:item.id},'primary')):''));
    if(item.id==='ollama')markup+=card(heading('Загрузка модели Ollama')+field('Keep Alive, секунд',
      input('lmm-keepalive',view.keepAlive,'number',' min="0" max="86400" placeholder="По умолчанию Ollama"'))+
      check('Запускать Ollama при первом запросе, если API недоступен','lmm-auto-ollama',view.autoOllama)+
      actions(button('Сохранить','ollama-settings',{},'primary')));
    if(detail.lastMarkup!==markup){
      const open=detail.engine===item.id&&detail.querySelector('[data-engine-advanced]')?.open;
      detail.innerHTML=markup;detail.lastMarkup=markup;detail.engine=item.id;
      if(open)detail.querySelector('[data-engine-advanced]').open=true;
    }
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
    const {settings:guard,history,forecast,level,reasons,highUtilization=[],missingTelemetry=[]}=data.guard;
    const state={normal:'Норма',warning:'Дефицит',critical:'Критический дефицит'};
    const forecastRows=forecast?[
      ['Источник прогноза',forecast.source,true],['RAM / VRAM',size(forecast.ram)+' / '+size(forecast.vram)],['Commit',size(forecast.commit)],
      ['Контекст запуска',count(forecast.context)]]:[];
    const historyOpen=$('lmm-resources-detail').querySelector('#lmm-guard-history')?.open;
    const guardCard=card(heading('Resource Guard')+facts([['Состояние',guard.enabled?state[level]:'Выключен'],
      ['Режим',guard.mode==='auto'?'Автоматический':'Ручной'],['Целевой запас RAM / VRAM',size(guard.ramReserve*1048576)+' / '+size(guard.vramReserve*1048576)],
      ...(reasons.length?[['Ограничения',reasons.join(', ')]]:[]),
      ...(highUtilization.length?[['Высокая загрузка',highUtilization.join(', ')]]:[]),
      ...(missingTelemetry.length?[['Нет свежих данных',missingTelemetry.join(', ')]]:[]),...forecastRows])+ (history.length?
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
    const network=host||port?{host:host||(base.configuredHost==='[::1]'?'::1':base.configuredHost),port:port?Number(port):base.configuredPort}:null;
    const profileMode=inputValue('lmm-profile-mode'), automaticContext=inputValue('lmm-auto-context');
    if(profileMode==='auto'&&automaticContext&&base.profiles.context?.supported)values.context=Number(automaticContext);
    return {id:model.id,engine,values,network,profileMode,auto:$('lmm-auto').checked};
  }
  function acceptSavedProfile(result) {
    view.models=view.models.map(model=>model.id===result.model.id?{...model,...result.model}:model);
    profileDirty=false;
    renderModelDetail(false,{open:true});
    status('Профиль сохранён для следующего запуска.');
  }
  function jumpJobs(reply) {
    if(reply.id&&!reply.reused){selectTab('jobs');return true;}
    return false;
  }
  async function run(action,trigger) {
    const fields=trigger.dataset, model=currentModel(), key=fields.engine||engineKey;
    if(action==='show-model'){modelKey=fields.key;ollamaInfo=null;renderModels();return;}
    if(action==='show-engine'){engineKey=fields.key;releaseList=null;log=null;renderEngines();return;}
    if(action==='engine-configure'){
      $('lmm-engine-detail').querySelector('[data-engine-advanced]').open=true;$('lmm-executable').focus();return;
    }
    if(action==='engine-chat'){
      if(isBusy())throw Error('Дождитесь завершения текущего ответа.');
      onChoose({kind:'api',providerId:fields.provider,model:fields.model});dialog.close();return;
    }
    if(action==='engine-import'){selectTab('models');return run('import-view',trigger);}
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
      $('lmm-profile-port').value='';$('lmm-profile-host').value='';$('lmm-profile-idle').value='';$('lmm-auto').checked=true;
      $('lmm-auto-context').value='4096';profileDirty=true;recommendation=null;$('lmm-command').replaceChildren();return;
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
    if(action==='detect'){
      status('Ищем и проверяем установленные движки…');
      view=await call('detect');onCatalog(view.selection||[]);renderEngines();status('Поиск движков завершён.');return;
    }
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
      status('Оцениваем распределение памяти без загрузки модели…');
      const {engine,values,profileMode}=readProfile(model);
      const result=await call(action,{id:model.id,engine,values,profileMode});
      const f=result.forecast;
      if(result.alternatives) {
        recommendation={id:model.id,engine,options:result.alternatives};
        const {available,reserve}=result;
        const order=result.alternatives.map((option,i)=>({option,i})).sort((a,b)=>
          Number(b.option.label===result.selected)-Number(a.option.label===result.selected));
        const reason=result.selectionReason==='protected-paging'?
          'Контекст помещается в проверенный бюджет. Windows ограничивает резидентную память, часть страниц может читаться с диска.':
          'Расчёт укладывается в доступные RAM, commit и VRAM с резервом DD.';
        $('lmm-command').innerHTML=placeholder(result.selected?'Автоматический профиль — «'+result.selected+'».':
          'Доступные профили не проходят проверку памяти.')+
          (result.selected?placeholder(reason):'')+
          (result.selected&&result.requestedContext>result.profile.context?placeholder(
            'Целевое окно '+count(result.requestedContext)+' токенов не прошло проверку. Выбрано '+count(result.profile.context)+'.'):'')+
          facts([['Свободно RAM',size(available.ram)],['Свободно VRAM',size(available.vram)],
            ['Доступно commit',size(available.commit)],['Резерв DD',size(reserve.ramReserve*1024**2)+' RAM · '+size(reserve.vramReserve*1024**2)+' VRAM']])+
          order.map(({option:{label,profile,forecast,error},i})=>card(heading(label)+facts([
            ['Контекст',count(profile.context)],['Слои с экспертами на CPU',count(profile.cpuMoeLayers)],
            ['Пакет / микропакет',profile.batch+' / '+profile.microBatch],['Кэш экспертов',size(profile.moeCache*1024**2)],
            ['KV-кэш K / V',profile.cacheK+' / '+profile.cacheV],['Контрольные точки',count(profile.checkpoints)],
            ['Расчёт RAM',size(forecast.ram)],['Расчёт VRAM',size(forecast.vram)],['Расчёт commit',size(forecast.commit)],
            ['Контекст и кэш на GPU',size(forecast.gpuContext)],['Лимит Working Set',size(forecast.workingSetLimit)],
            ...(forecast.pagedHostWeights?[['Дополнительные страницы весов с диска',size(forecast.pagedHostWeights)]]:[]),
            ['Резерв под контрольные точки и копирование',size(forecast.checkpointBytes)]
          ])+(error?'<p class="lmm-engine-error">'+esc(error)+'</p>':
            actions(button('Сохранить этот профиль','profile-apply-recommendation',{option:i}))))).join('')+
          placeholder('Windows ограничивает Working Set процесса. DD отдельно проверяет доступную RAM, commit и VRAM.');
      } else {
        recommendation={id:model.id,engine,options:[{profile:result.profile,error:result.admissionError}]};
        $('lmm-command').innerHTML=(result.admissionError?placeholder(result.admissionError):'')+
          facts([['Контекст',count(f?.context)],['Слои GPU',result.profile.gpuLayers===999?'Все доступные':count(result.profile.gpuLayers)],
            ['KV-кэш',result.profile.cacheK||'По умолчанию'],['RAM',size(f?.ram)],['VRAM',f?.vram?size(f.vram):'CPU'],
            ['Commit',size(f?.commit)],['Источник оценки',f?.source,true],
            ...(f?.pagedHostWeights?[['Дополнительные страницы весов с диска',size(f.pagedHostWeights)]]:[])])+
          (profileMode==='auto'&&!result.admissionError?actions(button('Сохранить этот профиль','profile-apply-recommendation',{option:0})):'');
      }
      status('');
      return;
    }
    if(action==='profile-apply-recommendation') {
      const engine=inputValue('lmm-profile-engine'), option=recommendation?.options[Number(fields.option)];
      if(!option||option.error||recommendation.id!==model.id||recommendation.engine!==engine) {
        throw Error('Обновите оценку для выбранной модели и движка.');
      }
      const {network,auto}=readProfile(model);
      acceptSavedProfile(await call('profile',{id:model.id,engine,values:option.profile,network,auto,profileMode:'advanced'}));return;
    }
    if(action==='profile'||action==='command') {
      const result=action==='command'?await call('saved-command',{id:model.id}):await call(action,readProfile(model));
      if(action==='command'){$('lmm-command').innerHTML=facts([['Рабочая папка',result.cwd,true],...(result.forecast?[
        ['Прогноз RAM',size(result.forecast.ram)],['Прогноз VRAM',size(result.forecast.vram)],['Источник',result.forecast.source,true]]:[])])+
        '<pre>'+esc([result.file,...result.args].map(x=>JSON.stringify(x)).join(' '))+'</pre>';return;}
      acceptSavedProfile(result);return;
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
      if(action==='engine-start'||action==='engine-restart'){launching=true;status('Запускаем сервер и ждём загрузки модели…');}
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
    let result;
    try {result=await call(action,fieldsFor);}
    catch(error) {
      if(launching)await refresh();
      throw error;
    } finally {launching=false;}
    if(action==='engine-check'){
      await refresh();status(result.api?'API доступен.':'API недоступен.',!result.api);return;
    }
    if(action==='engine-clear-cache'){status('Слоты очищены · '+count(result.tokens)+' токенов было в кэше.');return;}
    if (['ollama-pull','ollama-load','ollama-unload','engine-install','hash'].includes(action)&&result.id&&jumpJobs(result))return;
    await refresh();
    status(result.warning||(result.ready?key==='ollama'?'Ollama отвечает.':'Модель готова к запросам.':result.stopped?'Процесс остановлен.':'Готово.'));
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
    if(event.target.closest('#lmm-profile')) {
      profileDirty=true;recommendation=null;$('lmm-command').replaceChildren();
    }
    if(event.target.id==='lmm-engine-model')engineModels.set(engineKey,event.target.value);
    if (['lmm-filter','lmm-source'].includes(event.target.id))renderModels();
    if (['lmm-scan-query','lmm-scan-status','lmm-scan-sort'].includes(event.target.id)){resultsLimit=40;renderScanResults();}
    if(event.target.id==='lmm-pick-associated')$('lmm-projector').value=event.target.value;
    if(event.target.id==='lmm-profile-mode') {
      const automatic=event.target.value==='auto';
      const advancedContext=$('lmm-profile-context');
      if(automatic&&advancedContext?.value)$('lmm-auto-context').value=advancedContext.value;
      if(!automatic&&advancedContext)advancedContext.value=$('lmm-auto-context').value;
      $('lmm-profile-advanced').hidden=automatic;
      $('lmm-auto-context-field').hidden=!automatic;
    }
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
      if((working&&!launching)||reading||document.hidden)return;
      if(tab==='models'&&view){void refresh({details:false});return;}
      if(tab==='engines'&&!$('lmm-engine-detail').querySelector('[data-engine-advanced][open]')&&
        !$('lmm-engine-detail').contains(document.activeElement)){void refresh();return;}
      const work=tab==='jobs'?renderJobs:tab==='resources'?renderResources:tab==='discovery'?refreshDiscovery:null;
      if(work){reading=true;void work().catch(()=>{}).finally(()=>{reading=false;});}
    },3000);
  }};
}
