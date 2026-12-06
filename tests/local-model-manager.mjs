import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import {statSync} from 'node:fs';
import {access,cp,mkdir,mkdtemp,readdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {PassThrough} from 'node:stream';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {downloadJobs,downloadRequest,hfSelection,transfer} from '../src/local-downloads.mjs';
import {canonicalSlotPath,cleanLaunchProfile,createEngineRuntime,llamaArguments,llamaLaunchCommand} from '../src/local-engines.mjs';
import {decodeGguf,checkedPath,sha256File,siblingsFor} from '../src/local-weights.mjs';
import {zipSync} from '../vendor/fflate.mjs';
import {startFixtureServer} from './support/http-fixture.mjs';
import {fixturePhases} from './support/trace.mjs';

const long=value=>{const buffer=Buffer.alloc(8);buffer.writeBigUInt64LE(BigInt(value));return buffer;};
const integer=value=>{const buffer=Buffer.alloc(4);buffer.writeUInt32LE(value);return buffer;};
const string=value=>Buffer.concat([long(Buffer.byteLength(value)),Buffer.from(value)]);
const fixtureHeader=Buffer.concat([Buffer.from('GGUF'),integer(3),long(1),long(5),string('general.architecture'),integer(8),string('qwen35'),
  string('general.name'),integer(8),string('GGUF fixture'),
  string('qwen35.context_length'),integer(4),integer(8192),string('general.file_type'),integer(4),integer(141),
  string('tokenizer.ggml.tokens'),integer(9),integer(8),long(1),string('fixture'),
  string('weight'),integer(1),long(1),integer(0),long(0)]);
const fixture=Buffer.concat([fixtureHeader,Buffer.alloc((32-fixtureHeader.length%32)%32+4)]);
const dir=async t=>{
  const path=await mkdtemp(join(tmpdir(),'local-models-'));
  t.after(()=>rm(path,{recursive:true,force:true,maxRetries:3}));
  return path;
};
const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;};
const close=server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});

test('GGUF metadata identifies the real format and rejects incomplete headers and shards',()=>{
  const model=decodeGguf(fixture);
  assert.equal(model.name,'GGUF fixture');
  assert.equal(model.architecture,'qwen35');
  assert.equal(model.context,8192);
  assert.equal(model.quantization,'PQ2_0');
  assert.equal(model.mtp,null);
  assert.equal(decodeGguf(fixture,fixture.length).tensorDataVerified,true);
  assert.throws(()=>decodeGguf(fixture,fixture.length-1),/пределы файла/);
  const noTensors=Buffer.from(fixture);
  noTensors.writeBigUInt64LE(0n,8);
  assert.throws(()=>decodeGguf(noTensors,noTensors.length),/таблица тензоров/);
  assert.throws(()=>decodeGguf(fixture.subarray(0,40)),/заголовок/);
  assert.throws(()=>siblingsFor('x-00001-of-00002.gguf',['x-00001-of-00002.gguf']),/отсутствуют/);
  assert.deepEqual(siblingsFor('x-00002-of-00002.gguf'),['x-00001-of-00002.gguf','x-00002-of-00002.gguf']);
});

test('release and model fetches keep tokens on the official origin and validate HTTP Range and SHA-256',async t=>{
  const root=await dir(t), destination=join(root,'fixture.gguf'), bytes=Buffer.from('123456789');
  const expected=createHash('sha256').update(bytes).digest('hex');
  await writeFile(destination,bytes.subarray(0,3));
  const seen=[];
  await transfer({url:'https://huggingface.co/a/b/resolve/main/test.gguf',bytes:9,sha256:expected},destination,
    {hosts:hostname=>hostname==='huggingface.co'||hostname==='storage.hf.co',token:'private',fetcher:async(url,options)=>{
      seen.push([url.hostname,options.headers.Authorization,options.headers.Range,options.redirect]);
      if(url.hostname==='huggingface.co')return new Response(null,{status:302,headers:{Location:'https://storage.hf.co/model'}});
      return new Response(bytes.subarray(3),{status:206,headers:{'Content-Range':'bytes 3-8/9'}});
    }});
  assert.deepEqual(seen,[['huggingface.co','Bearer private','bytes=3-','manual'],['storage.hf.co',undefined,'bytes=3-','manual']]);
  assert.deepEqual(await readFile(destination),bytes);
  await assert.rejects(downloadRequest('https://huggingface.co/a',{hosts:host=>host==='huggingface.co',fetcher:async()=>
    new Response(null,{status:302,headers:{Location:'http://127.0.0.1:3000/internal'}})}),/официального источника/);
  await assert.rejects(transfer({url:'https://huggingface.co/a',bytes:3,sha256:expected},join(root,'bad.gguf'),
    {hosts:()=>true,fetcher:async()=>new Response('bad')}),/SHA-256/);
  const catalog={files:['a-00001-of-00002.gguf','a-00002-of-00002.gguf','projector.gguf'].map(name=>({name,bytes:3}))};
  assert.equal(hfSelection(catalog,catalog.files[1].name,catalog.files[2].name).entries.length,3);
  const jobs=downloadJobs();
  const id=jobs.add('one','fixture',async({signal})=>delay(60000,null,{signal})).id;
  jobs.cancel(id);
  for(let i=0;i<40&&jobs.list()[0].state==='running';i++)await delay(10);
  assert.equal(jobs.list()[0].state,'cancelled');
});

