import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {storedSources} from '../src/evidence.mjs';
import {adjudicateMarkdown} from '../src/research-answer.mjs';
import {decodeResponseBlock,responseFenceClosed} from '../src/response-format.mjs';
import {eventEvidence,eventRequest,researchClock,structuredEvents} from '../src/event-research.mjs';
import {createPersonalMemory,localMemoryEmbeddings} from '../src/personal-memory.mjs';
import {rememberCommand} from '../src/personal-memory-ui.mjs';

const bind = server => new Promise(resolve => server.listen(0,'127.0.0.1',()=>resolve(server.address().port)));

async function fixture(t,model,{results=[],provider={},search={},stores={},intercept,...config}={}) {
  const requests=[];
  const queries=[];
  const backend=createServer(async (req,res)=>{
    if(await intercept?.(req,res))return;
    if(req.url==='/api/show'){
      res.setHeader('Content-Type','application/json');
      return res.end(JSON.stringify({capabilities:['completion']}));
    }
    if(req.url==='/search'||req.url?.startsWith('/search?')){
      queries.push(new URL(req.url,'http://fixture').searchParams.get('q'));
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({results}));
      return;
    }
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const input=JSON.parse(raw||'{}');
    requests.push(input);
    model(input,res);
  });
  const origin='http://127.0.0.1:'+await bind(backend);
  const root=await mkdtemp(join(tmpdir(),'dd-agent-p04-'));
  let app;
  t.after(async()=>{
    if(app?.exitCode===null&&app.signalCode===null){const exited=once(app,'exit');app.kill();await exited;}
    backend.closeAllConnections();
    await new Promise(resolve=>backend.close(resolve));
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  await Promise.all(['server.mjs','src','prompts'].map(name=>cp(new URL('../'+name,import.meta.url),join(root,name),{recursive:true})));
  await mkdir(join(root,'data'));
  await Promise.all(Object.entries(stores).map(([name,value])=>writeFile(join(root,'data',name+'.json'),value)));
  await writeFile(join(root,'data','config.json'),JSON.stringify({
    ollamaUrl:origin,
    providers:[{id:'fixture',name:'OpenAI-compatible fixture',adapter:'openai',baseUrl:origin+'/v1',
      models:['fixture'],timeoutSeconds:8,...provider}],
    search:{enabled:true,readPages:false,adapter:'searxng',url:origin,maxQueries:3,...search},...config
  }));
  const reservation=createServer();
  const port=await bind(reservation);
  await new Promise(resolve=>reservation.close(resolve));
  app=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:String(port)},stdio:'ignore'});
  const base='http://127.0.0.1:'+port;
  for(let attempt=0;!await fetch(base+'/api/config').then(r=>r.ok,()=>false);attempt++){
    assert.ok(attempt<90,'DD fixture did not start');
    await delay(35);
  }
  function chat(messages,options={},signal) {
    return fetch(base+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},signal,
      body:JSON.stringify({kind:'api',model:'fixture',providerId:'fixture',searchProtocol:4,searchMode:'auto',
        messages:typeof messages==='string'?[{role:'user',content:messages}]:messages,...options})});
  }
  return {base,requests,queries,chat,root,origin};
}

const packet=(res,delta,finish_reason=null)=>res.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n');
const start=res=>res.writeHead(200,{'Content-Type':'text/event-stream'});
const end=res=>{packet(res,{},'stop');res.end('data: [DONE]\n\n');};
const plain=(res,content)=>{start(res);packet(res,{content});end(res);};
const toolCall=(res,id,name,args,thinking='')=>{
  start(res);
  if(thinking)packet(res,{reasoning_content:thinking});
  const middle=Math.ceil(args.length/2);
  packet(res,{tool_calls:[{index:0,id,type:'function',function:{name,arguments:args.slice(0,middle)}}]});
  packet(res,{tool_calls:[{index:0,function:{arguments:args.slice(middle)}}]});
  packet(res,{},'tool_calls');
  res.end('data: [DONE]\n\n');
};
const collect=async response=>Array.fromAsync(packets(await response));
async function* packets(response) {
  assert.equal(response.status,200,response.ok?'':await response.text());
  let buffer='';
  for await(const text of response.body.pipeThrough(new TextDecoderStream())){
    buffer+=text;
    const lines=buffer.split('\n');
    buffer=lines.pop();
    for(const line of lines.filter(Boolean))yield JSON.parse(line);
  }
  if(buffer.trim())yield JSON.parse(buffer);
}

