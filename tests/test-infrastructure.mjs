import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';

const skip=process.env.DD_TEST_WORK?false:'Requires the isolated DD test runner.';

test('runner excludes outside files and unregistered loopback sockets', {skip},async t=>{
  const marker=process.env.DD_TEST_SENTINEL;
  await assert.rejects(readFile(marker),{code:'EACCES'});
  await assert.rejects(writeFile(marker,'invalid'),{code:'EACCES'});
  const unregistered=process.env.DD_TEST_UNREGISTERED_PORT;
  await assert.rejects(fetch('http://127.0.0.1:'+unregistered),error=>error.cause?.code==='ECONNREFUSED');
  const fixture=createServer((_req,res)=>res.end('fixture'));
  fixture.listen(0,'127.0.0.1');
  await once(fixture,'listening');
  t.after(async()=>{
    fixture.closeAllConnections();
    await new Promise(resolve=>fixture.close(resolve));
  });
  const response=await fetch('http://127.0.0.1:'+fixture.address().port);
  assert.equal(await response.text(),'fixture');
});

test('child Node process inherits isolation and exits', {skip},async()=>{
  const code=`
    import {readFile} from 'node:fs/promises';
    const denied=await readFile(process.env.DD_TEST_SENTINEL).then(()=>false,e=>e.code==='EACCES');
    process.exitCode=denied?0:1;
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',code],{env:{},stdio:'ignore',windowsHide:true});
  const [exit,signal]=await once(child,'close');
  assert.deepEqual([exit,signal],[0,null]);
});
