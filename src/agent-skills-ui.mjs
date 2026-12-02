export function agentSkillsUI(root,{api,jsonOpts}) {
  const form=root.querySelector('form'),path=form.elements.path,list=root.querySelector('#skillsEntries');
  const status=root.querySelector('[role=status]');
  function draw(data) {
    path.value=data.root;
    list.replaceChildren();
    for(const skill of data.skills){
      const card=document.createElement('article');
      card.className='provider-card';
      const title=document.createElement('strong');
      title.textContent=skill.name;
      const details=document.createElement('p');
      details.textContent=skill.error||skill.description;
      card.append(title,details);
      if(!skill.error){
        const note=document.createElement('p');
        note.className='help';
        note.textContent=[skill.compatibility,skill.metadata?.version&&'Версия '+skill.metadata.version,
          Object.keys(skill.resources).filter(key=>skill.resources[key]).join(', ')].filter(Boolean).join(' · ');
        if(note.textContent)card.append(note);
        const fields={};
        for(const [key,text] of [['enabled','Предлагать навык по теме запроса'],['external','Разрешить внешней модели'],
          ['scripts','Разрешить скрипты WebAssembly']]){
          const label=document.createElement('label');
          label.className='check-row';
          const checkbox=document.createElement('input');
          checkbox.type='checkbox';
          checkbox.checked=skill.permissions[key]===true;
          if(key==='scripts'&&!skill.resources.scripts)checkbox.disabled=true;
          const caption=document.createElement('span');
          caption.textContent=text;
          label.append(checkbox,caption);
          fields[key]=checkbox;
          card.append(label);
        }
        const save=document.createElement('button');
        save.className='button secondary small';
        save.type='button';
        save.textContent='Сохранить разрешения';
        save.onclick=()=>void update({action:'grant',name:skill.name,
          ...Object.fromEntries(Object.entries(fields).map(([key,field])=>[key,field.checked&&!field.disabled]))},save);
        card.append(save);
      }
      list.append(card);
    }
    status.textContent=data.skills.length?'':'В выбранном каталоге нет навыков.';
  }
  async function update(input,button) {
    if(button)button.disabled=true;
    try {draw(await api('/api/skills',jsonOpts('POST',input)));if(list.childElementCount)status.textContent='Настройки навыков сохранены.';}
    catch(error){status.textContent=error.message;}
    finally{if(button)button.disabled=false;}
  }
  form.onsubmit=event=>{event.preventDefault();void update({action:'root',root:path.value},event.submitter);};
  async function refresh(){
    try{draw(await api('/api/skills'));}catch(error){status.textContent=error.message;}
  }
  root.querySelector('#refreshSkills').onclick=refresh;
  return {refresh};
}
