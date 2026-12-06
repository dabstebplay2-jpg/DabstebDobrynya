import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createChatSaving} from '../src/chat-saving.mjs';
import {setTimeout as delay} from 'node:timers/promises';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'dd-chat-storage-'));
  let child;
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
  t.after(async () => {
    await stop();
    await rm(root, {recursive:true, force:true, maxRetries:5, retryDelay:100});
  });
  for (const name of ['server.mjs','src','prompts']) {
    await cp(new URL('../' + name, import.meta.url), join(root,name), {recursive:true});
  }
  await mkdir(join(root,'data'));
  async function start(args = []) {
    const probe = createServer().listen(0,'127.0.0.1');
    await once(probe,'listening');
    const {port} = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://127.0.0.1:' + port;
    child = spawn(process.execPath,[...args,'server.mjs'],{
      cwd:root, env:{...process.env,PORT:String(port)}, stdio:['ignore','ignore','pipe'], windowsHide:true
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => {stderr += chunk;});
    for (let attempt = 0; attempt < 120; attempt++) {
      if (child.exitCode !== null || child.signalCode !== null) assert.fail('DD exited: ' + stderr);
      if (await fetch(base + '/api/chats').then(r => r.ok, () => false)) return base;
      await delay(35);
    }
    assert.fail('DD was not ready: ' + stderr);
  }
  return {root, start, stop};
}

const chat = (id, fields = {}) => ({id, title:id, messages:[], ...fields});
const save = (base, method, data) => fetch(base + '/api/chats',{
  method, headers:{'content-type':'application/json'}, body:JSON.stringify(data)
});
const read = base => fetch(base + '/api/chats').then(r => r.json());

test('DD-DAT-01: independent tabs keep both acknowledged chats', async t => {
  const app = await fixture(t);
  const base = await app.start();
  assert.equal((await save(base,'PUT',{chats:[chat('seed')]})).status,200);

  const first = await read(base);
  const second = await read(base);
  first.chats.push(chat('tab-a'));
  second.chats.push(chat('tab-b'));
  assert.equal((await save(base,'PUT',first)).status,200);
  assert.equal((await save(base,'PUT',second)).status,200);

  assert.deepEqual((await read(base)).chats.map(row => row.id).sort(), ['seed','tab-a','tab-b']);
});


let number = 0;
const op = (id, baseRevision, row) => ({id,baseRevision,operationId:'op-'+(++number),chat:row});
const patch = (base,...ops) => save(base,'PATCH',{operations:ops});
const ids = snapshot => snapshot.chats.map(row => row.id).sort();

test('separate revisions merge independent PATCH operations and detect concurrent edits to one chat', async t => {
  const app = await fixture(t);
  const base = await app.start();
  assert.equal((await patch(base,op('a',null,chat('a')),op('b',null,chat('b')))).status,200);
  const {revisions} = await read(base);
  const responses = await Promise.all([
    patch(base,op('a',revisions.a,chat('a',{title:'first tab'}))),
    patch(base,op('b',revisions.b,chat('b',{title:'second tab'})))
  ]);
  assert.deepEqual(responses.map(r => r.status),[200,200]);
  assert.deepEqual((await read(base)).chats.map(row => row.title),['first tab','second tab']);

  const current = await read(base);
  const tries = await Promise.all([
    patch(base,op('a',current.revisions.a,chat('a',{title:'new title'}))),
    patch(base,op('a',current.revisions.a,chat('a',{title:'other title'})))
  ]);
  assert.deepEqual(tries.map(r => r.status).sort(),[200,409]);
  const conflict = await tries.find(r => r.status === 409).json();
  assert.equal(conflict.code,'CHAT_CONFLICT');
  assert.equal(conflict.chatId,'a');
  const winner = tries[0].ok ? 'new title' : 'other title';
  const refused = await patch(base,op('c',null,chat('c')),op('a',current.revisions.a,chat('a')));
  assert.equal(refused.status,409);
  assert.deepEqual(ids(await read(base)),['a','b']);
  assert.equal((await read(base)).chats.find(row => row.id === 'a').title,winner);
  const stalePut = await save(base,'PUT',{chats:[chat('a',{title:'unversioned replacement'})]});
  assert.equal(stalePut.status,409);
});

