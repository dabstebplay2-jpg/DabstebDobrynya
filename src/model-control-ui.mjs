import {currentReasoning,effortNames,validReasoningChoice} from './model-control.mjs';

export function reasoningLabel(choice, capability) {
  if (choice.thinkingMode==='none') return 'Выкл';
  if (choice.reasoningBudget!==undefined && (!choice.reasoningMode||choice.reasoningMode==='auto')) return choice.reasoningBudget+' ток.';
  const value=choice.reasoningMode==='auto'?undefined:choice.reasoningMode;
  if (value) return effortNames[value];
  if (choice.thinkingMode==='adaptive') return 'Адаптивно';
  return capability?.default ? effortNames[capability.default] : 'Мышление';
}

function element(tag,text) {
  const node=document.createElement(tag);
  if (text) node.textContent=text;
  return node;
}

let fieldGroup=0;

function radioRow(label,options,active,change,scale=false) {
  const group=element('fieldset');
  group.className=scale?'thinking-scale':'thinking-options';
  group.append(element('legend',label));
  const row=element('div');
  row.className='thinking-options-row';
  if (scale) row.style.setProperty('--thinking-stops',options.length);
  const name='thinking-'+(++fieldGroup);
  for (const [value,title] of options) {
    const item=element('label');
    const input=element('input');
    input.type='radio';
    input.value=value;
    input.name=name;
    input.dataset.choice=label+':'+value;
    input.checked=value===active;
    input.onchange=()=>change(value);
    item.append(input,element('span',title));
    row.append(item);
  }
  group.append(row);
  return group;
}

export function renderReasoningChoices(root,{capability,choice:stored,profile,disabled,onChange}) {
  root.replaceChildren();
  if (capability?.supported!==true) {
    root.textContent=capability?.kind==='unsupported'?'Модель не предоставляет управление мышлением.':'Уровни мышления пока не подтверждены.';
    return;
  }
  const choice=currentReasoning(stored,profile,capability);
  const useProfile=element('button','По настройкам модели');
  useProfile.type='button';
  useProfile.className='thinking-reset';
  useProfile.setAttribute('aria-pressed',String(!stored));
  useProfile.onclick=()=>onChange(null);
  const controls=element('fieldset');
  controls.disabled=disabled;
  controls.className='thinking-fields';
  controls.append(useProfile);
  if (stored&&!validReasoningChoice(stored,capability)) {
    const notice=element('p','Сохранённый режим больше недоступен. Действуют настройки модели.');
    notice.setAttribute('role','status');
    controls.append(notice);
  }
  const options = [['auto','По умолчанию'],...(capability.automatic?[['dabi_auto','Авто DD']]:[])];
  if (capability.adaptive) {
    const options=[['auto','По умолчанию'],['adaptive','Адаптивно'],...(capability.off?[['none','Выкл']]:[])];
    controls.append(radioRow('Режим мышления',options,choice.thinkingMode||
      (choice.reasoningMode==='none'?'none':choice.reasoningMode==='adaptive'?'adaptive':'auto'),thinkingMode=>{
      const {reasoningMode,...other}=choice;
      if (thinkingMode==='none') onChange({thinkingMode});
      else onChange({...other,thinkingMode,...(capability.levels.includes(reasoningMode)||reasoningMode==='dabi_auto'?{reasoningMode}:{})});
    }));
  } else if (capability.kind==='toggle') {
    const toggle=[...(capability.off?[['none','Выкл']]:[]),...(capability.on?[['on','Вкл']]:[])];
    controls.append(radioRow('Мышление',toggle,choice.reasoningMode||capability.default,reasoningMode=>onChange({reasoningMode})));
  } else {
    if (capability.off) options.push(['none','Выкл']);
    if (capability.on) options.push(['on','Вкл']);
  }
  if (!capability.adaptive||capability.automatic) {
    controls.append(radioRow(capability.kind==='toggle'||capability.adaptive||capability.levels.length?'Управление':'Режим мышления',options,
      options.some(([value])=>value===choice.reasoningMode)?choice.reasoningMode:choice.reasoningMode?undefined:'auto',reasoningMode=>onChange({reasoningMode})));
  }
  if (capability.levels.length) {
    controls.append(radioRow('Усилие',capability.levels.map(level=>[level,effortNames[level]]),choice.reasoningMode,
      reasoningMode=>onChange({...choice,reasoningMode,...(capability.adaptive?{thinkingMode:'adaptive'}:{})}),true));
  }
  if (capability.budget) {
    const {min,max,default:defaultBudget}=capability.budget;
    const label=element('label','Бюджет мышления, токены');
    const budget=element('input');
    budget.type='number';
    budget.className='thinking-budget';
    budget.min=min;
    budget.max=max;
    budget.step=1;
    budget.value=choice.reasoningBudget??'';
    budget.placeholder=defaultBudget??'По умолчанию';
    budget.onchange=()=>{
      if (!budget.reportValidity()) return;
      const {reasoningBudget,...other}=choice;
      if (!budget.value) onChange(Object.keys(other).length?other:null);
      else onChange({...other,reasoningMode:capability.levels.includes(other.reasoningMode)?other.reasoningMode:'auto',
        reasoningBudget:budget.valueAsNumber});
    };
    label.append(budget);
    controls.append(label);
  }
  if (choice.reasoningMode==='dabi_auto') controls.append(element('p','Приложение выбирает уровень по запросу. При неопределённости действует настройка провайдера.'));
  root.append(controls);
}

