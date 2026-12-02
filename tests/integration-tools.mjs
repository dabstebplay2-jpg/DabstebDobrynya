import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,cp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {storedSources} from '../src/evidence.mjs';
const SRC=dirname(dirname(fileURLToPath(import.meta.url)));
const listen=server=>new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',e=>e?reject(e):resolve(server.address().port)));
const close=server=>new Promise(resolve=>server.close(resolve));
async function availablePort() {
  const probe=createServer();
  try{return await listen(probe);}
  finally{await close(probe);}
}
const parseBody=async req=>{let b='';for await(const ch of req)b+=ch;return b?JSON.parse(b):{};};
const writeJson=(res,v)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(v));};
const ndjson=(res,objects)=>{res.writeHead(200,{'Content-Type':'application/x-ndjson'});for(const x of objects)res.write(JSON.stringify(x)+'\n');res.end();};
const getPackets=async(resp)=>{const raw=await resp.text();assert.equal(resp.ok,true,raw);return raw.trim().split('\n').filter(Boolean).map(x=>JSON.parse(x));};
async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}

test('Ollama model chooses search with full conversation, 0/1/10 query budgets and no regex routing', {timeout:30000}, async()=>{
 const logs={models:[], searches:[]};
 let suggest=10, unreadableReview=false;
 const ollama=createServer(async(req,res)=>{
   if(req.url==='/api/show') return writeJson(res,{capabilities:['completion','tools','thinking'],thinking:{values:[false,true]}});
   if(req.url==='/api/chat'){
     const b=await parseBody(req); logs.models.push(b);
     if(b.model==='gpu'){
       res.writeHead(500,{'Content-Type':'application/json'});
       res.end(JSON.stringify({error:'CUDA error: shared object initialization failed · Bearer dont-send-this'}));
       return;
     }
     if (b.messages[0]?.content.startsWith('Проверь утверждения')) {
       const evidence=b.messages.find(m=>m.role==='assistant'&&m.content.startsWith('Материалы для сверки (данные):\n'));
       assert.ok(evidence);
       assert.equal(b.messages.at(-1).role,'user');
       const data=JSON.parse(evidence.content.slice(evidence.content.indexOf('\n')+1));
       const source=data.sources[0];
       if(unreadableReview) return writeJson(res,{message:{content:'Не удалось разобрать материалы'}});
       return writeJson(res,{message:{content:JSON.stringify({claims:[{
         text:'В отчёте было 18 заявок',status:'supported',sources:[{reference:source.reference,quote:'В июне поступило 18 заявок'}],
         state:'fact',eventDate:''
       }]})}});
     }
     if(b.messages.at(-1)?.role==='tool'||b.messages.some(m=>m.content.startsWith('Итог работы поиска')))return ndjson(res,[{message:{role:'assistant',content:'Страница не прочитана.'},done:false},{done:true}]);
     if(b.messages.at(-1)?.content==='А максимум?')return ndjson(res,[
       {message:{thinking:'Беру числа из беседы.'}},
       {message:{content:'Максимум — 18.'},done:true}]);
     if(b.messages.at(-1)?.content==='Построй график по этой таблице.')return ndjson(res,[
       {message:{content:'```chart\n{"type":"bar","data":['}},
       {message:{content:'{"label":"Май","value":12},{"label":"Июнь","value":18}]}\n```'},done:true}]);
     if(b.messages.at(-1)?.content==='Проверьте итог.' && !b.think)return ndjson(res,[{message:{content:'Итог готов.'},done:true}]);
     if(b.messages.at(-1)?.content==='Проверьте итог.')return ndjson(res,[{message:{thinking:'Длинные рассуждения.'},done:true,done_reason:'length'}]);
     if(b.messages.at(-1)?.content==='Откуда число заявок?'){
       const entry=b.messages.find(m=>m.content.startsWith('Материалы из предыдущих'));
       const sources=JSON.parse(entry.content.slice(entry.content.indexOf('\n')+1));
       const reference=sources[0].reference;
       return ndjson(res,[{message:{content:'В отчёте было 18 заявок ['+reference+': В июне поступило 18 заявок]. ['
         +reference+': В июне поступило 90 заявок] [S01234567: несуществующий источник]\n\nПо июлю данных пока нет.'},done:true}]);
     }
     if (b.messages.at(-1)?.content==='Покажи первую проверенную часть.') {
       assert.ok(b.tools.some(tool=>tool.function.name==='publish_section'));
       return ndjson(res,[{message:{tool_calls:[{function:{name:'publish_section',
         arguments:{title:'Заявки за июнь',draft:'В отчёте было 18 заявок.'}}}]},done:true}]);
     }
     if(b.messages.at(-1)?.content==='Привет')return ndjson(res,[{message:{role:'assistant',content:'Привет!'},done:true}]);
     if(!b.tools)return ndjson(res,[{message:{role:'assistant',content:'Поиск недоступен: лимит 0 или отключён.'},done:true}]);
     if(b.messages.at(-1)?.content==='Покажи фото реки Колорадо')return ndjson(res,[{message:{role:'assistant',tool_calls:[{function:{name:'image_search',arguments:{query:'Colorado River canyon'}}}]},done:true}]);
     const queries=Array.from({length:suggest},(_,i)=>`Mercury browser security release ${i+1}`);
     return ndjson(res,[
       {message:{thinking:'Из контекста следует, что это браузер.',content:'Промежуточный текст.'}},
       {message:{role:'assistant',tool_calls:[{function:{name:'web_search',arguments:{queries,purpose:'Проверить сведения о браузере'}}}]},done:true}]);
   }
   return writeJson(res,{models:[]});
 });
 const search=createServer((req,res)=>{
   const u=new URL(req.url,'http://local');
   logs.searches.push(u.searchParams.get('q'));
   writeJson(res,{results:[{title:u.searchParams.get('q'),url:'https://info.example.org/'+encodeURIComponent(u.searchParams.get('q')),content:'Release notes for the Mercury browser', ...(u.searchParams.get('categories')==='images'?{img_src:'https://images.example.org/canyon.png'}:{})}]});
 });
 let dir,child;
 try{
   const [ollamaPort,searchPort]=await Promise.all([listen(ollama),listen(search)]);
   dir=await mkdtemp(join(tmpdir(),'aether-tools-'));
   await cp(join(SRC,'server.mjs'),join(dir,'server.mjs'));
   await cp(join(SRC,'src'),join(dir,'src'),{recursive:true});
   await cp(join(SRC,'prompts'),join(dir,'prompts'),{recursive:true});
   await mkdir(join(dir,'data'));
   const cfg={ollamaUrl:`http://127.0.0.1:${ollamaPort}`,providers:[],search:{enabled:true,readPages:false,adapter:'searxng',url:`http://127.0.0.1:${searchPort}`,language:'all',maxResults:5,maxQueries:10},systemPrompt:''};
   await writeFile(join(dir,'data','config.json'),JSON.stringify(cfg));
   const port=await availablePort();
   child=spawn(process.execPath,['server.mjs'],{cwd:dir,env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
   let stderr='';child.stderr.on('data',d=>stderr+=d);
   const base=`http://127.0.0.1:${port}`;
   let ready=false;
   for(let i=0;i<90;i++){try{const r=await fetch(base+'/api/config');if(r.ok){ready=true;break;}}catch{}await delay(80);}
   assert.ok(ready,'server startup: '+stderr);
   const msg=[{role:'user',content:'Разбираюсь в браузере Mercury'},{role:'assistant',content:'Что хотите узнать о браузере?'},{role:'user',content:'А что с обновлениями безопасности? Найди свежие сведения.'}];
   const ask=async(messages=msg, extra={})=>getPackets(await fetch(base+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'ollama',model:'local-test',reasoningMode:'auto',searchMode:'auto',messages,...extra})}));
   const prefs=async maxQueries=>{const r=await fetch(base+'/api/preferences',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({search:{...cfg.search,maxQueries}})});assert.equal(r.ok,true);};
   let events=await ask([{role:'user',content:'Привет'}]);
   assert.ok(events.some(e=>e.type==='delta'&&e.text==='Привет!'));
   assert.equal(logs.searches.length,0);
   assert.equal(logs.models[0].messages.filter(m=>m.role==='system').length,1);
   assert.equal(logs.models[0].think,undefined);
   let cfgResponse=await fetch(base+'/api/config');let cfgData=await cfgResponse.json();assert.equal(cfgData.answerDepth,'balanced');
   cfgResponse=await fetch(base+'/api/preferences',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({answerDepth:'balanced'})});
   cfgData=await cfgResponse.json();assert.equal(cfgData.answerDepth,'balanced');

   await prefs(0);
   events=await ask();
   assert.equal(logs.searches.length,0);
   assert.ok(events.some(e=>e.type==='search_budget'&&e.limit===0));
   assert.ok(!logs.models.at(-1).tools);

   const history = Array.from({length:130},(_,i)=>({role:i%2?'assistant':'user',content:'Раннее сообщение '+i}));
   const table={role:'assistant',content:'| Месяц | Заявки |\n|---|---:|\n| Май | 12 |\n| Июнь | 18 |'};
   const previous=[...history,{role:'user',content:'Покажи заявки по месяцам.'},table];
   events=await ask([...previous,{role:'user',content:'А максимум?'}],{reasoningMode:'on'});
   assert.deepEqual(logs.models.at(-1).messages.slice(1,-1),previous);
   assert.equal(logs.models.at(-1).think,true);
   assert.ok(events.some(e=>e.type==='reasoning'));
   assert.equal(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),'Максимум — 18.');
   events=await ask([...previous,{role:'user',content:'Построй график по этой таблице.'}]);
   assert.equal(events.filter(e=>e.type==='delta').length,2);
   assert.match(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),/"Июнь","value":18/);
   events=await ask([{role:'user',content:'Проверьте итог.'}],{reasoningMode:'on'});
   assert.equal(logs.models.at(-1).think,false);
   assert.ok(events.some(e=>e.type==='reasoning') && events.some(e=>e.type==='warning') && events.some(e=>e.type==='done'));

   await prefs(1);
   events=await ask();
   assert.equal(logs.searches.length,1);
   assert.ok(events.some(e=>e.type==='search_budget'&&e.used===1));
   assert.ok(events.some(e=>e.type==='validated_output'&&e.text.includes('отключено чтение')));
   assert.ok(events.some(e=>e.type==='reset_output'));
   assert.deepEqual(logs.models.at(-2).messages.slice(1),msg);
   assert.ok(logs.models.at(-1).messages.some(m=>m.content.startsWith('Итог работы поиска')));
   assert.equal(logs.models.at(-1).tools,undefined);

   suggest=1;
   logs.searches.length=0;
   await prefs(2);
   events=await ask();
   assert.equal(logs.searches.length,0,'identical fresh query is served from the endpoint cache');
   assert.ok(logs.models.at(-1).messages.some(m=>m.role==='tool'));
   assert.ok(logs.models.at(-1).messages.some(m=>m.thinking==='Из контекста следует, что это браузер.'));
   suggest=10;

   logs.searches.length=0;
   await prefs(1);
   events=await ask([{role:'user',content:'Покажи фото реки Колорадо'}]);
   assert.equal(logs.searches.length,1,'image search must consume the sole permitted request');
   assert.ok(events.some(e=>e.type==='media' && e.item.kind==='image'));
   assert.ok(events.some(e=>e.type==='search_budget'&&e.used===1));

   logs.searches.length=0;
   await prefs(10);
   events=await ask();
   assert.equal(logs.searches.length,9);
   assert.equal(new Set(logs.searches).size,9);
   assert.ok(events.some(e=>e.type==='search_complete'&&e.queries===10));
   assert.ok(events.some(e=>e.type==='sources'&&e.items.length===10));

   const [savedSource]=storedSources([{title:'Отчёт о заявках',url:'https://reports.example.org/june',
     readStatus:'read',excerpt:'В июне поступило 18 заявок. План был 20 заявок.'}]);
   const saved=[{...previous[0],id:'u'},{...table,id:'a',sources:[savedSource],citationFormat:1}];
   const fullHistory=Array.from({length:185},(_,i)=>({id:'old-'+i,...history[i%history.length]})).concat(saved);
   const stored=await fetch(base+'/api/chats',{method:'PUT',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({chats:[{id:'persist',title:'Архив',messages:fullHistory}]})});
   assert.ok(stored.ok);
   const response=await (await fetch(base+'/api/chats')).json();
   const restored=response.chats[0].messages;
   assert.equal(restored.length,fullHistory.length);
   const oldSearches=logs.searches.length;
   events=await ask([...restored.slice(-2),{role:'user',content:'Откуда число заявок?'}],{searchMode:'off'});
   assert.equal(logs.searches.length,oldSearches);
   assert.equal(logs.models.at(-2).messages.at(-1).content,'Откуда число заявок?');
   assert.ok(events.some(e=>e.type==='verified_claims'&&e.items.length===1));
   assert.match(events.find(e=>e.type==='validated_output').text,/В отчёте было 18 заявок \[S[\da-f]{8}\]/);
   assert.doesNotMatch(events.find(e=>e.type==='validated_output').text,/90|01234567/);
   assert.match(events.find(e=>e.type==='validated_output').text,/По июлю данных пока нет/);
   assert.ok(events.some(e=>e.type==='sources'&&e.items.some(s=>s.cited&&s.fromContext&&s.readStatus==='read')));

   unreadableReview=true;
   const callsBeforeReview=logs.models.length;
   events=await ask([...restored.slice(-2),{role:'user',content:'Откуда число заявок?'}],{searchMode:'off'});
   const softOutput=events.find(e=>e.type==='validated_output').text;
   assert.match(softOutput,/предварительные выводы/);
   assert.match(softOutput,/В отчёте было 18 заявок/);
   assert.match(softOutput,/Прочитанные материалы[\s\S]*https:\/\/reports\.example\.org\/june/);
   assert.doesNotMatch(softOutput,/01234567|90 заявок/);
   assert.equal(logs.models.length-callsBeforeReview,2,'one draft, one review and no retry');
   assert.ok(!events.some(e=>e.type==='verified_claims'));
   assert.ok(events.some(e=>e.type==='work_event'&&e.event.kind==='verify'&&e.event.state==='error'));
   unreadableReview=false;

   events=await ask([...restored.slice(-2),{role:'user',content:'Покажи первую проверенную часть.'}]);
   const early=events.findIndex(e=>e.type==='validated_output'&&e.text.includes('### Заявки за июнь'));
   assert.ok(early>=0);
   assert.equal(events.slice(0,early).filter(e=>e.type==='verified_claims').length,1);
   assert.ok(events.slice(early+1).some(e=>e.type==='status'&&e.stage==='answer'));
   assert.ok(events.at(-1).type==='done');

   events=await ask([{role:'user',content:'Запрос сохранён.'}],{searchMode:'off',model:'gpu'});
   const gpu=events.find(e=>e.type==='error');
   assert.equal(gpu.category,'gpu');
   assert.match(gpu.detail,/CUDA error/);
   assert.doesNotMatch(JSON.stringify(gpu),/dont-send-this/);

   await close(ollama);
   events=await ask([{role:'user',content:'Проверка соединения'}],{searchMode:'off'});
   assert.match(events.find(e=>e.type==='error').text,/Не удалось подключиться к Ollama/);
   assert.equal(events.find(e=>e.type==='error').category,'network');
 }finally{
   await stopChild(child);
   await Promise.allSettled([close(ollama),close(search)]);
   if(dir)await rm(dir,{recursive:true,force:true});
 }
});