test('HTTP tool loop returns a real Python artifact and downloads its persisted bytes',{
  skip:process.env.DD_TEST_EXECUTION!=='1',timeout:20000
},async t=>{
  const dd=await fixture(t,(request,res)=>{
    const calls=request.messages.filter(row=>row.role==='tool').map(row=>JSON.parse(row.content));
    if(!calls.length){
      assert.ok(request.tools?.some(row=>row.function.name==='python_execute'));
      const code='print("строка вывода")\n(outputs / "итог.txt").write_text("проверено")';
      return toolCall(res,'python_test','python_execute',JSON.stringify({code}));
    }
    assert.ok(calls.every(call=>call.ok));
    if(calls.length===1)return toolCall(res,'file_test','execution_files',JSON.stringify({name:'итог.txt'}));
    plain(res,'Файл готов.');
  },{execution:{enabled:true}});
  const events=await collect(dd.chat('Вычисли результат и дай файл.',{chatId:'execution-fixture',searchMode:'off'}));
  assert.ok(events.some(event=>event.type==='execution_output'&&event.text.includes('строка вывода')));
  const run=events.findLast(event=>event.type==='execution_run').run;
  assert.equal(run.exitCode,0,run.stderr);
  const file=events.find(event=>event.type==='execution_file').file;
  const downloaded=await fetch(dd.base+file.href);
  assert.equal(await downloaded.text(),'проверено');
  assert.match(downloaded.headers.get('content-disposition'),/^attachment;/);
  await fetch(dd.base+'/api/execution',{method:'PUT',body:'{"enabled":false}'});
  assert.equal(await fetch(dd.base+file.href).then(response=>response.text()),'проверено');
});

test('a normal chat delivers the requested DOCX without asking the user to export from Workspace',async t=>{
  const dd=await fixture(t,(request,res)=>{
    const result=request.messages.findLast(row=>row.role==='tool');
    if(result){plain(res,JSON.parse(result.content).ok?'Документ готов.':'Документ не создан.');return;}
    assert.ok(request.tools?.some(row=>row.function.name==='artifact_create'));
    toolCall(res,'docx','artifact_create',JSON.stringify({name:'Протокол.docx',format:'docx',content:'# Итоги\n\nСогласовано.'}));
  });
  await mkdir(join(dd.root,'vendor'));
  await cp(new URL('../vendor/fflate.mjs',import.meta.url),join(dd.root,'vendor','fflate.mjs'));
  const events=await collect(dd.chat('Создай документ DOCX.',{chatId:'documents',searchMode:'off'}));
  const card=events.find(event=>event.type==='artifact').file;
  const response=await fetch(dd.base+card.href);
  assert.ok(response.ok);
  const bytes=new Uint8Array(await response.arrayBuffer());
  assert.equal(bytes.length,card.size);
  const {unzipSync,strFromU8}=await import('../vendor/fflate.mjs');
  const content=strFromU8(unzipSync(bytes)['word/document.xml']);
  assert.match(content,/Согласовано/u);
  assert.ok(events.some(row=>row.type==='done'&&!row.partial));
});

test('damaged optional stores leave the selected LLM usable and preserve the original files', async t=>{
  const stores={chats:'{"version":1',projects:'{}',tasks:'[{"id":"invalid"}]',diagnostics:'[',extensions:'{',
    'local-models':'{',memory:'{'};
  const dd=await fixture(t,(_request,res)=>plain(res,'Here is an HTML draft you can use.'),{stores});
  const history=await fetch(dd.base+'/api/chats').then(response=>response.json());
  assert.match(history.storageWarning,/История недоступна/u);
  assert.equal(history.canImportLegacy,false);
  assert.equal((await fetch(dd.base+'/api/chats',{method:'PATCH',body:'{}'})).status,503);
  assert.equal((await fetch(dd.base+'/api/workspace?chatId=example')).status,503);
  const events=await collect(dd.chat('Draft a page for this project.',{
    chatId:'example',task:{userId:'example-user',replyId:'example-reply'},workspace:{enabled:true}
  }));
  assert.match(events.filter(event=>event.type==='delta').map(event=>event.text).join(''),/HTML draft/);
  assert.match(events.filter(event=>event.type==='warning').map(event=>event.text).join(' '),/История.*задач.*Workspace/u);
  assert.equal(events.at(-1).type,'done');
  assert.equal(events.at(-1).partial,true);
  assert.equal(dd.requests.length,1);
  assert.equal(dd.requests[0].tools,undefined);
  for(const [name,value] of Object.entries(stores)) assert.equal(await readFile(join(dd.root,'data',name+'.json'),'utf8'),value);
});

test('ordinary streaming still works with a damaged task store', async t=>{
  const dd=await fixture(t,(_request,res)=>plain(res,'The model remains available.'),{stores:{tasks:'['}});
  const events=await collect(dd.chat('Explain what a compiler does.',{chatId:'example',searchMode:'off'}));
  assert.match(events.filter(event=>event.type==='delta').map(event=>event.text).join(''),/remains available/);
  assert.equal(events.at(-1).type,'done');
  assert.equal(events.at(-1).partial,undefined);
  assert.equal(await readFile(join(dd.root,'data','tasks.json'),'utf8'),'[');
});

