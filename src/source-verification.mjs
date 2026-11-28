import {randomUUID} from 'node:crypto';
import {estimateTokens} from './context-manager.mjs';
import {strictPlannerJson} from './model-tools.mjs';

const errors={
  VERIFICATION_TIMEOUT:'Истекло время проверки источников.',
  VERIFICATION_ABORTED:'Проверка источников отменена.',
  VERIFICATION_PARSE_ERROR:'Проверяющая модель вернула пустой, усечённый или некорректный отчёт.',
  VERIFICATION_SOURCE_MISSING:'Часть ссылок проверки отсутствует среди переданных прочитанных страниц.',
  VERIFICATION_PROVIDER_ERROR:'Провайдер не завершил проверку источников.',
  VERIFICATION_CONTEXT_LIMIT:'Проверка не поместилась в контекст модели.',
  VERIFICATION_INTERNAL_ERROR:'Внутренняя ошибка проверки источников.'
};
const verdicts=new Set(['supported','partial','conflicting','unverified','contradicted']);
const assertionStates=new Set(['fact','occurred','current','permanent','planned','forecast','rumor']);
const reference=/^S[a-f0-9]{8}$/i;
const statusFor={pending:'waiting',running:'running',completed:'completed',partial:'partial',failed:'error',cancelled:'cancelled'};
const problem=(code,detail)=>Object.assign(new Error(detail),{code});
const allowedNames=new Set(['Error','TypeError','SyntaxError','RangeError','AbortError','TimeoutError']);
const diagnosticFiles=new Set(['source-verification.mjs','server.mjs','model-tools.mjs','research.mjs','context-manager.mjs']);

export const verificationSchema={type:'object',properties:{usesEvidence:{type:'boolean'},requiresPreferred:{type:'boolean'},
  claims:{type:'array',items:{type:'object',properties:{text:{type:'string'},status:{type:'string',enum:[...verdicts]},
    sources:{type:'array',items:{type:'object',properties:{reference:{type:'string'},quote:{type:'string'}},required:['reference']}},
    eventDate:{type:'string'},state:{type:'string',enum:[...assertionStates]}},required:['text','status','sources']}}},required:['claims']};

export function isCasualVerificationTurn(text) {
  return /^(?:(?:привет(?:ствую)?|здравствуй(?:те)?|доброе утро|добрый (?:день|вечер)|hello|hi|hey)[,!.?\s]+)?(?:как (?:твои )?дела|как поживаешь|how are you)[.!?…\s]*$/iu.test(text.trim()) ||
    /^(?:спасибо(?: большое)?|благодарю|thanks(?: a lot)?)[.!?…\s]*$/iu.test(text.trim());
}

export function wantsSavedVerification(question) {
  return /\b(?:source|citation|verify|fact.check)\b|откуда|на ч[её]м (?:основан|основано)|источник|ссылк[ауи]|подтверд|проверь|сверь|фактчек/iu.test(question);
}

