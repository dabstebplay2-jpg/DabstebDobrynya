import {createHash} from 'node:crypto';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const same=(first,second)=>JSON.stringify(first)===JSON.stringify(second);
const identifiers=new Set(['pending','active','done']);
export const isCodingTest=path=>/(?:^|\/)(?:test|tests|spec|specs)(?:\/|$)|\.(?:test|spec)\.[^/]+$/iu.test(path);
const limit=(items,n)=>Array.isArray(items)?items.slice(-n):[];
const attemptLimits={investigation:3,stalled:2,stop:6};

function append(items,item,max){
  items.push(item);
  if(items.length>max)items.shift();
}

function addRange(previous,start,end){
  if(end<=start||previous.some(([from,to])=>from<=start&&to>=end))return null;
  const merged=[];
  for(const [from,to] of [...previous,[start,end]].sort(([a],[b])=>a-b)){
    const last=merged.at(-1);
    if(last&&from<=last[1])last[1]=Math.max(last[1],to);
    else merged.push([from,to]);
  }
  return merged.slice(0,32);
}

function commandKey(args={}){
  return hash([args.argv,args.cwd||'',(args.paths||[]).slice().sort()]);
}

export function createCodingProgress(saved={},actions=[]){
  saved=saved||{};
  const data={plan:typeof saved.plan==='string'?saved.plan:'',
    steps:limit(saved.steps,8),criteria:limit(saved.criteria,8),next:typeof saved.next==='string'?saved.next:'',
    files:limit(saved.files,48),locators:limit(saved.locators,350),
    changes:limit(saved.changes??actions.map(({path,action,version})=>({path,action,revision:version})),64),checks:limit(saved.checks,16),
    reviews:limit(saved.reviews,64),problems:limit(saved.problems,12),
    epoch:Number.isSafeInteger(saved.epoch)?saved.epoch:0,changed:saved.changed===true};
  let stall=0,investigation=0,focusedLast=false;
  const thisAttempt=new Set();
  const failedCommands=new Set();
  const snapshot=()=>structuredClone(data);

  function plan({plan,steps,criteria,next},safe){
    if(steps&&(new Set(steps.map(step=>step.id)).size!==steps.length||
      steps.some(step=>!identifiers.has(step.status))))return 'У подзадач должны быть уникальные идентификаторы и корректные статусы.';
    if(criteria&&data.criteria.length&&!same(data.criteria,criteria.map(safe)))return 'Критерии приёмки текущей задачи зафиксированы. Уточните только план.';
    if(steps&&data.steps.some(old=>old.status!=='done'&&!steps.some(step=>step.id===old.id)))
      return 'Сохраните незавершённые подзадачи в обновлённом плане.';
    data.plan=safe(plan);
    if(steps)data.steps=steps.map(step=>({...step,title:safe(step.title)}));
    if(criteria&&!data.criteria.length)data.criteria=criteria.map(safe);
    if(next!==undefined)data.next=safe(next);
  }

  function changed(result){
    data.changed=true;
    data.epoch++;
    failedCommands.clear();
    const prior=data.changes.find(row=>row.path===result.path);
    data.changes=data.changes.filter(row=>row.path!==result.path);
    append(data.changes,{path:result.path,action:result.action,revision:result.revision,
      existingTest:prior?.existingTest||isCodingTest(result.path)&&['patch','remove'].includes(result.action),
      testRationale:result.testRationale||prior?.testRationale},64);
  }

  function observe({call,result},safe=String){
    if(!result.ok){
      const code=result.error?.code;
      if(code&&!data.problems.some(row=>row.tool===call.name&&row.code===code))
        append(data.problems,{tool:call.name,code},12);
      return {kind:'none'};
    }
    if(call.outcome==='replayed'||call.outcome==='duplicate')return {kind:'none'};
    if(['coding_create','coding_patch','coding_remove','coding_mkdir'].includes(call.name))return {kind:'action'};
    if(call.name==='folder_read'){
      const {path,revision,offset,text}=result;
      if(typeof text!=='string'||!Number.isSafeInteger(offset))return {kind:'none'};
      const previous=data.files.find(file=>file.path===path);
      const ranges=addRange(previous?.revision===revision?previous.ranges:[],offset,offset+text.length);
      const requested=hash([path,revision,offset,text.length]);
      const repeated=thisAttempt.has(requested);
      thisAttempt.add(requested);
      if(!ranges||repeated)return {kind:'none',...(repeated?{unchanged:true}:{})};
      data.files=data.files.filter(file=>file.path!==path);
      append(data.files,{path,revision,ranges},48);
      return {kind:'investigation'};
    }
    if(call.name==='folder_list'||call.name==='folder_search'){
      const keys=(result.entries||result.matches||[]).flatMap(item=>(item.lines?.length?item.lines:['']).map(line=>hash([item.path,line])));
      const fresh=keys.filter(key=>!data.locators.includes(key));
      for(const key of new Set(fresh))append(data.locators,key,350);
      return {kind:fresh.length?'investigation':'none'};
    }
    if(call.name==='coding_run'&&result.verification){
      const key=commandKey(call.arguments);
      const previous=data.checks.findLast(check=>check.key===key&&check.epoch===data.epoch);
      const diagnostic=result.exitCode===0?'':safe([result.stdout,result.stderr].filter(Boolean).join('\n')
        .split('\n').filter(line=>/✖|assert|error|fail|expected|actual/i.test(line)).slice(-8).join('\n')).slice(-520);
      append(data.checks,{key,epoch:data.epoch,command:safe(call.arguments.argv.join(' ')).slice(0,220),
        exitCode:result.exitCode,timedOut:result.timedOut===true,diagnostic},16);
      if(result.exitCode>0&&!result.timedOut)failedCommands.add(key);
      if(previous&&previous.exitCode===result.exitCode)return {kind:'none'};
      return {kind:result.exitCode===0&&!result.emptySuite?'action':'diagnostic'};
    }
    if(call.name==='coding_diff'){
      const rows=result.files||[result];
      let any=false;
      for(const row of rows){
        const change=data.changes.find(item=>item.path===row.path);
        if(!change||change.revision!==row.revision||data.reviews.some(item=>item.path===row.path&&item.epoch===data.epoch))continue;
        append(data.reviews,{path:row.path,epoch:data.epoch},64);
        any=true;
      }
      return {kind:any?'investigation':'none'};
    }
    return {kind:'none'};
  }

  function round(findings){
    const acted=findings.some(item=>item.kind==='action');
    const advanced=findings.some(item=>item.kind!=='none');
    stall=advanced?0:stall+1;
    investigation=acted?0:investigation+1;
  }

  function guide(){
    return {plan:data.plan,steps:data.steps,criteria:data.criteria,next:data.next,
      files:data.files.slice(-6).map(({path,revision,ranges})=>({path,revision,ranges:ranges.slice(-2)})),
      changes:data.changes.slice(-8),checks:data.checks.slice(-3).map(({command,exitCode,epoch,diagnostic},index,rows)=>
        ({command,exitCode,current:epoch===data.epoch,...(index===rows.length-1&&diagnostic?{diagnostic}:{})})),problems:data.problems.slice(-4)};
  }

  function finish({criteria=[],testRationale},verified){
    if(data.steps.some(step=>step.status!=='done'))return 'Завершите оставшиеся подзадачи или сообщите о блокирующем обстоятельстве.';
    if(data.criteria.some(item=>!criteria.includes(item)))return 'Сопоставьте итог с каждым зафиксированным критерием приёмки.';
    if(data.changed&&!verified)return 'После последней правки выполните подходящую проверку.';
    if(data.changes.some(change=>change.action!=='mkdir'&&!data.reviews.some(review=>review.path===change.path&&review.epoch===data.epoch)))
      return 'Просмотрите итоговые изменения через coding_diff для всех изменённых путей.';
    if(data.changes.some(change=>change.existingTest&&!change.testRationale)&&!testRationale?.trim())
      return 'Объясните, почему изменения существующих тестов соответствуют исходной задаче.';
  }
  return {snapshot,plan,changed,observe,round,guide,finish,
    changeList:()=>data.changes,
    repeatedFailure:call=>call.name==='coding_run'&&failedCommands.has(commandKey(call.arguments)),
    focus(){
      const focused=!focusedLast&&(stall>=attemptLimits.stalled||investigation>=attemptLimits.investigation);
      focusedLast=focused;
      if(focused)investigation=0;
      return focused;
    },
    stopped:()=>stall>=attemptLimits.stop};
}

