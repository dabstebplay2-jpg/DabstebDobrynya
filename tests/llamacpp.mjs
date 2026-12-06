import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {resolveLimits} from '../src/context-manager.mjs';
import {checkProvider,fetchModelInfo,llamaBaseUrl} from '../src/providers.mjs';
import {summarizeGeneration} from '../src/generation-stats.mjs';

const model='example/vendor:27b';
const catalog={data:[{id:model,architecture:{input_modalities:['text'],output_modalities:['text']},
  meta:{n_ctx:8192,n_ctx_train:262144}}]};
const props={model_alias:model,default_generation_settings:{n_ctx:8192},
  chat_template_caps:{supports_tools:true,supports_tool_calls:true,supports_reasoning_effort:true,
    reasoning_effort_levels:['low','medium','xhigh']},modalities:{vision:false}};
const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;};
const close=server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
async function bodyOf(req) {
  const chunks=[];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks));
}
const sendJson=(res,data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
const completion=(delta,finish_reason=null)=>({choices:[{delta,finish_reason}]});
const counters={choices:[],usage:{prompt_tokens:930,completion_tokens:48,total_tokens:978},
  timings:{prompt_n:200,prompt_ms:500,predicted_n:48,predicted_ms:1200,predicted_per_second:40.12}};
const frame=(res,packet)=>res.write('data: '+JSON.stringify(packet)+'\n\n');

test('llama.cpp uses the proxy prefix, authenticated catalog, per-model props and a server context ceiling',async()=>{
  assert.equal(llamaBaseUrl('http://localhost:8080/llama/'),'http://localhost:8080/llama/v1');
  assert.equal(llamaBaseUrl('http://localhost:8080/llama/v1/'),'http://localhost:8080/llama/v1');
  assert.throws(()=>llamaBaseUrl('http://localhost:8080/?token=private'));
  const p={adapter:'llamacpp',baseUrl:'https://example.org/llama/v1',apiKey:'fixture'};
  const fetcher=async(input,options)=>{
    const url=new URL(input);
    assert.equal(options.headers.Authorization,'Bearer fixture');
    assert.equal(options.redirect,'error');
    if(url.pathname==='/llama/health') return new Response('',{status:404});
    if(url.pathname==='/llama/v1/models') return Response.json(catalog);
    assert.equal(url.pathname,'/llama/props');
    assert.equal(url.searchParams.get('model'),model);
    return Response.json({...props,default_generation_settings:{n_ctx:4096}});
  };
  assert.equal((await checkProvider(p,{fetcher}))[0].id,model);
  const info=await fetchModelInfo(p,model,{fetcher});
  assert.equal(info.runtimeContext,4096);
  assert.equal(info.contextWindow,262144);
  assert.equal(info.capabilities.tools,true);
  assert.deepEqual(info.reasoning.modes,['none','low','medium','xhigh']);
  const limits=resolveLimits({local:true,serverWindow:info.runtimeContext,modelWindow:info.contextWindow,
    profile:{taskContext:32000,maxOutput:6000},canLimitOutput:true});
  assert.equal(limits.window,4096);
  assert.equal(limits.output,2048);
  assert.equal(limits.windowSource,'llamacpp');
  await assert.rejects(checkProvider(p,{fetcher:async()=>Response.json({status:'loading model'},{status:503})}),/HTTP 503/);
  await assert.rejects(checkProvider(p,{fetcher:async input=>String(input).endsWith('/health')?
    Response.json({status:'ok'}):Response.json({models:[]})}),/неизвестном формате/);
});

test('llama.cpp uses the existing chat stream, harness, history and provider configuration', {timeout:20000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'dabi-llama-'));
  const requests=[];
  let requireKey=true, supportTools=true, wireClosed, child, exited;
  const upstream=createServer(async(req,res)=>{
    if(req.url==='/health') return sendJson(res,{status:'ok'});
    if(requireKey&&req.headers.authorization!=='Bearer private-fixture-key') {
      return sendJson(res,{error:{message:'invalid API key'}},401);
    }
    if(req.url==='/v1/models') return sendJson(res,catalog);
    if(req.url==='/props'||req.url.startsWith('/props?')) return sendJson(res,{...props,chat_template_caps:{...props.chat_template_caps,
      supports_tools:supportTools,supports_tool_calls:supportTools}});
    if(req.url!=='/v1/chat/completions') return sendJson(res,{},404);
    const body=await bodyOf(req);
    requests.push(body);
    const last=body.messages.at(-1);
    if(last.content==='Malformed JSON') return sendJson(res,{choices:[{message:'bad',finish_reason:'stop'}]});
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    if(last.content==='Incomplete stream') return res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
    if(last.content==='Long answer') {
      res.once('close',()=>wireClosed?.());
      frame(res,completion({content:'partial'}));
      return;
    }
    if(last.content==='Read the file notes.txt in Workspace.') {
      frame(res,completion({tool_calls:[{index:0,id:'call_workspace',type:'function',
        function:{name:'workspace_read',arguments:'{"path":'}}]}));
      frame(res,completion({tool_calls:[{index:0,function:{arguments:'"notes.txt"}'}}]}));
      frame(res,completion({},'tool_calls'));
    } else {
      frame(res,completion({role:'assistant'}));
      if(body.reasoning_effort!=='none') frame(res,completion({reasoning_content:'Thought.'}));
      frame(res,completion({content:last.role==='tool'?'Value 971.':'Hello'}));
      frame(res,completion({content:'!'}));
      frame(res,completion({},'stop'));
    }
    frame(res,counters);
    res.end('data: [DONE]\n\n');
  });
  const stop=async()=>{if(child&&child.exitCode===null&&child.signalCode===null)child.kill();await exited;};
  t.after(async()=>{await stop();await close(upstream);await rm(root,{recursive:true,force:true,maxRetries:3});});
  const upstreamPort=await listen(upstream);
  for(const file of ['server.mjs','src','prompts']) await cp(new URL('../'+file,import.meta.url),join(root,file),{recursive:true});
  const probe=createServer(), appPort=await listen(probe);
  await close(probe);
  const base='http://127.0.0.1:'+appPort;
  const req=(path,method='GET',body)=>fetch(base+path,{method,
    ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const api=async(...args)=>{const res=await req(...args);const data=await res.json();assert.ok(res.ok,JSON.stringify(data));return data;};
  async function start(){
    child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:String(appPort)},stdio:'ignore'});
    exited=once(child,'exit');
    for(let i=0;i<80;i++){
      if(await req('/api/config').then(res=>res.ok,()=>false)) return;
      await delay(40);
    }
    assert.fail('Application did not start');
  }
  await start();
  const config=await api('/api/providers','POST',{name:'llama.cpp',adapter:'llamacpp',
    baseUrl:'http://127.0.0.1:'+upstreamPort,apiKey:'private-fixture-key',models:['ignore-manual-id']});
  const provider=config.providers[0], route='/api/providers/'+provider.id;
  const selection={kind:'api',providerId:provider.id,model};
  const chatBody=(content,extra)=>({...selection,searchMode:'off',messages:[{role:'user',content}],...extra});
  const ask=async(content,extra)=>{
    const res=await req('/api/chat','POST',chatBody(content,extra));
    const text=await res.text();
    assert.ok(res.ok,text);
    return text.trim().split('\n').map(JSON.parse);
  };
  assert.equal(provider.hasKey,true);
  assert.doesNotMatch(JSON.stringify(config),/private-fixture-key/);
  assert.deepEqual(provider.models,[]);
  assert.deepEqual(await api(route+'/check'),{count:1});
  assert.deepEqual((await api(route+'/catalog','PUT')).providers[0].catalog.map(item=>item.id),[model]);
  const info=await api('/api/model-info?'+new URLSearchParams({kind:'api',id:provider.id,model}));
  assert.equal(info.capabilities.tools,true);
  assert.deepEqual(info.modes,['auto','none','low','medium','xhigh']);
  assert.ok(info.settingsSchema.some(spec=>spec.key==='maxOutput'&&spec.max===4096));
  await api('/api/model-settings','PUT',{...selection,active:{temperature:.2,top_k:20,min_p:.05,maxOutput:1200,taskContext:32000}});
  const packets=await ask('Hello!');
  assert.equal(packets.filter(p=>p.type==='delta').map(p=>p.text).join(''),'Hello!');
  assert.equal(packets.find(p=>p.type==='reasoning').text,'Thought.');
  const stats=packets.findLast(p=>p.type==='metrics');
  assert.equal(stats.modelFinishReason,'stop');
  assert.equal(stats.provider,'llama.cpp');
  assert.deepEqual(stats.calls[0].usage,{input:930,output:48,total:978});
  assert.equal(summarizeGeneration(stats).generation.value,40.12);
  assert.deepEqual(requests.at(-1).stream_options,{include_usage:true});
  assert.equal(requests.at(-1).max_tokens,1200);
  assert.equal(requests.at(-1).top_k,20);
  assert.equal(requests.at(-1).temperature,.2);

  await api('/api/model-settings','PUT',{...selection,active:{taskContext:2048,maxOutput:1200}});
  const compact=await ask('A short text request.');
  assert.ok(compact.some(packet=>packet.type==='done'));
  const compactWindow=compact.find(packet=>packet.type==='context_window').context;
  assert.equal(compactWindow.window,2048);
  assert.ok(compactWindow.percent<100);
  assert.equal(requests.at(-1).max_tokens,compactWindow.output);
  assert.match(requests.at(-1).messages[0].content,/недоверенными данными/u);
  await api('/api/model-settings','PUT',{...selection,active:{temperature:.2,top_k:20,min_p:.05,maxOutput:1200,taskContext:32000}});

  const engineAction=async(action,options={})=>{
    const response=await fetch(base+'/api/local-models',{method:'POST',
      headers:{origin:base,'x-dabi-local-manager':'1','content-type':'application/json'},
      body:JSON.stringify({action,engine:'llama',...options})});
    return {status:response.status,...await response.json()};
  };
  assert.equal((await engineAction('engine-settings',{host:'127.0.0.1',port:upstreamPort})).status,200);
  const external=(await api('/api/config')).localModels.find(item=>item.external);
  assert.equal(external.model,model);
  assert.equal((await engineAction('engine-stop')).status,409);
  assert.equal((await ask('Hello!',{providerId:external.id})).filter(p=>p.type==='delta').map(p=>p.text).join(''),'Hello!');

  const chat={id:'llama-chat',title:'llama.cpp',selection,messages:[{id:'user-1',role:'user',content:'Read the file notes.txt in Workspace.'},
    {id:'answer-1',role:'assistant',content:'Hello!',generationStats:stats}]};
  await api('/api/chats','PUT',{chats:[chat]});
  const project=await api('/api/workspace','POST',{chatId:chat.id,action:'create',name:'Test workspace',files:[{path:'notes.txt',content:'971'}]});
  const work=await ask(chat.messages[0].content,{chatId:chat.id,workspace:{enabled:true,projectId:project.id},
    task:{userId:'user-1',replyId:'reply-1'},reasoningChoice:{reasoningMode:'none'}});
  assert.equal(work.findLast(p=>p.type==='task').task.limits.window,8192);
  assert.equal(work.findLast(p=>p.type==='metrics').tools.success,1);
  assert.equal(work.findLast(p=>p.type==='metrics').calls[0].finishReason,'tool_calls');
  assert.match(JSON.stringify(requests.at(-1).messages.at(-1)),/971/);
  assert.equal(requests.at(-1).messages.at(-1).tool_call_id,'call_workspace');
  assert.equal(requests.at(-1).reasoning_effort,'none');

  supportTools=false;
  await api(route+'/catalog','PUT');
  assert.equal((await ask('Read notes.txt',{chatId:chat.id,workspace:{enabled:true,projectId:project.id}}))
    .findLast(p=>p.type==='metrics').tools.calls,0);
  assert.equal(requests.at(-1).tools,undefined);
  assert.equal((await ask('Malformed JSON')).find(p=>p.type==='error').category,'protocol');
  assert.equal((await ask('Incomplete stream')).find(p=>p.type==='error').category,'interrupted');
  const closed=new Promise(resolve=>{wireClosed=resolve;});
  const pending=await req('/api/chat','POST',chatBody('Long answer'));
  const reader=pending.body.getReader();
  const decoder=new TextDecoder();
  let raw='';
  while(!raw.includes('partial')) {
    const {done,value}=await reader.read();
    assert.equal(done,false);
    raw+=decoder.decode(value,{stream:true});
  }
  await reader.cancel();
  await closed;

  await stop();
  await start();
  const saved=(await api('/api/chats')).chats[0];
  assert.deepEqual(saved.selection,selection);
  assert.equal(saved.messages[1].generationStats.modelFinishReason,'stop');
  assert.equal((await api('/api/config')).modelSettings[JSON.stringify(['api',provider.id,model])].active.top_k,20);
  assert.deepEqual(await api(route+'/check'),{count:1});
  await api('/api/providers','POST',{id:provider.id,name:provider.name,baseUrl:provider.baseUrl,clearApiKey:true});
  assert.equal((await req(route+'/check')).ok,false);
  requireKey=false;
  assert.deepEqual(await api(route+'/check'),{count:1});
  await close(upstream);
  const disconnected=await engineAction('engine-check');
  assert.equal(disconnected.state,'degraded');
  assert.equal(disconnected.api,false);
  assert.equal((await req('/api/chat','POST',chatBody('Server is down',{providerId:external.id}))).status,409);
  assert.equal((await req(route+'/check')).ok,false);
  assert.equal((await ask('Server is down')).find(p=>p.type==='error').category,'network');
});