test('minimal mode preserves the Ollama model request and streams native NDJSON', async t=>{
  const dd=await fixture(t,(_request,res)=>{
    res.setHeader('Content-Type','application/x-ndjson');
    res.write(JSON.stringify({message:{content:'Local answer'},done:false})+'\n');
    res.end(JSON.stringify({done:true,done_reason:'stop'})+'\n');
  },{stores:{projects:'{'}});
  const events=await collect(dd.chat('Draft a page.',{kind:'ollama',providerId:undefined,
    chatId:'example',searchMode:'off',workspace:{enabled:true}}));
  assert.equal(dd.requests.length,1);
  assert.equal(typeof dd.requests[0].options.num_predict,'number');
  assert.equal(dd.requests[0].tools,undefined);
  assert.equal(events.filter(event=>event.type==='delta').map(event=>event.text).join(''),'Local answer');
  assert.equal(events.at(-1).partial,true);
});

test('a follow-up keeps the event topic and treats search snippets as unread',async t=>{
  const dd=await fixture(t,(request,res)=>{
    if(!request.messages.some(message=>message.role==='tool')){
      toolCall(res,'events','web_search','{"queries":["Moscow Developer Meetup"]}');
    }else plain(res,'Moscow Developer Meetup is a candidate. Check availability.');
  },{results:[
    {title:'Moscow Developer Meetup',url:'https://example.org/event?year=2026&id=12',content:'Registration opens soon.'},
    {title:'Moscow Developer Meetup',url:'https://example.org/event?id=12&year=2026&yclid=42',content:'Registration opens soon.'}
  ]});
  const events=await collect(dd.chat([
    {role:'user',content:'Какие IT-ивенты проходят в Москве сейчас?'},
    {role:'assistant',content:'Есть несколько конференций.'},
    {role:'user',content:'А что есть интересного?'}
  ],{timeZone:'Europe/Moscow'}));
  assert.match(dd.requests[0].messages[0].content,/Europe\/Moscow/);
  assert.match(dd.requests[0].messages[0].content,/Сохрани город и ограничения/);
  assert.equal(dd.queries.length,1);
  const summary=events.findLast(event=>event.type==='metrics').search;
  assert.deepEqual({found:summary.found,read:summary.read,used:summary.used,verification:summary.verification,answerStatus:summary.answerStatus},
    {found:1,read:0,used:0,verification:'unverified',answerStatus:'completed'});
  assert.equal(events.at(-1).type,'done');
});

test('event verification respects the supplied time zone and checks matching structured dates and statuses',()=>{
  assert.deepEqual(researchClock('Europe/Moscow',new Date('2026-12-01T22:30:00Z')),
    {date:'2026-12-02',time:'01:30',timeZone:'Europe/Moscow'});
  assert.equal(eventRequest('А что есть интересного?','Какие мероприятия в Москве?').continuing,true);
  assert.equal(eventRequest('Какие митапы прошли в прошлом году?','').upcoming,false);
  const parse=html=>structuredEvents('<script type="application/ld+json">'+JSON.stringify(html)+'</script>');
  const cancelled=parse({'@graph':[{'@type':'Event',name:'Moscow Developer Meetup',startDate:'2026-12-03T19:00:00+03:00',
    eventStatus:'https://schema.org/EventCancelled'}]});
  const moving=parse({'@type':'https://schema.org/Event',name:'Moscow Developer Meetup',startDate:'2026-12-08',
    eventStatus:'https://schema.org/EventRescheduled'});
  assert.equal(eventEvidence('Moscow Developer Meetup starts December 3.',[{view:{events:cancelled}}],'2026-12-02'),'contradicted');
  assert.equal(eventEvidence('Moscow Developer Meetup starts December 3.',[{view:{events:[...cancelled,...moving]}}],'2026-12-02'),'conflicting');
  assert.equal(eventEvidence('Moscow Developer Meetup was cancelled.',[{view:{events:cancelled}}],'2026-12-02'),'');
  assert.equal(eventEvidence('Another event is open.',[{view:{events:cancelled}}],'2026-12-02'),'');
});

test('personal memory is opt-in, scoped, bounded, and respects temporary and external model choices',async()=>{
  assert.equal(rememberCommand('Запомни, что я предпочитаю бесплатные митапы'),null);
  assert.deepEqual(rememberCommand('/remember-project Conference context'),{scope:'project',text:'Conference context'});
  assert.equal(rememberCommand('Can you remember what we discussed?'),null);
  let saved;
  const memory=createPersonalMemory(undefined,{persist:async value=>{saved=structuredClone(value);},
    projectExists:(chatId,projectId)=>chatId==='chat-1'&&projectId==='project-1'});
  await Promise.all([
    memory.update({action:'save',scope:'user',text:'На конференциях интересуют воркшопы.'}),
    memory.update({action:'save',scope:'project',chatId:'chat-1',projectId:'project-1',text:'Для конференций в проекте нужна запись доклада.'}),
    memory.update({action:'save',scope:'user',text:'Предпочитаю тёмную тему.'})
  ]);
  assert.equal(memory.select('Подбери конференцию').length,0);
  await memory.update({action:'preferences',enabled:true});
  assert.equal(memory.select('Подбери конференцию').length,1);
  assert.equal(memory.select('Подбери конференцию',{projectId:'project-1'}).length,2);
  assert.equal(memory.select('Подбери конференцию',{projectId:'project-2'}).length,1);
  assert.equal(memory.select('Подбери конференцию',{projectId:'project-1',temporary:true}).length,0);
  assert.equal(memory.select('Подбери конференцию',{projectId:'project-1',external:true}).length,0);
  await memory.update({action:'preferences',enabled:true,shareWithApi:true});
  assert.equal(memory.select('Подбери конференцию',{external:true}).length,1);
  const stored=createPersonalMemory(saved);
  assert.equal(stored.select('Подбери конференцию',{projectId:'project-1'}).length,2);
});

