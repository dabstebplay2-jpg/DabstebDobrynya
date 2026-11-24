import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {cp,mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {cleanChatReasoning,currentReasoning,resolveReasoning,resolvedParameters,validReasoningChoice} from '../src/model-control.mjs';
import {catalogRecord,effectiveModel,fetchModelInfo} from '../src/providers.mjs';
import {prepareModelRequest,reasoningParameters} from '../src/model-protocol.mjs';
import {settingsKey} from '../src/model-settings.mjs';

const transport = (adapter,origin='https://gateway.example') => ({id:adapter,name:adapter,adapter,baseUrl:origin+'/v1'});
const cap = (adapter,record={},options={}) => {
  const provider=transport(adapter,options.origin);
  const raw={id:'sample',name:'sample',...record};
  return effectiveModel({...provider,...options.provider},options.id||'sample',catalogRecord(raw,adapter)).reasoning;
};
const wire = (adapter,capability,choice,latest = {content:'Привет'}) =>
  resolvedParameters(capability.control,resolveReasoning(capability,choice,latest),reasoningParameters,adapter);

test('registry uses advertised Ollama levels, old confirmed families, and leaves ambiguous flags unexposed',async()=>{
  const gateway=transport('ollama');
  const detail=await fetchModelInfo(gateway,'qwen3.5:9b',{fetcher:async(url,options)=>{
    assert.equal(new URL(url).pathname,'/v1/api/show');
    assert.equal(options.method,'POST');
    assert.deepEqual(JSON.parse(options.body),{model:'qwen3.5:9b'});
    return Response.json({capabilities:['completion','thinking'],thinking:{values:[true,false],default:true}});
  }});
  const quick=effectiveModel(gateway,'qwen3.5:9b',detail).reasoning;
  assert.equal(quick.kind,'toggle');
  assert.equal(quick.default,'on');
  assert.deepEqual(wire('ollama',quick,{reasoningMode:'none'}),{think:false});
  assert.deepEqual(wire('ollama',quick,{reasoningMode:'on'}),{think:true});
  const named=cap('ollama',{capabilities:['thinking'],thinking:{values:['low','medium','high'],default:'medium'}});
  assert.deepEqual(named.levels,['low','medium','high']);
  assert.equal(named.off,false);
  assert.equal(validReasoningChoice({reasoningMode:'none'},named),false);
  assert.equal(cap('ollama',{capabilities:['thinking'],details:{family:'qwen35'}}).source,'provider_registry');
  assert.equal(cap('ollama',{capabilities:['thinking'],details:{family:'gptoss'}}).off,false);
  assert.equal(cap('ollama',{name:'qwen3.5:9b',capabilities:['thinking']}).kind,'unknown');
  assert.equal(cap('ollama',{capabilities:['completion']}).kind,'unsupported');
});

test('documented model rules are attached to provider origins and explicit metadata overrides manual values',()=>{
  assert.equal(cap('openai',{}, {id:'gpt-5'}).kind,'unknown');
  const official=cap('openai',{}, {id:'gpt-5',origin:'https://api.openai.com'});
  assert.deepEqual(official.levels,['minimal','low','medium','high']);
  const provider={modelOverrides:{sample:{reasoning:{control:'reasoning_effort',modes:['max']}}}};
  const info=cap('openai',{supported_parameters:['reasoning_effort'],supported_reasoning_efforts:['high']},{provider});
  assert.deepEqual(info.levels,['high']);
  assert.equal(info.source,'provider_metadata');
  const manual=cap('openai',{}, {provider});
  assert.equal(manual.source,'user_configuration');
  assert.deepEqual(manual.levels,['max']);
  const incompatible=cap('openai',{}, {provider:{modelOverrides:{sample:{reasoning:{control:'gemini_budget',budget:{min:1,max:100}}}}}});
  assert.equal(incompatible.kind,'unknown');
});

test('different wire formats, numeric bounds, and adaptive mode plus effort',()=>{
  const polza=cap('polza',{top_provider:{supported_parameters:['reasoning','reasoning_effort'],capabilities:{
    reasoning_effort:{values:['max','high','low','none']},reasoning_toggle:{status:'supported'}}}});
  assert.deepEqual(polza.levels,['low','high','max']);
  assert.deepEqual(wire('polza',polza,{reasoningMode:'max'}),{reasoning:{effort:'max'}});
  assert.deepEqual(wire('polza',polza,{reasoningMode:'none'}),{reasoning:{enabled:false}});
  assert.equal(validReasoningChoice({reasoningMode:'xhigh'},polza),false);
  const claudeOnPolza=cap('polza',{id:'anthropic/claude-opus-4.7',
    top_provider:{capabilities:{reasoning_effort:{values:['low','high','max']}}}},
    {id:'anthropic/claude-opus-4.7',origin:'https://api.polza.ai'});
  assert.deepEqual(wire('polza',claudeOnPolza,{reasoningMode:'high'}),{reasoning:{type:'adaptive',effort_level:'high'}});
  const openai=cap('openai',{supported_parameters:['reasoning_effort'],supported_reasoning_efforts:['low','medium','high','xhigh','max']});
  assert.equal(openai.levels.length,5);
  assert.deepEqual(wire('openai',openai,{reasoningMode:'xhigh'}),{reasoning_effort:'xhigh'});
  const nested=cap('openai',{supported_parameters:['reasoning'],supported_reasoning_efforts:['low','medium','high']});
  assert.deepEqual(wire('openai',nested,{reasoningMode:'high'}),{reasoning:{effort:'high'}});
  const payload={model:'sample',messages:[{role:'user',content:'Test'}],stream:true};
  const anthropic=cap('anthropic',{capabilities:{thinking:{types:{adaptive:{supported:true},disabled:true}},effort:{high:true}}});
  const adapt=wire('anthropic',anthropic,{thinkingMode:'adaptive',reasoningMode:'high'});
  assert.deepEqual(wire('anthropic',anthropic,{thinkingMode:'none',reasoningMode:'high'}),{thinking:{type:'disabled'}});
  assert.deepEqual(wire('anthropic',anthropic,{thinkingMode:'adaptive'}),{thinking:{type:'adaptive'}});
  const native=prepareModelRequest({...payload,...adapt},transport('anthropic'),null,'api').body;
  assert.deepEqual(native.thinking,{type:'adaptive'});
  assert.deepEqual(native.output_config,{effort:'high'});
  const gemini=cap('gemini',{}, {id:'gemini-2.5-pro',origin:'https://generativelanguage.googleapis.com'});
  assert.equal(validReasoningChoice({reasoningBudget:0},gemini),false);
  assert.equal(validReasoningChoice({reasoningBudget:32769},gemini),false);
  const budget=wire('gemini',gemini,{reasoningBudget:321});
  assert.deepEqual(prepareModelRequest({...payload,...budget},transport('gemini'),null,'api').body.generationConfig.thinkingConfig,
    {thinkingBudget:321,includeThoughts:true});
  const levels=cap('gemini',{thinking:{levels:['LOW','HIGH']}});
  assert.deepEqual(wire('gemini',levels,{reasoningMode:'low'}),{thinkingConfig:{thinkingLevel:'LOW',includeThoughts:true}});
});

test('Auto uses the active turn, defaults on ambiguity, and does not manufacture max or token budgets',()=>{
  const local=cap('ollama',{capabilities:['thinking'],thinking:{values:[true,false]}});
  const mode={reasoningMode:'dabi_auto'};
  assert.deepEqual(wire('ollama',local,mode,{content:'Привет! Как дела?'}),{think:false});
  assert.deepEqual(wire('ollama',local,mode,{content:'Реализуй адаптивный поиск.'}),{think:true});
  assert.deepEqual(wire('ollama',local,mode,{content:'Что думаешь об этом?'}),{});
  assert.equal(resolveReasoning(local,mode,{content:'Привет',attachments:[{}]}).mode,'on');
  const levels=cap('openai',{supported_reasoning_efforts:['low','medium','high','xhigh','max']});
  assert.deepEqual(wire('openai',levels,mode,{content:'Докажи теорему'}),{reasoning_effort:'high'});
  const noLevels=cap('gemini',{thinking:{budget:{min:128,max:2624}}});
  assert.equal(validReasoningChoice(mode,noLevels),false);
});

test('preferences apply in chat, profile, then provider order and are sanitised by full model ID',()=>{
  const local=cap('ollama',{capabilities:['thinking'],thinking:{values:[true,false]}});
  const profile={reasoningMode:'on',instructions:'other config'};
  assert.deepEqual(currentReasoning({reasoningMode:'none'},profile,local),{reasoningMode:'none'});
  assert.deepEqual(currentReasoning({reasoningMode:'max'},profile,local),{reasoningMode:'on'});
  assert.deepEqual(currentReasoning(null,{reasoningMode:'low'},local),{});
  const key=settingsKey('api','polza','deepseek/deepseek-v4.1-flash-1017'), value={reasoningMode:'max'};
  assert.deepEqual(cleanChatReasoning({[key]:{...value,secrets:'not a field'},evil:value,
    ['["api",1,"bad"]']:value, ['["ollama","","local"]']:{reasoningMode:'bad'}}),{[key]:value});
});

async function listen(server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
}

const project=fileURLToPath(new URL('..',import.meta.url));

test('running server sends selected thinking to both chat protocols, streams output and restores the chat after restart', {timeout:25000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dabi-model-control-'));
  const requests=[];
  const upstream=createServer(async (req,res)=>{
    const reply=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
    const model=decodeURIComponent(req.url.split('/').at(-1));
    if (req.url.startsWith('/v1/models/')) {
      if (model==='plain') return reply({id:model,thinking:false});
      if (model==='unknown') return reply({id:model});
      if (model==='invalid-but-advertised') return reply({id:model,supported_parameters:['reasoning_effort'],supported_reasoning_efforts:['max']});
      return reply({id:model,supported_parameters:['reasoning_effort'],supported_reasoning_efforts:['low','medium','high','xhigh','max']});
    }
    const chunks=[];
    for await(const part of req) chunks.push(part);
    const body=JSON.parse(Buffer.concat(chunks));
    if (req.url==='/api/show') return reply({capabilities:['completion','thinking','tools'],
      thinking:body.model==='levels:3'?{values:['low','medium','high'],default:'medium'}:{values:[false,true],default:true}});
    requests.push(body);
    if (req.url==='/api/chat') {
      res.setHeader('Content-Type','application/x-ndjson');
      if (body.think===true) res.write(JSON.stringify({message:{thinking:'Текст от Ollama'}})+'\n');
      res.write(JSON.stringify({message:{content:'При'}})+'\n');
      return res.end(JSON.stringify({message:{content:'вет!'},done:true})+'\n');
    }
    if (body.model==='invalid-but-advertised') {
      res.statusCode=400;
      return reply({error:{message:'Unsupported reasoning_effort. Authorization: Bearer private-credential'}});
    }
    res.setHeader('Content-Type','text/event-stream');
    res.write('data: {"choices":[{"delta":{"reasoning_content":"Отдельное рассуждение"}}]}\n\n');
    res.write('data: {"choices":[{"delta":{"content":"Ответ"},"finish_reason":"stop"}]}\n\n');
    res.end('data: [DONE]\n\n');
  });
  const upstreamPort=await listen(upstream);
  const unused=createServer();
  const port=await listen(unused);
  await new Promise(resolve=>unused.close(resolve));
  const apiRoot='http://127.0.0.1:'+port;
  let child;
  async function stop() {
    if (!child||child.exitCode!==null) return;
    const exit=once(child,'exit');
    child.kill();
    await exit;
    child=null;
  }
  t.after(async()=>{
    await stop();
    await new Promise(resolve=>upstream.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });
  for (const path of ['server.mjs','src','vendor','prompts']) await cp(join(project,path),join(dir,path),{recursive:true});
  await mkdir(join(dir,'data'));
  await writeFile(join(dir,'data','config.json'),JSON.stringify({ollamaUrl:'http://127.0.0.1:'+upstreamPort,
    providers:[{id:'gateway',adapter:'openai',name:'Compatible',baseUrl:'http://127.0.0.1:'+upstreamPort+'/v1',apiKey:'private-credential'}]}));
  async function start() {
    child=spawn(process.execPath,['server.mjs'],{cwd:dir,env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
    let error='';
    child.stderr.on('data',part=>error+=part);
    for(let i=0;i<180;i++){
      try {if((await fetch(apiRoot+'/api/chats')).ok)return;}catch {}
      if(child.exitCode!==null)throw Error(error);
      await delay(20);
    }
    assert.fail('Dabi did not start');
  }
  const call=(path,method='GET',body)=>fetch(apiRoot+path,{method,...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
  const selected={kind:'ollama',model:'qwen3.5:9b'}, remote={kind:'api',providerId:'gateway',model:'five'};
  const send=async(selection,reasoningChoice,extra={})=>call('/api/chat','POST',{...selection,reasoningChoice,
    searchMode:'off',messages:[{role:'user',content:'Привет'}],...extra});
  const packets=async response=>{
    assert.equal(response.status,200);
    return (await response.text()).trim().split('\n').filter(Boolean).map(JSON.parse);
  };
  await start();
  const profile=await call('/api/model-settings','PUT',{...selected,active:{reasoningMode:'on'},activePreset:'saved',
    presets:[{id:'saved',name:'Локальный',values:{reasoningMode:'on'}}]});
  assert.equal((await profile.json()).activePreset,'saved');
  const first=await packets(await send(selected,{reasoningMode:'none'}));
  assert.equal(requests.at(-1).think,false);
  assert.equal(requests.at(-1).options.think,undefined);
  assert.equal(first.filter(event=>event.type==='delta').map(event=>event.text).join(''),'Привет!');
  assert.equal(first.some(event=>event.type==='reasoning'),false);
  const thinking=await packets(await send(selected,null));
  assert.equal(requests.at(-1).think,true);
  assert.ok(thinking.some(event=>event.type==='reasoning'&&event.text==='Текст от Ollama'));
  await packets(await send({...selected,model:'levels:3'},{reasoningMode:'high'}));
  assert.equal(requests.at(-1).think,'high');
  const compatible=await packets(await send(remote,{reasoningMode:'max'}));
  assert.equal(requests.at(-1).reasoning_effort,'max');
  assert.equal(requests.at(-1).reasoning,undefined);
  assert.ok(compatible.some(event=>event.type==='reasoning'));
  assert.ok(compatible.some(event=>event.type==='delta'&&event.text==='Ответ'));
  await packets(await send({...remote,model:'plain'},null));
  assert.equal(requests.at(-1).reasoning_effort,undefined);
  const before=requests.length;
  const invalid=await send({...remote,model:'unknown'},{reasoningMode:'max'});
  assert.equal(invalid.status,400);
  assert.match(await invalid.text(),/недоступен/i);
  assert.equal(requests.length,before);
  const rejected=await packets(await send({...remote,model:'invalid-but-advertised'},{reasoningMode:'max'}));
  assert.equal(requests.length,before+1);
  assert.ok(rejected.some(event=>event.code==='MODEL_REASONING_PROVIDER_REJECTED'));
  assert.doesNotMatch(JSON.stringify(rejected),/private-credential/);
  const chatId='chat-model-control';
  const key=settingsKey(selected.kind,selected.providerId,selected.model);
  const history=[{id:'u',role:'user',content:'Сохрани это сообщение'},{id:'a',role:'assistant',content:'Ответ'}];
  const stored=await call('/api/chats','PUT',{chats:[{id:chatId,title:'Существующий чат',selection:selected,
    modelReasoning:{[key]:{reasoningMode:'none'}},messages:history,showReasoning:false}]});
  assert.ok(stored.ok);
  await stop();
  await start();
  const {chats}=await (await call('/api/chats')).json();
  assert.equal(chats[0].selection.model,selected.model);
  assert.deepEqual(chats[0].messages.map(({id,role,content})=>({id,role,content})),history);
  assert.deepEqual(chats[0].modelReasoning,{[key]:{reasoningMode:'none'}});
  assert.equal(chats[0].showReasoning,false);
  const saved=await (await call('/api/config')).json();
  assert.equal(saved.modelSettings[key].presets[0].name,'Локальный');
  await packets(await send(selected,undefined,{chatId}));
  assert.equal(requests.at(-1).think,false);
});