test('deletion survives restart and cannot be undone by stale PATCH, legacy PUT, or old auto-import', async t => {
  const app = await fixture(t);
  let base = await app.start();
  assert.equal((await patch(base,op('deleted',null,chat('deleted')))).status,200);
  const stale = await read(base);
  const deletion = op('deleted',stale.revisions.deleted,null);
  const deleted = await patch(base,deletion);
  assert.equal(deleted.status,200);
  const receipt = await deleted.json();
  await app.stop();
  base = await app.start();
  assert.deepEqual(await read(base),{chats:[],revisions:{},canImportLegacy:false});
  assert.deepEqual(await (await patch(base,deletion)).json(),receipt);
  assert.equal((await patch(base,op('deleted',stale.revisions.deleted,stale.chats[0]))).status,409);
  assert.equal((await patch(base,op('deleted',null,stale.chats[0]))).status,409);
  assert.equal((await save(base,'PUT',stale)).status,409);
  assert.equal((await save(base,'PUT',{chats:stale.chats})).status,409);
  assert.deepEqual(ids(await read(base)),[]);
});

test('browser retries the same operation after a dropped result and transmits only the edited chat', async t => {
  const app = await fixture(t);
  let base = await app.start();
  const attachment = {id:'attachment-1',name:'large.txt',mime:'text/plain',data:'a'.repeat(1_000_000)};
  const other = chat('unrelated',{messages:[{id:'large-message',role:'user',attachments:[attachment]}]});
  assert.equal((await patch(base,op('unrelated',null,other))).status,200);
  const initial = await read(base);
  const draft = chat('stream',{messages:[{id:'reply-1',role:'assistant',content:'Already visible.'}]});
  const bodies = [];
  const browser = createChatSaving({
    findChat:id => id === draft.id ? draft : other,
    operationId:() => 'browser-'+(++number),
    onRemoved:() => assert.fail('Unexpected deletion'),
    async send(body) {
      bodies.push(body);
      const response = await fetch(base+'/api/chats',{method:'PATCH',headers:{'content-type':'application/json'},body});
      assert.equal(response.status,200);
      const data = await response.json();
      if (bodies.length === 1) throw new TypeError('Fixture dropped a committed response');
      return data;
    }
  });
  browser.load(initial.revisions);
  browser.mark('stream');
  await browser.save();
  assert.equal(bodies.length,2);
  assert.equal(bodies[0],bodies[1]);
  assert.ok(Buffer.byteLength(bodies[0])<400);
  const saved = await read(base);
  assert.deepEqual(ids(saved),['stream','unrelated']);
  const original = JSON.parse(bodies[0]).operations[0];
  const changed = {...original,chat:chat('stream',{title:'same operation, different data'})};
  assert.equal((await (await patch(base,changed)).json()).code,'CHAT_OPERATION_REUSED');
  await app.stop();
  base = await app.start();
  const repeated = await patch(base,original);
  assert.equal(repeated.status,200);
  assert.equal((await repeated.json()).revisions.stream,saved.revisions.stream);
  assert.deepEqual((await read(base)).chats.find(row=>row.id==='stream').messages.map(row=>row.id),['reply-1']);
});

