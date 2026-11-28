import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {storedSources} from '../src/evidence.mjs';

const baseline=process.env.DABI_VERIFY_TEST_BASELINE==='1';
const slow=process.env.DABI_VERIFY_TEST_SLOW==='1';
const short='Какие сейчас баннеры в Honkai: Star Rail?';
const long='Найди подробные сборки Ахи, Серебряного Волка 999 уровня, Яо Гуан и Жемчуг. Укажи реликвии, планарки, характеристики и конусы для F2P и P2W';
const sentence='Расписание содержит 18 событий';
const detail='Открытая публикация описывает условия работы, актуальные сведения, планируемые обновления, специальные требования и проверяемые сроки участия.';
const historical=storedSources([{url:'https://example.org/archive',title:'Архив',excerpt:sentence+' '+detail,readStatus:'read'}]);
const longDraft=Array.from({length:23},(_,index)=>{
  const hero=['Аха','Серебряный Волк','Яо Гуан','Жемчуг'][index%4];
  return 'Материалы о персонаже '+hero+'. '+detail+' Сборки рассматривают конусы, реликвии, планарные украшения и характеристики в разных условиях.';
}).join('\n');
const isReview=body=>body.messages[0]?.content.startsWith('Проверь утверждения');
const isData=message=>message.content?.startsWith('Материалы для сверки');
const start=server=>new Promise((resolve,reject)=>{
  server.once('error',reject);
  server.listen(0,'127.0.0.1',()=>resolve(server.address().port));
});
function json(res,data,status=200) {
  if (res.destroyed) return;
  res.writeHead(status,{'Content-Type':'application/json'});
  res.end(JSON.stringify(data));
}

