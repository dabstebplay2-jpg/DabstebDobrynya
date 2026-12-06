import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cp,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {codingTextCall} from '../src/coding-tools.mjs';
import {createCodingProgress,codingPartialReport} from '../src/coding-progress.mjs';
import {localFolders,localFolderPermission} from '../src/local-folders.mjs';
import {toolRegistry} from '../src/tool-registry.mjs';
import {startFixtureServer} from './support/http-fixture.mjs';

async function fixture(t,{git=false,manageCleanup=true}={}){
  const parent=await realpath(fileURLToPath(new URL('../',import.meta.url)));
  const root=await mkdtemp(join(parent,'dd-coding-test-'));
  async function cleanup(){
    assert.equal(dirname(await realpath(root)),parent);
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:120});
  }
  if(manageCleanup)t.after(cleanup);
  const exec=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'ignore'});
  if(git)exec('init','-q');
  await mkdir(join(root,'data'));
  await writeFile(join(root,'data','chats.json'),'private');
  await writeFile(join(root,'math.mjs'),'export const answer = 41;\nexport const answerOther = 40;\n');
  await writeFile(join(root,'proof.mjs'),"import {answer} from './math.mjs';\nif(answer!==42){console.error('wrong number');process.exitCode=9;}\nelse console.log('verified');\n");
  if(git){
    await mkdir(join(root,'vendor'));
    await writeFile(join(root,'vendor','expected.mjs'),'export const expected = 42;\n');
    await writeFile(join(root,'vendor','untracked.mjs'),'export const value = 0;\n');
    const proof=await readFile(join(root,'proof.mjs'),'utf8');
    await writeFile(join(root,'proof.mjs'),"import {expected} from './vendor/expected.mjs';\n"+proof.replace('answer!==42','answer!==expected'));
    exec('add','math.mjs','proof.mjs','vendor/expected.mjs');
    exec('-c','user.name=DD test','-c','user.email=test@example.invalid','commit','-qm','Baseline');
  }
  const folders=localFolders({consentMs:2500});
  const connected=await folders.attach('coding-test',root);
  const resource=folders.require('coding-test',connected.id);
  function invoke(mode,{signal,notify,external=false,runTerminal,state,publicText}={}){
    folders.setCoding('coding-test',connected.id,mode);
    const registry=toolRegistry(folders.tools('coding-test',resource,{external,signal,notify,
      recipient:{origin:'https://example.invalid',name:'Test',model:'test'},coding:{runTerminal,state,publicText}}),
    new Set([localFolderPermission,...(mode==='read'?[]:['folder.coding.write'])]),{signal,chatId:'coding-test'});
    const offered=registry.offer();
    return {offered,call:async (name,rawArguments={})=>(await registry.invoke({name,rawArguments},offered)).result};
  }
  return {root,folders,invoke,resource,cleanup};
}