test('memory supports a local semantic match without word overlap and falls back on a failed embedding call',async()=>{
  let fails=false;
  const fetcher=async(url,request)=>{
    if(url.pathname==='/api/tags')return Response.json({models:[{name:'vectors:latest',digest:'fixture',size:80}]});
    assert.equal(url.pathname,'/api/embed');
    if(fails)return new Response('',{status:503});
    return Response.json({embeddings:JSON.parse(request.body).input.map(text=>text==='Любимая еда: баклажаны'||text==='Что приготовить?'?[6,8]:[0,-1])});
  };
  const memory=createPersonalMemory(undefined,{persist:async()=>{},embedder:(model,signal)=>
    localMemoryEmbeddings('http://127.0.0.1:11434',model,signal,fetcher)});
  await memory.update({action:'preferences',enabled:true,embeddingModel:'vectors'});
  await memory.update({action:'save',scope:'user',text:'Любимая еда: баклажаны'});
  await memory.update({action:'save',scope:'user',text:'Название проекта: Север'});
  const result=await memory.find({},{query:'Что приготовить?'});
  assert.equal(result.entries[0].text,'Любимая еда: баклажаны');
  assert.deepEqual(result.semantic,{indexed:2,available:2});
  fails=true;
  assert.equal((await memory.find({},{query:'баклажаны'})).entries[0].text,'Любимая еда: баклажаны');
  await assert.rejects(localMemoryEmbeddings('https://fixture.example','vectors',undefined,fetcher),/loopback/);
});

