const E=(tag,text,className)=>{
  const el=document.createElement(tag);
  if(text!=null)el.textContent=text;
  if(className)el.className=className;
  return el;
};
const modes={auto:'Автоматически',ask:'Спрашивать',deny:'Запрещено',builtin:'Встроенные правила DD'};
const scopes={all:'Все модели с инструментами',models:'Выбранные модели',chat:'Конкретный чат',project:'Конкретный проект',builtin:'По контексту диалога'};
const defaults=()=>({id:'',type:'http',title:'',description:'',instruction:'',schema:{type:'object',properties:{},required:[],additionalProperties:false},
  connection:{url:'',method:'GET',domains:[],headers:{},bindings:{},auth:'none',authHeader:'x-api-key',timeoutMs:8000,maxBytes:16384,format:'json'},
  permission:'ask',scope:{kind:'all',values:[]},effect:'change',enabled:false});
const pretty=value=>JSON.stringify(value,null,2);
const parse=(text,label)=>{
  try{return JSON.parse(text);}catch{throw Error(label+' содержит недопустимый JSON.');}
};
export const extensionsHeaders={'X-Dabi-Extensions':'1'};
export async function extensionApi(path='',payload,signal) {
  const response=await fetch('/api/extensions'+path,payload===undefined?{headers:extensionsHeaders,signal}:
    {method:'POST',headers:{...extensionsHeaders,'Content-Type':'application/json'},body:JSON.stringify(payload),signal});
  const data=await response.json();
  if(!response.ok)throw Object.assign(Error(data.error||'Не удалось выполнить запрос.'),{code:data.code});
  return data;
}
const nodeProfiles={
  string:['minLength','maxLength'],number:['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'],
  integer:['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'],boolean:[],
  object:['properties','required','additionalProperties','minProperties','maxProperties'],array:['items','uniqueItems','minItems','maxItems']
};
const button=(text,fn,primary=false)=>{
  const el=E('button',text,'button small '+(primary?'primary':'secondary'));el.type='button';el.onclick=fn;return el;
};
function download(data,id) {
  const anchor=E('a');anchor.href=URL.createObjectURL(new Blob([pretty(data)],{type:'application/json'}));anchor.download=id+'.json';
  anchor.click();
  setTimeout(()=>URL.revokeObjectURL(anchor.href),3000);
}
function field(root,label,initial,{type='text',rows=3,choices,placeholder,readOnly=false}={}) {
  const wrapper=E('label',label,'field-label');
  const control=E(choices?'select':type==='textarea'?'textarea':'input');
  if(choices)for(const [value,title] of Object.entries(choices)){
    const option=E('option',title);option.value=value;control.append(option);
  }
  else if(type==='textarea')control.rows=rows;
  else control.type=type;
  if(type==='checkbox')control.checked=!!initial;
  else control.value=initial??'';
  if(placeholder)control.placeholder=placeholder;
  control.readOnly=readOnly;
  wrapper.append(control);root.append(wrapper);return control;
}
function section(root,title,open=false){
  const rootEl=E('details',null,'ext-section');rootEl.open=open;rootEl.append(E('summary',title));root.append(rootEl);return rootEl;
}
function schemaBuilder(parent,schema,commit) {
  parent.replaceChildren();
  if(schema?.type!=='object'||!schema.properties||typeof schema.properties!=='object'||Array.isArray(schema.properties)||
      Object.values(schema.properties).some(rule=>!nodeProfiles[rule?.type])) {
    parent.append(E('p','Для этой схемы используйте редактор JSON. Она сохранена без изменений.','help'));return;
  }
  const fields=[];
  const extras={...schema};delete extras.properties;delete extras.required;
  function update(){
    const properties={}, required=[];
    for(const row of fields){
      if(!row.key.value||Object.hasOwn(properties,row.key.value))throw Error('Укажите уникальные имена параметров.');
      const {type,description}=row;
      const limits=parse(row.limits.value||'{}','Ограничения');
      if(!limits||Array.isArray(limits)||typeof limits!=='object')throw Error('Ограничения должны быть объектом.');
      const rule={...limits,type:type.value};
      if(description.value)rule.description=description.value;
      if(row.defaultValue.value.trim())rule.default=parse(row.defaultValue.value,'Значение по умолчанию');
      if(row.enumValue.value.trim())rule.enum=parse(row.enumValue.value,'Допустимые значения');
      Object.defineProperty(properties,row.key.value,{value:rule,enumerable:true});
      if(row.required.checked)required.push(row.key.value);
    }
    commit({...extras,properties,required,additionalProperties:additional.checked});
  }
  const additional=field(parent,'Разрешить дополнительные свойства',schema.additionalProperties!==false,{type:'checkbox'});
  const grid=E('div',null,'ext-builder');
  parent.append(grid);
  function add(key='',rule={type:'string'}){
    const rowEl=E('fieldset');const actions=E('div',null,'horizontal-actions');
    const {type,description,default:defaultValue,enum:enumValue,...limits}=rule;
    const row={
      key:field(rowEl,'Имя',key),type:field(rowEl,'Тип',type,{choices:Object.fromEntries(Object.keys(nodeProfiles).map(key=>[key,key]))}),
      description:field(rowEl,'Описание',description),required:field(rowEl,'Обязательное',schema.required?.includes(key),{type:'checkbox'}),
      limits:field(rowEl,'Ограничения и вложенная схема (JSON)',pretty(limits),{type:'textarea',rows:2}),
      defaultValue:field(rowEl,'Значение по умолчанию (JSON)',defaultValue===undefined?'':pretty(defaultValue)),
      enumValue:field(rowEl,'Допустимые значения (JSON-массив)',enumValue===undefined?'':pretty(enumValue))};
    rowEl.append(actions);
    actions.append(button('Убрать поле',()=>{fields.splice(fields.indexOf(row),1);rowEl.remove();parent.dispatchEvent(new Event('input',{bubbles:true}));}));
    fields.push(row);grid.append(rowEl);
  }
  for(const [key,rule] of Object.entries(schema.properties))add(key,rule);
  const actions=E('div',null,'horizontal-actions');
  actions.append(button('Добавить поле',()=>{add();parent.dispatchEvent(new Event('input',{bubbles:true}));}),button('Перенести в JSON',()=>update()));
  parent.append(actions);
  return update;
}

