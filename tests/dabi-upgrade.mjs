import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {cp,mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {searchIntent} from '../src/search-intent.mjs';
import {rankResults} from '../src/search.mjs';
import {decodeResponseBlock} from '../src/response-format.mjs';
import {projectPath} from '../src/workspace.mjs';
import {unzipSync,strFromU8} from '../vendor/fflate.mjs';

test('search preserves the original game spelling and distinct version anchors',()=>{
  const game=searchIntent('А можешь найти, что нового в геншене сейчас?');
  assert.deepEqual(game.queries,['геншене новости']);
  assert.equal(game.accepts('DALL-E 3 Midjourney Stable Diffusion новинки'),false);
  assert.equal(game.accepts('новости Genshin Impact'),true);
  const results=rankResults([
    {title:'Генерация изображений',snippet:'Новости генераторов',url:'https://sample.org/image'},
    {title:'Genshin Impact',snippet:'Update',url:'https://sample.org/game'}
  ],game.queries[0],{topicFilter:game.filter});
  assert.deepEqual(results.map(result=>result.title),['Genshin Impact']);
  const comparison=searchIntent('Сравни Fable 5.2 и Astra 6.2');
  assert.deepEqual(comparison.queries,['Fable 5.2','Astra 6.2']);
  assert.equal(comparison.accepts('Fable 5.1 и Astra 7.2'),false);
  assert.equal(searchIntent('Что такое электрический ток?').recheck,false);
  assert.equal(searchIntent('Привет').greeting,true);
  assert.equal(searchIntent('Что нового произошло сегодня?').freshnessDays,1);
});

test('only typed chart blocks render; empty/invalid data falls back to code',()=>{
  const chart=(type,value=12)=>JSON.stringify({type,title:'Заявки',unit:'шт.',data:[{label:'Май',value}]});
  for (const type of ['bar','line','pie']) {
    const block=decodeResponseBlock('dabi-chart',chart(type));
    assert.equal(block.chart.type,type);
    assert.equal(block.chart.unit,'шт.');
  }
  assert.equal(decodeResponseBlock('chart',chart('line')).chart.data[0].value,12);
  assert.equal(decodeResponseBlock('dabi-chart',chart('pie',-1)),null);
  assert.equal(decodeResponseBlock('dabi-chart',chart('bar',false)),null);
  assert.equal(decodeResponseBlock('dabi-chart','{"type":"line","data":[]}'),null);
  assert.equal(decodeResponseBlock('dabi-chart','{broken'),null);
  assert.equal(decodeResponseBlock('json',chart('bar')),null);
  assert.equal(decodeResponseBlock('dabi-file','{"filename":"result.md","content":"# Результат"}').type,'file');
  assert.equal(decodeResponseBlock('dabi-file','{"filename":"../result.md","content":"# Результат"}'),null);
});

test('project paths stay inside the project and remain portable',()=>{
  for (const path of ['../notes.txt','C:/notes.txt','//foo/bar','folder\\file.js','src/./file','dir/NUL.txt','foo:stream']) {
    assert.throws(()=>projectPath(path));
  }
  assert.equal(projectPath('src/Главная.js'),'src/Главная.js');
});

test('Dabi integrates presets, workspace tools, preview, archive and scoped writes', {timeout:30000},async()=>{
  const calls=[], toolReplies=[], journal=[];
  let manualDuringRead;
  const model=createServer(async(req,res)=>{
    const send=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
    if(req.url==='/v1/models/example')return send({id:'example',supported_parameters:['temperature','max_tokens','tools'],
      supported_reasoning_efforts:['low','high']});
    if(req.url!=='/v1/chat/completions'){res.statusCode=404;return send({});}
    const buffers=[];for await(const chunk of req)buffers.push(chunk);
    const request=JSON.parse(Buffer.concat(buffers));calls.push(request);
    const message=request.messages.at(-1);
    const question=request.messages.findLast(message=>message.role==='user')?.content;
    if (message.role==='tool') toolReplies.push({question,tool:request.messages.at(-2)?.tool_calls?.[0]?.function.name,
      result:JSON.parse(message.content)});
    if (!request.stream && request.messages[0].content.startsWith('Заполни аргументы операции Workspace')) {
      const input=JSON.parse(message.content);
      const args=input.operation.name==='workspace_read'?{path:'css/style.css'}:
        {files:[{path:'css/style.css',content:input.filesRead[0].content+'\nbutton{color:green}'}]};
      return send({choices:[{message:{content:JSON.stringify(args)}}]});
    }
    const invoke=(name,args)=>send({choices:[{message:{tool_calls:[{id:'tool_'+calls.length,type:'function',
      function:{name,arguments:JSON.stringify(args)}}]}}]});
    if(question==='Создай сайт' && message.role==='user') {
      return invoke('workspace_create',{name:'Счётчик',files:[
        {path:'index.html',content:'<link rel="stylesheet" href="css/style.css"><button id="count">0</button><script src="src/main.js"></script>'},
        {path:'css/style.css',content:'button{color:red}'},
        {path:'src/main.js',content:'count.onclick=()=>count.textContent=+count.textContent+1;'}
      ]});
    }
    if(question==='Сделай фон темнее' && message.role==='user') return invoke('workspace_read',{path:'css/style.css'});
    if(question==='Сделай фон темнее' && request.messages.at(-2)?.tool_calls?.[0]?.function.name==='workspace_read') {
      return invoke('workspace_write',{files:[{path:'css/style.css',content:'body{background:#222}'}]});
    }
    if (question==='Измени файл с повтором') {
      const previous=toolReplies.filter(reply=>reply.question===question).length;
      const files=[{path:'css/style.css',content:'body{color:green}'}];
      if (previous===0) return invoke('workspace_read',{path:'css/style.css'});
      if (previous<=2) return invoke('workspace_write',{files:files[0]});
      if (previous===3) return invoke('workspace_write',{files:JSON.stringify(files)});
      if (previous===4) return invoke('workspace_write',{files});
    }
    if (question==='Измени файл с неверными аргументами') {
      const previous=toolReplies.filter(reply=>reply.question===question).length;
      if (previous===0) return invoke('workspace_read',{path:'css/style.css'});
      if (previous<=3) return invoke('workspace_write',{files:[]});
      if (previous===4) return invoke('workspace_open',{mode:'preview'});
      if (previous===5) return invoke('workspace_write',{files:[{path:'css/style.css',content:'corruption'}]});
    }
    if (question==='Измени файл после ручной правки') {
      const previous=toolReplies.filter(reply=>reply.question===question);
      if (!previous.length) return invoke('workspace_read',{path:'css/style.css'});
      if (previous.length===1) {
        await manualDuringRead(previous[0].result.file);
        return invoke('workspace_write',{files:[
          {path:'new.css',content:'should never be created'},
          {path:'css/style.css',content:'stale content'}
        ]});
      }
    }
    if (question==='Создай файл notes.txt'&&message.role==='user')
      return invoke('workspace_write',{files:[{path:'notes.txt',content:'notes'}]});
    if (question==='Перечисли файлы проекта'&&message.role==='user') return invoke('workspace_list',{});
    if (question==='Подготовь архив проекта'&&message.role==='user') return invoke('workspace_export',{});
    if (question==='Удали файл notes.txt') {
      if (message.role==='user') return invoke('workspace_read',{path:'notes.txt'});
      if (request.messages.at(-2)?.tool_calls?.[0]?.function.name==='workspace_read') {
        return invoke('workspace_remove',{path:'notes.txt',confirmPath:'notes.txt'});
      }
    }
    return send({choices:[{message:{content:'Готово.'},finish_reason:'stop'}]});
  });
  model.listen(0,'127.0.0.1');
  await once(model,'listening');
  const root=await mkdtemp(join(tmpdir(),'dabi-upgrade-'));
  const source=fileURLToPath(new URL('../',import.meta.url));
  let child;
  try{
    for (const name of ['server.mjs','src','prompts','vendor','index.html']) await cp(join(source,name),join(root,name),{recursive:true});
    await mkdir(join(root,'data'));
    await writeFile(join(root,'data','config.json'),JSON.stringify({providers:[{
      id:'test-api',name:'Test',adapter:'openai',baseUrl:'http://127.0.0.1:'+model.address().port+'/v1',models:['example']
    }]}));
    const placeholder=createServer();
    placeholder.listen(0,'127.0.0.1');
    await once(placeholder,'listening');
    const {port}=placeholder.address();
    await new Promise(done=>placeholder.close(done));
    const base='http://127.0.0.1:'+port, selection={kind:'api',providerId:'test-api',model:'example'};
    async function start(){
      child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','ignore']});
      child.stdout.on('data',buffer=>journal.push(buffer.toString()));
      for(let tries=0;tries<80;tries++){
        try{if((await fetch(base+'/api/config')).ok)return;}catch{}
        await delay(25);
      }
      assert.fail('Dabi server did not start.');
    }
    async function stop(){
      if(child?.exitCode===null){const closed=once(child,'exit');child.kill();await closed;}
      child=null;
    }
    const json=(path,method,body)=>fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const config=async()=>await (await fetch(base+'/api/config')).json();
    const ask=async(content,workspace)=>{
      const response=await json('/api/chat','POST',{...selection,chatId:'test-chat',workspace,searchMode:'off',messages:[{role:'user',content}]});
      assert.equal(response.status,200);
      return (await response.text()).trim().split('\n').map(line=>JSON.parse(line));
    };
    await start();
    const active={reasoningMode:'high',temperature:.35,min_p:.7,maxOutput:500,instructions:'Инструкция пресета'};
    const saved=await json('/api/model-settings','PUT',{...selection,active,activePreset:'one',presets:[{id:'one',name:'Тест',values:active}]});
    assert.equal(saved.status,200);
    assert.equal((await saved.json()).active.min_p,undefined);
    let events=await ask('Создай сайт');
    const created=events.find(event=>event.type==='workspace'&&event.action==='create');
    assert.equal(created?.mode,'preview',JSON.stringify(events));
    assert.equal(created.project.files.length,3);
    assert.equal(calls[0].reasoning_effort,'high');
    assert.equal(calls[0].max_tokens,500);
    assert.equal(calls[0].temperature,.35);
    assert.equal(calls[0].min_p,undefined);
    assert.match(calls[0].messages[0].content,/Инструкция пресета/);
    const {id}=created.project, scope='chatId=test-chat&projectId='+id;
    await stop();
    await start();
    const profile=(await config()).modelSettings[JSON.stringify(['api','test-api','example'])];
    assert.equal(profile.presets[0].name,'Тест');
    assert.equal(profile.activePreset,'one');
    const reopened=await (await fetch(base+'/api/workspace?chatId=test-chat')).json();
    assert.equal(reopened.projects[0].id,id);
    events=await ask('Сделай фон темнее',{projectId:id,file:'css/style.css',mode:'preview'});
    assert.ok(events.some(event=>event.type==='workspace'&&event.action==='read'));
    assert.ok(events.some(event=>event.type==='workspace'&&event.action==='write'));
    assert.match(calls.find(call=>call.messages.at(-1).content==='Сделай фон темнее').messages[0].content,/css\/style.css/);
    const path='/api/workspace/file?'+scope+'&path=css/style.css';
    const file=await (await fetch(base+path)).json();
    assert.equal(file.content,'body{background:#222}');
    events=await ask('Поменяй цвет кнопки',{projectId:id,file:'css/style.css',mode:'preview'});
    assert.ok(events.some(event=>event.type==='workspace'&&event.action==='read'));
    assert.ok(events.some(event=>event.type==='workspace'&&event.action==='write'));
    const fallbackFile=await (await fetch(base+path)).json();
    assert.match(fallbackFile.content,/button\{color:green\}/);
    const currentEdit={action:'write',chatId:'test-chat',projectId:id,files:[{path:'css/style.css',revision:fallbackFile.revision,content:'body{color:green}'}]};
    assert.equal((await json('/api/workspace','POST',currentEdit)).status,200);
    assert.equal((await json('/api/workspace','POST',currentEdit)).status,409);
    assert.equal((await json('/api/workspace','POST',{...currentEdit,chatId:'external-chat'})).status,404);
    assert.equal((await fetch(base+'/api/workspace/file?'+scope+'&path=../config.json')).status,400);
    const inspect=async()=>(await fetch(base+path)).json();
    const view={projectId:id,file:'css/style.css',mode:'preview'};
    events=await ask('Измени файл с повтором',view);
    const format=toolReplies.filter(reply=>reply.question==='Измени файл с повтором'&&reply.tool==='workspace_write');
    assert.equal(format[0].result.error.code,'INVALID_TOOL_ARGUMENTS');
    assert.equal(format[0].result.error.field,'files');
    assert.equal(format[0].result.error.received,'object');
    assert.equal(format[1].result.error.code,'DUPLICATE_TOOL_ARGUMENTS');
    assert.equal(format[2].result.project.version,format[3].result.project.version);
    assert.equal(events.filter(e=>e.type==='workspace'&&e.action==='write'&&e.project).length,1);
    const valid=await inspect();
    events=await ask('Измени файл с неверными аргументами',view);
    assert.ok(events.some(event=>event.type==='workspace'&&event.action==='open'&&event.mode==='preview'));
    assert.ok(events.some(event=>event.type==='validated_output'&&event.text.includes('Операция в Workspace не завершена')));
    assert.ok(toolReplies.some(reply=>reply.question==='Измени файл с неверными аргументами'&&reply.result.error?.code==='TOOL_RETRY_LIMIT'));
    assert.deepEqual(await inspect(),valid);
    manualDuringRead=async read=>{
      const response=await json('/api/workspace','POST',{...currentEdit,files:[
        {path:'css/style.css',content:read.content+'\n/* manual edit */',revision:read.revision}
      ]});
      assert.equal(response.status,200);
    };
    events=await ask('Измени файл после ручной правки',view);
    assert.ok(toolReplies.some(reply=>reply.question==='Измени файл после ручной правки'&&
      reply.result.error?.code==='WORKSPACE_VERSION_CONFLICT'&&reply.result.error.field==='files[1].revision'));
    assert.equal((await fetch(base+'/api/workspace/file?'+scope+'&path=new.css')).status,404);
    const afterManual=await inspect();
    assert.equal(afterManual.content,'body{color:green}\n/* manual edit */');
    assert.doesNotMatch(journal.join(''),/manual edit|stale content|should never be created/);
    events=await ask('Создай файл notes.txt',view);
    assert.ok(events.some(event=>event.action==='write'&&event.project?.files.some(file=>file.path==='notes.txt')));
    events=await ask('Перечисли файлы проекта',view);
    assert.ok(events.some(event=>event.action==='list'&&event.project?.files.some(file=>file.path==='notes.txt')));
    events=await ask('Подготовь архив проекта',view);
    assert.ok(events.some(event=>event.action==='export'&&typeof event.download==='string'));
    events=await ask('Удали файл notes.txt',view);
    assert.ok(events.some(event=>event.action==='remove'&&event.project?.trash.includes('notes.txt')));
    const preview=await fetch(base+'/preview/test-chat/'+id+'/index.html');
    assert.match(preview.headers.get('content-security-policy'),/sandbox allow-scripts/);
    assert.match(preview.headers.get('content-security-policy'),/connect-src http:\/\/127\.0\.0\.1:\d+\/preview\/test-chat\//);
    assert.notEqual(new URL(preview.url).origin,base);
    const html=await preview.text(), previewOrigin=new URL(preview.url).origin;
    assert.match(html,/count/);
    assert.ok(html.indexOf('__dabi_preview.js')<html.indexOf('src/main.js'));
    assert.equal(preview.headers.get('access-control-allow-origin'),'null');
    assert.equal(preview.headers.get('referrer-policy'),'no-referrer');
    const projectAsset=new URL('css/style.css',preview.url);
    const asset=await fetch(projectAsset,{headers:{Origin:'null'}});
    assert.match(asset.headers.get('content-type'),/^text\/css/);
    assert.equal(asset.headers.get('access-control-allow-origin'),'null');
    assert.equal(await asset.text(),afterManual.content);
    const signature=projectAsset.pathname.split('/')[4];
    assert.equal((await fetch(projectAsset.href.replace(signature,'0'.repeat(64)))).status,404);
    assert.equal((await fetch(new URL('/api/config',previewOrigin))).status,404);
    assert.equal((await fetch(projectAsset,{method:'POST'})).status,405);
    for (const path of ['/api/config','/preview/test-chat/'+id+'/index.html']) {
      assert.equal((await fetch(base+path,{headers:{'Sec-Fetch-Site':'cross-site'},redirect:'manual'})).status,403);
    }
    const app=await fetch(base+'/');
    assert.ok(app.headers.get('content-security-policy').includes('frame-src '+previewOrigin+';'));
    const archive=await fetch(base+'/api/workspace/export?'+scope);
    const files=unzipSync(new Uint8Array(await archive.arrayBuffer()));
    assert.equal(strFromU8(files['css/style.css']),afterManual.content);
    await stop();
  }finally{
    if(child?.exitCode===null){const exit=once(child,'exit');child.kill();await exit;}
    await new Promise(done=>model.close(done));
    await rm(root,{recursive:true,force:true});
  }
});
