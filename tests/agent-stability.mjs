import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {createSearchService} from '../src/search.mjs';
import {createDiagnostics,diagnosticFailure} from '../src/diagnostics.mjs';
import {estimateTokens} from '../src/context-manager.mjs';
import {createAdaptiveContext} from '../src/adaptive-context.mjs';
import {toolMarkupFilter} from '../src/model-protocol.mjs';
import {verifySources} from '../src/source-verification.mjs';
import {pageExcerpt,readSearchPagesFast} from '../src/reader.mjs';

const settings={enabled:true,adapter:'searxng',url:'http://localhost:8080',maxResults:5};
const sample={title:'Node.js Stream API',url:'https://nodejs.org/api/stream.html',content:'Stream API reference',engine:'bing'};
const failed=[['duckduckgo','CAPTCHA'],['google cse','too many requests'],['wikipedia','invalid general.contact_url config']];

test('search distinguishes unavailable, partial, unrelated and genuine empty outcomes',async()=>{
  let now=500000,calls=0,mode='failed';
  const service=createSearchService({clock:()=>now,pause:async()=>{},fetcher:async()=>{
    calls++;
    return Response.json({results:['partial','ok'].includes(mode)?[sample]:[],unresponsive_engines:['failed','partial'].includes(mode)?failed:[]});
  }});
  const failure=await service.search(settings,'Node.js stream');
  assert.equal(failure.status,'failed');assert.equal(failure.error.code,'SEARCH_PROVIDER_UNAVAILABLE');
  assert.deepEqual(failure.providers.map(e=>e.code),['CAPTCHA_REQUIRED','RATE_LIMIT','ENGINE_CONFIGURATION']);
  assert.equal((await service.search(settings,'another query')).blocked,true);
  assert.equal(calls,1);
  now+=200000;assert.equal(service.health(settings).status,'recovering');mode='partial';
  const good=await service.search(settings,'Node.js stream');assert.equal(good.status,'partial');assert.equal(good.items.length,1);
  assert.ok((await service.search(settings,'NODE.JS   stream')).cached);assert.equal(calls,2);
  mode='empty';now+=200000;
  assert.equal((await service.search(settings,'not found')).status,'empty');
  now+=200000;mode='ok';assert.equal((await service.search(settings,'unknown data')).status,'empty');
});

test('search respects HTTP Retry-After, rejects forbidden responses and retries a timeout at most once',async()=>{
  let now=200000,calls=0,mode=429;
  const service=createSearchService({clock:()=>now,pause:async()=>{},fetcher:async()=>{
    calls++;
    if(mode==='timeout')throw new DOMException('deliberate fixture','TimeoutError');
    if(mode===200)return Response.json({results:[sample]});
    return new Response(null,{status:mode,headers:mode===429?{'Retry-After':'180'}:{}});
  }});
  const limited=await service.search(settings,'Node.js stream');
  assert.equal(limited.error.code,'SEARCH_RATE_LIMIT');assert.equal(limited.retryAt,now+180000);
  now+=179999;assert.ok((await service.search(settings,'other')).blocked);assert.equal(calls,1);
  now+=1;mode=403;assert.equal((await service.search(settings,'other')).error.code,'SEARCH_ACCESS_DENIED');assert.equal(calls,2);
  now+=180000;mode='timeout';assert.equal((await service.search(settings,'other')).error.code,'SEARCH_TIMEOUT');assert.equal(calls,4);
  now+=30000;mode=200;assert.equal((await service.search(settings,'Node.js stream')).status,'ok');assert.equal(calls,5);
});

test('query fallback uses an observed healthy configured engine and preserves the original engine failures',async()=>{
  const engines=[];
  const service=createSearchService({pause:async()=>{},fetcher:async url=>{
    engines.push(url.searchParams.get('engines'));
    return Response.json({results:[sample],unresponsive_engines:engines.length===1?failed:[]});
  }});
  assert.equal((await service.search(settings,'Node.js stream API')).status,'partial');
  const fallback=await service.search(settings,'Node stream documentation');
  assert.deepEqual(engines,[null,'bing']);
  assert.equal(fallback.status,'partial');assert.ok(fallback.providers.some(item=>item.code==='CAPTCHA_REQUIRED'));
});