async function fixture(t) {
  let mode='ok', lookups=[],rounds=[], verifyClosed, inSearch=0, peak=0, logs='', checks=0;
  const now=new Date().toLocaleDateString('en-CA');
  const backend=createServer(async(req,res)=>{
    if(/^\/(?:case-[\w-]+\/)?search\?/u.test(req.url)){
      const query=new URL(req.url,'http://127.0.0.1').searchParams.get('q');
      lookups.push(query);
      peak=Math.max(peak,++inSearch);
      await delay(30);
      inSearch--;
      const status=mode==='partial'?['good','403','timeout']:mode==='unreadable'?['403','timeout']:['good'];
      return json(res,{results:status.map(page=>({url:'https://example.org/'+page,title:'Honkai Star Rail баннеры события сборки',content:detail}))});
    }
    if(req.url==='/api/show')return json(res,{capabilities:['completion','tools']});
    const api=req.url==='/v1/chat/completions';
    if(req.url!=='/api/chat'&&!api)return json(res,{models:[]});
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);
    rounds.push(body);
    const reply=(content,done_reason)=>json(res,api?{choices:[{message:{role:'assistant',content},finish_reason:done_reason||'stop'}]}:
      {message:{role:'assistant',content},done_reason,done:true});
    if(isReview(body)){
      checks++;
      const block=body.messages.find(isData).content;
      const data=JSON.parse(block.slice(block.indexOf('\n')+1));
      if (mode==='cancel') {
        res.once('close',()=>verifyClosed?.());
        await delay(400,undefined);
      }
      if (mode==='slow') await delay(31_000);
      if (mode==='empty') return reply('');
      if (mode==='length') return reply('{"claims":[','length');
      if (mode==='schema') return reply('{"usesEvidence":false,"claims":"bad"}');
      if (mode==='no-claims') return reply('{"usesEvidence":false,"claims":[]}');
      if (mode==='partial-then-bad'&&checks>1) return reply('{"claims":[','length');
      if (mode==='provider') return json(res,{error:'Bearer secret-fixture private-payload-from-provider'},500);
      const text=data.draft.startsWith(sentence)?sentence:
        data.draft.split('\n').find(line=>line.startsWith('Материалы о персонаже'))?.split('. ')[0];
      if (!text) return reply('{"claims":[]}');
      const reference=mode==='missing'?'S01234567':mode==='uppercase'?data.sources[0].reference.toUpperCase():data.sources[0].reference;
      return reply(JSON.stringify({claims:[{text,status:'supported',sources:[{reference,...(text===sentence?{quote:sentence}:{})}],
        state:text===sentence?'current':'fact',eventDate:now}]}));
    }
    const last=body.messages.at(-1);
    const tools=body.tools?.some(tool=>tool.function.name==='web_search');
    if (last?.content==='Привет, как дела?') return reply('Всё хорошо, спасибо!');
    const hasResult=body.messages.some(m=>m.role==='tool'||m.content?.startsWith('Результаты поиска'));
    if(tools&&!hasResult&&['off','casual'].every(x=>x!==mode)) {
      const args={queries:mode==='budget'?['Honkai Star Rail баннеры']:['Honkai Star Rail баннеры','Honkai Star Rail сборки']};
      const call={function:{name:'web_search',arguments:api?JSON.stringify(args):args}};
      return json(res,api?{choices:[{message:{role:'assistant',tool_calls:[{...call,id:'api-fixture-call',type:'function'}]},finish_reason:'tool_calls'}]}:
        {message:{tool_calls:[call]},done:true});
    }
    if (mode==='long'||mode==='partial-then-bad') return reply(longDraft);
    return reply(sentence+'.');
  });
  const [endpoint,reservation]=await Promise.all([start(backend),Promise.resolve(createServer())]);
  const port=await start(reservation);
  await new Promise(resolve=>reservation.close(resolve));
  const cwd=await mkdtemp(join(tmpdir(),'dabi-verification-'));
  let child;
  t.after(async()=>{
    if(child&&child.exitCode===null&&child.signalCode===null){
      const stopped=once(child,'exit');
      child.kill();
      await stopped;
    }
    backend.closeAllConnections();
    backend.close();
    await rm(cwd,{recursive:true,force:true});
  });
  await Promise.all(['server.mjs','src','prompts'].map(name=>cp(new URL('../'+name,import.meta.url),join(cwd,name),{recursive:true})));
  const reader=join(cwd,'src','reader.mjs');
  const original=await readFile(reader,'utf8');
  // Only the temporary test copy gains a reader fixture. Production URL and address validation stay intact.
  const hook='const fetcher=options.fetcher||fetchPublicPage;';
  assert.ok(original.includes(hook));
  await writeFile(reader,original.replace(hook,`const fetcher=options.fetcher||async function(url,signal) {
    if(url.endsWith('/403')) throw Error('HTTP 403');
    if(url.endsWith('/timeout')) { await new Promise(resolve=>setTimeout(resolve,100)); signal.throwIfAborted(); }
    const date=new Date().toLocaleDateString('en-CA');
    const body='<article><p>'+ ${JSON.stringify(sentence+' '+detail)} +'</p><script type="application/ld+json">'+JSON.stringify({datePublished:date})+'</script></article>';
    return {type:'text/html',body};
  };`).replace('options.budgetMs??4800','Math.min(options.budgetMs??4800,65)'));
  await mkdir(join(cwd,'data'));
  const config={ollamaUrl:'http://127.0.0.1:'+endpoint,providers:[{id:'verification-api',name:'Fixture',
    baseUrl:'http://127.0.0.1:'+endpoint+'/v1',apiKey:'secret-fixture',timeoutSeconds:75}],systemPrompt:'',
    search:{enabled:true,readPages:true,adapter:'searxng',url:'http://127.0.0.1:'+endpoint,language:'all',maxResults:5,maxQueries:2}};
  await writeFile(join(cwd,'data','config.json'),JSON.stringify(config));
  const base='http://127.0.0.1:'+port;
  child=spawn(process.execPath,['server.mjs'],{cwd,env:{...process.env,PORT:String(port),DABI_VERIFICATION_DIAGNOSTICS:'1'},stdio:['ignore','pipe','pipe']});
  let stderr='';
  child.stdout.on('data',chunk=>logs+=chunk);
  child.stderr.on('data',chunk=>stderr+=chunk);
  for(let attempt=0;attempt<70;attempt++){
    try{if((await fetch(base+'/api/config')).ok)break;}catch{}
    assert.ok(attempt<69,stderr);
    await delay(35);
  }
  async function ask(question,{scenario='ok',withHistory=false,searchMode='auto',limit=2,signal,api=false}={}){
    mode=scenario;lookups=[];rounds=[];peak=0;checks=0;
    const preferences=await fetch(base+'/api/preferences',{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({search:{...config.search,url:config.search.url+'/case-'+scenario,maxQueries:limit}})});
    assert.ok(preferences.ok);
    const messages=withHistory?[{role:'user',content:'Найди архив'},{role:'assistant',content:'Архив найден',sources:historical}]:[];
    messages.push({role:'user',content:question});
    return fetch(base+'/api/chat',{method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({kind:api?'api':'ollama',...(api?{providerId:'verification-api'}:{}),model:'verification-mock',searchMode,messages})});
  }
  return {ask,logs:()=>logs,lookups:()=>lookups,rounds:()=>rounds,peak:()=>peak,whenClosed:()=>new Promise(resolve=>verifyClosed=resolve)};
}
async function packets(response){
  assert.ok(response.ok,await response.clone().text());
  return (await response.text()).trim().split('\n').map(line=>JSON.parse(line));
}
const reviewEvents=events=>events.filter(packet=>packet.event?.kind==='verify').map(packet=>packet.event);

