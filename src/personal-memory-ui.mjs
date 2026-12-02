export function rememberCommand(input) {
  const command=/^\s*(?:(\/remember(?:-project)?)(?:\s+|$)|запомни(?:,?\s+что)?[\s:]+|remember that\s+)([\s\S]*)$/iu.exec(input);
  return command?{scope:command[1]?.toLowerCase()==='/remember-project'?'project':'user',text:command[2].trim()}:null;
}

export function personalMemoryUI(root,{api,jsonOpts,context,toast}) {
  const find=id=>root.querySelector('#'+id);
  const form=find('memoryForm'), prefs=find('memorySettings'), list=find('memoryEntries');
  const scope=find('memoryScope'), text=find('memoryText'), status=find('memoryStatus');
  let editing='', refreshId=0, busy=false;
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
    prefs.elements.enabled.checked=snapshot.preferences.enabled;
    prefs.elements.shareWithApi.checked=snapshot.preferences.shareWithApi;
    prefs.elements.shareWithApi.disabled=!snapshot.preferences.enabled;
    list.replaceChildren();
    for (const entry of snapshot.entries) {
      const card=document.createElement('article');
      card.className='provider-card';
      const label=document.createElement('strong');
      label.textContent=entry.scope==='project'?'Проект · '+(entry.projectName||'Недоступен'):'Личная память';
      const content=document.createElement('p');
      content.textContent=entry.text;
      const actions=document.createElement('div');
      actions.className='horizontal-actions';
      for (const [title,handler] of [
        ['Изменить',()=>{
          editing=entry.id;
          scope.value=entry.scope;
          scope.disabled=true;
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
      card.append(label,content,actions);
      list.append(card);
    }
    status.textContent=snapshot.entries.length?'':'Записей пока нет.';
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
  prefs.elements.enabled.onchange=()=>{prefs.elements.shareWithApi.disabled=!prefs.elements.enabled.checked;};
  prefs.onsubmit=event=>{
    event.preventDefault();
    void save({action:'preferences',enabled:prefs.elements.enabled.checked,shareWithApi:prefs.elements.shareWithApi.checked});
  };
  find('memoryCancel').onclick=reset;
  return {async refresh() {
    const current=++refreshId;
    reset();
    try {const snapshot=await api('/api/memory');if(current===refreshId)render(snapshot);}
    catch(error){if(current===refreshId)status.textContent=error.message;}
  }};
}