test('coding folder gates writes, reads exact lines, checks revisions and previews user decisions',async t=>{
  const {root,folders,invoke,resource}=await fixture(t);
  const read=invoke('read');
  assert.equal(read.offered.has('coding_run'),false);
  assert.equal(read.offered.has('coding_patch'),false);
  const file=await read.call('folder_read',{path:'math.mjs',startLine:1,endLine:1});
  assert.equal(file.text,'export const answer = 41;\n');
  assert.equal(file.nextOffset,null);
  assert.equal(file.startLine,1);
  assert.equal((await read.call('folder_read',{path:'math.mjs',startLine:1,endLine:1,limit:1})).error.code,'FOLDER_READ_INVALID');
  assert.deepEqual((await read.call('folder_search',{query:'answer',mode:'symbol'})).matches
    .find(item=>item.path==='math.mjs').lines,[1]);
  assert.equal((await read.call('folder_read',{path:'data/chats.json'})).error.code,'FOLDER_PATH_BLOCKED');
  assert.equal((await read.call('folder_read',{path:'../private.mjs'})).error.code,'FOLDER_PATH_BLOCKED');

  const confirmations=[];
  let allowed=false;
  const confirm=invoke('confirm',{notify(packet){
    if(packet.type==='folder_consent'){
      confirmations.push(packet.preview);
      folders.decide('coding-test',packet.id,allowed,'turn');
    }
  }});
  const args={path:'math.mjs',revision:file.revision,oldText:'= 41;',newText:'= 42;'};
  assert.equal((await confirm.call('coding_patch',args)).error.code,'CODING_PERMISSION_DENIED');
  assert.match(await readFile(join(root,'math.mjs'),'utf8'),/= 41;/u);
  allowed=true;
  const result=await confirm.call('coding_patch',{path:'math.mjs',revision:file.revision,startLine:1,endLine:1,
    newText:'export const answer = 42;\n'});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal((await confirm.call('coding_remove',{path:'math.mjs',revision:file.revision})).error.code,'CODING_REVISION_CONFLICT');
  assert.equal((await confirm.call('coding_create',{path:'new.mjs',text:'export const okay = true;'})).ok,true);
  assert.equal(confirmations.length,3);
  assert.equal(confirmations[0].action,'patch');
  assert.equal(confirmations[2].action,'create');
  const fresh=await confirm.call('folder_read',{path:'new.mjs'});
  assert.equal((await confirm.call('coding_remove',{path:'new.mjs',revision:fresh.revision})).ok,true);
  await assert.rejects(readFile(join(root,'new.mjs')),error=>error.code==='ENOENT');
  assert.equal(await readFile(join(root,'data','chats.json'),'utf8'),'private');
  assert.equal(folders.codingBinding(resource).length,64);
});

test('coding line pagination reports only delivered lines and searches exact files',async t=>{
  const {root,invoke}=await fixture(t);
  const text=Array.from({length:150},(_,i)=>'export const marker'+i+' = '+JSON.stringify('a'.repeat(80))+';\n').join('');
  await writeFile(join(root,'large.mjs'),text);
  await mkdir(join(root,'dabi-test-backup-fixture'));
  await writeFile(join(root,'dabi-test-backup-fixture','old.mjs'),'export const marker149 = 0;');
  const read=invoke('read');
  assert.equal((await read.call('folder_list',{path:''})).entries.some(item=>item.path==='dabi-test-backup-fixture'),false);
  assert.equal((await read.call('folder_read',{path:'dabi-test-backup-fixture/old.mjs'})).ok,false);
  const page=await read.call('folder_read',{path:'large.mjs',startLine:1,endLine:150});
  assert.equal(page.ok,true);
  assert.equal(page.requestedEndLine,150);
  assert.ok(page.endLine<150);
  assert.equal(page.nextLine,page.endLine+1);
  assert.equal(page.text,text.split('\n').slice(0,page.endLine).join('\n')+'\n');
  const next=await read.call('folder_read',{path:'large.mjs',startLine:page.nextLine,endLine:150});
  assert.equal(next.offset,page.nextOffset);
  assert.equal((await read.call('folder_read',{path:'large.mjs',startLine:1000})).error.code,'FOLDER_READ_INVALID');
  const found=await read.call('folder_search',{path:'large.mjs',mode:'symbol',query:'marker149'});
  assert.deepEqual(found.matches.map(item=>[item.path,item.lines]),[['large.mjs',[150]]]);
  assert.equal((await read.call('folder_search',{path:'data/chats.json',query:'private',mode:'content'})).ok,false);
});

test('coding finish separates Markdown and summary, protects output and preserves legacy input',async t=>{
  const {invoke}=await fixture(t);
  const state={evidence:true},session=invoke('read',{state,publicText:text=>text.replaceAll('fixture-secret','[hidden]')});
  const legacy=await session.call('coding_finish',{status:'completed',summary:'Legacy answer.'});
  assert.equal(legacy.ok,true);
  assert.deepEqual(state.final,{status:'completed',summary:'Legacy answer.'});
  const answer='## Report\n\n- item\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```js\nconst x = 1;\n```\n\nfixture-secret';
  const finished=await session.call('coding_finish',{status:'completed',summary:'Done',answer});
  assert.equal(finished.ok,true);
  assert.equal(state.final.answer,answer.replaceAll('fixture-secret','[hidden]'));
  assert.equal(state.final.summary,'Done');
  assert.equal((await session.call('coding_finish',{status:'completed',summary:'Done',answer:'a'.repeat(32001)})).ok,false);
});