test('legacy history preserves IDs, attachments and a committed partial reply across upgrade and restart', async t => {
  const app = await fixture(t);
  const file = join(app.root,'data','chats.json');
  const attachment = {id:'file-legacy',name:'old.txt',mime:'text/plain',data:'data:text/plain;base64,QSBC'};
  const user = {id:'message-legacy',role:'user',content:'legacy text',attachments:[attachment]};
  const legacy = JSON.stringify([chat('chat-legacy',{messages:[user]})]);
  await writeFile(file,legacy);
  let base = await app.start();
  const snapshot = await read(base);
  assert.deepEqual(snapshot.chats[0].messages,[user]);
  assert.equal(await readFile(file,'utf8'),legacy);
  const partial = {id:'reply-legacy',role:'assistant',content:'first fragment',completion:'partial',
    generationStats:{version:1,status:'partial'}};
  const proposed = chat('chat-legacy',{messages:[user,partial]});
  const update = await patch(base,op('chat-legacy',snapshot.revisions['chat-legacy'],proposed));
  assert.equal(update.status,200);
  await app.stop();
  base = await app.start();
  const reopened = await read(base);
  assert.equal(reopened.chats[0].id,'chat-legacy');
  const [original,reply] = reopened.chats[0].messages;
  assert.equal(original.id,user.id);
  assert.deepEqual(original.attachments,[attachment]);
  assert.equal(reply.id,partial.id);
  assert.equal(reply.content,partial.content);
  assert.equal(reply.completion,'partial');
  assert.equal(reply.generationStats.status,'partial');
});

const faultSource = [
  "import fs from 'node:fs/promises';",
  "import {syncBuiltinESMExports} from 'node:module';",
  "import {basename} from 'node:path';",
  "const originalOpen = fs.open, originalRename = fs.rename;",
  "const isSnapshot = file => /^chats[.]json[.].+[.]tmp$/.test(basename(file));",
  "const error = code => Object.assign(new Error('Synthetic disk failure'),{code});",
  "const hold = async () => {await fs.writeFile('phase-ready','yes');await new Promise(()=>{});};",
  "fs.open = async (file,...args) => {",
  "  const handle = await originalOpen(file,...args);",
  "  if (isSnapshot(file)) {",
  "    const write = handle.writeFile.bind(handle);",
  "    if (phase === 'flush') handle.sync = async () => {throw error('EIO');};",
  "    let chunks = 0;",
  "    handle.writeFile = async (...values) => {",
  "      if (++chunks === 2 && phase === 'full') throw error('ENOSPC');",
  "      await write(...values);",
  "      if (chunks === 2 && phase === 'writing') await hold();",
  "    };",
  "  }",
  "  return handle;",
  "};",
  "fs.rename = async (from,to) => {",
  "  if (!isSnapshot(from)) return originalRename(from,to);",
  "  if (phase === 'io') throw error('EIO');",
  "  if (phase === 'synced') await hold();",
  "  await originalRename(from,to);",
  "  if (phase === 'replaced') await hold();",
  "};",
  "syncBuiltinESMExports();"
].join('\n');

async function phaseFixture(t,phase) {
  const app = await fixture(t);
  const initial = await app.start();
  assert.equal((await patch(initial,op('durable',null,chat('durable',{title:'confirmed'})))).status,200);
  const before = await read(initial);
  const next = op('durable',before.revisions.durable,chat('durable',{title:'candidate'}));
  await app.stop();
  await writeFile(join(app.root,'fault.mjs'),'const phase = '+JSON.stringify(phase)+';\n'+faultSource);
  const base = await app.start(['--import','./fault.mjs']);
  return {app,base,before,next};
}

for (const [phase, status, code] of [['io',503,'CHAT_STORAGE_IO'],['flush',503,'CHAT_STORAGE_IO'],['full',507,'CHAT_STORAGE_FULL']]) {
  test('disk '+phase+' leaves memory, revisions and the committed file unchanged', async t => {
    const {app,base,before,next} = await phaseFixture(t,phase);
    const file = join(app.root,'data','chats.json');
    const onDisk = await readFile(file,'utf8');
    const result = await patch(base,next);
    assert.equal(result.status,status);
    assert.equal((await result.json()).code,code);
    assert.deepEqual(await read(base),before);
    assert.equal(await readFile(file,'utf8'),onDisk);
    assert.ok(!(await readdir(join(app.root,'data'))).some(name=>name.startsWith('chats.json.') && name.endsWith('.tmp')));
    await app.stop();
    const restarted = await app.start();
    assert.deepEqual(await read(restarted),before);
    assert.equal((await patch(restarted,next)).status,200);
  });
}

