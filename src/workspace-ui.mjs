import {artifactKind,artifactTemplates,csvRows,slideRows} from './artifact-formats.mjs';

export function workspaceUI({root,api,jsonOpts,toast,chatId,ensureChat,esc,highlight,onChange=()=>{}}) {
  const views = new Map(), actions = new Map(), openedFolders = new Map();
  const drafts = new Map(), pending = new Set();
  const emptyView = () => ({projectId:'',path:'',mode:'code',screen:'auto'});
  const fileKey = (projectId,path) => JSON.stringify([projectId,path]);
  let projects = [], activeChat = null, shown = false, revision = 0, selectedFile = null, downloading = '';
  let artifacts = false, catalogReady = false;
  let disposePreview = () => {};
  const current = () => projects.find(project=>project.id===view().projectId);
  const supportsPreview = project=>!!project.previewUrl && !!project.entry;
  function view() {
    const id = chatId();
    if (!views.has(id)) {
      let stored;
      try { stored=JSON.parse(localStorage.getItem('dabi-workspace:'+id)); } catch {}
      views.set(id,{...emptyView(),...stored});
    }
    return views.get(id);
  }
  function saveView(patch) {
    const state = Object.assign(view(),patch);
    if (chatId()) localStorage.setItem('dabi-workspace:'+chatId(),JSON.stringify(state));
  }
  const parse = (...values) => new URLSearchParams(Object.fromEntries(values));
  function fileUrl(projectId,path) {
    return '/api/workspace/file?'+parse(['chatId',chatId()],['projectId',projectId],['path',path]);
  }
  function exportUrl(projectId) {
    return '/api/workspace/export?'+parse(['chatId',chatId()],['projectId',projectId]);
  }
  function artifactUrl(projectId,path,format) {
    return '/api/workspace/artifact?'+parse(['chatId',chatId()],['projectId',projectId],['path',path],['format',format]);
  }
  function download(blob,name) {
    const url=URL.createObjectURL(blob),link=document.createElement('a');
    link.href=url;link.download=name;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30_000);
  }
  function artifactTools(project) {
    const tools=document.createElement('div'),select=document.createElement('select');
    tools.className='workspace-actions';
    select.setAttribute('aria-label','Тип артефакта');
    for(const [key,item] of Object.entries(artifactTemplates))select.add(new Option(item.label,key));
    tools.append(select,button('Добавить артефакт',async()=>{
      const {path,content,label}=artifactTemplates[select.value];
      const existing=new Set(project?.files.map(file=>file.path.toLowerCase()));
      const suffix=path.match(/(?:\.slides\.json|\.[^.]+)$/u)?.[0]||'';
      const base=path.slice(0,path.length-suffix.length);
      let candidate=path;
      for(let number=2;existing.has(candidate.toLowerCase());number++)candidate=base+' '+number+suffix;
      const result=await mutate(project?{action:'write',projectId:project.id,files:[{path:candidate,content}]}:
        {action:'create',name:label,files:[{path:candidate,content}]});
      if(result){log('write','Создан артефакт '+candidate);await choose({projectId:result.id,path:candidate,mode:'code'});}
    }));
    return tools;
  }
  function artifactDetails(project,file) {
    const kind=artifactKind(file.path);
    const actions=document.createElement('div');
    actions.className='workspace-actions';
    for(const format of ['source',...(kind==='document'?['docx','pdf']:kind==='sheet'?['xlsx']:kind==='slides'?['pptx']:[])]){
      const action=button(format==='source'?'Скачать исходник':'Скачать '+format.toUpperCase(),async()=>{
        action.disabled=true;
        try {
          const original=file.path.split('/').at(-1);
          const filename=format==='source'?original:original.replace(/(?:\.slides\.json|\.[^.]+)$/iu,'')+'.'+format;
          if(format==='pdf'){
            const {makeDocumentPdf}=await import('./artifact-pdf.mjs');
            download(await makeDocumentPdf(file.content),filename);
          }else{
            const response=await fetch(artifactUrl(project.id,file.path,format));
            if(!response.ok)throw Error((await response.json()).error||'Не удалось скачать артефакт.');
            download(await response.blob(),filename);
          }
        }catch(error){toast(error.message);}
        finally{action.disabled=false;}
      });
      actions.append(action);
    }
    if(!kind)return actions;
    const preview=document.createElement('details'),summary=document.createElement('summary');
    preview.className='artifact-review';
    summary.textContent='Предпросмотр';
    preview.append(summary);
    try {
      if(kind==='document'){
        const pre=document.createElement('pre');pre.textContent=file.content;preview.append(pre);
      }else if(kind==='sheet'){
        const rows=csvRows(file.content),table=document.createElement('table');
        const body=table.createTBody();
        for(const row of rows.slice(0,40)){
          const tr=body.insertRow();
          for(const cell of row.slice(0,12))tr.insertCell().textContent=cell;
        }
        preview.append(table);
        if(rows.length>40||rows.some(row=>row.length>12)){
          const note=document.createElement('p');note.className='help';note.textContent='Первые 40 строк и 12 столбцов.';preview.append(note);
        }
      }else{
        for(const row of slideRows(file.content)){
          const slide=document.createElement('article'),title=document.createElement('h4'),text=document.createElement('p');
          title.textContent=row.title;text.textContent=row.body;slide.append(title,text);preview.append(slide);
        }
      }
    }catch(error){
      const note=document.createElement('p');note.className='error-text';note.textContent=error.message;preview.append(note);
    }
    const region=document.createDocumentFragment();
    region.append(actions,preview);
    return region;
  }
  function upsert(project) {
    const index = projects.findIndex(p=>p.id===project.id);
    if (index<0) projects.push(project);
    else if (projects[index].version<=project.version) projects[index]=project;
  }
  async function load() {
    const id = chatId(), version = ++revision;
    if (activeChat!==id) {
      activeChat=id;
      projects=[];
      selectedFile=null;
      catalogReady=false;
      onChange();
    }
    if (id) {
      try {
        const result = await api('/api/workspace?'+new URLSearchParams({chatId:id}));
        if (version!==revision||id!==chatId()) return;
        projects=result.projects;
        catalogReady=true;
        if (!current()&&projects.length) saveView({projectId:projects.at(-1).id,path:''});
      } catch (error) { if (shown && version===revision) toast(error.message); }
    } else catalogReady=true;
    if (version!==revision||id!==chatId()) return;
    onChange();
    await openFile(view().path);
  }
  async function openFile(path, {discard=false}={}) {
    if (!shown) return;
    const project = current(), marker = ++revision;
    if (artifacts || !project || !path || view().mode!=='code') { selectedFile=null; render(); return; }
    if (discard) drafts.delete(fileKey(project.id,path));
    fileStatus = '';
    if (selectedFile?.path!==path || selectedFile.projectId!==project.id) selectedFile=null;
    render();
    try {
      const file = await api(fileUrl(project.id,path)+'&history=1');
      if (marker!==revision||current()?.id!==project.id||view().path!==path) return;
      selectedFile = {...file,projectId:project.id};
    } catch (error) {
      if (marker!==revision) return;
      selectedFile=null;
      fileStatus=error.message;
    }
    render();
  }
  let fileStatus = '';
  async function choose({projectId,path,mode}={}) {
    if (projectId && projectId!==view().projectId) {
      const project = projects.find(item=>item.id===projectId);
      if (!project) return;
      selectedFile = null;
      saveView({projectId,path:project.files[0]?.path||''});
    }
    if (path!==undefined) saveView({path});
    if (mode) saveView({mode});
    onChange();
    await openFile(view().path);
  }
  function log(action,text) {
    const id = chatId();
    const entries = actions.get(id)||[];
    actions.set(id,[{action,text},...entries].slice(0,20));
  }
  async function mutate(input) {
    let id = chatId();
    if (!id && input.action==='create') id=ensureChat();
    if (!id||pending.has(id)) return;
    pending.add(id);
    try {
      const project = await api('/api/workspace',jsonOpts('POST',{chatId:id,...input}));
      if (id!==chatId()) return;
      revision++;
      activeChat = id;
      upsert(project);
      return project;
    } catch (error) {
      if (id===chatId()) toast(error.message);
    } finally { pending.delete(id); }
  }
  const button = (text,handler,style='secondary') => {
    const element = document.createElement('button');
    element.type='button';
    element.className='button small '+style;
    element.textContent=text;
    element.onclick=handler;
    return element;
  };
  function tree(project) {
    const tree = document.createElement('div');
    tree.className='project-tree';
    const folders = new Map([['',tree]]);
    const folder = path => {
      if (folders.has(path)) return folders.get(path);
      const parts = path.split('/'), name = parts.pop(), parent = folder(parts.join('/'));
      const details = document.createElement('details'), summary = document.createElement('summary');
      summary.textContent = name;
      details.open = openedFolders.get(fileKey(project.id,path))??true;
      details.ontoggle=()=>openedFolders.set(fileKey(project.id,path),details.open);
      details.append(summary);
      parent.append(details);
      folders.set(path,details);
      return details;
    };
    for (const file of project.files) {
      const parts=file.path.split('/'), name=parts.pop();
      const item=button(name,()=>void choose({path:file.path,mode:'code'}));
      item.className='project-file';
      item.title=file.path;
      item.setAttribute('aria-pressed',String(file.path===view().path));
      folder(parts.join('/')).append(item);
    }
    return tree;
  }
  function codePanel(project) {
    const body = document.createElement('section');
    const tools = document.createElement('div');
    tools.className='workspace-actions';
    tools.append(button('Новый файл',async()=>{
      const path = prompt('Относительный путь файла','index.html')?.trim();
      if (!path) return;
      const result = await mutate({action:'write',projectId:project.id,files:[{path,content:''}]});
      if (result) { log('write','Создан файл '+path); await choose({path,mode:'code'}); }
    }));
    body.append(tools,artifactTools(project),tree(project));
    if (project.trash.length) {
      const trash=document.createElement('details');
      trash.className='workspace-trash';
      trash.innerHTML='<summary>Удалённые файлы</summary>';
      for (const path of project.trash) trash.append(button('Восстановить '+path,async()=>{
        const result=await mutate({action:'restore',projectId:project.id,path});
        if (result) { log('restore','Восстановлен '+path); await choose({path,mode:'code'}); }
      }));
      body.append(trash);
    }
    if (!selectedFile||selectedFile.projectId!==project.id) {
      const note=document.createElement('p');
      note.className='help';
      note.textContent=fileStatus||(view().path?'Открываем файл…':'Создайте или выберите файл.');
      body.append(note);
      return body;
    }
    const file=selectedFile, key=fileKey(project.id,file.path), savedDraft=drafts.get(key);
    const actions=document.createElement('div');
    actions.className='workspace-actions';
    const caption=document.createElement('strong');
    caption.textContent=file.path;
    caption.className='project-path';
    body.append(caption);
    const editor=document.createElement('div');
    editor.className='workspace-editor';
    const overlay=document.createElement('pre'), textarea=document.createElement('textarea');
    overlay.setAttribute('aria-hidden','true');
    textarea.setAttribute('aria-label','Текст файла '+file.path);
    textarea.setAttribute('wrap','off');
    textarea.spellcheck=false;
    textarea.value=savedDraft?.text??file.content;
    const lang=({js:'javascript',mjs:'javascript',ts:'typescript',html:'xml',htm:'xml',svg:'xml',md:'markdown'})[file.path.split('.').at(-1)]||file.path.split('.').at(-1);
    const paint=()=>{
      overlay.innerHTML=highlight(textarea.value,lang)+'\n';
      overlay.scrollTop=textarea.scrollTop;
      overlay.scrollLeft=textarea.scrollLeft;
    };
    const save=button('Сохранить',async()=>{
      const draft=drafts.get(key);
      if (!draft) return;
      save.disabled=true;
      const result=await mutate({action:'write',projectId:project.id,files:[{path:file.path,content:draft.text,revision:draft.base}]});
      if (result) {
        if (drafts.get(key)===draft) drafts.delete(key);
        log('write','Сохранён '+file.path);
        if(view().path===file.path)await openFile(file.path);
      } else save.disabled=false;
    },'primary');
    save.disabled=!savedDraft;
    textarea.oninput=()=>{
      drafts.set(key,{text:textarea.value,base:drafts.get(key)?.base||file.revision});
      save.disabled=false;
      paint();
    };
    textarea.onscroll=()=>{overlay.scrollTop=textarea.scrollTop;overlay.scrollLeft=textarea.scrollLeft;};
    paint();
    const reload=button('Открыть сохранённую версию',()=>void openFile(file.path,{discard:true}));
    reload.disabled=!savedDraft;
    textarea.addEventListener('input',()=>{reload.disabled=false;});
    actions.append(save,reload,button('Удалить',async()=>{
      if (!confirm('Переместить в удалённые файлы '+file.path+'?')) return;
      const result=await mutate({action:'remove',projectId:project.id,path:file.path,revision:file.revision});
      if (result) {
        drafts.delete(key);
        log('remove','Удалён '+file.path);
        await choose({path:result.files[0]?.path||''});
      }
    }));
    editor.append(overlay,textarea);
    body.append(editor,actions,artifactDetails(project,file));
    if(file.versions?.length){
      const history=document.createElement('details'), summary=document.createElement('summary');
      summary.textContent='Предыдущие версии';
      history.append(summary);
      const date=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'medium'});
      for(const row of file.versions){
        const restore=button('Восстановить '+date.format(row.time),async()=>{
          if(drafts.has(key))return;
          const result=await mutate({action:'restore-version',projectId:project.id,path:file.path,revision:file.revision,version:row.revision});
          if(result){log('restore','Восстановлена версия '+file.path);await openFile(file.path);}
        });
        restore.disabled=!!savedDraft;
        textarea.addEventListener('input',()=>{restore.disabled=true;});
        history.append(restore);
      }
      body.append(history);
    }
    return body;
  }
  function previewPanel(project) {
    const body=document.createElement('div');
    body.className='workspace-preview';
    if (!project.entry) { body.textContent='Создайте index.html для предпросмотра.'; return body; }
    if (!project.previewUrl) { body.textContent='Ссылка на предпросмотр ещё не загружена.'; return body; }
    const controls=document.createElement('div');
    controls.className='workspace-actions';
    const size=document.createElement('select');
    size.setAttribute('aria-label','Ширина предпросмотра');
    for(const [value,label] of [['auto','По ширине панели'],['390','Телефон · 390 px'],['768','Планшет · 768 px'],['1280','Экран · 1280 px']]) size.add(new Option(label,value));
    size.value=view().screen;
    const scroller=document.createElement('div'), frame=document.createElement('iframe');
    scroller.className='preview-scroller';
    frame.setAttribute('sandbox','allow-scripts');
    frame.referrerPolicy='no-referrer';
    frame.title='Предпросмотр '+project.name;
    const details=document.createElement('details'), summary=document.createElement('summary'), list=document.createElement('ul');
    details.className='preview-diagnostics';
    details.hidden=true;
    details.append(summary,list);
    const labels={policy:'Правило безопасности',http:'Ответ сервера',cors:'CORS',network:'Сеть',script:'JavaScript',
      webgl:'WebGL',resource:'Ресурс',mime:'Тип ресурса'};
    const rank={resource:1,network:2,cors:3,mime:4,http:5,policy:6};
    const problems=new Map(), controller=new AbortController();
    disposePreview=()=>controller.abort();
    window.addEventListener('message',event=>{
      if (event.source!==frame.contentWindow || event.origin!=='null' || event.data?.type!=='dabi-preview-error') return;
      const {kind,text,url}=event.data;
      if (!Object.hasOwn(labels,kind) || typeof text!=='string' || typeof url!=='string') return;
      const detail=text.slice(0,360), source=url.slice(0,260);
      const key=rank[kind]&&source?'resource\n'+source:[kind,detail,source].join('\n');
      const previous=problems.get(key), priority=rank[kind]||0;
      if (previous?previous.priority>=priority:problems.size>=24) return;
      if (details.hidden) details.open=true;
      details.hidden=false;
      const item=document.createElement('li'), label=document.createElement('strong');
      label.textContent=labels[kind];
      item.append(label,' · '+detail);
      if (source) {
        const address=document.createElement('code');
        address.textContent=source;
        item.append(address);
      }
      if (previous) previous.item.replaceWith(item);
      else list.append(item);
      problems.set(key,{priority,item});
      summary.textContent='Диагностика предпросмотра · '+problems.size;
    },{signal:controller.signal});
    frame.src=project.previewUrl;
    const setSize=()=>{frame.style.width=size.value==='auto'?'100%':size.value+'px';};
    size.onchange=()=>{saveView({screen:size.value});setSize();};
    setSize();
    controls.append(size,button('Обновить',()=>{
      problems.clear();
      list.replaceChildren();
      details.hidden=true;
      frame.src=project.previewUrl;
    }));
    const html=document.createElement('a');
    html.className='button secondary small';html.href=artifactUrl(project.id,project.entry,'source');
    html.download=project.entry;html.textContent='Скачать HTML';
    controls.append(html);
    if(document.fullscreenEnabled)controls.append(button('На весь экран',()=>{
      void scroller.requestFullscreen().catch(()=>toast('Используйте полноэкранный режим браузера.'));
    }));
    scroller.append(frame);
    body.append(controls,details,scroller);
    return body;
  }
  function render() {
    if (!shown) return;
    disposePreview();
    root.replaceChildren();
    const catalog=artifacts?projects.filter(supportsPreview):projects;
    const project=artifacts?(catalog.find(item=>item.id===current()?.id)||catalog.at(-1)):current();
    const top=document.createElement('div');
    top.className='workspace-actions';
    const picker=document.createElement('select');
    picker.setAttribute('aria-label','Проект');
    if (!catalog.length) picker.add(new Option(artifacts?'Нет артефактов':'Нет проектов',''));
    for (const item of catalog) picker.add(new Option(item.name,item.id));
    picker.value=project?.id||'';
    picker.onchange=()=>void choose({projectId:picker.value});
    const create=button('Новый проект',async()=>{
      const name=prompt('Название проекта')?.trim();
      if (!name) return;
      const result=await mutate({action:'create',name});
      if (result) { log('create','Создан проект '+result.name); await choose({projectId:result.id,mode:'code'}); }
    });
    top.append(picker);
    if (!artifacts) top.append(create);
    root.append(top);
    if (artifacts) {
      if (project) root.append(previewPanel(project));
      else {
        const note=document.createElement('p');
        note.className='help';
        note.textContent='Здесь открывается предпросмотр веб-проектов этого диалога.';
        root.append(note);
      }
      return;
    }
    if (!project) {
      const note=document.createElement('p');
      note.className='help';
      note.textContent='Создайте проект здесь или попросите модель в чате.';
      root.append(note,artifactTools());
    } else {
      const controls=document.createElement('div');
      controls.className='workspace-switch workspace-actions';
      for (const [mode,label] of [['code','Код'],['preview','Просмотр']]) {
        const control=button(label,()=>void choose({mode}));
        control.setAttribute('aria-pressed',String(view().mode===mode));
        controls.append(control);
      }
      const link=document.createElement('a');
      link.className='workspace-download';
      link.href=exportUrl(project.id);
      link.download='dabi-project.zip';
      link.textContent=downloading===project.id?'Скачать подготовленный ZIP':'Скачать ZIP';
      controls.append(link);
      root.append(controls,view().mode==='preview'?previewPanel(project):codePanel(project));
    }
    const events=actions.get(chatId());
    if (events?.length) {
      const activity=document.createElement('details');
      activity.className='workspace-activity';
      activity.innerHTML='<summary>Действия</summary><ul>'+events.map(item=>'<li>'+esc(item.text)+'</li>').join('')+'</ul>';
      root.append(activity);
    }
  }
  return {
    show(open,{preview=false}={}) {
      shown=open;
      artifacts=preview;
      if (open) void load();
      else { revision++;disposePreview();root.replaceChildren(); }
    },
    chatChanged() { void load(); },
    openProject(projectId) {
      saveView({projectId,path:'',mode:'code'});
      if (shown) void load();
    },
    context() { const {projectId,path,mode}=view();return {enabled:shown,projectId,file:path,mode}; },
    summary() {
      return activeChat===chatId()?{name:current()?.name,hasPreview:projects.some(supportsPreview),ready:catalogReady}:{};
    },
    receive(packet) {
      const {action,project,path,mode,error}=packet;
      if (error) { log('error',error); if (shown)render(); return; }
      if (!project||project.chatId!==chatId()) return;
      if (activeChat!==chatId()) { projects=[];activeChat=chatId();catalogReady=false; }
      upsert(project);
      const names = {create:'Создан проект',list:'Получен список файлов',read:'Прочитан',write:'Сохранены изменения',remove:'Удалён',open:'Открыт',export:'Подготовлен ZIP'};
      log(action,(names[action]||'Операция выполнена')+' · '+(path||project.name));
      if (action==='create'||action==='open') {
        saveView({projectId:project.id,path:path||project.files[0]?.path||'',mode:mode||'code'});
      } else if (action==='export') downloading=project.id;
      else if (action==='remove'&&view().path===path) saveView({path:project.files[0]?.path||''});
      onChange();
      if (shown) {
        if (['create','write','open','remove'].includes(action)) void openFile(view().path);
        else render();
      }
    }
  };
}