test('profiles use a fixed argument array and protect active and external processes',async t=>{
  const root=await dir(t), exe=join(root,process.platform==='win32'?'llama-server.exe':'llama-server');
  await writeFile(exe,'fixture used only to verify the path and checksum');
  const probe=createServer(), port=await listen(probe);
  await close(probe);
  const engine={...await checkedPath(exe),hash:await sha256File(exe),host:'127.0.0.1',port,
    flags:['--alias','--api-key','--ctx-size','--parallel','--load-mode','--jinja','--spec-type'],
    choices:{mtp:['draft-mtp']}};
  const gguf=join(root,'test.gguf');
  await writeFile(gguf,fixture);
  const model={id:'managed-fixture',files:[gguf],meta:{},profile:{context:8192,idle:1}};
  assert.throws(()=>cleanLaunchProfile({context:'8192 & arbitrary'},engine,{}),/Недоступное поле/);
  assert.throws(()=>cleanLaunchProfile({mtp:'draft-mtp'},engine,{}),/MTP/);
  assert.throws(()=>llamaArguments({...model,profile:{arbitrary:1}},engine,engine),/Недоступное поле/);
  let launches=0, kills=0, child;
  const launch=(file,args,options)=>{
    launches++;
    assert.equal(file,verifiedExe);
    assert.equal(options.shell,false);
    assert.equal(args[args.indexOf('--model')+1],gguf);
    assert.equal(args[args.indexOf('--ctx-size')+1],'8192');
    child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),pid:7746,
      kill(){kills++;setImmediate(()=>child.emit('close',0));}});
    child.stdout.write('test log\n');
    return child;
  };
  const runtime=createEngineRuntime({settings:()=>engine,app:()=>({port:3333,search:'http://localhost:8080'}),
    launch,fetcher:async url=>String(url).endsWith('/health')?Response.json({status:'ok'}):
      Response.json({data:[{id:model.id,owned_by:'llamacpp'}]})});
  t.after(()=>runtime.shutdown());
  const verifiedExe=(await checkedPath(exe)).path;
  assert.equal((await runtime.status('prism')).owner,'external');
  await assert.rejects(runtime.stop('prism'),/не управляет/);
  await assert.rejects(runtime.start('prism',{...model,network:{host:'127.0.0.1',port:8080}}),/веб-поиск/);
  const occupied=createServer();const used=await listen(occupied);
  try {await assert.rejects(runtime.start('prism',{...model,network:{host:'127.0.0.1',port:used}}),/занят/);}
  finally {await close(occupied);}
  const lease=await runtime.retain('prism',model);
  assert.equal(launches,1);
  const generating=await runtime.status('prism');
  assert.equal(generating.state,'ready');
  assert.equal(generating.activity,'generating');
  await assert.rejects(runtime.stop('prism'),/Дождитесь/);
  await runtime.stopModel('prism','different-model');
  await assert.rejects(runtime.stopModel('prism',model.id),/Дождитесь/);
  assert.equal(kills,0);
  lease.release();
  await delay(1100);
  assert.equal(kills,1);
  await runtime.start('prism',model);
  child.emit('close',42);
  assert.match((await runtime.status('prism',false)).error,/42/);
  await assert.rejects(runtime.retain('prism',model),/Предыдущий запуск/);
  await runtime.start('prism',model);
  await runtime.stopModel('prism',model.id);
  assert.equal((await runtime.status('prism',false)).state,'stopped');
});