test('coding can report a blocker after data disclosure is denied without reopening access',async t=>{
  const {folders,invoke}=await fixture(t);
  const state={};
  const session=invoke('read',{state,external:true,notify(packet){
    if(packet.type==='folder_consent')folders.decide('coding-test',packet.id,false,'turn');
  }});
  assert.equal((await session.call('folder_read',{path:'math.mjs'})).ok,false);
  assert.equal((await session.call('folder_read',{path:'proof.mjs'})).ok,false);
  assert.equal((await session.call('coding_finish',{status:'blocked',summary:'No disclosure permission.'})).ok,true);
  assert.equal(state.final.status,'blocked');
});

test('coding finish is available after the local reading budget is exhausted',async t=>{
  const {invoke}=await fixture(t);
  const state={evidence:true},session=invoke('read',{state});
  for(let i=0;i<64;i++)assert.equal((await session.call('folder_read',{path:'math.mjs',startLine:1,endLine:1})).ok,true);
  assert.equal((await session.call('folder_read',{path:'math.mjs'})).error.code,'FOLDER_OPERATION_BUDGET');
  assert.equal((await session.call('coding_finish',{status:'completed',summary:'Reading completed.'})).ok,true);
});

test('coding partial report distinguishes observed files, changes and stale checks',()=>{
  const report=codingPartialReport('steps',{epoch:2,files:[{path:'src/a.mjs'}],changes:[{path:'src/a.mjs',action:'patch'}],
    checks:[{command:'node --test',exitCode:0,epoch:1}],next:'Verify again'},'Budget exhausted');
  assert.match(report,/Задача не завершена/u);
  assert.match(report,/src\/a\.mjs/u);
  assert.match(report,/предыдущая версия/u);
  assert.match(report,/Verify again/u);
  assert.match(codingPartialReport('steps',{}),/Подтверждённых изменений.*нет/u);
});

test('strict text tool fallback protects the dispatcher boundary',()=>{
  assert.equal(codingTextCall('Prose {"tool":"coding_remove","arguments":{}}'),null);
  assert.equal(codingTextCall('{"tool":"coding_remove","arguments":[]}'),null);
  assert.equal(codingTextCall('{"tool":"folder_list","arguments":{"path":""}}').function.name,'folder_list');
});

test('coding progress counts revision coverage and results rather than new arguments',()=>{
  const progress=createCodingProgress();
  const read=(offset,text,revision='r1')=>progress.observe({
    call:{name:'folder_read'},result:{ok:true,path:'src/a.mjs',offset,revision,text}
  });
  assert.equal(read(0,'first line\nsecond line\n').kind,'investigation');
  assert.equal(read(5,' line').kind,'none');
  assert.equal(read(0,'first line\nsecond line\n').unchanged,true);
  assert.equal(read(0,'revised','r2').kind,'investigation');
  assert.equal(read(7,' additional','r2').kind,'investigation');
  const args={argv:['node','--test','test/a.mjs'],paths:['src','test']};
  const command={name:'coding_run',arguments:args};
  assert.equal(progress.observe({call:command,result:{ok:true,verification:true,exitCode:1}}).kind,'diagnostic');
  assert.equal(progress.repeatedFailure({...command,arguments:{...args,paths:['test','src'],purpose:'Try again'}}),true);
  progress.changed({path:'test/a.mjs',revision:'a',action:'patch'});
  assert.equal(progress.repeatedFailure(command),false);
  assert.equal(progress.plan({plan:'Fix behavior',criteria:['Keep the existing contract'],steps:[{id:'fix',title:'Fix',status:'active'}]},String),undefined);
  assert.match(progress.plan({plan:'Update',criteria:['Different criterion']},String),/зафиксированы/u);
  const restored=createCodingProgress(progress.snapshot());
  assert.equal(restored.guide().checks[0].current,false);
  assert.match(restored.finish({},true),/подзадачи/u);
  assert.equal(restored.plan({plan:'Verify',steps:[{id:'fix',title:'Fix',status:'done'}]},String),undefined);
  assert.match(restored.finish({criteria:['Keep the existing contract']},true),/coding_diff/u);
  restored.observe({call:{name:'coding_diff'},result:{ok:true,path:'test/a.mjs',revision:'a'}});
  assert.match(restored.finish({criteria:['Keep the existing contract']},true),/тестов/u);
  assert.equal(restored.finish({criteria:['Keep the existing contract'],testRationale:'Regression for unchanged contract.'},true),undefined);
  for(let i=0;i<6;i++)restored.round([{kind:'none'}]);
  assert.equal(restored.focus(),true);
  assert.equal(restored.focus(),false);
  assert.equal(restored.stopped(),true);
});