if (baseline) test('baseline reproduces spurious chat verification, invalid JSON, and optional 30s verification timeout',{timeout:50_000},async t=>{
  const f=await fixture(t);
  const casual=await packets(await f.ask('Привет, как дела?',{withHistory:true,scenario:'empty',searchMode:'off'}));
  assert.ok(reviewEvents(casual).some(e=>e.state==='error'&&e.error==='Действие прервано.'));
  const malformed=await packets(await f.ask(short,{scenario:'length'}));
  assert.ok(reviewEvents(malformed).some(e=>e.state==='error'&&e.error==='Действие прервано.'));
  const malformedWarning=malformed.find(e=>e.type==='warning'&&e.text==='Проверка утверждений не завершилась.');
  assert.ok(malformedWarning);
  if(slow){
    const started=performance.now();
    const delayed=await packets(await f.ask(long,{scenario:'slow'}));
    assert.ok(performance.now()-started>=29_500);
    assert.deepEqual(delayed.find(e=>e.type==='warning'&&e.text===malformedWarning.text),malformedWarning);
    assert.ok(reviewEvents(delayed).some(e=>e.state==='error'&&e.error==='Действие прервано.'));
  }
});

if (!baseline) {
  test('A/B: regular chat with sources in history skips the checker, a fresh short search still completes',async t=>{
    const f=await fixture(t);
    const casual=await packets(await f.ask('Привет, как дела?',{scenario:'empty',withHistory:true}));
    assert.equal(reviewEvents(casual).length,0);
    assert.equal(f.lookups().length,0);
    assert.ok(!f.rounds().some(isReview));
    const result=await packets(await f.ask(short));
    assert.deepEqual(reviewEvents(result).map(row=>row.state),['waiting','running','completed']);
    assert.ok(result.some(p=>p.type==='verified_claims'));
    assert.ok(f.rounds().filter(isReview).length===1);
    assert.match(result.find(p=>p.type==='validated_output').text,/18 событий/);
  });

  test('C/G: complex query fits several bounded checks; phases finish only after their dependencies',async t=>{
    const f=await fixture(t);
    const result=await packets(await f.ask(long,{scenario:'long'}));
    const calls=f.rounds().filter(isReview);
    assert.ok(calls.length>=2&&calls.length<=3,JSON.stringify(result));
    for (const call of calls) {
      assert.notEqual(call.messages.find(isData).role,'user');
      assert.equal(call.messages[1].content,long);
      assert.ok(call.options.num_predict<=1500);
    }
    assert.equal(f.peak(),1);
    const position=(kind,state)=>result.findIndex(p=>p.event?.kind===kind&&p.event?.state===state);
    assert.ok(position('search_batch','running')>=0);
    assert.ok(position('search_batch','completed')<position('read_pages','running'));
    assert.ok(result.findLastIndex(p=>p.event?.kind==='answer'&&p.event.state==='completed')<position('verify','running'));
    assert.ok(result.findLastIndex(p=>p.event?.kind==='verify')<result.findIndex(p=>p.type==='done'));
    assert.ok(['completed','partial'].includes(reviewEvents(result).at(-1).state));
    assert.ok(!reviewEvents(result).some(row=>['error','cancelled'].includes(row.state)));
  });

  test('D/E: 403 and timeout preserve good evidence, and the checker works when web budget is exhausted',async t=>{
    const f=await fixture(t);
    const partial=await packets(await f.ask(short,{scenario:'partial'}));
    assert.ok(partial.some(p=>p.type==='sources'&&p.items.some(row=>row.readStatus==='unavailable')));
    assert.ok(partial.some(p=>p.type==='sources'&&p.items.some(row=>row.readStatus==='timeout')));
    assert.equal(reviewEvents(partial).at(-1).state,'partial');
    assert.ok(partial.some(p=>p.type==='verified_claims'));
    const limited=await packets(await f.ask(short,{scenario:'budget',limit:1}));
    assert.equal(f.lookups().length,1);
    assert.ok(limited.some(p=>p.type==='search_budget'&&p.remaining===0));
    assert.equal(reviewEvents(limited).at(-1).state,'completed');
  });

  test('F: closing the client while verification runs cancels the in-flight model and is logged separately',async t=>{
    const f=await fixture(t), closed=f.whenClosed(), controller=new AbortController();
    const started=await f.ask(short,{scenario:'cancel',signal:controller.signal});
    const reader=started.body.getReader();
    let buffer='';
    while(true){
      const {value,done}=await reader.read();
      assert.ok(!done,'verification did not start');
      buffer+=Buffer.from(value).toString();
      if(f.rounds().some(isReview))break;
      if(buffer.includes('"kind":"verify","state":"running"')){
        for(let attempt=0;attempt<30&&!f.rounds().some(isReview);attempt++) await delay(10);
        break;
      }
    }
    assert.ok(f.rounds().some(isReview));
    controller.abort();
    await closed;
    for(let attempt=0;attempt<30&&!f.logs().includes('VERIFICATION_ABORTED');attempt++) await delay(10);
    const log=f.logs().split('\n').find(line=>line.includes('VERIFICATION_ABORTED'));
    assert.equal(JSON.parse(log).state,'cancelled');
    assert.equal(JSON.parse(log).reason,'client_disconnected');
    assert.doesNotMatch(f.logs(),/VERIFICATION_INTERNAL_ERROR/);
  });

  test('H: empty, truncated, or schema-invalid checker reports expose precise parse errors',async t=>{
    const f=await fixture(t);
    for(const scenario of ['empty','length','schema']){
      const response=await packets(await f.ask(short,{scenario}));
      assert.deepEqual(reviewEvents(response).map(row=>row.state),['waiting','running','error']);
      assert.equal(reviewEvents(response).at(-1).code,'VERIFICATION_PARSE_ERROR');
      const metrics=response.filter(row=>row.type==='metrics').at(-1);
      assert.equal(metrics.issues.VERIFICATION_PARSE_ERROR,1);
      assert.ok(metrics.phases.verify>0);
      const firstFragment=response.findIndex(row=>row.type==='metrics'&&Number.isFinite(row.firstProviderMs));
      assert.ok(firstFragment>=0&&firstFragment<response.findIndex(row=>row.type==='validated_output'));
      assert.match(response.find(p=>p.type==='validated_output').text,/18 событий/);
      assert.ok(!response.some(p=>p.type==='verified_claims'));
      assert.equal(f.rounds().filter(isReview).length,scenario==='length'?2:1);
    }
    const entries=f.logs().split('\n').filter(line=>line.includes('VERIFICATION_PARSE_ERROR')).map(line=>JSON.parse(line));
    assert.equal(entries.length,3);
    assert.equal(new Set(entries.map(e=>e.requestId)).size,3);
    assert.ok(entries.every(e=>e.state==='failed'&&e.stage==='parse'&&e.durationMs>=0&&e.sources===1&&e.stack.length));
  });

  test('missing references and provider errors keep their own codes, upstream text is excluded from logs',async t=>{
    const f=await fixture(t);
    const missing=await packets(await f.ask(short,{scenario:'missing'}));
    assert.equal(reviewEvents(missing).at(-1).state,'partial');
    assert.equal(reviewEvents(missing).at(-1).code,'VERIFICATION_SOURCE_MISSING');
    assert.ok(!missing.some(p=>p.type==='verified_claims'));
    const normalized=await packets(await f.ask(short,{scenario:'uppercase'}));
    assert.equal(reviewEvents(normalized).at(-1).state,'completed');
    assert.ok(normalized.some(p=>p.type==='verified_claims'));
    const failed=await packets(await f.ask(short,{scenario:'provider'}));
    assert.equal(reviewEvents(failed).at(-1).state,'error');
    assert.equal(reviewEvents(failed).at(-1).code,'VERIFICATION_PROVIDER_ERROR');
    assert.doesNotMatch(f.logs(),/secret-fixture|private-payload-from-provider/);
  });

  test('the same verifier applies to an OpenAI-compatible model, including finish_reason=length',async t=>{
    const f=await fixture(t);
    const ok=await packets(await f.ask(short,{api:true}));
    assert.equal(reviewEvents(ok).at(-1).state,'completed');
    assert.ok(ok.some(p=>p.type==='verified_claims'));
    const bad=await packets(await f.ask(short,{api:true,scenario:'length'}));
    assert.equal(reviewEvents(bad).at(-1).code,'VERIFICATION_PARSE_ERROR');
    assert.equal(f.rounds().filter(isReview).length,2);
  });

  test('local and overall deadlines are distinguished from a request cancellation',async ()=>{
    const {verifySources}=await import('../src/source-verification.mjs');
    for(const reason of ['verification_deadline','request_deadline']){
      const cancel=new AbortController(), logs=[], events=[];
      const overall=reason==='request_deadline'?AbortSignal.timeout(10):cancel.signal;
      const result=await verifySources({draft:sentence,records:[{reference:'S01234567',excerpt:sentence}],
        required:true,local:true,window:4096,timeoutMs:reason==='request_deadline'?500:10,requestId:'testing-timeout',
        cancelSignal:cancel.signal,requestSignal:overall,
        build:({draft,sources})=>({messages:[{role:'assistant',content:JSON.stringify({draft,sources})}]}),
        review:async (payload,signal)=>delay(100,undefined,{signal}),
        evaluate:()=>[],send:(id,kind,state,event)=>events.push({state,...event}),log:event=>logs.push(event)
      });
      assert.equal(result.state,'failed');
      assert.equal(events.at(-1).code,'VERIFICATION_TIMEOUT');
      assert.equal(logs.at(-1).reason,reason);
    }
  });
  test('no readable sources, no claims, and a later corrupt batch preserve the correct partial outcome',async t=>{
    const f=await fixture(t);
    const unreadable=await packets(await f.ask(short,{scenario:'unreadable'}));
    assert.deepEqual(reviewEvents(unreadable).map(row=>row.state),['waiting','partial']);
    assert.ok(!f.rounds().some(isReview));
    const noClaims=await packets(await f.ask(short,{scenario:'no-claims'}));
    assert.equal(reviewEvents(noClaims).at(-1).state,'partial');
    assert.ok(!reviewEvents(noClaims).at(-1).code);
    const brokenBatch=await packets(await f.ask(long,{scenario:'partial-then-bad'}));
    assert.equal(reviewEvents(brokenBatch).at(-1).state,'partial');
    assert.equal(reviewEvents(brokenBatch).at(-1).code,'VERIFICATION_PARSE_ERROR');
    assert.ok(brokenBatch.some(p=>p.type==='verified_claims'));
    assert.equal(f.rounds().filter(isReview).length,2);
  });
  if(slow) test('slow verification returns successfully after a reply beyond the previous 30s cutoff',{timeout:45_000},async t=>{
    const f=await fixture(t);
    const started=performance.now();
    const events=await packets(await f.ask(long,{scenario:'slow'}));
    assert.ok(performance.now()-started>=30_000);
    assert.equal(reviewEvents(events).at(-1).state,'completed');
    assert.ok(events.some(p=>p.type==='verified_claims'));
  });
}