// Produce a factual, bounded partial report without another paid model call.
export function codingPartialReport(reason,data,message='Задача остановлена.') {
  const inline=value=>String(value??'').replace(/[\r\n]+/gu,' ').replaceAll('`','′');
  const rows=['## Задача не завершена',message];
  if(data.plan)rows.push('**План:** '+data.plan);
  if(data.files?.length)rows.push('**Прочитанные файлы (зафиксированные диапазоны, не гарантия полного анализа):**',
    data.files.slice(-8).map(file=>'- `'+inline(file.path)+'`').join('\n'));
  if(data.changes?.length)rows.push('**Подтверждённые изменения:**',data.changes.slice(-8).map(change=>
    '- `'+inline(change.path)+'` — '+inline(change.action)).join('\n'));
  else rows.push('Подтверждённых изменений в рамках задачи нет.');
  if(data.checks?.length)rows.push('**Запуски проверок:**',data.checks.slice(-4).map(check=>
    '- `'+inline(check.command)+'` — код '+inline(check.exitCode??'неизвестен')+
    (check.epoch===data.epoch?' (текущая версия)':' (предыдущая версия)')).join('\n'));
  else rows.push('Результатов проверок нет.');
  if(data.problems?.length)rows.push('**Ошибки инструментов:** '+data.problems.slice(-4).map(problem=>inline(problem.code)).join(', ')+'.');
  if(data.next)rows.push('**Следующее действие по плану:** '+data.next);
  return rows.join('\n\n');
}