test('ranking stays topical across a bilingual 12-scenario search matrix',async()=>{
  const cases=[
    ['Honkai Star Rail Эон Аха версия 4.7','Honkai Star Rail Эон Аха версия 4.7','https://example.org/game'],
    ['new local language models releases','New local language models release notes','https://example.org/ai'],
    ['site:nodejs.org Node.js stream pipeline','Node.js stream pipeline','https://nodejs.org/api/stream.html'],
    ['сегодня Новости искусственного интеллекта','Сегодня новости искусственного интеллекта','https://example.org/news'],
    ['quantum computer basics','Quantum computer basics','https://example.org/science'],
    ['метод контурных токов','Метод контурных токов','https://example.org/education'],
    ['RTX 3060 12GB RTX 4060 Ti 16GB','RTX 3060 12GB vs RTX 4060 Ti 16GB','https://example.org/hardware'],
    ['RAG context management','RAG and context management','https://example.org/research'],
    ['SearXNG API documentation','SearXNG API documentation','https://docs.searxng.org/dev/search_api.html'],
    ['сборки Ахалюксы',null,null],['Zevran-Lattice-991 model',null,null],
    ['Vektor-51 memory capacity','Vektor-51 memory capacity', 'https://example.org/specification']
  ];
  const indexed=new Map(cases.map(row=>[row[0],row]));
  const service=createSearchService({pause:async()=>{},fetcher:async url=>{
    const row=indexed.get(url.searchParams.get('q'));
    return Response.json({results:[{title:'Travel notes',url:'https://example.org/travel'},...(row[1]?[{title:row[1],url:row[2]}]:[]),
      ...(row[0].startsWith('Vektor')?[{title:'Vektor-51 memory capacity alternative specification',url:'https://example.net/specification'}]:[])]});
  }});
  for(const [query,title,url] of cases){
    const result=await service.search(settings,query,undefined,{freshnessDays:query.startsWith('сегодня')?1:0});
    assert.equal(result.status,title?'ok':'empty',query);
    assert.equal(result.items[0]?.url,url||undefined,query);
    if(query.startsWith('Vektor'))assert.equal(result.items.length,2);
  }
});

test('diagnostic history restores component recovery and strips raw upstream details',async()=>{
  let saved;
  const log=createDiagnostics([],{write:async events=>{saved=JSON.parse(JSON.stringify(events));}});
  const secret='secret-fixture-token';
  log.report({component:'search',operation:'query',code:'SEARCH_RATE_LIMIT',severity:'unavailable',httpStatus:429,
    providers:[{name:'Google CSE',code:'RATE_LIMIT'}],requestId:'req-1',chatId:'chat-2',error:Error(secret),raw:secret});
  assert.equal(log.snapshot().status,'warning');
  assert.equal(log.snapshot().components.find(item=>item.id==='search').status,'unavailable');
  log.report({component:'workspace',operation:'patch',code:'WORKSPACE_VERSION_CONFLICT',severity:'error'});
  assert.equal(log.snapshot().components.find(item=>item.id==='workspace').status,'unknown');
  log.report({component:'search',operation:'query',code:'SEARCH_RESPONDED',severity:'ok'});
  await log.flushed();
  const restored=createDiagnostics(saved).snapshot();
  const limited=restored.history.find(item=>item.code==='SEARCH_RATE_LIMIT');
  assert.equal(restored.status,'ok');assert.equal(limited.details.httpStatus,429);
  assert.equal(limited.details.providers[0].name,'Google CSE');
  assert.doesNotMatch(JSON.stringify(restored),new RegExp(secret));
  assert.equal(diagnosticFailure({type:'network'}).code,'CONNECTION_UNAVAILABLE');
  assert.deepEqual(diagnosticFailure({code:'ENOSPC'}),{code:'FILESYSTEM_FULL',reason:'ENOSPC',httpStatus:undefined,retryable:false});
});

test('during research, earlier evidence shrinks while native call IDs and private tool results survive',async()=>{
  const web={role:'assistant',tool_calls:[{function:{name:'web_search'}}]};
  const workspace={role:'assistant',tool_calls:[{function:{name:'workspace_read'}}]};
  const first={role:'tool',tool_call_id:'first',content:JSON.stringify({ok:true,sources:[{reference:'S12345678',title:'Guide',excerpt:'reference text '.repeat(200)}]})};
  const privateResult={role:'tool',tool_call_id:'private',content:'private data '.repeat(200)};
  const recent={...first,tool_call_id:'recent'};
  const history=[{role:'system',content:'Preserve permissions'},{role:'user',content:'Goal'},web,first,workspace,privateResult,web,recent];
  const outcome=await createAdaptiveContext()(history,[],{window:8192,output:512});
  assert.equal(outcome.compacted,2);assert.ok(estimateTokens(outcome.messages)<estimateTokens(history)*.8);
  assert.equal(outcome.messages[3].tool_call_id,'first');
  assert.equal(JSON.parse(outcome.messages[3].content).sources[0].reference,'S12345678');
  assert.equal(outcome.messages[0],history[0]);assert.equal(outcome.messages[5].tool_call_id,'private');
  assert.match(outcome.messages[5].content,/private data/);assert.equal(outcome.messages[7],recent);
  assert.ok(JSON.parse(first.content).sources[0].excerpt.length>2000);
});