test('clean slot storage works from a Unicode Windows path and reports startup failures',async t=>{
  const root=await dir(t), data=join(root,'Чистая установка','data');
  await mkdir(data,{recursive:true});
  const canonicalData=(await checkedPath(data,true)).path;
  const slots=join(data,'llama-slots'), gguf=join(root,'test.gguf');
  const exe=join(root,process.platform==='win32'?'llama-server.exe':'llama-server');
  await writeFile(exe,'fake engine for launch and path validation');await writeFile(gguf,fixture);
  const probe=createServer(), port=await listen(probe);await close(probe);
  const engine={path:exe,hash:await sha256File(exe),port,flags:['--alias','--api-key','--slot-save-path']};
  const model={id:'slot-fixture',files:[gguf]};
  const command=llamaLaunchCommand(exe,model,engine,{host:'127.0.0.1',port},await canonicalSlotPath(slots));
  let launches=0, fail=false;
  const runtime=createEngineRuntime({settings:()=>engine,app:()=>({port:3333}),slotDirectory:slots,
    fetcher:async url=>fail?new Response(null,{status:503}):String(url).endsWith('/health')?
      Response.json({status:'ok'}):Response.json({data:[{id:model.id}]}),
    launch(file,args,options){
      launches++;
      const slotArg=args[args.indexOf('--slot-save-path')+1];
      const childSlots=resolve(options.cwd,slotArg);
      assert.equal(options.cwd,command.cwd);
      assert.deepEqual(args.filter((_,index)=>![args.indexOf('--api-key'),args.indexOf('--api-key')+1].includes(index)),command.args);
      assert.equal(childSlots,join(canonicalData,'llama-slots'));
      assert.ok(statSync(childSlots).isDirectory());
      if(process.platform==='win32')assert.equal(slotArg,'llama-slots');
      const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),pid:7746,
        kill(){setImmediate(()=>child.emit('close',0));}});
      if(fail)setImmediate(()=>{
        const key=args[args.indexOf('--api-key')+1];
        child.stderr.write('error while handling argument "--slot-');
        child.stderr.write('save-path": not a directory: llama-slots '+key+'\n'+('usage\n'.repeat(8000)));
        child.emit('close',1);
      });
      return child;
    }});
  t.after(()=>runtime.shutdown());
  await assert.rejects(access(slots),{code:'ENOENT'});
  await writeFile(slots,'keep this file');
  await assert.rejects(runtime.start('prism',model),/папку KV-кэша.*уже существует файл/iu);
  assert.equal(await readFile(slots,'utf8'),'keep this file');
  assert.equal(launches,0);
  await rename(slots,join(data,'occupied'));
  const entry=await runtime.start('prism',model);
  assert.equal(entry.slotActions,true);
  assert.equal((await checkedPath(slots,true)).path,join(canonicalData,'llama-slots'));
  assert.deepEqual(await readdir(slots),[]);
  await runtime.stop('prism');
  fail=true;
  await assert.rejects(runtime.start('prism',model),error=>{
    assert.match(error.message,/error while handling argument "--slot-save-path": not a directory: llama-slots \[скрыто\]/);
    assert.doesNotMatch(error.message,/[a-f0-9]{64}/u);
    return true;
  });
  assert.match((await runtime.status('prism',false)).error,/not a directory: llama-slots/);
});