test('saved memory reaches the chosen local model selectively and never enters a temporary turn',async t=>{
  const dd=await fixture(t,(_request,res)=>plain(res,'Answer.'));
  const memory=async body=>{
    const response=await fetch(dd.base+'/api/memory',{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    assert.equal(response.status,200);
    return response.json();
  };
  await memory({action:'save',scope:'user',text:'For developer conferences I prefer free workshops.'});
  await memory({action:'save',scope:'user',text:'I like potato soup.'});
  assert.equal((await memory()).entries.length,2);
  await memory({action:'preferences',enabled:true});
  const ask=()=> 'Recommend developer conferences.';
  await collect(dd.chat(ask(),{searchMode:'off'}));
  assert.match(JSON.stringify(dd.requests.at(-1)),/free workshops/);
  assert.doesNotMatch(JSON.stringify(dd.requests.at(-1)),/potato soup/);
  await collect(dd.chat(ask(),{temporary:true,searchMode:'off',chatId:'temporary-hidden'}));
  assert.doesNotMatch(JSON.stringify(dd.requests.at(-1)),/free workshops/);
  const response=await fetch(dd.base+'/api/chats',{method:'PUT',body:JSON.stringify({chats:[
    {id:'temporary-hidden',temporary:true,title:'Temporary',messages:[]}
  ]})});
  assert.equal(response.status,400);
  assert.equal((await fetch(dd.base+'/api/chats').then(r=>r.json())).chats.length,0);
});

test('natural requests use memory tools across chats and never offer them to a temporary chat',async t=>{
  let savedId;
  const dd=await fixture(t,(request,res)=>{
    const latest=request.messages.at(-1);
    if(latest.role==='tool'){
      const result=JSON.parse(latest.content);
      assert.equal(result.ok,true);
      savedId=result.entries?.[0]?.id||savedId;
      plain(res,result.operation||result.entries.map(entry=>entry.text).join(', '));
      return;
    }
    const offered=request.tools?.map(row=>row.function.name)||[];
    const send=(name,args)=>{
      assert.ok(offered.includes(name));
      toolCall(res,'memory_test',name,JSON.stringify(args));
    };
    if(latest.content==='А ещё я люблю Genshin')send('memory_add',{scope:'user',text:'Люблю Genshin',mode:'requested'});
    else if(latest.content==='Что ты знаешь обо мне?'){
      if(offered.includes('memory_list'))send('memory_list',{});
      else plain(res,'Память недоступна.');
    }else if(latest.content==='Я передумал')send('memory_update',{id:savedId,text:'Люблю настольные игры'});
    else send('memory_delete',{id:savedId});
  });
  const memory=body=>fetch(dd.base+'/api/memory',{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined}).then(r=>r.json());
  await memory({action:'preferences',enabled:true,manual:true});
  const turn=(question,chatId,temporary)=>collect(dd.chat(question,{searchMode:'off',chatId,temporary}));
  const saved=await turn('А ещё я люблю Genshin','first-chat');
  assert.ok(saved.some(event=>event.type==='work_event'&&event.event.kind==='memory_add'&&event.event.state==='completed'));
  const read=await turn('Что ты знаешь обо мне?','second-chat');
  assert.match(read.filter(event=>event.type==='delta').map(event=>event.text).join(''),/Genshin/);
  assert.ok(!JSON.stringify(read.filter(event=>event.type==='work_event')).includes('Genshin'));
  await turn('Я передумал','second-chat');
  const [entry]=(await memory()).entries;
  assert.equal(entry.id,savedId);
  assert.equal(entry.text,'Люблю настольные игры');
  assert.equal(entry.source.chatId,'second-chat');
  assert.ok(entry.createdAt<=entry.updatedAt);
  await turn('Что ты знаешь обо мне?','private-chat',true);
  assert.ok(!JSON.stringify(dd.requests.at(-1)).includes('memory_list'));
  assert.ok(!JSON.stringify(dd.requests.at(-1)).includes('Люблю настольные игры'));
  await turn('Забудь эту информацию','second-chat');
  assert.deepEqual((await memory()).entries,[]);
});

test('configured ComfyUI returns a downloadable image directly and through a text model tool',async t=>{
  const promptId='74c053a1-6427-4a14-85f4-ba64ddfe847a';
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==','base64');
  const names=[];
  const dd=await fixture(t,(request,res)=>{
    const tool=request.tools?.find(tool=>tool.function.name==='image_generate');
    if(tool){names.push(tool.function.name);toolCall(res,'image-1','image_generate','{"prompt":"A quiet lighthouse"}');}
    else plain(res,'Image ready.');
  },{intercept(req,res){
    if(req.url==='/prompt')res.end(JSON.stringify({prompt_id:promptId}));
    else if(req.url==='/history/'+promptId)res.end(JSON.stringify({[promptId]:{outputs:{1:{images:[
      {filename:'image.png',subfolder:'',type:'output'}
    ]}}}}));
    else if(req.url?.startsWith('/view?'))res.end(png);
    else return false;
    return true;
  }});
  const direct={chatId:'example',imageAction:{kind:'generate',prompt:'A quiet lighthouse'}};
  const missing=await collect(dd.chat('Generate an image.',direct));
  assert.equal(missing.some(event=>event.type==='media'),false);
  assert.match(missing.find(event=>event.type==='error').text,/Настройте провайдера/);
  const settings=await fetch(dd.base+'/api/images/settings',{method:'PUT',body:JSON.stringify({provider:'comfyui',url:dd.origin,
    generateWorkflow:{1:{class_type:'CLIPTextEncode',inputs:{text:'$DD_PROMPT'}}}})});
  assert.equal(settings.status,200);
  const events=await collect(dd.chat('Generate an image.',direct));
  const media=events.find(event=>event.type==='media')?.item;
  assert.equal(media.generated,true);
  assert.deepEqual(Buffer.from(await fetch(dd.base+media.url).then(response=>response.arrayBuffer())),png);
  const toolEvents=await collect(dd.chat('Generate an image of a lighthouse.',{chatId:'example',searchMode:'off'}));
  assert.deepEqual(names,['image_generate']);
  assert.equal(toolEvents.some(event=>event.type==='media'&&event.item.generated),true);
});

test('Agent Harness offers relevant metadata and then fetches skill instructions on demand',async t=>{
  const dd=await fixture(t,(request,res)=>{
    if(request.messages.some(message=>message.role==='tool'))plain(res,'Chart review done.');
    else toolCall(res,'skill-1','skill_read','{"skill":"review-charts"}');
  });
  const skill=join(dd.root,'data','skills','review-charts');
  await mkdir(skill,{recursive:true});
  await writeFile(join(skill,'SKILL.md'),'---\nname: review-charts\ndescription: Review chart data.\n---\nDistinct instruction content.');
  const result=await fetch(dd.base+'/api/skills',{method:'POST',body:JSON.stringify({action:'grant',name:'review-charts',enabled:true})});
  assert.equal(result.status,200);
  const events=await collect(dd.chat('Review the chart data.',{chatId:'example',searchMode:'off'}));
  assert.equal(events.at(-1).type,'done');
  assert.match(JSON.stringify(dd.requests[0]),/review-charts/);
  assert.doesNotMatch(JSON.stringify(dd.requests[0]),/Distinct instruction content/);
  assert.match(JSON.stringify(dd.requests.at(-1)),/Distinct instruction content/);
});

test('concurrent skill configuration keeps both independently granted skills',async t=>{
  const dd=await fixture(t,(_request,res)=>plain(res,'Answer.'));
  for(const name of ['read-reports','review-charts']){
    const dir=join(dd.root,'data','skills',name);
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: Check important documentation.\n---\nInstructions.');
  }
  const grant=name=>fetch(dd.base+'/api/skills',{method:'POST',body:JSON.stringify({action:'grant',name,enabled:true})});
  const results=await Promise.all([grant('read-reports'),grant('review-charts')]);
  assert.ok(results.every(response=>response.status===200));
  const config=JSON.parse(await readFile(join(dd.root,'data','config.json'),'utf8'));
  assert.equal(config.skills.grants['read-reports'].enabled,true);
  assert.equal(config.skills.grants['review-charts'].enabled,true);
});

test('an unfinished Workspace request still receives a text answer without retrying a mutation',async t=>{
  const dd=await fixture(t,(request,res)=>{
    if(request.messages[0]?.content?.includes('Инструменты больше не вызываются')){
      assert.equal(request.tools,undefined);
      plain(res,'Draft: three sections on preparing the report.');
    }else plain(res,'I could not save the requested document.');
  });
  const events=await collect(dd.chat('Создай PDF с кратким докладом.',{chatId:'example',searchMode:'off',workspace:{enabled:true}}));
  const last=events.findLast(event=>event.type==='validated_output');
  assert.match(last.text,/Операция в Workspace не завершена/);
  assert.match(last.text,/Draft: three sections/);
  assert.equal(events.at(-1).partial,true);
  assert.equal((await fetch(dd.base+'/api/workspace?chatId=example').then(r=>r.json())).projects.length,0);
});

test('P04 shows an ordinary answer while the upstream response is still open with native tools available',{timeout:10000},async t=>{
  let finish;
  const dd=await fixture(t,(_request,res)=>{
    start(res);
    packet(res,{reasoning_content:'separate reasoning'});
    packet(res,{content:'The useful HTML overview starts here.\n\n'});
    finish=()=>{packet(res,{content:'Second paragraph.'});end(res);};
  });
  const controller=new AbortController();
  t.after(()=>controller.abort());
  const delivered=[];
  const read=(async()=>{
    for await(const event of packets(await dd.chat('Explain how an HTML document is structured.',{},controller.signal))){
      delivered.push(event);
      if(event.type==='delta'&&event.text.includes('HTML overview'))finish();
    }
  })();
  try {
    assert.equal(await Promise.race([read.then(()=>true),delay(900,false)]),true,'no visible text arrived while provider was open');
  } finally {
    controller.abort();
    await read.catch(()=>{});
  }
  assert.equal(dd.requests.length,1);
  assert.ok(dd.requests[0].tools?.length,'ordinary turns may choose among offered tools');
  assert.equal(delivered.filter(event=>event.type==='delta').map(event=>event.text).join(''),
    'The useful HTML overview starts here.\n\nSecond paragraph.');
  assert.ok(delivered.some(event=>event.type==='reasoning'&&event.text==='separate reasoning'));
});

test('P04 greeting, no-search and streamed HTML keep tool markup and tagged reasoning out of the answer',async t=>{
  const dd=await fixture(t,(request,res)=>{
    const question=request.messages.findLast(row=>row.role==='user').content;
    if(question==='Привет!'){plain(res,'Привет! Чем помочь?');return;}
    start(res);
    for(const content of ['<th','ink>opaque reasoning</think>','Готовый HTML:\n\n','~~~html\n<!doctype html>\n',
      '<main>Hello</main>\n~~~\n','<tool_ca','ll>{"arguments":{"private":true}}</tool_call>'])packet(res,{content});
    end(res);
  });
  const greeting=await collect(dd.chat('Привет!'));
  assert.equal(dd.requests.length,1);
  assert.equal(dd.requests[0].tools,undefined);
  assert.ok(greeting.some(row=>row.type==='delta'&&row.text.includes('Чем помочь?')));
  const html=await collect(dd.chat('Покажи в сообщении пример большого HTML-документа.',{chatId:'format-only',searchMode:'off'}));
  const visible=html.filter(row=>row.type==='delta').map(row=>row.text).join('');
  assert.match(visible,/<main>Hello<\/main>/u);
  assert.doesNotMatch(visible,/opaque reasoning|private|tool_call/u);
  assert.deepEqual(dd.requests[1].tools?.map(row=>row.function.name),['artifact_create']);
  assert.ok(html.some(event=>event.type==='done'&&!event.partial));
  assert.deepEqual(dd.queries,[]);
});

test('P04 handles malformed arguments and recovers from a fifth-call gateway failure in one toolless request',async t=>{
  let rounds=0;
  const reasoning='<tool_call>opaque provider state</tool_call> exact reasoning bytes';
  const passage='The developer announced a public route schedule for Honkai Star Rail.';
  const dd=await fixture(t,(_request,res)=>{
    const round=++rounds;
    if(round<5){
      const args=round===2?'{"queries":':JSON.stringify({queries:['Honkai Star Rail route schedule update '+round]});
      toolCall(res,'hsr_'+round,'web_search',args,round===1?reasoning:'');
    } else if(round===5)res.writeHead(503,{'Content-Type':'application/json'}).end('{"error":{"message":"Fixture gateway temporarily unavailable"}}');
    else plain(res,'The release schedule was announced. The precise launch date is still uncertain.');
  },{provider:{adapter:'polza',apiKey:'fixture-key'},results:[
    {title:'Honkai Star Rail route schedule update',url:'https://fixture.example/hsr',content:passage}
  ],search:{maxQueries:5}});
  const events=await collect(dd.chat('Find Honkai Star Rail route schedule updates.'));
  assert.equal(dd.requests.length,6);
  for(const request of dd.requests.slice(1,5)){
    for(const [index,message] of request.messages.entries()){
      if(!message.tool_calls)continue;
      assert.equal(request.messages[index+1].tool_call_id,message.tool_calls[0].id);
    }
    assert.equal(request.messages.find(row=>row.tool_calls?.[0].id==='hsr_1').reasoning_content,reasoning);
  }
  assert.match(JSON.stringify(dd.requests[2].messages),/INVALID_TOOL_JSON/u);
  assert.equal(dd.requests[5].tools,undefined);
  assert.ok(dd.requests[5].messages.every(row=>row.role!=='tool'&&!row.tool_calls));
  assert.match(JSON.stringify(dd.requests[5].messages),/fixture\.example\/hsr/u);
  assert.equal(events.findLast(row=>row.type==='metrics').execution.finalCalls,1);
  assert.match(events.findLast(row=>row.type==='validated_output').text,/release schedule was announced/u);
  assert.doesNotMatch(events.filter(row=>row.type==='delta').map(row=>row.text).join(''),/opaque provider state/u);
  assert.ok(events.some(row=>row.type==='done'&&row.partial));
});

test('Polza DSML split across model deltas preserves text and reports the unfinished call',async t=>{
  const dd=await fixture(t,(_request,res)=>{
    start(res);
    packet(res,{content:'Полезный префикс. <｜DS'});
    packet(res,{content:'ML｜ calls><｜DSML｜ invoke name="workspace_read">'});
    packet(res,{content:'<｜DSML｜ parameter name="path" string="true">index.html</｜DSML｜ parameter>'});
    packet(res,{content:'</｜DSML｜ invoke></｜DSML｜ calls><｜end▁of▁sentence｜>'});
    end(res);
  },{provider:{adapter:'polza',apiKey:'fixture-key'}});
  const events=await collect(dd.chat('Объясни структуру файла.',{searchMode:'off'}));
  const output=events.filter(event=>['delta','validated_output'].includes(event.type)).map(event=>event.text).join('');
  assert.equal(output.trim(),'Полезный префикс.');
  assert.equal(dd.requests.length,1);
  assert.equal(events.at(-1).reason,'tool_protocol');
  assert.equal(events.at(-1).partial,true);
  assert.ok(!events.some(event=>event.type==='workspace'));
});

test('a DSML-only turn gets one structured retry without executing the text',async t=>{
  let rounds=0;
  const dd=await fixture(t,(_request,res)=>{
    rounds++;
    plain(res,'<|DSML|tool_calls><|DSML|invoke name="web_search">unfinished');
  },{provider:{adapter:'polza',apiKey:'fixture-key'}});
  const events=await collect(dd.chat('Find release information.',{searchMode:'on'}));
  assert.equal(rounds,2);
  assert.ok(dd.requests[1].tools.some(tool=>tool.function.name==='web_search'));
  assert.match(dd.requests[1].messages[0].content,/не выполнен/u);
  assert.deepEqual(dd.queries,[]);
  assert.equal(events.at(-1).reason,'tool_protocol');
});

const priorSource=storedSources([{url:'https://fixture.example/archive',title:'An earlier release note',readStatus:'read',
  excerpt:'The Atlas package introduced the Archive Mode for managed projects. The archive retains project notes for later review.'}])[0];
const history=[
  {role:'user',content:'What is new in recent Atlas AI releases?'},
  {role:'assistant',content:'The release note is available from the author.',sources:[priorSource]}
];

test('P04 separates old evidence from a new topic and honors a request to reuse existing sources after the verifier fails',async t=>{
  const dd=await fixture(t,(request,res)=>{
    if(String(request.messages[0].content).includes('сверяешь готовые смысловые блоки')){
      res.writeHead(502,{'Content-Type':'application/json'}).end('{"error":{"message":"Verifier unavailable"}}');
      return;
    }
    const latest=request.messages.findLast(message=>message.role==='user').content;
    if(latest.startsWith('Answer using')){
      plain(res,'The Atlas package introduced Archive Mode for managed projects. ['+priorSource.reference+']');
    } else plain(res,'Honkai Star Rail announced an in-game event.');
  });
  const isolated=await collect(dd.chat([...history,{role:'user',content:'What has Honkai Star Rail announced?'}]));
  assert.doesNotMatch(JSON.stringify(dd.requests[0].messages),/The archive retains project notes/u);
  assert.doesNotMatch(JSON.stringify(isolated.filter(row=>['sources','delta','validated_output'].includes(row.type))),/fixture\.example\/archive/u);
  const saved=await collect(dd.chat([...history,{role:'user',content:'Answer using the existing sources. What mode was introduced?'}],{searchMode:'on'}));
  assert.equal(dd.requests[1].tools,undefined);
  assert.deepEqual(dd.queries,[]);
  assert.match(JSON.stringify(dd.requests[1].messages),/The archive retains project notes/u);
  assert.ok(saved.some(row=>row.type==='sources'&&row.items.some(source=>source.url===priorSource.url&&source.fromContext)));
  assert.ok(saved.some(row=>row.type==='delta'&&row.provisional===true&&row.text.includes('Archive Mode')));
  assert.match(saved.findLast(row=>row.type==='validated_output').text,/Verification did not finish[\s\S]*Archive Mode/u);
  assert.doesNotMatch(saved.findLast(row=>row.type==='validated_output').text,/\[S[a-f\d]{8}\]/u);
  assert.equal(saved.findLast(row=>row.type==='research_metrics').verification,'failed');
  await collect(dd.chat([...history,{role:'user',content:'Change topic to Honkai Star Rail.'},
    {role:'assistant',content:'I did not collect any game sources.'},
    {role:'user',content:'Answer using the existing sources.'}],{searchMode:'on'}));
  assert.doesNotMatch(JSON.stringify(dd.requests.at(-1).messages),/The archive retains project notes/u);
});

test('P04 does not retry rate limits and exposes sources without publishing excerpts as a substitute answer',async t=>{
  let rounds=0;
  const dd=await fixture(t,(_request,res)=>{
    if(++rounds===1)toolCall(res,'release','web_search','{"queries":["Atlas package release"]}');
    else res.writeHead(429,{'Retry-After':'60','Content-Type':'application/json'}).end('{"error":{"message":"rate limit"}}');
  },{results:[{title:'Atlas package release',url:'https://fixture.example/atlas',
    content:'This raw excerpt is evidence and is not a user-facing response.'}]});
  const events=await collect(dd.chat('Look up the Atlas package release.'));
  assert.equal(dd.requests.length,2);
  assert.equal(events.findLast(row=>row.type==='metrics').execution.finalCalls,0);
  assert.ok(events.some(row=>row.type==='error'&&row.status===429&&row.partial===true));
  assert.match(events.findLast(row=>row.type==='validated_output').text,/fixture\.example\/atlas/u);
  assert.doesNotMatch(events.findLast(row=>row.type==='validated_output').text,/This raw excerpt/u);
});

test('P04 keeps the configured expanded context on a compatible hosted provider',async t=>{
  const dd=await fixture(t,(_request,res)=>plain(res,'The complete exchange was received.'),{
    provider:{modelOverrides:{fixture:{contextWindow:100000}}}
  });
  const anchor='Unabridged expanded-window marker.';
  const text=Array.from({length:3600},(_,index)=>'Test reference note '+index+' provides expanded context for the decision.').join('\n');
  const events=await collect(dd.chat([{role:'user',content:anchor+'\n'+text.slice(0,121000)},
    {role:'assistant',content:'Reference notes received.'},{role:'user',content:'Acknowledge the notes in one sentence.'}],{searchMode:'off'}));
  assert.equal(dd.requests.length,1);
  assert.match(JSON.stringify(dd.requests[0].messages),new RegExp(anchor,'u'));
  assert.ok(events.some(row=>row.type==='context_window'&&row.context.window===100000));
});

test('P04 retains complete verdicts from truncated verification and distinguishes missing and contradicted blocks',()=>{
  const blocks=[1,2,3].map(id=>({id,markdown:'Block '+id,refs:[]}));
  const result=adjudicateMarkdown(blocks,'{"checks":[{"id":1,"status":"supported","reason":"grounded"},'+
    '{"id":2,"status":"contradicted","reason":"source"},{"id":3');
  assert.deepEqual(result.accepted.map(row=>row.id),[1]);
  assert.deepEqual(result.issues.map(row=>row.status),['contradicted','unchecked']);
});

test('P04 file blocks recognize HTML, CSS and JavaScript without normalizing payload contents or accepting paths',()=>{
  const files=[['index.html','<!doctype html>\r\n<p title="a & b">Привет</p>'],['style.css','p { color: red; }\n'],['main.js','const x = "a \\ b";\r\n']];
  const fence='```dabi-file';
  for(const [filename,content] of files){
    const data=JSON.stringify({filename,content});
    assert.equal(decodeResponseBlock('dabi-file',data).content,content);
    assert.ok(responseFenceClosed(fence+'\n'+data+'\n```\n'));
    assert.ok(!responseFenceClosed(fence+'\n'+data+'\n'));
  }
  for(const filename of ['../index.html','C:\\temp\\index.html','CON.html','site.html.exe','folder/index.html']){
    assert.equal(decodeResponseBlock('dabi-file',JSON.stringify({filename,content:'data'})),null);
  }
});
