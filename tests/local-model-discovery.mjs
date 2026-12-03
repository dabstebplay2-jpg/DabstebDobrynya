import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readdir, realpath, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createModelDiscovery,createOllamaStorageResolver,localModelDrives,nativeModelPicker} from '../src/local-discovery.mjs';
import {modelCompatibility} from '../src/local-compatibility.mjs';
import {localModelManager} from '../src/local-model-manager.mjs';

const windows=process.platform==='win32';
const number=(n,wide=false)=>{const bytes=Buffer.alloc(wide?8:4);if(wide)bytes.writeBigUInt64LE(BigInt(n));else bytes.writeUInt32LE(n);return bytes;};
const str=s=>Buffer.concat([number(Buffer.byteLength(s),true),Buffer.from(s)]);
const gguf=(architecture='qwen35',part)=>{
  const split=part===undefined?[]:['split.no',part,'split.count',2,'split.tensors.count',2];
  const metadata=[];
  for(let i=0;i<split.length;i+=2)metadata.push(str(split[i]),number(4),number(split[i+1]));
  const header=Buffer.concat([Buffer.from('GGUF'),number(3),number(1,true),number(3+metadata.length/3,true),
    str('general.name'),number(8),str('Тестовая модель'),str('general.architecture'),number(8),str(architecture),
    str('general.file_type'),number(4),number(141),...metadata,str('weight'),number(1),number(1,true),number(0),number(0,true)]);
  return Buffer.concat([header,Buffer.alloc((32-header.length%32)%32+4)]);
};
const header=gguf();
const tmp=async t=>{
  const root=await mkdtemp(join(tmpdir(),'dd-discovery-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:120}));
  return root;
};
async function finished(view) {
  for(let i=0;i<200;i++){
    const job=await view();
    if(job&&job.state!=='running')return job;
    await delay(15);
  }
  assert.fail('Discovery did not finish');
}
const manager=async (root,options={})=>localModelManager({
  directory:root,write:(path,row)=>writeFile(path,JSON.stringify(row)),
  resolveOllama:async()=>({path:join(root,'Ollama'),source:'Fixture',available:false}),
  app:()=>({port:3000,ollama:'http://127.0.0.1:11434',providers:[]}),
  fetcher:async()=>new Response('{}',{status:404}),...options
});

test('picker preserves Unicode, all four kinds, and cancellation',async()=>{
  for(const kind of ['engine','weights','projector','folder']){
    const path='Z:\\Тестовая папка\\モデル Ω.gguf';
    const got=await nativeModelPicker(kind,{platform:'win32',runner:async(exe,args,opts)=>{
      assert.equal(args.at(-1),kind);
      assert.equal(opts.shell,false);
      return {stdout:JSON.stringify(path)+'\r\n'};
    }});
    assert.equal(got,path);
  }
  const picked=await nativeModelPicker('folder',{platform:'win32',runner:async()=>({stdout:'null\r\n'})});
  assert.equal(picked,null);
  let diagnostic;
  await assert.rejects(nativeModelPicker('weights',{platform:'win32',runner:async()=>{
    throw Object.assign(Error('shell stack'),{stderr:'UnexpectedToken'});
  },report:detail=>{diagnostic=detail;}}),/Не удалось открыть окно/);
  assert.equal(diagnostic,'UnexpectedToken');
});

test('Windows PowerShell parses the production picker with Cyrillic', {skip:!windows}, async()=>{
  const shell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const picker=fileURLToPath(new URL('../src/local-model-picker.ps1',import.meta.url)).replaceAll("'","''");
  const expr='$tokens=$null; $errors=$null; [void][Management.Automation.Language.Parser]::ParseFile('+
    "'"+picker+"',[ref]$tokens,[ref]$errors); if($errors.Count){$errors | Out-String; exit 1}";
  await promisify(execFile)(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(expr,'utf16le').toString('base64')],{windowsHide:true});
});

test('Windows inventory includes all local roots, totals and inaccessible drives',{skip:!windows},async()=>{
  const drives=await localModelDrives({
    readDisks:async()=>[{path:'C:\\',name:'SSD'},{path:'Z:\\',name:'HDD'},{path:'X:\\'},{path:'C:\\folder'}],
    probe:async path=>{if(path==='X:\\')throw Error('Unavailable');return {blocks:200,bavail:100,bsize:4096};}
  });
  assert.deepEqual(drives.map(row=>[row.path,row.available,row.free]),[['C:\\',true,409600],['Z:\\',true,409600],['X:\\',false,null]]);
});

test('directory discovery counts files, skips missing roots and cycles, and reports damaged files',async t=>{
  const root=await tmp(t), library=join(root,'Библиотека モデル'), nested=join(library,'nested');
  await mkdir(nested,{recursive:true});
  await writeFile(join(nested,'Хорошая.gguf'),header);
  await writeFile(join(nested,'Битый.gguf'),header.subarray(0,40));
  await writeFile(join(nested,'Ссылка.txt'),'plain');
  await symlink(library,join(nested,'cycle'),windows?'junction':'dir');
  const discovery=createModelDiscovery();
  discovery.start([{path:join(root,'missing'),source:'fixture'},{path:library,source:'library'}]);
  const result=await finished(()=>discovery.view());
  assert.equal(result.state,'done');
  assert.equal(result.results.length,2);
  assert.equal(result.directories,2);
  assert.ok(result.files>=3);
  assert.ok(result.skipped>=1);
  assert.equal(result.results.find(row=>row.meta?.architecture).name,'Тестовая модель');
  assert.equal(result.results.find(row=>row.status==='invalid').name,'Битый.gguf');
});

test('directory discovery groups GGUF shards and offers the adjacent mmproj',async t=>{
  const root=await tmp(t);
  for(const part of [0,1])await writeFile(join(root,`model-0000${part+1}-of-00002.gguf`),gguf('qwen35',part));
  await writeFile(join(root,'mmproj-invalid.gguf'),header);
  await writeFile(join(root,'mmproj-vision.gguf'),gguf('clip'));
  const discovery=createModelDiscovery();
  discovery.start([{path:root,source:'folder'}]);
  const result=await finished(()=>discovery.view());
  assert.equal(result.results.length,1);
  assert.deepEqual(result.results[0].files.map(path=>basename(path)),['model-00001-of-00002.gguf','model-00002-of-00002.gguf']);
  assert.deepEqual(result.results[0].projectorPaths.map(path=>basename(path)),['mmproj-vision.gguf']);
});

test('the scan continues from its current directory after reaching its batch limit',async t=>{
  const root=await tmp(t);
  for(const file of ['one','two','three','four'])await writeFile(join(root,file+'.gguf'),header);
  const discovery=createModelDiscovery({maxFiles:2});
  t.after(()=>discovery.stop(discovery.view(false)?.id));
  const {id}=discovery.start([{path:root,source:'fixture'}]);
  const paused=await finished(()=>discovery.view());
  assert.equal(paused.state,'limited');
  assert.equal(paused.files,2);
  discovery.resume(id);
  const result=await finished(()=>discovery.view());
  assert.equal(result.state,'done');
  assert.equal(result.files,4);
  assert.equal(result.directories,1);
  assert.equal(result.results.length,4);
});

test('cancelled scanning stops work without blocking unrelated work',async t=>{
  const root=await tmp(t);
  await writeFile(join(root,'fixture.gguf'),header);
  let entered=false;
  const scanner=createModelDiscovery({inspect:async(row,signal)=>{
    entered=true;
    await delay(800,undefined,{signal});
    return row;
  }});
  const {id}=scanner.start([{path:root,source:'folder'}]);
  for(let i=0;i<50&&!entered;i++)await delay(5);
  assert.equal(entered,true);
  assert.equal(scanner.view(false).state,'running');
  scanner.stop(id);
  const result=await finished(()=>scanner.view());
  assert.equal(result.state,'cancelled');
  assert.equal(result.found,0);
});

test('library addition, quick search, potential duplicates and reference imports survive restart',async t=>{
  const root=await tmp(t), library=join(root,'Папка 日本');
  await mkdir(library);
  const first=join(library,'first.gguf'), second=join(library,'second.gguf');
  await writeFile(first,header);
  await copyFile(first,second);
  let catalog=await manager(root);
  t.after(()=>catalog.shutdown());
  await assert.rejects(catalog.invoke({action:'scan-start',mode:'disks',drives:[root]}),/подтвердите полный поиск/);
  await catalog.invoke({action:'storage-add',path:library});
  await catalog.invoke({action:'storage-primary',path:library});
  const result=await catalog.invoke({action:'scan-start',mode:'quick'});
  const scan=await finished(catalog.discovery);
  const rows=scan.results.filter(row=>row.source==='Библиотека DD');
  assert.equal(rows.length,2);
  assert.ok(rows.some(row=>row.status==='duplicate'));
  const check=rows.find(row=>basename(row.path)==='first.gguf');
  const {imported}=await catalog.invoke({action:'scan-import',id:result.id,items:[{key:check.key}]});
  assert.equal(imported[0].reused,false);
  const again=await catalog.invoke({action:'import',path:first,mode:'reference'});
  assert.equal(again.id,imported[0].id);
  assert.equal(again.reused,true);
  assert.deepEqual((await readdir(library)).sort(),['first.gguf','second.gguf']);
  await assert.rejects(catalog.invoke({action:'profile-recommend',id:again.id}),/сборку/);
  catalog.shutdown();
  catalog=await manager(root);
  const saved=await catalog.snapshot();
  const canonicalLibrary=await realpath(library);
  assert.equal(saved.primary,canonicalLibrary);
  assert.ok(saved.directories.includes(canonicalLibrary));
  assert.equal(saved.models[0].ownership,'reference');
  assert.equal(saved.models[0].auto,false);
  assert.equal(saved.models[0].status,'installed');
  assert.ok(saved.engines.every(engine=>engine.owner!=='app'));
  await catalog.invoke({action:'storage-remove',path:library});
  assert.deepEqual((await readdir(library)).sort(),['first.gguf','second.gguf']);
  const relocated=join(root,'Перемещённая.gguf');
  await rename(first,relocated);
  await catalog.invoke({action:'relink',id:again.id,path:relocated});
  assert.equal((await catalog.snapshot()).models[0].id,again.id);
  assert.equal((await catalog.snapshot()).models[0].files[0],await realpath(relocated));
});

test('moving an Ollama store refreshes the active manifest and imported reference',async t=>{
  const root=await tmp(t), previous=join(root,'old'), selected=join(root,'new');
  const hash='1'.repeat(64);
  async function fill(storage) {
    await mkdir(join(storage,'manifests','registry.ollama.ai','library','fixture'),{recursive:true});
    await mkdir(join(storage,'blobs'));
    const path=join(storage,'blobs','sha256-'+hash);
    await writeFile(path,header);
    await writeFile(join(storage,'manifests','registry.ollama.ai','library','fixture','latest'),JSON.stringify({
      layers:[{mediaType:'application/vnd.ollama.image.model',digest:'sha256:'+hash,size:header.length}]
    }));
    return path;
  }
  const before=await realpath(await fill(previous)), after=await realpath(await fill(selected));
  let persisted=previous;
  const resolveOllama=createOllamaStorageResolver({readSettings:async()=>({user:persisted}),env:{OLLAMA_MODELS:previous},home:root,cacheMs:30000});
  const catalog=await manager(root,{resolveOllama});
  t.after(()=>catalog.shutdown());
  assert.equal((await catalog.snapshot()).ollama[0].path,before);
  const result=await catalog.invoke({action:'import',ollamaId:'fixture:latest'});
  assert.equal((await catalog.snapshot()).models[0].files[0],before);
  persisted=selected;
  const fresh=await catalog.invoke({action:'catalog-refresh'});
  assert.equal(fresh.storage.path,await realpath(selected));
  assert.equal(fresh.models[0].id,result.id);
  assert.equal(fresh.models[0].files[0],after);
  assert.equal(fresh.ollama[0].path,after);
  assert.equal((await catalog.invoke({action:'import',ollamaId:'fixture:latest'})).reused,true);
});

test('compatibility isolates an Ollama rejection and a specific engine build',()=>{
  const engines={llama:{path:'one',hash:'a'},prism:{path:'two',hash:'b'},ollama:{path:'three',hash:'c'}};
  const rows=modelCompatibility({quantization:'PQ2_0'},engines,{tested:'prism',engineHash:'b'},{},true);
  assert.deepEqual(rows.map(row=>row.compatible),[false,true,false]);
  assert.equal(modelCompatibility({quantization:'PQ2_0'},{...engines,prism:{path:'next',hash:'d'}},
    {tested:'prism',engineHash:'b'})[1].compatible,null);
  const inkling=modelCompatibility({architecture:'inkling2_loop'},{llama:{path:'one',version:'1.1.0'}});
  assert.equal(inkling[0].recommended,true);
  assert.equal(inkling[0].compatible,null);
});