test('manager API requires the local UI and preserves the source across copy, move, restart and deletion', {timeout:14000},async t=>{
  const phases=fixturePhases(t,import.meta.url);
  phases.enter('fixture preparation');
  const root=await mkdtemp(join(tmpdir(),'local-models-http-'));
  const run=join(root,'app');await mkdir(run);
  for(const name of ['server.mjs','src','prompts'])await cp(new URL('../'+name,import.meta.url),join(run,name),{recursive:true});
  let app;
  const stop=()=>app?.stop();
  const server=createServer(),port=await listen(server);await close(server);
  const base='http://127.0.0.1:'+port, url=base+'/api/local-models';
  const memoryCalls=[];
  let modelLoaded=true;
  const memoryTag={name:'memory-fixture:latest',size:512};
  const upstream=createServer(async(req,res)=>{
    if(req.url==='/api/pull') {
      let raw='';
      for await(const chunk of req)raw+=chunk;
      const body=JSON.parse(raw);
      res.writeHead(200,{'Content-Type':'application/x-ndjson'});
      res.write(JSON.stringify({status:'downloading',digest:'one',completed:2,total:4})+'\n');
      if(body.model==='slow-fixture:latest')return;
      return res.end(JSON.stringify({status:'success',digest:'one',completed:4,total:4})+'\n');
    }
    if(req.url==='/api/generate') {
      let raw='';
      for await(const chunk of req)raw+=chunk;
      const body=JSON.parse(raw);
      memoryCalls.push(body);
      modelLoaded=body.keep_alive!==0;
    }
    res.setHeader('Content-Type','application/json');
    const models=req.url==='/api/tags'||req.url==='/api/ps'&&modelLoaded?[memoryTag]:[];
    res.end(JSON.stringify(req.url==='/api/version'?{version:'local-fixture'}:{models}));
  });
  const ollama=await listen(upstream);
  t.after(async()=>{
    phases.enter('process teardown');await stop();
    phases.enter('resource cleanup');await close(upstream);
    await rm(root,{recursive:true,force:true,maxRetries:3});phases.finish();
  });
  const source=join(root,'source.gguf'), a=join(root,'weights-a'), b=join(root,'weights-b');
  await writeFile(source,fixture);await mkdir(a);await mkdir(b);
  async function start(phase) {
    phases.enter('server launch',phase);
    app=startFixtureServer({directory:run,port,env:{OLLAMA_MODELS:join(root,'absent')},signal:t.signal});
    await app.spawned;
    phases.enter('server readiness',phase);
    await app.ready;
    phases.enter('operation','configuration after '+phase);
    assert.ok((await fetch(base+'/api/config',{signal:t.signal})).ok);
  }
  const request=(action,body,headers={})=>fetch(url,{method:'POST',headers:{origin:base,'x-dabi-local-manager':'1',
    'content-type':'application/json',...headers},body:JSON.stringify({action,...body})});
  const read=async action=>{
    const reply=await action,data=await reply.json();assert.ok(reply.ok,JSON.stringify(data));return data;
  };
  const invoke=(action,body)=>read(request(action,body));
  const list=(view='')=>read(fetch(url+(view?'?view='+view:''),{headers:{'x-dabi-local-manager':'1'}}));
  async function waitJob(id,state) {
    for(let i=0;i<60;i++) {
      const job=(await list('jobs')).jobs.find(v=>v.id===id);
      if(job?.state===state)return job;
      await delay(25);
    }
    assert.fail('unexpected job state: '+JSON.stringify((await list('jobs')).jobs));
  }
  await start('initial');
  phases.enter('operation','authorization and engine settings');
  assert.equal((await fetch(url)).status,403);
  assert.equal((await request('detect',{}, {origin:'https://example.org'})).status,403);
  assert.equal((await request('detect',{}, {origin:''})).status,403);
  assert.equal((await request('engine-verify',{engine:'prism',path:'x'})).status,400);
  assert.equal((await request('engine-settings',{engine:'prism',host:'0.0.0.0',port:8082})).status,400);
  await invoke('engine-settings',{engine:'ollama',host:'127.0.0.1',port:ollama});
  phases.enter('operation','memory status and engine discovery');
  const target={kind:'ollama',model:'memory-fixture'};
  assert.equal((await invoke('model-memory-state',target)).state,'loaded');
  assert.equal((await invoke('model-memory',{...target,load:true})).state,'loaded');
  assert.deepEqual(memoryCalls,[]);
  assert.equal((await invoke('model-memory',{...target,load:false})).state,'unloaded');
  assert.equal((await invoke('model-memory',{...target,load:true})).state,'loaded');
  assert.deepEqual(memoryCalls.map(row=>row.keep_alive),[0,300]);
  assert.equal((await invoke('engine-check',{engine:'ollama'})).owner,'external');
  assert.equal((await request('engine-stop',{engine:'ollama'})).status,409);
  phases.enter('operation','pull and cancel jobs');
  const pulled=await invoke('ollama-pull',{model:'fixture:latest',confirm:true});
  assert.equal((await waitJob(pulled.id,'completed')).received,4);
  const slow=await invoke('ollama-pull',{model:'slow-fixture:latest',confirm:true});
  await invoke('job-cancel',{id:slow.id});
  assert.equal((await waitJob(slow.id,'cancelled')).state,'cancelled');
  phases.enter('state persistence','libraries, reference and profile');
  await invoke('storage-primary',{path:a});
  await invoke('storage-add',{path:b});
  const link=await invoke('import',{path:source,mode:'reference'});
  const saved=await invoke('profile',{id:link.id,engine:'prism',values:{idle:0},profileMode:'auto',auto:false,
    network:{host:'::1',port:8087}});
  assert.deepEqual(saved.model,{id:link.id,engine:'prism',profile:{idle:0},profileMode:'auto',network:{host:'::1',port:8087},auto:false});
  assert.equal((await request('profile',{id:link.id,values:{idle:-1}})).status,400);
  phases.enter('operation','copy import and move');
  const copied=await invoke('import',{path:source,mode:'copy'});
  let job;
  for(let i=0;i<60;i++) {
    job=(await list('jobs')).jobs.find(v=>v.id===copied.id);
    if(job?.state!=='running')break;
    await delay(35);
  }
  assert.equal(job.state,'completed',job?.error);
  const model=job.result.id;
  assert.notEqual(model,link.id);
  assert.equal((await request('remove',{id:link.id,confirm:true,deleteFiles:true})).status,403);
  await invoke('move',{id:model,root:b,confirm:true});
  phases.enter('state persistence','move commit');
  const entry=JSON.parse(await readFile(join(run,'data','local-models.json'),'utf8')).models[model];
  assert.equal(entry.storageRoot.toLowerCase(),(await checkedPath(b,true)).path.toLowerCase());
  assert.deepEqual(await readFile(entry.files[0]),fixture);
  phases.enter('process teardown','restart');await stop();
  await start('restart');
  phases.enter('operation','catalog and context after restart');
  assert.equal((await list()).models.length,2);
  const profile=(await list()).models.find(item=>item.id===link.id);
  for(const [key,value] of Object.entries(saved.model))assert.deepEqual(profile[key],value);
  const preview=await read(fetch(base+'/api/context-window',{method:'POST',
    headers:{origin:base,'Content-Type':'application/json','x-dabi-context-window':'1'},
    body:JSON.stringify({kind:'api',providerId:link.id,model:link.id,draft:'',searchMode:'auto'})}));
  assert.equal(preview.categories.tools,0);
  assert.equal(preview.toolReserve,0);
  assert.ok(preview.percent<100);
  phases.enter('state persistence','unavailable source and removal');
  const movedSource=join(root,'source-renamed.gguf');
  await rename(source,movedSource);
  await invoke('storage-add',{path:b});
  assert.equal((await list()).models.find(item=>item.id===link.id).status,'unavailable');
  await rename(movedSource,source);
  await invoke('remove',{id:model,confirm:true,deleteFiles:true});
  await assert.rejects(access(entry.files[0]),{code:'ENOENT'});
  await invoke('remove',{id:link.id,confirm:true});
  assert.deepEqual(await readFile(source),fixture);
});

test('Windows portable ZIP extraction rejects traversal and special file entries', {skip:process.platform!=='win32'},async t=>{
  const root=await dir(t),out=join(root,'output'),bad=join(root,'bad.zip'),link=join(root,'link.zip'),valid=join(root,'valid.zip');
  await mkdir(out);
  await writeFile(bad,zipSync({'../escape.txt':Buffer.from('blocked')}));
  await writeFile(link,zipSync({'target.txt':[Buffer.from('outside.txt'),{os:3,attrs:0xa1ff0000}]}));
  await writeFile(valid,zipSync({'bin/fixture.txt':Buffer.from('works')}));
  const script=fileURLToPath(new URL('../src/local-engine-unzip.ps1',import.meta.url));
  const run=archive=>promisify(execFile)(join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-File',script,'-Archive',archive,'-Destination',out],{shell:false,windowsHide:true});
  await assert.rejects(run(bad));
  await assert.rejects(run(link));
  await assert.rejects(access(join(root,'escape.txt')),{code:'ENOENT'});
  await run(valid);
  assert.equal(await readFile(join(out,'bin','fixture.txt'),'utf8'),'works');
});