function completeClaims(content) {
  const match=/^\s*(?:```(?:json)?\s*)?\{[^[]*"claims"\s*:\s*\[/u.exec(content||'');
  if(!match)return null;
  const rows=[];
  let depth=0, start=-1, string=false,escaped=false;
  for(let i=match[0].length;i<Math.min(content.length,16000)&&rows.length<32;i++){
    const char=content[i];
    if(string){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char==='"')string=false;continue;}
    if(char==='"'){string=true;continue;}
    if(char===']'&&!depth)break;
    if(char==='{'){if(!depth)start=i;depth++;}
    if(char==='}'&&depth&&!--depth){try{rows.push(JSON.parse(content.slice(start,i+1)));}catch{/* Ignore this incomplete record. */}}
  }
  if(!rows.length)return null;
  return {claims:rows,requiresPreferred:/"requiresPreferred"\s*:\s*true\b/u.test(match[0]),
    usesEvidence:! /"usesEvidence"\s*:\s*false\b/u.test(match[0])};
}

function parseReport(response, draft, sources, maxClaims) {
  const truncated=response.finishReason==='length';
  let report=strictPlannerJson(response.content);
  if(truncated&&!report)report=completeClaims(response.content);
  if (!report||typeof report!=='object'||Array.isArray(report)||
      (Object.hasOwn(report,'usesEvidence')&&typeof report.usesEvidence!=='boolean')||
      (Object.hasOwn(report,'requiresPreferred')&&typeof report.requiresPreferred!=='boolean')||
      !Array.isArray(report.claims)) {
    throw problem('VERIFICATION_PARSE_ERROR',truncated?'Достигнут лимит вывода проверяющей модели.':
      response.content?.trim()?'Недопустимая структура отчёта сверки.':'Модель вернула пустой отчёт сверки.');
  }
  const claims=report.claims;
  if (claims.length>32||(report.usesEvidence===false&&claims.length)) {
    throw problem('VERIFICATION_PARSE_ERROR','Нарушены ограничения полей отчёта сверки.');
  }
  const visible=draft.replace(/\*/g,'');
  let missing=0, unmatched=0, invalid=0;
  const seen=new Set();
  const usable=[];
  for (const row of claims) {
    if (!row||typeof row.text!=='string'||row.text.trim().length<3||row.text.length>700||
        /[\r\n|<>]/u.test(row.text)||!verdicts.has(row.status)||!Array.isArray(row.sources)||row.sources.length>4||
        row.sources.some(link=>!link||typeof link.reference!=='string'||!reference.test(link.reference)||
          (link.quote!=null&&typeof link.quote!=='string'))||
        (row.state!=null&&!assertionStates.has(row.state))||
        (row.eventDate!=null&&row.eventDate!==''&&(typeof row.eventDate!=='string'||!/^\d{4}-\d\d-\d\d$/u.test(row.eventDate)))) {
      invalid++;continue;
    }
    const text=row.text.trim().replace(/\*/g,'');
    if (!visible.includes(text)) {unmatched++;continue;}
    if (seen.has(text)) continue;
    seen.add(text);
    const valid=row.sources.map(link=>({...link,reference:'S'+link.reference.slice(1).toLowerCase()}))
      .filter(link=>sources.has(link.reference));
    missing+=row.sources.length-valid.length;
    usable.push({...row,sources:valid});
  }
  // Reports from providers that return extra valid rows still respect the bounded downstream analysis.
  if(invalid&&!usable.length)throw problem('VERIFICATION_PARSE_ERROR','Утверждение или ссылка не соответствует формату сверки.');
  return {report:{...report,claims:usable.slice(0,maxClaims)},missing,unmatched,invalid,truncated,
    overflow:usable.length>maxClaims,count:claims.length};
}

function fitBatch(draft, records, build, output, window) {
  const empty=build({draft,sources:[]},output);
  const allowance=window-output-96;
  if (estimateTokens(empty.messages)>allowance) return null;
  // First keep a short excerpt from as many read pages as fit. Then give each
  // retained page a larger excerpt while maintaining the same context limit.
  let rows=[];
  for (const source of records) {
    const candidate=[...rows,{...source,excerpt:source.excerpt.slice(0,240)}];
    if (estimateTokens(build({draft,sources:candidate},output).messages)>allowance) break;
    rows=candidate;
  }
  if (!rows.length) return null;
  for (const width of [480,800,1250,1800]) {
    const expanded=rows.map((row,index)=>({...row,excerpt:records[index].excerpt.slice(0,width)}));
    if (estimateTokens(build({draft,sources:expanded},output).messages)>allowance) break;
    rows=expanded;
  }
  return {request:build({draft,sources:rows},output),rows};
}

function splitDraft(draft,maxWidth) {
  const parts=[];
  let cursor=0;
  while (cursor<draft.length&&parts.length<3) {
    let end=Math.min(draft.length,cursor+maxWidth);
    if (end<draft.length) {
      const boundary=draft.lastIndexOf('\n',end);
      if (boundary>cursor+maxWidth/2) end=boundary+1;
      else if (/[\uDC00-\uDFFF]/u.test(draft[end])) end--;
    }
    parts.push(draft.slice(cursor,end).trim());
    cursor=end;
  }
  return {parts:parts.filter(Boolean),omitted:cursor<draft.length};
}

function classify(error,stage,cancel,request,local) {
  if (cancel.aborted) return {code:'VERIFICATION_ABORTED',reason:
    cancel.reason?.name==='ClientDisconnected'?'client_disconnected':'request_cancelled'};
  if (request.aborted&&request.reason?.name==='TimeoutError') {
    return {code:'VERIFICATION_TIMEOUT',reason:'request_deadline'};
  }
  if (local.aborted&&local.reason?.name==='TimeoutError') {
    return {code:'VERIFICATION_TIMEOUT',reason:'verification_deadline'};
  }
  if (Object.hasOwn(errors,error?.code)) return {code:error.code};
  if (stage==='model'&&(error?.upstreamStatus||['network','interrupted'].includes(error?.type))) {
    return {code:'VERIFICATION_PROVIDER_ERROR'};
  }
  return {code:'VERIFICATION_INTERNAL_ERROR'};
}

function diagnosticStack(error) {
  // The first stack line contains the exception message. Remote error text and
  // raw stack paths may contain a prompt, credentials, or private paths.
  return typeof error?.stack==='string'?error.stack.split('\n').slice(1,10)
    .map(line=>{
      const frame=line.match(/(?:^|[\\/])([\w.-]+\.m?js):(\d+):(\d+)\)?$/u);
      return diagnosticFiles.has(frame?.[1])?frame.slice(1).join(':'):null;
    })
    .filter(Boolean):[];
}

export async function verifySources({
  draft,records,requestId,cancelSignal,requestSignal,timeoutMs,local,window,outputLimit,
  unavailable=0,required,build,send,review,evaluate,measure=operation=>operation(),
  log=entry=>console.log(JSON.stringify(entry)),diagnostics=process.env.DABI_VERIFICATION_DIAGNOSTICS==='1'
}) {
  if (!required) return {findings:[],usesEvidence:false,state:'not_needed'};
  const id='verify-'+randomUUID();
  const started=performance.now();
  const deadline=AbortSignal.timeout(timeoutMs);
  const signal=AbortSignal.any([requestSignal,deadline]);
  const findings=[];
  let stage='prepare', claims=0, missing=0, unmatched=0, batches=0, usedEvidence=false, sourceCount=0;
  let issue;
  const detailed=problem=>problem?{code:problem.code,error:errors[problem.code]}:{};
  const record=(state,detail={})=>send(id,'verify',statusFor[state],detail);
  const finish=(state,detail={})=>{
    const items=[
      'Передано прочитанных источников: '+sourceCount,
      'Утверждений рассмотрено: '+claims,
      ...(unavailable?['Недоступны или не прочитаны: '+unavailable]:[]),
      ...(detail.omitted?['Охват ограничен объёмом черновика или контекста.']:[])
    ];
    record(state,{items,...detailed(issue)});
    const event={event:'research.verification',requestId,verificationId:id,state,stage,
      durationMs:Math.round(performance.now()-started),sources:sourceCount,availableSources:records.length,
      unavailableSources:unavailable,claims,batches,
      ...(issue?{code:issue.code,exception:issue.exception,message:issue.message,reason:issue.reason,
        upstreamStatus:issue.upstreamStatus,...(diagnostics&&issue.error?{stack:diagnosticStack(issue.error)}:{})}:{})};
    log(event);
    return {findings,usesEvidence:usedEvidence||state!=='completed',state,code:issue?.code};
  };
  record('pending');
  try {
    signal.throwIfAborted();
    if (!records.length||!draft.trim()) return finish('partial');
    record('running');
    const output=Math.min(local?1200:1500,Math.floor(window/3),outputLimit||Infinity);
    const maxClaims=output<750?2:4;
    const maxWidth=Math.max(240,Math.min(local?2600:4200,Math.floor((window-output)*.65)));
    const {parts,omitted}=splitDraft(draft,maxWidth);
    let partial=omitted||unavailable>0;
    const offeredIds=new Set();
    for (const part of parts) {
      signal.throwIfAborted();
      stage='prepare';
      const batch=fitBatch(part,records,(data,tokens)=>build(data,tokens,maxClaims),output,window);
      if (!batch) throw problem('VERIFICATION_CONTEXT_LIMIT','Черновик и выдержки не помещаются в доступный контекст.');
      for (const row of batch.rows) offeredIds.add(row.reference);
      sourceCount=offeredIds.size;
      partial ||= batch.rows.length<records.length;
      stage='model';
      let response=await measure(()=>review(batch.request,signal));
      signal.throwIfAborted();
      stage='parse';
      const allowed=new Map(batch.rows.map(row=>[row.reference,row]));
      let parsed;
      try {parsed=parseReport(response,part,allowed,maxClaims);}
      catch(error){
        if(response.finishReason!=='length'||batches||error.code!=='VERIFICATION_PARSE_ERROR')throw error;
        signal.throwIfAborted();
        stage='model';
        response=await measure(()=>review(build({draft:part,sources:batch.rows},output,1),signal));
        signal.throwIfAborted();stage='parse';
        parsed=parseReport(response,part,allowed,1);partial=true;
      }
      claims+=parsed.report.claims.length;
      missing+=parsed.missing;
      unmatched+=parsed.unmatched;
      partial ||= parsed.truncated||parsed.invalid>0||parsed.overflow||parsed.unmatched>0||!parsed.report.claims.length;
      stage='evaluate';
      const assessed=evaluate(parsed.report,batch.rows);
      findings.push(...assessed);
      usedEvidence ||= parsed.report.usesEvidence!==false;
      partial ||= assessed.some(row=>!row.supportedBy);
      batches++;
    }
    if (missing) issue={code:'VERIFICATION_SOURCE_MISSING',message:errors.VERIFICATION_SOURCE_MISSING};
    return finish(partial||missing||unmatched?'partial':'completed',{omitted});
  } catch (error) {
    if (error?.taskReason) {
      finish('cancelled');
      throw error;
    }
    const classified=classify(error,stage,cancelSignal,requestSignal,deadline);
    const code=classified.code;
    const safe=Object.hasOwn(errors,error?.code);
    issue={...classified,error,exception:allowedNames.has(error?.name)?error.name:'Error',
      message:safe?error.message:errors[code],...(Number.isInteger(error?.upstreamStatus)?{upstreamStatus:error.upstreamStatus}:{})};
    if (code==='VERIFICATION_ABORTED') {
      finish('cancelled');
      throw error;
    }
    return finish(batches?'partial':'failed');
  }
}