test('a remote model only receives terminal output after separate disclosure',async t=>{
  const {folders,invoke}=await fixture(t);
  const consents=[];
  let ran=false;
  const session=invoke('confirm',{external:true,runTerminal:async()=>{
    ran=true;
    return {exitCode:0,stdout:'fixture test result',stderr:''};
  },notify(packet){
    if(packet.type!=='folder_consent')return;
    consents.push(packet);
    folders.decide('coding-test',packet.id,packet.operation===true,'turn');
  }});
  const result=await session.call('coding_run',{argv:['node','proof.mjs'],purpose:'Run fixture test'});
  assert.equal(ran,true);
  assert.equal(result.error.code,'FOLDER_CONSENT_REQUIRED');
  assert.equal(consents[0].operation,true);
  assert.equal(consents[1].preview.stdout,'fixture test result');
  assert.equal(Object.hasOwn(result,'stdout'),false);
});

test('HTTP coding task retries a rate limit and resumes after restart through typed JSON fallback',
  {timeout:60000},async t=>{
  const {root,cleanup}=await fixture(t,{manageCleanup:false});
  let dd,provider;
  t.after(async()=>{
    provider?.closeAllConnections();
    provider?.close();
    await dd?.stop();
    await cleanup();
  });
  const app=join(root,'isolated-app');
  const source=fileURLToPath(new URL('../',import.meta.url));
  await mkdir(app);
  for(const name of ['server.mjs','src','prompts','skills','vendor'])
    await cp(join(source,name),join(app,name),{recursive:true});
  const markdown='## Observed the source answer\n\n- Value: **41**\n\n```js\nexport const answer = 41;\n```\n\n'+('Details. '.repeat(450));
  assert.ok(markdown.length>4000);
  let step=0, resumeCalls=0, restoredPlan=false, resumed=false, held=Promise.withResolvers(), rejectedNative=0, rateLimits=0;
  provider=createServer(async (req,res)=>{
    if(req.method==='GET'){
      res.setHeader('content-type','application/json');
      return res.end(JSON.stringify({data:[{id:'controlled-coding',context_length:16384}]}));
    }
    const body=JSON.parse(Buffer.concat(await Array.fromAsync(req)));
    if(body.tools?.length){
      if(resumed){
        restoredPlan ||= body.messages.some(message=>String(message.content).includes('Identify the value exported by math.mjs.'));
        const tools=resumeCalls++===0?[
          ['folder_read',{path:'math.mjs',startLine:1,endLine:1}],
          ['coding_finish',{status:'completed',summary:'Premature guess.'}]
        ]:[['coding_finish',{status:'completed',summary:'Observed the source answer.',answer:markdown}]];
        const calls=tools.map(([name,args],index)=>({index,id:'call_'+resumeCalls+'_'+index,type:'function',
          function:{name,arguments:JSON.stringify(args)}}));
        res.writeHead(200,{'content-type':'text/event-stream'});
        return res.end('data: '+JSON.stringify({choices:[{delta:{tool_calls:calls},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n');
      }
      rejectedNative++;
      res.writeHead(400,{'content-type':'application/json'});
      return res.end(JSON.stringify({error:{message:'tool calls are unsupported'}}));
    }
    step++;
    if(step===1){
      rateLimits++;
      res.writeHead(429,{'retry-after':'0','content-type':'application/json'});
      return res.end(JSON.stringify({error:{message:'rate limited for fixture'}}));
    }
    if(!resumed&&step>=3){held.resolve();return;}
    const tool='coding_progress',args={plan:'Identify the value exported by math.mjs.'};
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify({tool,arguments:args})},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  }).listen(0,'127.0.0.1');
  await once(provider,'listening');
  const reserve=createServer().listen(0,'127.0.0.1');
  await once(reserve,'listening');
  const port=reserve.address().port;
  await new Promise(resolve=>reserve.close(resolve));
  dd=startFixtureServer({directory:app,port});
  await dd.ready;
  const origin='http://127.0.0.1:'+port, chatId='coding-http';
  const request=(path,body,method=body?'POST':'GET')=>fetch(origin+path,{
    method,headers:{origin,'content-type':'application/json','x-dabi-folder':'1'},body:JSON.stringify(body),signal:AbortSignal.timeout(25000)
  });
  async function json(path,body,method){
    const response=await request(path,body,method);
    const data=await response.json();
    assert.equal(response.ok,true,JSON.stringify(data));
    return data;
  }
  async function attach(mode){
    const {result}=await json('/api/local-folder',{action:'attach',chatId,path:root});
    await json('/api/local-folder',{action:'coding',chatId,id:result.id,mode});
    return result.id;
  }
  const {providers}=await json('/api/providers',{name:'Coding test',adapter:'openai',
    baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1',models:['controlled-coding']});
  const selection={kind:'api',providerId:providers[0].id,model:'controlled-coding'};
  const message={id:'coding-user',role:'user',content:'Read the fixture source and report the answer.'};
  await json('/api/chats',{chats:[{id:chatId,title:'Coding test',selection,messages:[message]}]},'PUT');
  const id=await attach('read');
  const original=await request('/api/chat',{...selection,chatId,localFolderId:id,searchMode:'off',searchProtocol:4,messages:[message],
    task:{userId:message.id,replyId:'coding-reply'}});
  assert.equal(original.ok,true,original.status);
  const incoming=original.text();
  await Promise.race([held.promise,incoming.then(text=>assert.fail(text))]);
  const taskPath='/api/tasks?chatId='+chatId;
  const {task}=await json(taskPath);
  await json('/api/tasks/stop',{chatId,taskId:task.id});
  const first=(await incoming).trim().split('\n').map(JSON.parse);
  assert.equal(first.some(packet=>packet.type==='agent_execution'&&packet.code==='PROVIDER_RATE_LIMIT'),true);
  assert.equal((await json(taskPath)).task.resumable,true);
  await dd.stop();
  dd=startFixtureServer({directory:app,port});
  await dd.ready;
  const wrongMode=await attach('confirm');
  assert.equal((await request('/api/chat',{chatId,localFolderId:wrongMode,resumeTaskId:task.id})).status,409);
  await json('/api/local-folder',{action:'coding',chatId,id:wrongMode,mode:'read'});
  resumed=true;
  const response=await request('/api/chat',{chatId,localFolderId:wrongMode,resumeTaskId:task.id});
  const second=await response.text();
  assert.equal(response.ok,true,second);
  const packets=second.trim().split('\n').map(JSON.parse);
  assert.equal(packets.some(packet=>packet.event?.kind==='folder_read'&&packet.event.state==='completed'),true);
  assert.equal(packets.some(packet=>packet.event?.code==='CODING_FINISH_REQUIRES_RESULTS'),true);
  assert.equal(packets.some(packet=>packet.type==='delta'&&packet.text===markdown),true);
  assert.equal(packets.some(packet=>packet.type==='delta'&&packet.text==='Observed the source answer.'),false);
  assert.equal(packets.some(packet=>packet.type==='delta'&&packet.text==='Premature guess.'),false);
  assert.equal((await json(taskPath)).task.state,'completed');
  const chatSnapshot=await json('/api/chats');
  await json('/api/chats',{operations:[{id:chatId,baseRevision:chatSnapshot.revisions[chatId],operationId:'coding-markdown-save',
    chat:{...chatSnapshot.chats.find(chat=>chat.id===chatId),messages:[message,{id:'coding-reply',role:'assistant',content:markdown,localFolderAnswer:true}]}}]},'PATCH');
  assert.equal((await json('/api/chats')).chats.find(chat=>chat.id===chatId).messages.at(-1).content,markdown);
  assert.equal(restoredPlan,true);
  assert.equal(rejectedNative,1);
  assert.equal(rateLimits,1);
});

test('live Docker command preserves stderr and retries with a fresh project snapshot',
  {skip:process.env.DD_TEST_CODING_DOCKER!=='1'&&'Build the coding image and set DD_TEST_CODING_DOCKER=1.',timeout:120000},async t=>{
  const {root,invoke}=await fixture(t,{git:true});
  const full=invoke('full');
  assert.equal((await full.call('coding_mkdir',{path:'generated'})).ok,true);
  assert.equal((await full.call('coding_create',{path:'generated/proof.mjs',text:'export const proof = true;'})).ok,true);
  const added=await full.call('coding_diff',{path:'generated/proof.mjs'});
  assert.equal(added.newFile,true);
  assert.match(added.diff,/\+export const proof = true;/u);
  const command={argv:['node','proof.mjs'],purpose:'Verify the expected answer',paths:['math.mjs','proof.mjs','vendor'],verify:true};
  const bad=await full.call('coding_run',command);
  assert.equal(bad.exitCode,9,JSON.stringify(bad));
  assert.match(bad.stderr,/wrong number/u);
  const file=await full.call('folder_read',{path:'math.mjs'});
  assert.equal((await full.call('coding_patch',{path:'math.mjs',revision:file.revision,oldText:'= 41;',newText:'= 42;'})).ok,true);
  assert.match((await full.call('coding_diff',{path:'math.mjs'})).diff,/\+export const answer = 42;/u);
  assert.equal((await full.call('coding_run',{argv:['cat','math.mjs'],purpose:'Inspect the edited source',paths:['math.mjs'],verify:true})).verification,false);
  assert.equal((await full.call('coding_finish',{status:'completed',summary:'Done'})).error.code,'CODING_VERIFICATION_REQUIRED');
  const good=await full.call('coding_run',command);
  assert.equal(good.exitCode,0,JSON.stringify(good));
  assert.match(good.stdout,/verified/u);
  assert.equal((await full.call('coding_finish',{status:'completed',summary:'Done'})).ok,true);
  const boundary=await full.call('coding_run',{argv:['node','-e',
    "const fs=require('node:fs'); if(fs.existsSync('data/chats.json') || fs.existsSync('/var/run/docker.sock') || fs.existsSync('vendor/untracked.mjs')) process.exit(2); fs.writeFileSync('guest.mjs','guest');"],
    purpose:'Verify host isolation',paths:['math.mjs','vendor']});
  assert.equal(boundary.exitCode,0,JSON.stringify(boundary));
  await assert.rejects(readFile(join(root,'guest.mjs')),error=>error.code==='ENOENT');
  const timeout=await full.call('coding_run',{argv:['node','-e','setInterval(()=>{},1000)'],purpose:'Verify timeout',timeoutMs:1000,paths:['math.mjs']});
  assert.equal(timeout.timedOut,true,JSON.stringify(timeout));
  const controller=new AbortController();
  const cancelling=invoke('full',{signal:controller.signal});
  const running=cancelling.call('coding_run',{argv:['node','-e','setInterval(()=>{},1000)'],purpose:'Verify cancellation',paths:['math.mjs']});
  const seen=()=>execFileSync('docker',['ps','--filter','name=dd-coding-','--format','{{.Names}}'],{encoding:'utf8'}).trim();
  let owned;
  for(let i=0;i<30&&!owned;i++){
    await new Promise(resolve=>setTimeout(resolve,150));
    owned=seen();
  }
  assert.match(owned,/^dd-coding-/u);
  controller.abort();
  assert.equal((await running).ok,false);
  assert.equal(seen().includes(owned),false);
});
