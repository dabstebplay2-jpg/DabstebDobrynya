export function rememberCommand(input) {
  const command=/^\s*(\/remember(?:-project)?)(?:\s+|$)([\s\S]*)$/iu.exec(input);
  return command?{scope:command[1]?.toLowerCase()==='/remember-project'?'project':'user',text:command[2].trim()}:null;
}

export function personalMemoryUI(root,{api,jsonOpts,context,toast}) {
  const find=id=>root.querySelector('#'+id);
  const form=find('memoryForm'), prefs=find('memorySettings'), list=find('memoryEntries');
  const scope=find('memoryScope'), text=find('memoryText'), status=find('memoryStatus');
  const query=find('memoryQuery');
  let editing='', refreshId=0, busy=false;
  let entries=[];
  const operation=body=>api('/api/memory',jsonOpts('POST',body));
  function reset() {
    editing='';
    form.reset();
    find('memorySave').textContent='Добавить запись';
    find('memoryCancel').hidden=true;
    scope.disabled=false;
    scope.querySelector('[value=project]').disabled=!context().projectId||context().temporary;
  }
  function render(snapshot) {
    for (const key of ['enabled','manual','automatic','shareWithApi'])prefs.elements[key].checked=snapshot.preferences[key];
    prefs.elements.embeddingModel.value=snapshot.preferences.embeddingModel||'';
    entries=snapshot.entries;
    renderEntries();
  }
  function renderEntries(){
    list.replaceChildren();
    const filter=query.value.trim().toLocaleLowerCase();
    const visible=entries.filter(entry=>!filter||[entry.text,entry.projectName].some(value=>value?.toLocaleLowerCase().includes(filter)));
    for (const entry of visible) {
      const card=document.createElement('article');
      card.className='provider-card';
      const label=document.createElement('strong');
      label.textContent=entry.scope==='project'?'Проект · '+(entry.projectName||'Недоступен'):'Личная память';
      const content=document.createElement('p');
      content.textContent=entry.text;
      const time=document.createElement('small');
      time.textContent='Обновлено '+new Date(entry.updatedAt).toLocaleDateString('ru-RU');
      const actions=document.createElement('div');
      actions.className='horizontal-actions';
      for (const [title,handler] of [
        ['Изменить',()=>{
          editing=entry.id;
          scope.value=entry.scope;
          text.value=entry.text;
          find('memorySave').textContent='Сохранить запись';
          find('memoryCancel').hidden=false;
          text.focus();
        }],
        ['Удалить',()=>{if(confirm('Удалить запись памяти?'))void save({action:'delete',id:entry.id});}]
      ]) {
        const button=document.createElement('button');
        button.type='button';
        button.className='button secondary small';
        button.textContent=title;
        button.onclick=handler;
        actions.append(button);
      }
      card.append(label,content,time,actions);
      list.append(card);
    }
    status.textContent=visible.length?'':entries.length?'По запросу ничего не найдено.':'Записей пока нет.';
  }
  async function save(body) {
    if(busy)return;
    busy=true;
    try {const snapshot=await operation(body);reset();render(snapshot);toast('Память обновлена.');}
    catch(error){status.textContent=error.message;}
    finally {busy=false;}
  }
  form.onsubmit=event=>{
    event.preventDefault();
    const active=context();
    if(active.temporary){toast('Память доступна в обычном чате.');return;}
    void save({action:'save',...(editing?{id:editing}:{}),scope:scope.value,text:text.value,
      chatId:active.chatId,projectId:active.projectId});
  };
  query.oninput=renderEntries;
  prefs.onsubmit=event=>{
    event.preventDefault();
    void save({action:'preferences',embeddingModel:prefs.elements.embeddingModel.value.trim(),...Object.fromEntries(['enabled','manual','automatic','shareWithApi']
      .map(key=>[key,prefs.elements[key].checked]))});
  };
  find('memoryCancel').onclick=reset;
  return {async refresh() {
    const current=++refreshId;
    reset();
    try {const snapshot=await api('/api/memory');if(current===refreshId)render(snapshot);}
    catch(error){if(current===refreshId)status.textContent=error.message;}
  }};
}
