export function localFolderUI({root,dialog,api,jsonOpts,toast,chatId,ensureChat,saveChat,onChange=()=>{}}) {
  root.innerHTML = '<form class="folder-form" data-connect>' +
    '<p class="help" role="status">Папка не подключена.</p>' +
    '<label>Путь к папке<input name="path" autocomplete="off" spellcheck="false" required></label>' +
    '<div class="workspace-actions"><button type="button" class="button small secondary" data-pick>Выбрать…</button>' +
    '<button class="button small primary">Подключить</button></div></form>' +
    '<section data-folder class="hidden"><header class="folder-heading"><strong data-name></strong>' +
    '<p data-status class="help" role="status"></p><div class="workspace-actions">' +
    '<button type="button" class="button small secondary" data-refresh>Обновить</button>' +
    '<button type="button" class="button small secondary" data-access aria-pressed="true">Доступ ИИ</button><button type="button" class="button small secondary" data-detach>Отключить</button></div></header>' +
    '<div class="folder-form"><label>Режим работы<select data-coding>' +
    '<option value="">Обзор папки</option><option value="read">Код · только чтение</option>' +
    '<option value="confirm">Код · с подтверждением</option><option value="full">Код · полный доступ</option>' +
    '</select></label><p class="help" data-coding-help></p></div>' +
    '<form class="folder-form" data-search><label>Поиск в папке<input type="search" name="query" maxlength="120" required></label>' +
    '<div class="workspace-actions"><select name="mode" aria-label="Где искать"><option value="both">Имя и текст</option>' +
    '<option value="name">Имя</option><option value="content">Текст</option></select>' +
    '<button class="button small secondary">Найти</button><button type="button" class="button small secondary" data-tree-back>Дерево</button></div></form>' +
    '<div data-tree></div><div data-matches class="hidden"></div><section data-file class="folder-file hidden">' +
    '<strong data-file-name></strong><pre data-file-text tabindex="0"></pre>' +
    '<div class="workspace-actions"><button type="button" class="button small secondary hidden" data-prev>Назад</button>' +
    '<button type="button" class="button small secondary hidden" data-next>Дальше</button></div></section></section>';

  const $ = name=>root.querySelector('[data-'+name+']');
  const connect = $('connect'), search = $('search');
  const chip = $('access');
  const codingControl=$('coding');
  const sessions=new Map();
  let visible = false, viewVersion = 0, fileVersion = 0, searchVersion = 0, consent;
  const session = ()=>sessions.get(chatId());
  const toggle = (node,show)=>node.classList.toggle('hidden',!show);
  const onWindows = navigator.platform.startsWith('Win');
  toggle($('pick'),onWindows);

  function request(action, id, fields = {}) {
    const options = jsonOpts('POST',{action,chatId:id,...fields});
    return api('/api/local-folder',{...options,headers:{...options.headers,'X-Dabi-Folder':'1'}});
  }

  function updateChip() {
    const enabled = session()?.status==='connected';
    const active=enabled&&session()?.readAllowed!==false;
    toggle(chip,enabled);
    chip.setAttribute('aria-pressed',String(active));
    chip.textContent = active ? 'Доступ ИИ: вкл' : 'Доступ ИИ: выкл';
    chip.title = active ? 'Изучение подключённой папки включено. Нажмите для обычного чата.' :
      'Нажмите, чтобы дать модели доступ к подключённой папке.';
    codingControl.value=session()?.coding||'';
    codingControl.disabled=!enabled;
    $('coding-help').textContent={
      read:'Агент может исследовать исходники и просматривать Git diff.',
      confirm:'Запись, удаление и запуск каждой команды требуют согласия.',
      full:'Агент может править и удалять файлы в этой папке. Команды запускаются в изолированной копии.'
    }[codingControl.value]||'Модель может читать файлы в подключённой папке.';
    onChange();
  }
  codingControl.onchange=async ()=>{
    const id=chatId(),resource=session(),mode=codingControl.value;
    if(!resource||resource.status!=='connected')return;
    codingControl.disabled=true;
    try {
      const {result}=await request('coding',id,{id:resource.id,mode});
      if(sessions.get(id)?.id===resource.id)sessions.set(id,result);
    }catch(error){toast(error.message);}
    finally{if(id===chatId())updateChip();}
  };
  chip.onclick = async ()=>{
    const id=chatId(), resource=session();
    if(!id||resource?.status!=='connected')return;
    chip.disabled=true;
    try {
      const {result}=await request('access',id,{id:resource.id,allow:resource.readAllowed===false});
      if(sessions.get(id)?.id===resource.id)sessions.set(id,result);
      if(id===chatId())updateChip();
    } catch(error) {toast(error.message);}
    finally {chip.disabled=false;}
  };

  function renderConnection() {
    const resource = session();
    toggle(connect,!resource);
    toggle($('folder'),!!resource);
    updateChip();
    $('tree').replaceChildren();
    $('matches').replaceChildren();
    toggle($('tree'),true);
    toggle($('matches'),false);
    toggle($('file'),false);
    toggle(search,resource?.status==='connected');
    if (!resource) return;
    $('name').textContent = resource.name;
    $('status').textContent = resource.status==='connected' ? 'Папка подключена' : 'Папка недоступна';
    if (visible&&resource.status==='connected') void loadDirectory('', $('tree'),resource,viewVersion);
  }

  async function refresh(draw = true) {
    const id = chatId(), version = ++viewVersion;
    if (id) {
      try {
        const {result,picker} = await request('status',id);
        if (version!==viewVersion || id!==chatId()) return;
        if (result) sessions.set(id,result);
        else sessions.delete(id);
        toggle($('pick'),picker);
      } catch (error) {
        if (version!==viewVersion || id!==chatId()) return;
        if (session()) toast(error.message);
      }
    }
    if (draw) renderConnection();
    else updateChip();
  }

  function line(text) {
    const node = document.createElement('p');
    node.className = 'help';
    node.textContent = text;
    return node;
  }
  function fileButton(label, file, offset = 0) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'folder-entry';
    button.textContent = label;
    button.title = file;
    button.onclick = ()=>void openFile(file,offset);
    return button;
  }

  async function loadDirectory(path, container, resource, version) {
    container.replaceChildren(line('Загрузка…'));
    const id = chatId();
    try {
      const {result} = await request('list',id,{id:resource.id,path});
      if (version!==viewVersion || id!==chatId()) return;
      container.replaceChildren();
      for (const entry of result.entries) {
        if (entry.type==='file') container.append(fileButton(entry.name,entry.path));
        else {
          const directory = document.createElement('details'), title = document.createElement('summary');
          const children = document.createElement('div');
          title.textContent = entry.name;
          directory.append(title,children);
          directory.addEventListener('toggle',()=>{
            if (directory.open && !children.hasChildNodes()) void loadDirectory(entry.path,children,resource,version);
          });
          container.append(directory);
        }
      }
      if (!result.entries.length) container.append(line('Нет доступных файлов и папок.'));
      if (result.truncated) container.append(line('Показана часть элементов. Используйте поиск.'));
    } catch (error) {
      if (version===viewVersion && id===chatId()) {
        container.replaceChildren(line(error.message));
        void markUnavailable(id,resource);
      }
    }
  }

  async function markUnavailable(id,resource) {
    try {
      const {result} = await request('status',id);
      if (id!==chatId() || resource.id!==session()?.id || result?.status==='connected') return;
      if (result) sessions.set(id,result);
      else sessions.delete(id);
      viewVersion++;
      renderConnection();
    } catch {}
  }

  async function openFile(path,offset = 0) {
    const id = chatId(), resource = session(), version = ++fileVersion, view = viewVersion;
    if (!resource) return;
    toggle($('file'),true);
    $('file-name').textContent = path;
    $('file-text').textContent = 'Загрузка…';
    toggle($('prev'),false);
    toggle($('next'),false);
    try {
      const {result} = await request('read',id,{id:resource.id,path,offset});
      if (version!==fileVersion || view!==viewVersion || id!==chatId()) return;
      $('file-text').textContent = result.text || '(Пустой файл)';
      $('file-text').scrollTop = 0;
      $('file').scrollIntoView({block:'nearest'});
      toggle($('prev'),result.offset>0);
      toggle($('next'),result.nextOffset!==null);
      $('prev').onclick = ()=>void openFile(path,Math.max(0,result.offset-10000));
      $('next').onclick = ()=>void openFile(path,result.nextOffset);
    } catch (error) {
      if (version===fileVersion && view===viewVersion && id===chatId()) {
        $('file-text').textContent = error.message;
        void markUnavailable(id,resource);
      }
    }
  }

  connect.onsubmit = async event=>{
    event.preventDefault();
    const fields = connect.elements, text = fields.path.value.trim();
    const id = chatId()||ensureChat();
    if (!text||!id) return;
    const button = event.submitter;
    if (button) button.disabled = true;
    try {
      await saveChat();
      const {result} = await request('attach',id,{path:text});
      sessions.set(id,result);
      if (chatId()===id) {
        viewVersion++;
        connect.reset();
        renderConnection();
      }
    } catch (error) { toast(error.message); }
    finally { if (button) button.disabled = false; }
  };
  async function chooseFolder() {
    const id = chatId()||ensureChat();
    if (!id) return;
    if (session() || $('pick').disabled) return;
    if (!onWindows) {connect.elements.path.focus();return;}
    $('pick').disabled = true;
    try {
      await saveChat();
      const {result} = await request('pick',id);
      if (id!==chatId() || !result.path) return;
      connect.elements.path.value = result.path;
      connect.requestSubmit();
    } catch (error) { toast(error.message);connect.elements.path.focus(); }
    finally { $('pick').disabled = false; }
  }
  $('pick').onclick=()=>void chooseFolder();
  $('detach').onclick = async ()=>{
    const id = chatId(), resource = session();
    if (!resource) return;
    $('detach').disabled = true;
    try {
      await request('detach',id,{id:resource.id});
      sessions.delete(id);
      if (id===chatId()) {
        viewVersion++;
        if (consent?.chatId===id) closeConsent();
        renderConnection();
      }
    } catch (error) {
      toast(error.message);
      if (id===chatId()) void refresh();
    } finally { $('detach').disabled = false; }
  };
  $('refresh').onclick = ()=>void refresh();
  $('tree-back').onclick = ()=>{
    searchVersion++;
    search.elements.query.value = '';
    toggle($('matches'),false);
    toggle($('tree'),true);
  };
  search.onsubmit = async event=>{
    event.preventDefault();
    const id = chatId(), resource = session(), version = ++searchVersion, view = viewVersion;
    if (!resource) return;
    const target = $('matches');
    toggle($('tree'),false);
    toggle(target,true);
    target.replaceChildren(line('Поиск…'));
    try {
      const {result} = await request('search',id,{id:resource.id,query:search.elements.query.value,mode:search.elements.mode.value});
      if (version!==searchVersion || view!==viewVersion || id!==chatId()) return;
      target.replaceChildren();
      for (const item of result.matches) {
        const label = item.path+(item.lines.length?' · строки '+item.lines.join(', '):'');
        target.append(fileButton(label,item.path));
      }
      if (!result.matches.length) target.append(line('Совпадений нет.'));
      if (result.truncated) target.append(line('Достигнут лимит поиска. Уточните запрос.'));
    } catch (error) {
      if (version===searchVersion && view===viewVersion && id===chatId()) {
        target.replaceChildren(line(error.message));
        void markUnavailable(id,resource);
      }
    }
  };

  const consentPreview = dialog.querySelector('pre');
  function closeConsent(id) {
    if (!consent || (id && consent.id!==id)) return;
    consent = null;
    consentPreview.textContent = '';
    if (dialog.open) dialog.close();
  }
  async function decide(allow,scope) {
    const pending = consent;
    if (!pending) return;
    closeConsent(pending.id);
    try { await request('consent',pending.chatId,{id:pending.id,allow,scope}); }
    catch (error) { toast(error.message); }
  }
  dialog.querySelector('[data-allow]').onclick = ()=>void decide(true);
  dialog.querySelector('[data-allow-turn]').onclick=()=>void decide(true,'turn');
  dialog.querySelector('[data-deny]').onclick = ()=>void decide(false);
  dialog.addEventListener('cancel',event=>{event.preventDefault();void decide(false);});

  return {
    chatChanged() {
      connect.reset();
      search.reset();
      renderConnection();
      void refresh(visible);
    },
    show(open) {
      visible = open;
      if (open) void refresh();
    },
    pick:chooseFolder,
    summary() {
      const resource=session();
      return resource?{name:resource.name,coding:resource.coding,connected:resource.status==='connected',allowed:resource.status==='connected'&&resource.readAllowed!==false}:null;
    },
    context() { return session()?.status==='connected'&&session()?.readAllowed!==false ? session().id : null; },
    receive(packet,id) {
      if (packet.type==='folder_consent_closed') {
        closeConsent(packet.id);
        return;
      }
      if (id!==chatId()) return;
      consent = {id:packet.id,chatId:id};
      const {name,origin,model} = packet.recipient;
      dialog.querySelector('[data-recipient]').textContent = [name,model,origin].join(' · ');
      dialog.querySelector('h2').textContent=packet.operation?'Разрешить действие агента?':'Передать данные папки?';
      dialog.querySelector('[data-consent-scope]').textContent=packet.operation?'Подтверждение действует для одного действия в папке «'+packet.folderName+'».':
        'Согласие до конца запроса действует для чтения и передачи данных папки «'+packet.folderName+'» этой модели.';
      toggle(dialog.querySelector('[data-allow-turn]'),packet.operation!==true);
      consentPreview.textContent = JSON.stringify(packet.preview,null,2);
      if (!dialog.open) dialog.showModal();
      dialog.querySelector('[data-deny]').focus();
    },
    closeConsent
  };
}