export function capabilityEditor(root,{capability,configured,controls,onSave}) {
  const advanced=element('details');
  advanced.className='advanced-model model-capability-editor';
  advanced.append(element('summary','Возможности мышления'));
  const source={provider_metadata:'API провайдера',provider_registry:'Реестр провайдера',user_configuration:'Пользовательская настройка',unknown:'Не подтверждено'};
  advanced.append(element('p','Источник · '+(source[capability?.source]||source.unknown)));
  if (['provider_metadata','provider_registry'].includes(capability?.source)) {
    advanced.append(element('p','Подтверждённые данные провайдера имеют приоритет.'));
  }
  const form=element('form');
  form.className='model-fields';
  const field=(name,input)=>{const label=element('label',name);label.className='field-label';label.append(input);form.append(label);};
  const control=element('select');
  for (const value of ['',...controls]) {
    const option=element('option',value||'Автоматическое определение');
    option.value=value;
    control.append(option);
  }
  control.value=configured?.control||'';
  field('Формат API',control);
  const modes=element('input');
  modes.placeholder='none, low, medium, high';
  modes.value=configured?.modes?.join(', ')||'';
  field('Подтверждённые значения',modes);
  const budget=element('input');
  budget.placeholder='1024,32768';
  budget.value=configured?.budget ? [configured.budget.min,configured.budget.max].join(',') : '';
  field('Диапазон бюджета, мин. и макс.',budget);
  const save=element('button','Сохранить возможности');
  save.className='button secondary';
  save.type='submit';
  const status=element('p');
  status.setAttribute('role','status');
  form.append(save,status);
  form.onsubmit=async event=>{
    event.preventDefault();
    const declared=modes.value.trim()?modes.value.split(/[\s,]+/).filter(Boolean):[];
    const range=budget.value.trim()?.split(/\s*,\s*/).map(Number);
    if (budget.value.trim()&&(range.length!==2||!range.every(Number.isSafeInteger)||range[0]<0||range[0]>range[1])) {
      status.textContent='Укажите целые границы бюджета через запятую.';
      return;
    }
    const reasoning=control.value?{control:control.value,modes:declared,
      ...(budget.value.trim()?{budget:{min:range[0],max:range[1]}}:{})}:null;
    save.disabled=true;
    try { await onSave(reasoning); }
    catch (error) { status.textContent=error.message; }
    finally { save.disabled=false; }
  };
  advanced.append(form);
  root.append(advanced);
}