test('stream suppresses internal calls across fragments and preserves fenced markup requested as code',()=>{
  let visible='';const filter=toolMarkupFilter(piece=>{visible+=piece;});
  for(const chunk of ['hello <tool_','call>{"name":"web_search"}</tool_ca','ll>\n``','`xml\n<tool_call>sample</tool_call>\n```'])filter.push(chunk);
  assert.ok(filter.finish());assert.equal(visible,'hello \n```xml\n<tool_call>sample</tool_call>\n```');
  const json=toolMarkupFilter(piece=>{visible+=piece;},{toolNames:['web_search']});
  json.push('{"name":"web_');json.push('search","arguments":{"q":"sample"}}');
  assert.equal(json.finish(),true);assert.doesNotMatch(visible,/"arguments"/);
});

test('verification salvages complete claims in a truncated response and ignores invalid sibling claims',async()=>{
  const first={text:'The event happened on Friday.',status:'supported',sources:[{reference:'S12345678',quote:'on Friday'}]};
  const run=async response=>{
    const signal=new AbortController().signal, events=[];
    const result=await verifySources({draft:first.text,records:[{reference:'S12345678',excerpt:'It happened on Friday.'.repeat(20)}],
      cancelSignal:signal,requestSignal:signal,timeoutMs:1500,local:true,window:8192,required:true,
      build:data=>({messages:[{role:'system',content:JSON.stringify(data)}]}),review:async()=>response,
      evaluate:report=>report.claims.map(row=>({...row,supportedBy:row.sources[0]?.reference})),send:(...e)=>events.push(e),log:()=>{}});
    assert.equal(events.at(-1)[2],'partial');return result;
  };
  const truncated=await run({finishReason:'length',content:'{"claims":['+JSON.stringify(first)+',{"text":"next fact'});
  assert.equal(truncated.findings[0].supportedBy,'S12345678');
  const mixed=await run({finishReason:'stop',content:JSON.stringify({claims:[first,{status:'invalid'}]})});
  assert.equal(mixed.findings.length,1);
});

test('page reading saves usable text apart from the prompt and rejects a 200 CAPTCHA interstitial',async()=>{
  const long=Array.from({length:100},(_,i)=>'Entry '+i+' contains general background details about the published scale.').join('\n');
  const target='Section temperature calibration explains why the sensor needs a separate baseline.';
  const archive=new Map();
  const pages=await readSearchPagesFast([{url:'https://example.org/content',query:'published scale'},
    {url:'https://example.org/blocked',query:'published scale'}],undefined,2,{minRead:Infinity,
    fetcher:async url=>({type:'text/plain',body:url.endsWith('blocked')?'Just a moment\n'+long:long+'\n'+target}),
    onText:(url,text)=>archive.set(url,text)});
  assert.deepEqual(pages.map(page=>page.readStatus),['read','unavailable']);
  assert.equal(archive.size,1);assert.ok(archive.get(pages[0].url).length>pages[0].excerpt.length);
  assert.match(pageExcerpt(archive.get(pages[0].url),'temperature calibration'),/sensor needs/);
});

