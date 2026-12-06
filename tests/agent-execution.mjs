import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startFixtureServer} from './support/http-fixture.mjs';
import {fixturePhases} from './support/trace.mjs';
import {createAgentExecution,toolDisposition} from '../src/agent-execution.mjs';
import {toolRegistry} from '../src/tool-registry.mjs';

test('progress distinguishes a changed resource from normalized duplicate inputs and another range',async()=>{
  const events=[];
  const execution=createAgentExecution(packet=>events.push(packet));
  let content='original';
  const registry=toolRegistry([{name:'read',permission:'read',available:()=>true,
    describe:()=>({function:{name:'read',parameters:{type:'object',properties:{path:{type:'string'},offset:{type:'integer'}}}}}),
    progressKey:args=>({...args,offset:args.offset??0}),run:({path,offset})=>({path,offset:offset??0,content})}],new Set(['read']));
  async function run(rawArguments){
    assert.equal(execution.admit(),null);
    return execution.observe(await registry.invoke({name:'read',rawArguments},registry.offer()));
  }
  assert.equal((await run({path:'demo.txt'})).progressed,true);
  assert.equal((await run('{"offset":0,"path":"demo.txt"}')).progressed,false);
  content='updated';
  assert.equal((await run({path:'demo.txt',offset:0})).progressed,true);
  assert.equal((await run({path:'demo.txt',offset:14})).progressed,true);
  for(let i=0;i<3;i++)assert.equal((await run({path:'demo.txt',offset:14})).progressed,false);
  assert.ok(execution.stagnant());
  assert.equal(execution.snapshot().repeated,4);assert.equal(execution.snapshot().usefulRepeats,1);
  assert.equal(execution.finalize('no_progress'),true);assert.equal(execution.finalize('length'),false);
  assert.deepEqual(events.map(({state,sequence,reason})=>[state,sequence,reason]),[['finalize',1,'no_progress']]);
});

test('tool error classes distinguish limits, permissions, correction, transient errors and cancellation',()=>{
  for(const [code,category,retryable] of [['FOLDER_OPERATION_BUDGET','budget'],['FOLDER_PERMISSION_DENIED','permission'],
    ['FOLDER_PERMISSION_REVOKED','cancelled'],['INVALID_TOOL_ARGUMENTS','arguments',true],['HTTP_TEMPORARY','transient',true],
    ['TOOL_NOT_AVAILABLE','unavailable'],['TOOL_OUTCOME_UNKNOWN','execution']]) {
    assert.equal(toolDisposition({code,retryable}),category);
  }
});

test('turn budget blocks dispatch, never repeats a mutation, and keeps permission failures specific',async()=>{
  let writes=0,enabled=true;
  const set=new Set(['mutate']);
  const registry=toolRegistry([{name:'write',permission:'mutate',mutates:true,available:()=>enabled,
    describe:()=>({function:{name:'write',parameters:{type:'object',properties:{path:{type:'string'}}}}}),
    run:()=>({revision:++writes})}],set);
  const execution=createAgentExecution(()=>{},{limits:{toolCalls:2,noProgress:3}});
  const offered=registry.offer();
  const call={name:'write',rawArguments:{path:'same.txt'}};
  for(let step=0;step<3;step++)execution.observe(await registry.invoke(call,offered,{block:execution.admit()}));
  assert.equal(writes,1);assert.equal(execution.snapshot().blocked,1);assert.equal(execution.snapshot().repeated,1);
  enabled=false;assert.equal(registry.reason('write').code,'TOOL_NOT_AVAILABLE');
  set.clear();assert.equal(registry.reason('write').code,'TOOL_PERMISSION_REQUIRED');
});