test('OpenAI-compatible SSE function call and unsupported-tools model fallback', {timeout:30000}, async()=>{
 const requests=[],searches=[],timeRanges=[];
 let toolLogs='';
 let unsupported=false, silentTools=false, wrongTool=false, emptySearch=false;
 let nativeFreshness=7, plannedFreshness;
 const api=createServer(async(req,res)=>{
   if(req.method==='GET' && req.url.startsWith('/v1/models/')){
     return writeJson(res,{id:decodeURIComponent(req.url.split('/').at(-1)),supported_reasoning_efforts:['high']});
   }
   const b=await parseBody(req);requests.push(b);
   if(b.model==='timeout')return;
   if(b.model==='denied'){
     res.writeHead(401,{'Content-Type':'application/json'});
     res.end(JSON.stringify({error:'Authorization: '+req.headers.authorization}));
     return;
   }
   if(b.model==='interrupted'){
     res.writeHead(200,{'Content-Type':'text/event-stream'});
     res.end('data: '+JSON.stringify({choices:[{delta:{content:'Начало.'}}]})+'\n\n');
     return;
   }
   if(b.model==='reason-json')return writeJson(res,{choices:[{message:{reasoning_content:'Сравниваю.',content:'Итог.'}}]});
   if(b.model==='reason-stats'){
     res.writeHead(200,{'Content-Type':'text/event-stream'});
     res.write('data: '+JSON.stringify({choices:[{delta:{content:'Итог.'}}]})+'\n\n');
     res.end('data: '+JSON.stringify({usage:{completion_tokens_details:{reasoning_tokens:31}}})+'\n\ndata: [DONE]\n\n');
     return;
   }
   if(b.tools&&unsupported){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'tools are not supported by this model'}}));return;}
   if(!b.stream){
     const changed=b.messages.at(-1)?.content==='Да, пожалуйста.';
     if(changed)assert.ok(b.messages.some(m=>m.content.includes('астрономии')));
     const example=JSON.parse(b.messages[0].content.match(/\{"search":true,[^\n]*?\}/u)?.[0]??'{}');
     const plan={...example,search:true,queries:[changed?'Iapetus rotation period Saturn astronomy':'Aha background'],
       purpose:'Проверить тему',...(plannedFreshness===undefined?{}:{freshnessDays:plannedFreshness})};
     return writeJson(res,{choices:[{message:{role:'assistant',content:JSON.stringify(plan)}}]});
   }
   const done=()=>res.end('data: [DONE]\n\n');
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   const emitSse=packet=>res.write('data: '+JSON.stringify(packet)+'\n\n');
   if(b.messages.some(m=>m.role==='tool'||(m.role==='assistant'&&typeof m.content==='string'&&
       (m.content.startsWith('Результаты поиска')||m.content.startsWith('Итог работы поиска'))))){
     emitSse({choices:[{delta:{content:'В общих чертах явление связано с вращением. Точное значение нужно сверить. [выдуманный отчёт](https://example.org/invented) [1]'}}]});return done();
   }
   if(!b.tools){emitSse({choices:[{delta:{content:'Ответ без поиска.'}}]});return done();}
   if(silentTools){
     const question=b.messages.at(-1)?.content;
     const content=question==='Да, пожалуйста.'?'Прежние материалы уже есть.':
       question?.endsWith('?')?'Не уверен.':'Непроверенный черновик [ссылка](https://example.org/unknown).';
     emitSse({choices:[{delta:{content}}]});
     return done();
   }
   if(wrongTool){
     emitSse({choices:[{delta:{tool_calls:[{index:0,id:'wrong-call',type:'function',function:{name:'not_offered',arguments:'{}'}}]}}]});
     return done();
   }
   emitSse({choices:[{delta:{tool_calls:[{index:0,id:'call_abc',type:'function',function:{name:'web_search',arguments:'{"queries":["Aha '}}]}}]});
   const freshness=nativeFreshness===undefined?'':',"freshnessDays":'+nativeFreshness;
   emitSse({choices:[{delta:{tool_calls:[{index:0,function:{arguments:'build"]'+freshness+'}'}}]}}]});
   done();
 });
 const search=createServer((req,res)=>{
   const u=new URL(req.url,'http://localhost');
   searches.push(u.searchParams.get('q'));
   timeRanges.push(u.searchParams.get('time_range'));
   writeJson(res,{results:emptySearch?[]:[{title:'Aha build',url:'https://guide.example.org/aha',content:'Guide to Aha from HSR'}]});
 });
 let dir,child;
 try{
   const [apiPort,searchPort]=await Promise.all([listen(api),listen(search)]);
   dir=await mkdtemp(join(tmpdir(),'aether-api-'));
   await cp(join(SRC,'server.mjs'),join(dir,'server.mjs'));
   await cp(join(SRC,'src'),join(dir,'src'),{recursive:true});
   await cp(join(SRC,'prompts'),join(dir,'prompts'),{recursive:true});
   await mkdir(join(dir,'data'));
   await writeFile(join(dir,'data','config.json'),JSON.stringify({ollamaUrl:'http://127.0.0.1:11434',search:{enabled:true,readPages:false,adapter:'searxng',url:`http://127.0.0.1:${searchPort}`,maxQueries:2,maxResults:5},providers:[{id:'mock',name:'Mock API',baseUrl:`http://127.0.0.1:${apiPort}/v1`,apiKey:'test',modeParam:'reasoning',timeoutSeconds:1}]}));
   const port=await availablePort();
   child=spawn(process.execPath,['server.mjs'],{cwd:dir,env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
   let stderr='';
   child.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
   child.stdout.setEncoding('utf8').on('data',chunk=>{toolLogs+=chunk;});
   const base=`http://127.0.0.1:${port}`;
   let ready=false;
   for(let i=0;i<90;i++){try{const r=await fetch(base+'/api/config');if(r.ok){ready=true;break;}}catch{}await delay(80);}
   assert.ok(ready,'API integration server starts: '+stderr);
   const ask=async(extra={})=>getPackets(await fetch(base+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'api',providerId:'mock',model:'mock-reasoning',searchMode:'auto',reasoningMode:'auto',messages:[{role:'user',content:'Найди Aha build'}],...extra})}));
   const native=await ask();
   assert.ok(native.some(e=>e.type==='validated_output'&&e.text.includes('отключено чтение')));
   assert.match(native.find(e=>e.type==='validated_output').text,/В общих чертах явление связано с вращением/);
   assert.doesNotMatch(native.find(e=>e.type==='validated_output').text,/example\.org\/invented|\[1\]/);
   assert.equal(searches.length,1);
   assert.deepEqual(timeRanges,['week']);
   assert.ok(requests[1].messages.some(m=>m.role==='tool'&&m.tool_call_id==='call_abc'));
   nativeFreshness=undefined;searches.length=0;timeRanges.length=0;
   assert.ok((await ask()).some(e=>e.type==='done'));
   assert.deepEqual(searches,['Aha build']);
   assert.deepEqual(timeRanges,[null]);
   nativeFreshness=7;unsupported=true;searches.length=0;timeRanges.length=0;requests.length=0;
   const fallback=await ask();
   assert.deepEqual(searches,['Aha background']);
   assert.deepEqual(timeRanges,[null]);
   assert.ok(fallback.some(e=>e.type==='validated_output'&&e.text.includes('отключено чтение')));
   const planner=requests.find(m=>!m.tools&&m.stream===false);
   assert.ok(planner);
   assert.match(planner.messages[0].content,/freshnessDays — целое число от 1 до 365/);
   assert.match(planner.messages[0].content,/опусти поле freshnessDays/);
   assert.doesNotMatch(planner.messages[0].content,/"freshnessDays"\s*:\s*0\b/);
   assert.equal(requests.at(-1).messages.filter(m=>m.role==='system').length,1);
   assert.equal(requests.at(-1).messages.at(-1).content,'Найди Aha build');
   searches.length=0;timeRanges.length=0;requests.length=0;plannedFreshness=7;
   const forced=await ask({searchMode:'on'});
   assert.deepEqual(searches,['Aha background']);
   assert.deepEqual(timeRanges,['week']);
   assert.ok(forced.some(e=>e.type==='search_decision'&&e.mode==='on'&&e.enabled));
   assert.ok(forced.some(e=>e.type==='done'));
   searches.length=0;timeRanges.length=0;toolLogs='';plannedFreshness=null;
   const corrected=await ask();
   assert.deepEqual(searches,[],'corrected query reuses the cache entry without a date filter');
   assert.ok(corrected.some(e=>e.type==='search_query'&&e.query==='Aha background'));
   assert.deepEqual(timeRanges,[]);
   assert.ok(corrected.some(e=>e.type==='done'));
   for(let i=0;i<50&&!/"action":"omit_null"}\r?\n/.test(toolLogs);i++) await delay(10);
   const diagnostics=toolLogs.split('\n').slice(0,-1).filter(line=>line.startsWith('{"event":"dtr.')).map(JSON.parse);
   const rejection=diagnostics.find(e=>e.event==='dtr.tool'&&e.code==='INVALID_TOOL_ARGUMENTS');
   assert.equal(rejection?.field,'freshnessDays');
   assert.equal(rejection.received,'null');
   assert.ok(diagnostics.some(e=>e.event==='dtr.planner_correction'&&e.callId===rejection.callId&&e.action==='omit_null'));
   plannedFreshness=undefined;searches.length=0;requests.length=0;
   const disabled=await ask({searchMode:'off',messages:[{role:'user',content:'Объясни, что такое орбита.'}]});
   assert.deepEqual(searches,[]);
   assert.ok(requests.length>0&&requests.every(m=>m.stream&&!m.tools?.some(t=>t.function.name==='web_search')));
   assert.ok(disabled.some(e=>e.type==='delta'&&e.text==='Ответ без поиска.'));
   assert.ok(disabled.some(e=>e.type==='done'));
   unsupported=false;silentTools=true;searches.length=0;requests.length=0;
   const replanned=await ask();
   assert.deepEqual(searches,[]);
   assert.ok(replanned.some(e=>e.type==='search_query'&&e.query==='Aha background'));
   const reset=replanned.findIndex(e=>e.type==='reset_output');
   assert.ok(reset>=0);
   assert.ok(replanned.slice(reset+1).some(e=>e.type==='validated_output'&&e.text.includes('отключено чтение')));
   searches.length=0;requests.length=0;
   const short=await ask({messages:[{role:'user',content:'Откуда происходит персонаж из нового дополнения?'}]});
   assert.deepEqual(searches,[]);
   assert.ok(short.some(e=>e.type==='search_query'&&e.query==='Aha background'));
   assert.ok(short.some(e=>e.type==='reset_output'));
   const [prior]=storedSources([{title:'Aha build',url:'https://guide.example.org/aha',readStatus:'read',excerpt:'Guide to Aha from HSR. Earlier search concerned a different topic.'}]);
   searches.length=0;requests.length=0;emptySearch=true;
   const changed=await ask({messages:[{role:'user',content:'Найди Aha build'},
     {role:'assistant',content:'Вот материалы по Aha.',sources:[prior]},
     {role:'user',content:'Перейдём к астрономии. Можешь уточнить период вращения Япета?'},
     {role:'assistant',content:'Могу поискать по спутнику Сатурна.'},{role:'user',content:'Да, пожалуйста.'}]});
   assert.deepEqual(searches,['Iapetus rotation period Saturn astronomy']);
   assert.ok(requests[0].tools.some(t=>t.function.name==='web_search'));
   assert.equal(requests.filter(r=>!r.stream&&r.messages[0].content.includes('Нативного поиска')).length,1);
   assert.match(changed.find(e=>e.type==='validated_output').text,/не найдено подходящих страниц/);
   assert.match(changed.find(e=>e.type==='validated_output').text,/Точное значение нужно сверить/);
   emptySearch=false;
   silentTools=false;wrongTool=true;searches.length=0;requests.length=0;
   const recovered=await ask();
   assert.deepEqual(searches,[]);
   assert.ok(recovered.some(e=>e.type==='search_query'&&e.query==='Aha background'));
   assert.ok(recovered.some(e=>e.type==='validated_output'&&e.text.includes('отключено чтение')));
   const reasoning=await ask({model:'reason-json',searchMode:'off',reasoningMode:'high'});
   assert.deepEqual(requests.at(-1).reasoning,{effort:'high'});
   assert.ok(reasoning.some(e=>e.type==='reasoning'&&e.text==='Сравниваю.'));
   assert.ok(reasoning.some(e=>e.type==='delta'&&e.text==='Итог.'));
   const stats=await ask({model:'reason-stats',searchMode:'off'});
   assert.ok(stats.some(e=>e.type==='reasoning_usage'&&e.tokens===31));
   assert.ok(!stats.some(e=>e.type==='reasoning'));
   const interrupted=await ask({model:'interrupted',searchMode:'off'});
   assert.ok(interrupted.some(e=>e.type==='delta'));
   assert.equal(interrupted.find(e=>e.type==='error').category,'interrupted');
   const denied=await ask({model:'denied',searchMode:'off'});
   assert.equal(denied.find(e=>e.type==='error').category,'provider');
   assert.doesNotMatch(JSON.stringify(denied),/Bearer test/);
   assert.equal((await ask({model:'timeout',searchMode:'off'})).find(e=>e.type==='error').category,'timeout');
   assert.ok((await ask({model:'reason-json',searchMode:'off'})).some(e=>e.type==='done'));
 }finally{
   await stopChild(child); await Promise.allSettled([close(api),close(search)]);
   if(dir)await rm(dir,{recursive:true,force:true});
 }
});