test('chat sends the search failure to the model, preserves a final answer and exposes component status', {timeout:15000},async t=>{
  const models=[];
  let searches=0,answers=0;
  const backend=createServer(async(req,res)=>{
    const json=obj=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(obj));};
    if(req.url.startsWith('/search?')){searches++;return json({results:[],unresponsive_engines:failed});}
    if(req.url==='/api/show')return json({capabilities:['completion','tools','thinking'],thinking:{values:[false,true]}});
    if(req.url!=='/api/chat')return json({models:[]});
    const chunks=[];for await(const data of req)chunks.push(data);
    const payload=JSON.parse(Buffer.concat(chunks));models.push(payload);
    res.setHeader('Content-Type','application/x-ndjson');
    if(payload.stream===false)return res.end(JSON.stringify({message:{content:'{"search":true,"queries":["Node.js потоки"],"purpose":"Документация"}'},done:true}));
    if(++answers===1){
      res.end(JSON.stringify({message:{content:'<tool_call>{"tool":"web_search"}</tool_call>'},done:true,done_reason:'length'})+'\n');
      return;
    }
    res.end(JSON.stringify({message:{content:'Поиск временно недоступен. Данных для подтверждения нет.'},done:true,done_reason:'stop'})+'\n');
  });
  await new Promise(resolve=>backend.listen(0,'127.0.0.1',resolve));
  const upstream='http://127.0.0.1:'+backend.address().port;
  const probe=createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const root=await mkdtemp(join(tmpdir(),'dabi-status-'));let app;
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){const exit=once(app,'exit');app.kill();await exit;}
    backend.closeAllConnections();await new Promise(resolve=>backend.close(resolve));await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:150});});
  for(const file of ['server.mjs','src','prompts'])await cp(new URL('../'+file,import.meta.url),join(root,file),{recursive:true});
  await mkdir(join(root,'data'));
  await writeFile(join(root,'data','config.json'),JSON.stringify({ollamaUrl:upstream,search:{enabled:true,adapter:'searxng',url:upstream,
    readPages:false,maxQueries:3},providers:[]}));
  app=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:String(port)},stdio:'ignore'});
  const origin='http://127.0.0.1:'+port;
  for(let attempt=0;;attempt++){
    if(await fetch(origin+'/api/config').then(r=>r.ok,()=>false))break;
    assert.ok(attempt<80,'app failed to start');await delay(30);
  }
  const response=await fetch(origin+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'ollama',model:'fixture',
    searchMode:'on',messages:[{role:'user',content:'Найди официальную документацию Node.js по потокам.'}]})});
  assert.ok(response.ok);
  const packets=(await response.text()).trim().split('\n').map(JSON.parse);
  const answerCalls=models.filter(payload=>payload.stream!==false);
  assert.equal(searches,1);assert.equal(answerCalls.length,2);
  assert.match(JSON.stringify(answerCalls[0].messages),/SEARCH_PROVIDER_UNAVAILABLE/);
  assert.match(JSON.stringify(answerCalls[0].messages),/CAPTCHA_REQUIRED/);
  assert.match(JSON.stringify(answerCalls[0].messages),/retryAfterSeconds/);
  assert.doesNotMatch(JSON.stringify(answerCalls[0].messages),/retryAt/);
  assert.equal(answerCalls[1].tools,undefined);
  assert.doesNotMatch(JSON.stringify(packets.filter(p=>['delta','draft_answer','validated_output'].includes(p.type))),/<tool_call>/);
  assert.ok(packets.some(p=>p.type==='work_event'&&p.event.kind==='search_batch'&&p.event.state==='error'));
  assert.ok(packets.some(p=>p.type==='validated_output'&&p.text.includes('Данных для подтверждения нет')));
  const snapshot=await (await fetch(origin+'/api/diagnostics',{headers:{'X-Dabi-Diagnostics':'1'}})).json();
  const search=snapshot.components.find(c=>c.id==='search');
  assert.equal(search.status,'unavailable');assert.ok(search.event.requestId);
  assert.ok(search.event.details.providers.some(e=>e.code==='RATE_LIMIT'));
  const agent=snapshot.components.find(c=>c.id==='agent');
  assert.equal(agent.status,'partial');assert.equal(agent.event.code,'AGENT_TOOL_UNAVAILABLE');
  assert.ok(snapshot.history.some(e=>e.code==='FINALIZATION_RETRY'));

  const greeting=await fetch(origin+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'ollama',model:'fixture',
    searchMode:'auto',messages:[{role:'user',content:'Привет!'}]})});
  const greetingPackets=(await greeting.text()).trim().split('\n').map(JSON.parse);
  assert.ok(greetingPackets.some(p=>p.type==='done'));
  assert.equal(searches,1);
  assert.equal(models.at(-1).tools,undefined);
  assert.doesNotMatch(JSON.stringify(models.at(-1).messages),/SEARCH_PROVIDER_UNAVAILABLE/);
  assert.ok(!greetingPackets.some(p=>p.type==='search_error'));

  const workspaceError=await fetch(origin+'/api/workspace',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(workspaceError.status,400);
  assert.ok((await fetch(origin+'/api/workspace?chatId=diagnostic-fixture')).ok);
  const afterPolling=await (await fetch(origin+'/api/diagnostics',{headers:{'X-Dabi-Diagnostics':'1'}})).json();
  const workspace=afterPolling.components.find(c=>c.id==='workspace');
  assert.equal(workspace.status,'ok');
  assert.ok(afterPolling.history.some(event=>event.component==='workspace'&&event.code==='INVALID_REQUEST'));
});
