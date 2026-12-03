export function imageSettingsUI(root,{api,jsonOpts,onSaved}) {
  const form=root.querySelector('form'), fields=form.elements, status=root.querySelector('[role=status]');
  function show() {
    for(const node of root.querySelectorAll('[data-image-provider]'))node.hidden=node.dataset.imageProvider!==fields.provider.value;
    root.querySelector('#imageCatalog').hidden=fields.provider.value!=='comfyui';
    root.querySelector('#imageCheck').hidden=fields.provider.value==='off';
  }
  function draw(data) {
    for(const key of ['provider','ratio','url','checkpoint','model','quality'])fields[key].value=data[key];
    for(const key of ['generateWorkflow','editWorkflow'])fields[key].value=data[key]?JSON.stringify(data[key],null,2):'';
    fields.apiKey.value='';
    fields.apiKey.placeholder=data.hasKey?'Ключ сохранён':'API-ключ';
    fields.clearKey.checked=false;
    show();
  }
  fields.provider.onchange=show;
  form.onsubmit=async event=>{
    event.preventDefault();
    try {
      const input=Object.fromEntries(new FormData(form));
      input.clearKey=fields.clearKey.checked;
      const data=await api('/api/images/settings',jsonOpts('PUT',input));
      draw(data);onSaved(data);
      status.textContent='Настройки изображений сохранены.';
    }catch(error){status.textContent=error.message;}
  };
  root.querySelector('#imageCatalog').onclick=async()=>{
    status.textContent='Проверяю ComfyUI…';
    try {
      const catalog=await api('/api/images/catalog');
      const list=root.querySelector('#imageCheckpoints');
      list.replaceChildren(...catalog.models.map(value=>Object.assign(document.createElement('option'),{value})));
      root.querySelector('#imageWorkflowNames').textContent=catalog.workflows.join(', ');
      status.textContent='Моделей: '+catalog.models.length+' · Workflows: '+catalog.workflows.length+
        (catalog.workflowError?' · '+catalog.workflowError:'');
    }catch(error){status.textContent=error.message;}
  };
  root.querySelector('#imageCheck').onclick=async()=>{
    status.textContent='Проверяю сохранённое подключение…';
    try{
      const state=await api('/api/images/check');
      const workflows=state.provider==='ComfyUI'?[state.generate?'генерация настроена':'укажите workflow генерации',
        state.edit?'правка настроена':'укажите workflow правки']:[];
      status.textContent=[state.provider,'Подключение работает',state.model,...workflows].filter(Boolean).join(' · ');
    }catch(error){status.textContent=error.message;}
  };
  return {async refresh() {
    try{draw(await api('/api/images/settings'));status.textContent='';}
    catch(error){status.textContent=error.message;}
  }};
}