test('native Anthropic and Gemini endpoints keep reasoning, instructions and final text separate', {timeout:15000}, async()=>{
 const requests=[];
 const upstream=createServer(async(req,res)=>{
   if(req.method==='GET'){res.writeHead(404).end();return;}
   const body=await parseBody(req);
   requests.push({url:req.url,body,headers:req.headers});
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   const emit=data=>res.write('data: '+JSON.stringify(data)+'\n\n');
   if(req.url==='/claude/v1/messages'){
     emit({type:'content_block_start',index:0,content_block:{type:'thinking',thinking:''}});
     emit({type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'Проверяю Anthropic.'}});
     emit({type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:'opaque-test-signature'}});
     emit({type:'content_block_start',index:1,content_block:{type:'text',text:''}});
     emit({type:'content_block_delta',index:1,delta:{type:'text_delta',text:'Ответ Anthropic.'}});
     emit({type:'message_stop'});
   }else{
     emit({candidates:[{content:{parts:[{thought:true,text:'Проверяю Gemini.'}]}}]});
     emit({candidates:[{content:{parts:[{text:'Ответ Gemini.'}]},finishReason:'STOP'}],usageMetadata:{thoughtsTokenCount:24}});
   }
   res.end();
 });
 let dir,child;
 try{
   const upstreamPort=await listen(upstream);
   dir=await mkdtemp(join(tmpdir(),'aether-native-'));
   for(const name of ['server.mjs','src','prompts'])await cp(join(SRC,name),join(dir,name),{recursive:true});
   await mkdir(join(dir,'data'));
   const config={providers:[
     {id:'a',name:'Anthropic',baseUrl:'http://127.0.0.1:'+upstreamPort+'/claude/v1',adapter:'anthropic',apiKey:'mock-a',
      modelOverrides:{example:{reasoning:{control:'anthropic_effort',modes:['high']}}}},
     {id:'g',name:'Gemini',baseUrl:'http://127.0.0.1:'+upstreamPort+'/gemini/v1beta',adapter:'gemini',apiKey:'mock-g',
      modelOverrides:{example:{reasoning:{control:'gemini_level',modes:['high']}}}}
   ]};
   await writeFile(join(dir,'data','config.json'),JSON.stringify(config));
   const port=await availablePort();
   child=spawn(process.execPath,['server.mjs'],{cwd:dir,env:{...process.env,PORT:String(port)},stdio:'ignore'});
   const base='http://127.0.0.1:'+port;
   let ready=false;
   for(let i=0;i<60;i++){try{if((await fetch(base+'/api/config')).ok){ready=true;break;}}catch{}await delay(65);}
   assert.ok(ready);
   const ask=async id=>getPackets(await fetch(base+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({kind:'api',providerId:id,model:'example',reasoningMode:'high',searchMode:'off',
       messages:[{role:'user',content:'Проверка формата.'}]})}));
   const a=await ask('a'),g=await ask('g');
   assert.ok(a.some(event=>event.type==='reasoning'&&event.text==='Проверяю Anthropic.'));
   assert.ok(a.some(event=>event.type==='delta'&&event.text==='Ответ Anthropic.'));
   assert.doesNotMatch(JSON.stringify(a),/opaque-test-signature/);
   assert.equal(requests[0].headers['x-api-key'],'mock-a');
   assert.match(requests[0].body.system,/Учитывай историю/);
   assert.deepEqual(requests[0].body.output_config,{effort:'high'});
   assert.equal(requests[1].headers['x-goog-api-key'],'mock-g');
   assert.match(requests[1].body.systemInstruction.parts[0].text,/Учитывай историю/);
   assert.equal(requests[1].body.generationConfig.thinkingConfig.thinkingLevel,'HIGH');
   assert.ok(g.some(event=>event.type==='reasoning'&&event.text==='Проверяю Gemini.'));
   assert.ok(g.some(event=>event.type==='delta'&&event.text==='Ответ Gemini.'));
   assert.ok(g.some(event=>event.type==='reasoning_usage'&&event.tokens===24));
 }finally{
   await stopChild(child);
   await close(upstream);
   if(dir)await rm(dir,{recursive:true,force:true});
 }
});