export function createExtensionsUI(root,{toast,context=()=>({})}={}) {
  let dirty=false,loading=false,epoch=0,tools=[];
  const panel=E('div',null,'ext-panel');
  const actions=E('div',null,'horizontal-actions');
  const list=E('div',null,'ext-list'), editor=E('div',null,'ext-editor'), journal=E('div',null,'ext-journal');
  const status=E('p',null,'inline-status');status.setAttribute('role','status');
  const file=E('input');file.type='file';file.accept='.json,application/json';file.hidden=true;
  root.replaceChildren(E('h3','Инструменты'),actions,status,panel,file);
  panel.append(list,editor,journal);
  const canLeave=()=>{
    if(!dirty)return true;
    if(!window.confirm('Закрыть редактор и отбросить несохранённые изменения?'))return false;
    dirty=false;editor.replaceChildren();return true;
  };
  async function task(fn){
    try{status.textContent='';await fn();}
    catch(error){status.textContent=error.message+(error.code?' · '+error.code:'');toast?.(error.message);}
  }
  function clearEditor(){dirty=false;editor.replaceChildren();}
  async function refresh(){
    if(loading)return;
    loading=true;
    try{
      tools=(await extensionApi()).tools;
      renderList();
    }finally{loading=false;}
  }
  function renderList(){
    list.replaceChildren();
    for(const tool of tools){
      const row=E('article',null,'ext-card');
      const heading=E('header');heading.append(E('h4',tool.title),E('code',tool.id));
      const release=tool.type==='builtin'?'Встроенный':'HTTP API · версия '+tool.version;
      row.append(heading,E('p',tool.description,'help'),E('small',[release,tool.enabled?(tool.permission==='deny'?'Недоступен':'Разрешён'):'Отключён',
        scopes[tool.scope.kind],modes[tool.permission],tool.lastCall?'Последний вызов '+new Date(tool.lastCall).toLocaleString():null].filter(Boolean).join(' · ')));
      const bar=E('div',null,'horizontal-actions');
      bar.append(button(tool.enabled?'Отключить':'Включить',()=>task(async()=>{
        if(!canLeave())return;
        if(tool.type==='builtin')await extensionApi('/builtin',{id:tool.id,enabled:!tool.enabled});
        else {
          if(!tool.enabled&&!window.confirm('Включить инструмент с текущими разрешениями?'))return;
          await extensionApi('/save',{id:tool.id,revision:tool.version,tool:{...tool,enabled:!tool.enabled}});
        }
        await refresh();
      })),button('Вызовы',()=>task(()=>showJournal(tool.id))));
      if(tool.type==='builtin'){
        bar.append(button('Сбросить настройки',()=>task(async()=>{if(!canLeave())return;await extensionApi('/builtin',{id:tool.id,reset:true});await refresh();})));
      }else{
        bar.prepend(button('Настроить',()=>{if(canLeave())openEditor(tool);}));
        bar.append(button('Копировать',()=>{if(canLeave())openEditor({...tool,id:'',version:undefined,enabled:false,permission:'ask',hasSecret:false});}),
          button('Экспорт',()=>{
            const {lastCall,hasSecret,id,...config}=tool;
            download({format:'dabi-extension/1',id,tool:config},id);
          }),button('Удалить',()=>task(async()=>{
            if(!canLeave()||!window.confirm('Удалить инструмент «'+tool.title+'»? Журнал вызовов сохранится.'))return;
            await extensionApi('/delete',{id:tool.id,revision:tool.version});await refresh();
          })));
      }
      row.append(bar);list.append(row);
    }
  }
  async function showJournal(id){
    const data=await extensionApi('/journal'+(id?'?tool='+encodeURIComponent(id):''));
    editor.hidden=true;list.hidden=true;
    journal.replaceChildren(E('h4',id?'Вызовы '+id:'Журнал вызовов'),button('К списку',()=>showList()));
    if(!data.calls.length)journal.append(E('p','Вызовов пока нет.','help'));
    const rows=E('ul');
    for(const call of data.calls){
      const outcome={succeeded:'Выполнено',failed:'Ошибка',rejected:'Отклонено',replayed:'Повторное использование результата'}[call.outcome]||call.outcome;
      rows.append(E('li',[new Date(call.at).toLocaleString(),call.tool,outcome,call.durationMs+' мс',call.code].filter(Boolean).join(' · ')));
    }
    journal.append(rows);
  }
  function showList(){editor.hidden=false;list.hidden=false;journal.replaceChildren();}
  function openEditor(tool=defaults()){
    showList();
    editor.replaceChildren();
    const form=E('form',null,'ext-form');form.noValidate=true;
    editor.append(E('h4',tool.version?'Настройка '+tool.id:'Новый HTTP-инструмент'),form);
    editor.scrollIntoView({block:'nearest'});
    const basic=section(form,'1. Основные сведения',true);
    const title=field(basic,'Название',tool.title);
    const id=field(basic,'Технический идентификатор',tool.id,{readOnly:!!tool.version,placeholder:'get_weather'});
    const description=field(basic,'Описание для модели',tool.description,{type:'textarea'});
    const instruction=field(basic,'Инструкция использования',tool.instruction,{type:'textarea'});
    const connection=section(form,'2. Подключение',true), config=tool.connection;
    const url=field(connection,'Публичный HTTPS endpoint',config.url,{type:'url'});
    const domain=field(connection,'Разрешённый домен (точное имя)',config.domains.join(', '));
    const method=field(connection,'Метод',config.method,{choices:{GET:'GET',POST:'POST'}});
    const auth=field(connection,'Авторизация',config.auth,{choices:{none:'Без авторизации',bearer:'Bearer',header:'Заголовок API-ключа'}});
    const authHeader=field(connection,'Имя заголовка API-ключа',config.authHeader||'x-api-key',{choices:{'x-api-key':'X-API-Key','api-key':'API-Key','x-auth-token':'X-Auth-Token','x-access-token':'X-Access-Token'}});
    url.addEventListener('change',()=>{if(!domain.value)try{domain.value=new URL(url.value).hostname;}catch{}});
    const advanced=section(connection,'Дополнительные параметры');
    const timeout=field(advanced,'Тайм-аут (мс)',config.timeoutMs,{type:'number'});
    const bytes=field(advanced,'Лимит ответа (байт)',config.maxBytes,{type:'number'});
    const format=field(advanced,'Формат ответа',config.format,{choices:{json:'JSON',text:'Текст'}});
    const headers=field(advanced,'Публичные заголовки (JSON, без секретов)',pretty(config.headers),{type:'textarea'});
    const bindings=field(advanced,'Назначение аргументов (JSON)',pretty(config.bindings),{type:'textarea',placeholder:'{"city":{"in":"query","name":"q"}}'});
    const schema=section(form,'3. JSON Schema');
    const rawSchema=field(schema,'JSON Schema Draft-07',pretty(tool.schema),{type:'textarea',rows:8});
    const highlighted=E('pre',null,'ext-schema-code');highlighted.setAttribute('aria-hidden','true');
    function highlight() {
      const raw=rawSchema.value;
      if(globalThis.hljs&&raw.length<14_000){
        try{highlighted.innerHTML=globalThis.hljs.highlight(raw,{language:'json'}).value;return;}catch{}
      }
      highlighted.textContent=raw;
    }
    rawSchema.addEventListener('input',highlight);highlight();schema.append(highlighted);
    const visual=section(schema,'Визуальный конструктор');
    const builder=E('div');visual.append(builder);
    const permissionPanel=section(form,'4. Разрешения');
    const permission=field(permissionPanel,'Режим',tool.permission,{choices:modes});
    permission.querySelector('option[value=builtin]').remove();
    const effect=field(permissionPanel,'Возможные последствия',tool.effect,{choices:{read:'Заявлено чтение',change:'Может изменить данные'}});
    const scope=field(permissionPanel,'Доступность',tool.scope.kind,{choices:scopes});
    scope.querySelector('option[value=builtin]').remove();
    const scopeValues=field(permissionPanel,'ID моделей, чата или проекта',tool.scope.values.join(', '));
    permissionPanel.append(button('Подставить текущий контекст',()=>{
      const selected=context();scopeValues.value=selected[scope.value]||'';dirty=true;
    }));
    const enabled=field(permissionPanel,'Включить для модели',tool.enabled,{type:'checkbox'});
    permissionPanel.append(E('p','POST и операции с возможными изменениями требуют подтверждения. Перед тестом проверьте адрес и параметры.','help'));
    const testing=section(form,'5. Тестирование');
    const args=field(testing,'Тестовые аргументы (JSON)','{}',{type:'textarea'});
    const result=E('pre',null,'ext-result');result.setAttribute('role','status');
    const testButtons=E('div',null,'horizontal-actions');
    let lease,testCancel;
    const run=button('Выполнить HTTP-запрос',()=>task(async()=>{
      if(!lease||!window.confirm('Отправить настоящий '+lease.request.method+' запрос на '+lease.request.url+'? API может изменить данные.'))return;
      const ticket=lease.ticket;lease=null;run.disabled=true;
      testCancel=new AbortController();cancel.disabled=false;
      try{const value=await extensionApi('/test',{ticket,confirm:true},testCancel.signal);result.textContent=pretty(value);}
      catch(error){if(error.name==='AbortError')result.textContent='Тестовый вызов отменён.';else throw error;}
      finally{testCancel=null;cancel.disabled=true;}
    }));
    run.disabled=true;
    const cancel=button('Отменить тест',()=>testCancel?.abort());cancel.disabled=true;
    testButtons.append(button('Проверить без сети',()=>task(async()=>{
      if(!commitBuilder())return;
      lease=null;run.disabled=true;
      const data=await extensionApi('/validate',{id:id.value,tool:read(),args:parse(args.value,'Аргументы')});
      result.textContent=pretty({request:data.request,usesSecret:data.usesSecret,canTest:data.canTest});
      lease=data;run.disabled=!data.canTest;
    })),run,cancel);
    testing.append(testButtons,result);
    let commitVisual,lastSource,visualDirty=false;
    builder.addEventListener('input',()=>{visualDirty=true;});
    visual.ontoggle=()=>{
      if(!visual.open||lastSource===rawSchema.value)return;
      void task(async()=>{
        if(visualDirty&&!window.confirm('JSON изменился. Заменить несохранённые поля конструктора версией JSON?'))return;
        commitVisual=schemaBuilder(builder,parse(rawSchema.value,'Схема'),data=>{
          if(lastSource!==rawSchema.value&&!window.confirm('Заменить отредактированный JSON полями визуального конструктора?'))throw Error('Изменения конструктора сохранены в редакторе.');
          rawSchema.value=pretty(data);lastSource=rawSchema.value;visualDirty=false;highlight();dirty=true;
          lease=null;run.disabled=true;visual.open=false;
        });
        lastSource=rawSchema.value;visualDirty=false;
      });
    };
    const commitBuilder=()=>{if(visualDirty)commitVisual?.();return true;};
    function read(){return {type:'http',title:title.value,description:description.value,instruction:instruction.value,
      schema:parse(rawSchema.value,'Схема'),enabled:enabled.checked,permission:permission.value,effect:effect.value,
      scope:{kind:scope.value,values:scopeValues.value.split(',').map(part=>part.trim()).filter(Boolean)},
      connection:{url:url.value,method:method.value,domains:domain.value.split(',').map(part=>part.trim()).filter(Boolean),
        headers:parse(headers.value,'Заголовки'),bindings:parse(bindings.value,'Привязки'),auth:auth.value,
        authHeader:authHeader.value,timeoutMs:Number(timeout.value),maxBytes:Number(bytes.value),format:format.value}};}
    if(tool.version){
      const secret=section(connection,'Секрет · '+(tool.hasSecret?'настроен':'отсутствует'));
      const value=field(secret,'Новый секрет',null,{type:'password'});value.autocomplete='new-password';
      secret.append(button('Сохранить секрет',()=>task(async()=>{
        if(!value.value)throw Error('Введите новый секрет.');
        await extensionApi('/secret',{id:tool.id,revision:tool.version,value:value.value});value.value='';toast?.('Секрет сохранён');
      })),button('Убрать секрет',()=>task(async()=>{
        if(!window.confirm('Удалить секрет этого инструмента?'))return;
        await extensionApi('/secret',{id:tool.id,revision:tool.version,value:''});value.value='';toast?.('Секрет удалён');
      })));
      const versions=section(form,'Предыдущие версии');
      const versionList=E('div');versions.append(versionList);
      versions.ontoggle=()=>{if(versions.open)void task(async()=>{
        const data=await extensionApi('/versions?tool='+encodeURIComponent(tool.id));
        versionList.replaceChildren();
        for(const previous of data.versions)versionList.append(button('Версия '+previous.version,()=>task(async()=>{
          if(!window.confirm('Восстановить версию '+previous.version+'? Инструмент будет отключён.'))return;
          await extensionApi('/restore',{id:tool.id,version:previous.version,revision:tool.version});clearEditor();await refresh();
        })));
        if(!data.versions.length)versionList.textContent='Сохранённых версий пока нет.';
      });};
    }
    const save=E('div',null,'footer-actions');
    const proposal=E('pre',null,'ext-result');proposal.hidden=true;
    save.append(button('Закрыть редактор',()=>{if(canLeave())clearEditor();}),button('Просмотр изменений',()=>task(async()=>{
      commitBuilder();
      const next=await extensionApi('/proposal',{id:id.value,tool:read()});
      proposal.textContent=pretty({changed:next.changed,configuration:next.proposed});proposal.hidden=false;
    })),button('Сохранить',()=>task(async()=>{
      commitBuilder();
      const next=read();
      if(next.enabled&&!tool.enabled&&!window.confirm('Сохранить и включить инструмент?'))return;
      await extensionApi('/save',{id:id.value,revision:tool.version,tool:next});
      const selectedId=id.value;
      clearEditor();await refresh();
      const saved=tools.find(item=>item.id===selectedId);
      if(saved)openEditor(saved);
      toast?.('Инструмент сохранён');
    }),true));
    form.append(save,proposal);
    form.addEventListener('input',()=>{dirty=true;lease=null;run.disabled=true;proposal.hidden=true;});
    form.addEventListener('submit',event=>event.preventDefault());
  }
  actions.append(button('Добавить инструмент',()=>{if(canLeave())openEditor();},true),
    button('Список',()=>showList()),button('Журнал',()=>{if(canLeave())void task(()=>showJournal());}),
    button('Импорт',()=>{if(canLeave())file.click();}));
  file.onchange=()=>task(async()=>{
    const selected=file.files[0];file.value='';if(!selected)return;
    if(selected.size>45_000)throw Error('Файл конфигурации слишком большой.');
    const data=parse(await selected.text(),'Файл');
    if(data.format!=='dabi-extension/1')throw Error('Выберите экспорт Dabi Extensions.');
    await extensionApi('/import',data);showList();await refresh();toast?.('Инструмент импортирован и отключён');
  });
  return {refresh:()=>task(refresh),canLeave};
}

export function extensionApproval(event,toast) {
  const dialog=E('dialog',null,'ext-approval');
  dialog.append(E('h3','Разрешить внешний вызов?'),
    E('p',event.title+' · '+event.method+' '+event.target),
    E('p',event.effect==='change'||event.method==='POST'?'Операция может изменить данные внешнего сервиса.':'Операция заявлена как чтение. Аргументы будут отправлены этому сервису.','help'),
    E('pre',pretty(event.args),'ext-result'));
  const actions=E('div',null,'horizontal-actions');dialog.append(actions);
  let responding=false;
  async function decide(allow){
    if(responding)return;
    responding=true;
    try{await extensionApi('/approval',{id:event.id,allow});}
    catch(error){toast?.(error.message);}
    finally{dialog.close();dialog.remove();}
  }
  actions.append(button('Отклонить',()=>decide(false)),button('Разрешить один раз',()=>decide(true),true));
  dialog.addEventListener('cancel',event=>{event.preventDefault();void decide(false);});
  document.body.append(dialog);dialog.showModal();
  return ()=>{dialog.close();dialog.remove();};
}