for (const phase of ['writing','synced','replaced']) {
  test('process termination during '+phase+' recovers one complete snapshot', async t => {
    const {app,base,before,next} = await phaseFixture(t,phase);
    let responseArrived = false;
    const pending = patch(base,next).then(r => {responseArrived = true;return r.status;},() => null);
    const marker = join(app.root,'phase-ready');
    for (let attempt = 0; ; attempt++) {
      if (await readFile(marker,'utf8').then(text=>text==='yes',()=>false)) break;
      assert.ok(attempt < 100,'Did not reach controlled write phase');
      await delay(20);
    }
    assert.equal(responseArrived,false);
    assert.deepEqual(await read(base),before);
    await app.stop();
    assert.equal(await pending,null);
    const baseAfter = await app.start();
    const recovered = await read(baseAfter);
    if (phase === 'replaced') {
      assert.equal(recovered.chats[0].title,'candidate');
      assert.notEqual(recovered.revisions.durable,before.revisions.durable);
    } else assert.deepEqual(recovered,before);
    const retry = await patch(baseAfter,next);
    assert.equal(retry.status,200);
    const end = await read(baseAfter);
    assert.deepEqual(ids(end),['durable']);
    assert.equal(end.chats[0].title,'candidate');
    if (phase === 'replaced') assert.equal(end.revisions.durable,recovered.revisions.durable);
  });
}


const [nodeMajor,nodeMinor] = process.versions.node.split('.').map(Number);
const hasWriterOwner = process.platform === 'win32' ||
  (process.platform === 'linux' && (nodeMajor > 20 || nodeMajor === 20 && nodeMinor >= 8));

test('another DD process cannot open the same writable data directory', {skip:!hasWriterOwner}, async t => {
  const app = await fixture(t);
  const base = await app.start();
  assert.equal((await patch(base,op('owner',null,chat('owner')))).status,200);

  const other = spawn(process.execPath,['server.mjs'],{
    cwd:app.root, env:{...process.env,PORT:'0'}, stdio:['ignore','ignore','pipe'], windowsHide:true
  });
  const closed = once(other,'close');
  t.after(() => {
    if (other.exitCode === null && other.signalCode === null) other.kill();
    return closed;
  });
  let stderr = '';
  other.stderr.setEncoding('utf8').on('data', chunk => {stderr += chunk;});
  const [code] = await Promise.race([closed,delay(2500,[],{ref:false})]);
  assert.equal(code,1);
  assert.match(stderr,/Каталог данных DD уже открыт другим экземпляром/u);
  assert.deepEqual(ids(await read(base)),['owner']);
  await app.stop();
  assert.deepEqual(ids(await read(await app.start())),['owner']);
});

test('failed deletion leaves a connected folder attached to the committed chat', async t => {
  const {app,base,before} = await phaseFixture(t,'io');
  const allowedBase=process.platform==='win32'?join(process.env.PUBLIC||'C:/Users/Public','Documents'):(process.env.DD_TEST_WORK||tmpdir());
  const dir=await mkdtemp(join(allowedBase,'dd-chat-example-folder-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const folder = action => fetch(base+'/api/local-folder',{
    method:'POST', headers:{'content-type':'application/json','x-dabi-folder':'1'},
    body:JSON.stringify({chatId:'durable',action,path:dir})
  });
  const attach = await folder('attach');
  assert.equal(attach.status,200);
  const {result:connected} = await attach.json();
  const result = await patch(base,op('durable',before.revisions.durable,null));
  assert.equal(result.status,503);
  assert.deepEqual(await read(base),before);
  assert.equal((await (await folder('status')).json()).result.id,connected.id);
});
