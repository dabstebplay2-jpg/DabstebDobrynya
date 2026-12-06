import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {cp,link,lstat,mkdir,mkdtemp,readFile,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import http from 'node:http';
import {syncBuiltinESMExports} from 'node:module';
import {dirname,join} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {localFolderPermission,localFolders,folderRecipient} from '../src/local-folders.mjs';
import {toolRegistry} from '../src/tool-registry.mjs';
import {createAgentExecution} from '../src/agent-execution.mjs';

const source = fileURLToPath(new URL('../',import.meta.url));
const code = expected=>error=>error.toolProblem?.code===expected;

async function makeLink(t, create) {
  try { await create(); }
  catch (error) {
    if (process.platform!=='win32' || !['EACCES','EPERM'].includes(error.code)) throw error;
    t.skip('Windows denied creation of the test link ('+error.code+').');
    return false;
  }
  return true;
}

async function fixture(t) {
  const parent = await realpath(source);
  const base = await mkdtemp(join(parent,'dabi-folder-test-'));
  t.after(async ()=>{
    const resolved = await realpath(base);
    assert.equal(resolved,base);
    assert.equal(dirname(resolved),parent);
    await rm(base,{recursive:true,force:true});
  });
  const root = join(base,'project'), outside = join(base,'outside');
  await mkdir(join(root,'nested'),{recursive:true});
  await mkdir(outside);
  await writeFile(join(root,'AGENTS.md'),'Root conventions');
  await writeFile(join(root,'nested','AGENTS.md'),'Nested conventions');
  await writeFile(join(root,'nested','main.js'),'const greeting = "Искомый текст";\n');
  await writeFile(join(root,'README.md'),'Readme for the test project.');
  await writeFile(join(root,'.env'),'API_KEY=excluded_fixture');
  await writeFile(join(root,'settings.json'),'{"apiKey":"simulated_long_private_value"}');
  await writeFile(join(root,'large.txt'),'x'.repeat(256*1024+1));
  await writeFile(join(outside,'outside.txt'),'Outside fixture');
  return {base,root,outside};
}

function folderTools(folders,chatId,folder,{external=false,notify=()=>{},signal}={}) {
  const resource = folders.require(chatId,folder.id);
  const recipient = {name:'Test provider',origin:'https://model.example',model:'test-model'};
  const registry = toolRegistry(folders.tools(chatId,resource,{external,recipient,signal,notify}),
    new Set([localFolderPermission]),{chatId,signal});
  const offered = registry.offer();
  return {names:[...offered.keys()],call:(name,args)=>registry.invoke({name,rawArguments:args},offered)};
}

test('connected folder browses text and searches within one dialog',async t=>{
  const {root,outside} = await fixture(t);
  const folders = localFolders({protectedPaths:[outside]});
  const first = await folders.attach('chat-one',root);
  assert.equal(first.name,'project');
  assert.deepEqual(await folders.status('chat-one'),first);
  assert.equal(await folders.status('chat-two'),null);
  await assert.rejects(folders.attach('chat-two',outside),code('FOLDER_PATH_BLOCKED'));
  await assert.rejects(folders.attach('chat-one',root),code('FOLDER_ALREADY_CONNECTED'));
  const other = await folders.attach('chat-two',join(root,'nested'));
  const list = await folders.browse('chat-one',first.id,'list',{});
  assert.deepEqual(list.entries.map(entry=>entry.path),['nested','AGENTS.md','large.txt','README.md','settings.json']);
  const read = await folders.browse('chat-one',first.id,'read',{path:'nested/main.js',offset:0,limit:5});
  assert.deepEqual(read,{path:'nested/main.js',offset:0,nextOffset:5,text:'const'});
  const names = await folders.browse('chat-one',first.id,'search',{query:'main',mode:'name'});
  assert.deepEqual(names.matches,[{path:'nested/main.js',name:true,lines:[]}]);
  const content = await folders.browse('chat-one',first.id,'search',{query:'ИСКОМЫЙ',mode:'content'});
  assert.deepEqual(content.matches,[{path:'nested/main.js',name:false,lines:[1]}]);
  assert.throws(()=>folders.browse('chat-two',first.id,'list',{}),code('FOLDER_REVOKED'));
  assert.equal((await folders.browse('chat-two',other.id,'read',{path:'main.js'})).text.includes('Искомый'),true);
  for (const path of ['../outside/outside.txt','nested/../README.md','C:/Windows/win.ini','nested\\main.js',
    'README.md:stream','.env','settings.json']) {
    await assert.rejects(folders.browse('chat-one',first.id,'read',{path}),code('FOLDER_PATH_BLOCKED'));
  }
  await assert.rejects(folders.browse('chat-one',first.id,'read',{path:'large.txt'}),code('FOLDER_FILE_TOO_LARGE'));
  folders.detach('chat-one',first.id);
  assert.equal(await folders.status('chat-one'),null);
  assert.throws(()=>folders.browse('chat-one',first.id,'list',{}),code('FOLDER_REVOKED'));
  assert.equal((await folders.status('chat-two')).id,other.id);
});

test('moved and replaced roots require a new connection',async t=>{
  const {base,root} = await fixture(t);
  const folders = localFolders(), folder = await folders.attach('chat-one',root);
  await rename(root,join(base,'moved'));
  assert.equal((await folders.status('chat-one')).status,'unavailable');
  await mkdir(root);
  await writeFile(join(root,'README.md'),'Unrelated replacement');
  await assert.rejects(folders.browse('chat-one',folder.id,'read',{path:'README.md'}),code('FOLDER_UNAVAILABLE'));
  folders.detach('chat-one',folder.id);
  const replacement = await folders.attach('chat-one',root);
  assert.notEqual(replacement.id,folder.id);
  folders.retainChats(new Set());
  assert.equal(await folders.status('chat-one'),null);
});

test('a junction or directory symlink cannot expose a different root',async t=>{
  const {root,outside} = await fixture(t);
  if (!await makeLink(t,()=>symlink(outside,join(root,'escape'),process.platform==='win32'?'junction':'dir'))) return;
  const folders = localFolders(), folder = await folders.attach('chat-one',root);
  assert.ok(!(await folders.browse('chat-one',folder.id,'list',{})).entries.some(item=>item.name==='escape'));
  await assert.rejects(folders.browse('chat-one',folder.id,'read',{path:'escape/outside.txt'}),code('FOLDER_PATH_BLOCKED'));
  await assert.rejects(folders.attach('chat-two',join(root,'escape')),code('FOLDER_PATH_BLOCKED'));
});

test('hardlinks are excluded from reads',async t=>{
  const {root,outside} = await fixture(t);
  const target = join(outside,'outside.txt');
  if (!await makeLink(t,()=>link(target,join(root,'hardlink.txt')))) return;
  const folders = localFolders(), folder = await folders.attach('chat-one',root);
  await assert.rejects(folders.browse('chat-one',folder.id,'read',{path:'hardlink.txt'}),code('FOLDER_PATH_BLOCKED'));
});

test('file symlinks are excluded from reads',async t=>{
  const {root,outside} = await fixture(t);
  if (!await makeLink(t,()=>symlink(join(outside,'outside.txt'),join(root,'symlink.txt'),'file'))) return;
  const folders = localFolders(), folder = await folders.attach('chat-one',root);
  await assert.rejects(folders.browse('chat-one',folder.id,'read',{path:'symlink.txt'}),code('FOLDER_PATH_BLOCKED'));
});

test('Windows blocks the existing All Users reparse point at the root and inside a folder',
  {skip:process.platform!=='win32'&&'Windows-only reparse point fixture.'},async t=>{
    const directory = join(process.env.SystemDrive||'C:','\\','Users');
    const junction = join(directory,'All Users');
    const attributes = await lstat(junction).catch(()=>null);
    if (!attributes?.isSymbolicLink()) return t.skip('The Windows compatibility junction is absent.');
    const folders = localFolders(), folder = await folders.attach('folder-test',directory);
    await assert.rejects(folders.attach('other-test',junction),code('FOLDER_PATH_BLOCKED'));
    await assert.rejects(folders.browse('folder-test',folder.id,'list',{path:'All Users'}),code('FOLDER_PATH_BLOCKED'));
  });

test('folder tools require per-result consent and bind AGENTS to the file',async t=>{
  const {root} = await fixture(t);
  const folders = localFolders(), folder = await folders.attach('chat-one',root);
  let nextConsent;
  const notify = packet=>{if (packet.type==='folder_consent') nextConsent?.(packet);};
  const reader = folderTools(folders,'chat-one',folder,{external:true,notify});
  assert.deepEqual(reader.names,['folder_list','folder_read','folder_search']);
  const requested = new Promise(resolve=>{nextConsent=resolve;});
  const pending = reader.call('folder_read',{path:'nested/main.js'});
  const consent = await requested;
  assert.deepEqual(consent.preview.instructions.map(rule=>rule.path),['AGENTS.md','nested/AGENTS.md']);
  assert.equal(consent.preview.instructions[1].text,'Nested conventions');
  assert.throws(()=>folders.decide('chat-two',consent.id,true),code('FOLDER_CONSENT_EXPIRED'));
  folders.decide('chat-one',consent.id,true);
  assert.deepEqual((await pending).result,{ok:true,...consent.preview});
  assert.throws(()=>folders.decide('chat-one',consent.id,true),code('FOLDER_CONSENT_EXPIRED'));
  const requestedAgain = new Promise(resolve=>{nextConsent=resolve;});
  const pendingAgain = reader.call('folder_read',{path:'README.md'});
  folders.decide('chat-one',(await requestedAgain).id,false);
  assert.equal((await pendingAgain).result.error.code,'FOLDER_CONSENT_REQUIRED');
  assert.equal((await reader.call('folder_list',{})).result.error.code,'FOLDER_PERMISSION_DENIED');
  const detached = new Promise(resolve=>{nextConsent=resolve;});
  const second = folderTools(folders,'chat-one',folder,{external:true,notify});
  const unfinished = second.call('folder_list',{path:''});
  const last = await detached;
  folders.detach('chat-one',folder.id);
  assert.equal((await unfinished).result.error.code,'FOLDER_REVOKED');
  assert.throws(()=>folders.decide('chat-one',last.id,true),code('FOLDER_CONSENT_EXPIRED'));
  assert.equal(folderRecipient('http://127.0.0.1:11434','Ollama','test').external,false);
  assert.equal(folderRecipient('http://localhost:11434','Ollama','test').external,true);
});

test('P04 limits folder consent to one turn, observes empty repeats and invalidates reads after changes',{timeout:20000},async t=>{
  const {root}=await fixture(t);
  await mkdir(join(root,'empty'));
  const folders=localFolders({consentMs:4000}), folder=await folders.attach('scoped-folder',root);
  const requests=[];
  let scope='turn';
  const cloud=()=>folderTools(folders,'scoped-folder',folder,{external:true,notify:packet=>{
    if(packet.type!=='folder_consent')return;
    requests.push(packet);
    folders.decide('scoped-folder',packet.id,true,scope);
  }});
  const firstTurn=cloud(), progress=createAgentExecution(()=>{});
  for(let repeat=0;repeat<2;repeat++){
    progress.admit();
    const step=await firstTurn.call('folder_list',{path:'empty'});
    assert.deepEqual(step.result.entries,[]);
    progress.observe(step);
  }
  assert.equal(requests.length,0);
  assert.equal(progress.snapshot().repeated,1);
  await writeFile(join(root,'empty','new.md'),'A new file.');
  assert.deepEqual((await firstTurn.call('folder_list',{path:'empty'})).result.entries.map(entry=>entry.name),['new.md']);
  assert.equal(requests.length,1);
  assert.match((await firstTurn.call('folder_read',{path:'empty/new.md'})).result.text,/A new file/u);
  await writeFile(join(root,'empty','new.md'),'The file changed after the earlier read.');
  assert.match((await firstTurn.call('folder_read',{path:'empty/new.md'})).result.text,/changed after/u);
  assert.equal(requests.length,1);
  scope=undefined;
  assert.ok((await cloud().call('folder_read',{path:'empty/new.md'})).result.ok);
  assert.equal(requests.length,2);
  const access=folders.modelAccess(folders.require('scoped-folder',folder.id));
  assert.equal(folders.setAccess('scoped-folder',folder.id,false).readAllowed,false);
  assert.ok(access.aborted);
  assert.equal((await firstTurn.call('folder_list',{path:'empty'})).result.error.code,'FOLDER_PERMISSION_REVOKED');
  assert.equal((await folders.browse('scoped-folder',folder.id,'list',{path:'empty'})).entries.length,1);
  assert.equal(folders.setAccess('scoped-folder',folder.id,true).readAllowed,true);
  assert.ok(access.aborted,'restoring access must not revive an old request');
});

test('DTR rejects unsafe folder paths before disk use and remembers blocked entries',async t=>{
  const {root} = await fixture(t);
  const folders = localFolders(), folder = await folders.attach('chat-one',root);
  const resource = folders.require('chat-one',folder.id);
  const running = [];
  const registry = toolRegistry(folders.tools('chat-one',resource,{external:false}),new Set([localFolderPermission]),{
    chatId:'chat-one',notify:event=>{if (event.phase==='running') running.push(event.tool);}
  });
  const offered = registry.offer();
  const invoke = async (name,rawArguments,allowed=offered)=>(await registry.invoke({name,rawArguments},allowed)).result;
  const missing = await invoke('folder_list',{});
  assert.equal(missing.error.field,'path');
  const rootDenied = await invoke('folder_list',{path:'/'});
  assert.equal(rootDenied.error.code,'FOLDER_PATH_BLOCKED');
  assert.equal(rootDenied.error.retryable,true);
  assert.match(rootDenied.error.message,/\{"path":""\}/u);
  const repeat = await invoke('folder_list','{"path":"/"}');
  assert.equal(repeat.error.code,'DUPLICATE_TOOL_ARGUMENTS');
  assert.equal(repeat.error.originalCode,'FOLDER_PATH_BLOCKED');
  assert.match(repeat.error.message,/\{"path":""\}/u);
  assert.deepEqual(running,[]);

  const reader = folderTools(folders,'chat-one',folder);
  for (const path of ['/root','/workspace','/project','/nested/main.js','../README.md','C:\\data\\keys.txt']) {
    const {result} = await folderTools(folders,'chat-one',folder).call('folder_read',{path});
    assert.equal(result.error.code,'FOLDER_PATH_BLOCKED');
  }
  assert.equal((await reader.call('folder_list',{path:''})).result.ok,true);
  assert.equal((await reader.call('folder_read',{path:'nested/main.js'})).result.ok,true);
  assert.equal((await invoke('folder_read',{path:'README.md'},new Map())).error.code,'TOOL_NOT_AVAILABLE');
  assert.equal((await invoke('folder_write',{path:'README.md'})).error.code,'UNKNOWN_TOOL');
  assert.equal((await invoke('folder_read',{path:'settings.json'})).error.code,'FOLDER_PATH_BLOCKED');
  const blocked = await invoke('folder_read',{path:'settings.json',offset:1});
  assert.equal(blocked.error.code,'DUPLICATE_TOOL_ARGUMENTS');
  assert.deepEqual(running,['folder_read']);
});

class ResponseCapture extends EventEmitter {
  chunks = [];
  headersSent = false;
  destroyed = false;
  writableEnded = false;
  done = new Promise(resolve=>this.once('finished',resolve));
  writeHead(status) { this.status = status; this.headersSent = true; }
  write(chunk) { this.chunks.push(String(chunk)); this.emit('chunk',String(chunk)); }
  end(chunk) {
    if (chunk!==undefined) this.write(chunk);
    this.writableEnded=true;
    this.emit('finished',{status:this.status,body:this.chunks.join('')});
  }
}

function toolStream(kind,{name,args,content=[],thinking=[]}={}) {
  if (kind==='ollama') {
    const packets = [
      ...content.map(content=>({message:{content}})),
      ...thinking.map(thinking=>({message:{thinking}})),
      ...(name?[{message:{tool_calls:[{function:{index:0,name,arguments:args}}]}}]:[]),
      {done:true,done_reason:'stop'}
    ];
    return new Response(packets.map(packet=>JSON.stringify(packet)).join('\n')+'\n');
  }
  const parts = [
    ...content.map(content=>({content})),
    ...thinking.map(reasoning_content=>({reasoning_content}))
  ];
  if (name) {
    const json = JSON.stringify(args), split = Math.floor(json.length/2);
    parts.push({tool_calls:[{index:0,id:'call-1',type:'function',function:{name,arguments:json.slice(0,split)}}]},
      {tool_calls:[{index:0,function:{arguments:json.slice(split)}}]});
  }
  const events = [...parts.map(delta=>({choices:[{delta}]})),
    {choices:[{delta:{},finish_reason:name?'tool_calls':'stop'}]}];
  return new Response(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')+'data: [DONE]\n\n');
}

test('HTTP handler, DTR and external model exchange work together without a socket',async t=>{
  const {base,root} = await fixture(t);
  await mkdir(join(root,'src'));
  await writeFile(join(root,'math.js'),'export const calculateSum = (a, b) => a + b;');
  await writeFile(join(root,'src','greeting.js'),'export const greet = name => "Hello " + name;');
  await writeFile(join(root,'src','AGENTS.md'),'Use greeting conventions.');
  const copy = join(base,'application');
  await mkdir(join(copy,'data'),{recursive:true});
  for (const name of ['server.mjs','src','prompts']) await cp(join(source,name),join(copy,name),{recursive:true});
  await writeFile(join(copy,'data','config.json'),JSON.stringify({providers:[{
    id:'example',name:'Example',adapter:'openai',baseUrl:'https://model.example/v1',models:['test']
  }]}));
  const servers = [];
  const serverMock = t.mock.method(http,'createServer',handler=>{
    const server = new EventEmitter();
    server.handler = handler;
    server.address = ()=>({port:43102});
    server.listen = (_port,_host,ready)=>{
      queueMicrotask(()=>{server.emit('listening');ready?.();});
      return server;
    };
    servers.push(server);
    return server;
  });
  syncBuiltinESMExports();
  t.after(()=>{serverMock.mock.restore();syncBuiltinESMExports();});
  const requests = [];
  let reply;
  const provider = t.mock.method(globalThis,'fetch',async (target,options)=>{
    const url = String(target);
    if (url==='http://127.0.0.1:11434/api/show') {
      const {model} = JSON.parse(options.body);
      return Response.json({capabilities:model==='no-tools'?['completion']:['completion','tools']});
    }
    const kind = url==='http://127.0.0.1:11434/api/chat'?'ollama':'api';
    if (kind==='api') assert.equal(url,'https://model.example/v1/chat/completions');
    assert.equal(options.redirect,'error');
    const body = JSON.parse(options.body);
    requests.push(body);
    if (reply) return reply(kind,body);
    return toolStream(kind,requests.length===1 ? {name:'folder_read',args:{path:'nested/main.js'}} :
      {content:['Проверенный ответ.']});
  });
  await import(pathToFileURL(join(copy,'server.mjs')).href);
  const listener = servers.at(-1).handler;
  const origin = 'http://127.0.0.1:'+(process.env.PORT||3000);
  function call(method,url,body,headers = {},watch) {
    const req = Object.assign(Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]),
      {method,url,headers:{host:new URL(origin).host,'content-type':'application/json',...headers}});
    const res = new ResponseCapture();
    if (watch) res.on('chunk',watch);
    return Promise.all([res.done,listener(req,res)]).then(([result])=>result);
  }
  const localHeader = {'x-dabi-folder':'1'};
  const folderApi = (action,fields)=>call('POST','/api/local-folder',{chatId:'one',action,...fields},localHeader);
  const initialHistory = {chats:[{id:'one',title:'Existing chat',messages:[
    {id:'previous',role:'user',content:'Старое сообщение.'}
  ]},{id:'two',title:'Other',messages:[]}]};
  assert.equal((await call('PUT','/api/chats',initialHistory)).status,200);
  assert.equal((await call('POST','/api/local-folder',{chatId:'one',action:'attach',path:root})).status,403);
  assert.equal((await call('POST','/api/local-folder',{chatId:'one',action:'attach',path:root},
    {...localHeader,'sec-fetch-site':'cross-site'})).status,403);
  const attached = await folderApi('attach',{path:root});
  assert.equal(attached.status,200);
  const id = JSON.parse(attached.body).result.id;
  assert.equal((await folderApi('list',{chatId:'two',id})).status,409);
  const virtual = await call('POST','/api/workspace',{chatId:'one',action:'create',name:'Virtual',
    files:[{path:'index.html',content:'<!doctype html><title>Existing flow</title>'}]});
  assert.equal(virtual.status,200);
  const project = JSON.parse(virtual.body);
  assert.equal((await call('GET','/api/workspace/file?'+new URLSearchParams({
    chatId:'one',projectId:project.id,path:'index.html'
  }))).status,200);
  let approval;
  const response = await call('POST','/api/chat',{chatId:'one',kind:'api',providerId:'example',model:'test',
    localFolderId:id,messages:[{role:'user',content:'Объясни код'}]},localHeader,chunk=>{
    const packet = JSON.parse(chunk);
    if (packet.type!=='folder_consent') return;
    assert.equal(requests.length,1);
    assert.equal(JSON.stringify(requests[0]).includes('Root conventions'),false);
    approval = folderApi('consent',{id:packet.id,allow:true});
  });
  assert.equal((await approval).status,200);
  assert.equal(response.status,200);
  assert.match(response.body,/"type":"done"/);
  assert.equal(provider.mock.callCount(),2);
  assert.deepEqual(requests[0].tools.map(item=>item.function.name),['folder_list','folder_read','folder_search']);
  assert.match(JSON.stringify(requests[1]),/Root conventions/);
  assert.match(JSON.stringify(requests[1]),/Искомый текст/);

  async function askFolder(kind, question, model = kind==='ollama'?'lfm2.5:24b':'test') {
    const approvals = [];
    const response = await call('POST','/api/chat',{chatId:'one',kind,providerId:'example',model,localFolderId:id,
      messages:[{role:'user',content:question}]},localHeader,chunk=>{
      const packet = JSON.parse(chunk);
      if (packet.type==='folder_consent') approvals.push(folderApi('consent',{id:packet.id,allow:true}));
    });
    for (const approval of approvals) assert.equal((await approval).status,200);
    return response;
  }
  const resultMessage = body=>JSON.parse(body.messages.at(-1).content);
  await t.test('compacts large approved reads and returns a partial answer if the provider still refuses the prompt',async ()=>{
    await writeFile(join(root,'large-context.txt'),'Control code A57.\n'+'Routine calibration data.\n'.repeat(370));
    await writeFile(join(root,'large-second.txt'),'Control code B29.\n'+'Routine calibration data.\n'.repeat(370));
    let step=0;
    reply=(kind,body)=>{
      switch(step++){
        case 0:return toolStream(kind,{name:'folder_read',args:{path:'large-context.txt'}});
        case 1:return toolStream(kind,{name:'folder_read',args:{path:'large-second.txt'}});
        case 2: {
          const results=body.messages.filter(message=>message.role==='tool').map(message=>JSON.parse(message.content));
          assert.equal(results.length,2);
          assert.match(results[0].text,/A57/);assert.ok(results[0].text.length<1000);
          assert.match(results[1].text,/B29/);
          assert.equal(body.messages.filter(message=>message.role==='system').length,1);
          return Response.json({error:{message:'Maximum context exceeded'}},{status:400});
        }
        default:
          assert.equal(body.tools,undefined);
          return Response.json({error:{message:'Maximum context exceeded'}},{status:400});
      }
    };
    const {body}=await askFolder('api','Прочитай большие файлы large-context.txt и large-second.txt, перечисли коды.');
    const packets=body.trim().split('\n').map(JSON.parse);
    const partial=packets.find(packet=>packet.type==='validated_output');
    assert.match(partial.text,/анализ завершён частично/iu);
    assert.match(partial.text,/large-context\.txt, large-second\.txt/);
    assert.ok(packets.some(packet=>packet.type==='done'&&packet.reason==='context'));
    assert.equal(step,4);
  });
  for (const kind of ['ollama','api']) {
    await t.test(kind+' uses confirmed results for all four folder scenarios',async ()=>{
      const scenarios = [
        {question:'Изучи структуру подключённой папки',name:'folder_list',args:{path:''},descend:true,
          verify:result=>assert.ok(result.entries.some(entry=>entry.path==='src'))},
        {question:'Прочитай Z:\\Test\\math.js и объясни код',name:'folder_read',args:{path:'math.js'},
          verify:result=>assert.match(result.text,/calculateSum.*a \+ b/u)},
        {question:'Найди строку greet',name:'folder_search',args:{query:'greet',mode:'content'},
          verify:result=>assert.ok(result.matches.some(match=>match.path==='src/greeting.js'&&match.lines.includes(1)))},
        {question:'Прочитай src/greeting.js с инструкциями AGENTS.md',name:'folder_read',args:{path:'src/greeting.js'},
          verify(result) {
            assert.match(result.text,/export const greet/u);
            assert.deepEqual(result.instructions.map(rule=>rule.path),['AGENTS.md','src/AGENTS.md']);
          }}
      ];
      for (const {question,name,args,verify,descend} of scenarios) {
        let step = 0;
        reply = (wire,body)=>{
          assert.equal(wire,kind);
          if (!step++) {
            assert.match(body.messages[0].content,/\{"path":""\}/u);
            assert.ok(body.tools.some(tool=>tool.function.name===name));
            return toolStream(wire,{name,args});
          }
          const result = resultMessage(body);
          assert.equal(result.ok,true,JSON.stringify(result.error));
          if (step===2) {
            verify(result);
            if (descend) return toolStream(wire,{name:'folder_list',args:{path:'src'}});
          } else {
            assert.ok(result.entries.some(entry=>entry.path==='src/greeting.js'));
          }
          return toolStream(wire,{content:['Ответ по результату инструмента.']});
        };
        assert.match((await askFolder(kind,question)).body,/Ответ по результату инструмента/u);
        assert.equal(step,descend?3:2);
      }
    });
  }

  await t.test('corrects an absolute path and suppresses markers fragmented across frames',async ()=>{
    let step = 0;
    reply = (kind,body)=>{
      switch (step++) {
        case 0: return toolStream(kind,{name:'folder_list',args:{path:'/workspace'},
          content:['<|tool_call_st','art|>transient body<|tool_call_end|>']});
        case 1: {
          const result = resultMessage(body);
          assert.equal(result.error.code,'FOLDER_PATH_BLOCKED');
          assert.match(result.error.message,/\{"path":""\}/u);
          return toolStream(kind,{name:'folder_list',args:{path:''}});
        }
        default:
          assert.equal(resultMessage(body).ok,true);
          return toolStream(kind,{content:['Данные получены. <|tool_call_st','art|>hidden assembly',
            '<|tool_call_en','d|> Список готов.'],thinking:['<|tool_call_start|>hidden reasoning<|tool_call_end|>']});
      }
    };
    const {body} = await askFolder('ollama','Перечисли структуру папки');
    assert.match(body,/Список готов/u);
    assert.doesNotMatch(body,/tool_call_|hidden assembly|hidden reasoning|transient body/u);
    assert.equal(step,3);
  });

  await t.test('retries a missing native call once without interpreting markup or claims as evidence',async ()=>{
    let step = 0;
    reply = (kind,body)=>{
      if (step++) assert.match(body.messages[0].content,/структурированный вызов/u);
      return toolStream(kind,{content:['У меня нет доступа к компьютеру. <|tool_call_st',
        'art|>[folder_read(path="math.js")]<|tool_call_end|>']});
    };
    const {body} = await askFolder('ollama','Прочитай math.js');
    assert.match(body,/Папка подключена, но модель не вызвала/u);
    assert.doesNotMatch(body,/нет доступа к компьютеру|tool_call_|calculateSum/u);
    assert.equal(step,2);
  });

  await t.test('keeps ordinary chat available with a folder attached',async ()=>{
    let step = 0;
    reply = kind=>{
      step++;
      return toolStream(kind,{content:['Начните с описания цели проекта.']});
    };
    const {body} = await askFolder('ollama','Как создать проект?');
    assert.match(body,/описания цели проекта/u);
    assert.equal(step,1);
  });

  await t.test('stops repeated bad calls and reports unavailable native tools',async ()=>{
    let step = 0;
    reply = (kind,body)=>{
      if (step===1) assert.equal(resultMessage(body).error.code,'FOLDER_PATH_BLOCKED');
      if (step===2) assert.equal(resultMessage(body).error.code,'DUPLICATE_TOOL_ARGUMENTS');
      step++;
      return toolStream(kind,{name:'folder_read',args:{path:'/math.js',offset:step}});
    };
    const {body} = await askFolder('api','Прочитай math.js');
    assert.match(body,/Этот ошибочный вызов уже отклонён/u);
    assert.doesNotMatch(body,/calculateSum/u);
    assert.equal(step,3);
    const unsupported = await askFolder('ollama','Прочитай math.js','no-tools');
    assert.equal(unsupported.status,400);
    assert.match(unsupported.body,/модель с поддержкой инструментов/u);
    assert.equal(step,3);
  });
  await t.test('revocation during tool approval cancels the turn and starts no final model call',async()=>{
    const first=requests.length;
    reply=kind=>toolStream(kind,{name:'folder_read',args:{path:'math.js'}});
    let detach;
    const answer=await call('POST','/api/chat',{chatId:'one',kind:'api',providerId:'example',model:'test',localFolderId:id,
      messages:[{role:'user',content:'Прочитай math.js.'}]},localHeader,chunk=>{
      if(JSON.parse(chunk).type==='folder_consent')detach=folderApi('detach',{id});
    });
    assert.equal((await detach).status,200);
    const packets=answer.body.trim().split('\n').map(JSON.parse);
    const terminal=packets.findLast(packet=>packet.type==='agent_execution');
    assert.equal(terminal.state,'cancelled');assert.equal(terminal.reason,'folder_revoked');
    assert.equal(requests.length-first,1);
    assert.ok(!packets.some(packet=>packet.type==='validated_output'));
  });
  reply = null;

  assert.equal((await folderApi('list',{id})).status,409);
  const history = JSON.parse((await call('GET','/api/chats')).body);
  assert.equal(history.chats[0].messages[0].content,'Старое сообщение.');
  history.chats[0].messages.push({id:'private',role:'assistant',content:'Private analysis',localFolderAnswer:true});
  assert.equal((await call('PUT','/api/chats',history)).status,200);
  const saved = JSON.parse(await readFile(join(copy,'data','chats.json'),'utf8'));
  assert.equal(saved.records.find(row=>row.id==='one').chat.messages[1].localFolderAnswer,true);
  const plain = await call('POST','/api/chat',{chatId:'one',kind:'api',providerId:'example',model:'test',
    messages:[{role:'user',content:'Старое сообщение.'},{role:'assistant',content:'Private analysis'},
      {role:'user',content:'Привет'}]});
  assert.equal(plain.status,200);
  assert.equal(JSON.stringify(requests.at(-1)).includes('Private analysis'),false);
});