test('real HTTP path finalizes mixed tool batches and preserves useful results after final provider failure', {timeout:30000},async t=>{
  const phases=fixturePhases(t,import.meta.url);
  phases.enter('fixture preparation');
  const payloads=new Map();
  const backend=createServer(async(req,res)=>{
    const json=(value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
    if(req.url!=='/v1/chat/completions')return json({data:[{id:'fixture'}]});
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    const name=body.messages.find(message=>message.role==='user'&&message.content.includes('fixture-'))?.content.match(/fixture-[\w-]+/u)?.[0];
    assert.ok(name);const turns=payloads.get(name)||[];turns.push(body);payloads.set(name,turns);
    const reply=(delta,reason='stop')=>{
      res.setHeader('Content-Type','text/event-stream');
      res.end([delta,{finish_reason:reason,delta:{}}].map((item,i)=>'data: '+JSON.stringify({choices:[i?item:{delta:item}]})+'\n\n').join('')+'data: [DONE]\n\n');
    };
    const call=(i,tool,args)=>({index:i,id:'run-'+i,type:'function',function:{name:tool,arguments:JSON.stringify(args)}});
    if(name==='fixture-short')return reply({content:'Здравствуйте.'});
    if(name==='fixture-length')return reply({content:'Первый полезный фрагмент.'},'length');
    if(turns.length===1){
      const calls=name==='fixture-workspace'?Array.from({length:27},(_,i)=>call(i,'workspace_read',{path:'data.txt',offset:i,limit:5})):
        name==='fixture-repeat'?Array.from({length:6},(_,i)=>call(i,'folder_read',{path:'data.txt',...(i%2?{offset:0}:{}),limit:80})):
        Array.from({length:14},(_,i)=>call(i,'folder_read',{path:'report-'+i+'.txt',limit:80}));
      return reply({tool_calls:calls},'tool_calls');
    }
    if(name==='fixture-final-failure')return json({error:{message:'provider unavailable'}},503);
    return reply({content:'Подтверждённые результаты прочитаны. Остальное проверить не удалось.'});
  });
  await new Promise(resolve=>backend.listen(0,'127.0.0.1',resolve));
  const probe=createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const root=await mkdtemp(fileURLToPath(new URL('../dabi-agent-fixture-',import.meta.url)));let app;
  t.after(async()=>{
    phases.enter('process teardown');await app?.stop();
    phases.enter('resource cleanup');
    backend.closeAllConnections();await new Promise(resolve=>backend.close(resolve));
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:150});phases.finish();
  });
  for(const file of ['server.mjs','src','prompts'])await cp(new URL('../'+file,import.meta.url),join(root,file),{recursive:true});
  await mkdir(join(root,'data'));await mkdir(join(root,'fixture'));
  await writeFile(join(root,'fixture','data.txt'),'FIXTURE CODE 42.');
  for(let i=0;i<14;i++)await writeFile(join(root,'fixture','report-'+i+'.txt'),'CONFIRMED CODE '+(800+i));
  await writeFile(join(root,'data','config.json'),JSON.stringify({search:{enabled:false},providers:[{id:'example',name:'Example',
    adapter:'openai',baseUrl:'http://127.0.0.1:'+backend.address().port+'/v1',models:['fixture']}]}));
  phases.enter('server launch');
  app=startFixtureServer({directory:root,port,signal:t.signal});
  await app.spawned;
  phases.enter('server readiness');
  await app.ready;
  const origin='http://127.0.0.1:'+port;
  async function api(path,body,method=body?'POST':'GET'){
    const response=await fetch(origin+path,{method,headers:{'Content-Type':'application/json','X-Dabi-Folder':'1'},body:body?JSON.stringify(body):undefined});
    assert.ok(response.ok,`${path}: ${response.status} ${response.ok?'':await response.text()}`);
    return response;
  }
  phases.enter('state persistence','chat history and workspace');
  const ids=['fixture-short','fixture-length','fixture-folder','fixture-final-failure','fixture-repeat','fixture-workspace'];
  await api('/api/chats',{chats:ids.map(id=>({id,messages:[]}))},'PUT');
  const project=await (await api('/api/workspace',{chatId:'fixture-workspace',action:'create',name:'Fixture',files:[{path:'data.txt',content:'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'}]})).json();
  async function turn(name,{folder=false,workspace=false}={}){
    phases.enter('operation',name);
    const chatId=name;
    const localFolderId=folder?(await (await api('/api/local-folder',{chatId,action:'attach',path:join(root,'fixture')})).json()).result.id:undefined;
    const response=await api('/api/chat',{chatId,kind:'api',providerId:'example',model:'fixture',localFolderId,
      workspace:workspace?{enabled:true,projectId:project.id}:undefined,
      searchMode:'off',messages:[{role:'user',content:name+(folder||workspace?' Прочитай файлы и представь проверенные данные.':' Ответь кратко.')}]});
    const packets=(await response.text()).trim().split('\n').map(JSON.parse);
    const events=packets.filter(packet=>packet.type==='agent_execution');
    assert.deepEqual(events.map(packet=>packet.sequence),events.map((_,index)=>index+1));
    return {events,terminal:events.at(-1),answer:packets.findLast(packet=>packet.type==='validated_output')?.text,
      delta:packets.filter(packet=>packet.type==='delta').map(packet=>packet.text).join('')};
  }
  const short=await turn('fixture-short');
  assert.equal(short.terminal.state,'completed');assert.equal(payloads.get('fixture-short').length,1);
  assert.ok(!short.events.some(event=>event.state==='plan'||event.state==='finalize'));
  const length=await turn('fixture-length');
  assert.equal(length.terminal.state,'partial');assert.equal(length.terminal.reason,'length');
  assert.equal(length.delta,'Первый полезный фрагмент.');assert.equal(payloads.get('fixture-length').length,1);
  const folder=await turn('fixture-folder',{folder:true});
  assert.equal(folder.terminal.state,'partial');assert.equal(folder.terminal.reason,'tool_budget');
  assert.equal(folder.terminal.budget.successful,12);assert.equal(folder.terminal.budget.finalCalls,1);
  assert.equal(folder.events.filter(event=>event.code==='FOLDER_OPERATION_BUDGET').length,2);
  assert.match(folder.answer,/Подтверждённые результаты/u);
  const failed=await turn('fixture-final-failure',{folder:true});
  assert.equal(failed.terminal.state,'partial');assert.equal(failed.terminal.budget.finalCalls,1);
  assert.match(failed.answer,/CONFIRMED CODE 800/u);
  const repeat=await turn('fixture-repeat',{folder:true});
  assert.equal(repeat.terminal.reason,'no_progress');assert.equal(repeat.terminal.budget.repeated,5);
  assert.equal(repeat.terminal.budget.executed,4);
  assert.equal(repeat.events.filter(event=>event.code==='AGENT_NO_PROGRESS').length,2);
  const global=await turn('fixture-workspace',{workspace:true});
  assert.equal(global.terminal.budget.remaining,0);assert.equal(global.terminal.budget.blocked,3);
  assert.equal(global.terminal.budget.successful,24);assert.equal(global.terminal.budget.finalCalls,1);
  const next=payloads.get('fixture-workspace')[1];
  assert.equal(next.tools,undefined);
  const calls=next.messages.find(message=>message.tool_calls).tool_calls;
  const replies=next.messages.filter(message=>message.role==='tool');
  assert.deepEqual(calls.map(call=>call.id),replies.map(reply=>reply.tool_call_id));
  assert.equal(JSON.parse(replies.at(-1).content).error.code,'AGENT_TOOL_BUDGET');
});
