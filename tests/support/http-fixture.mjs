import {once} from 'node:events';
import {spawn} from 'node:child_process';

export function startFixtureServer({directory,port,env={},signal}) {
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:directory,env:{...process.env,...env,PORT:String(port)},stdio:['ignore','pipe','pipe'],windowsHide:true
  });
  const closed=once(child,'close');
  // Consumers may reach teardown before they await readiness.
  void closed.catch(()=>{});
  let output='';
  child.stderr.setEncoding('utf8');
  child.stdout.setEncoding('utf8');
  child.stderr.on('data',()=>{});
  const ready=new Promise((resolve,reject)=>{
    const rejectOnExit=()=>reject(Error('DD fixture exited before its HTTP listener was ready.'));
    const abort=()=>reject(signal.reason);
    const clear=()=>{
      child.stdout.off('data',onData);
      signal?.removeEventListener('abort',abort);
    };
    const onData=text=>{
      output=(output+text).slice(-4096);
      if(output.includes('DabstebDobrynya запущен: http://127.0.0.1:'+port+'\n')){
        clear();resolve();
      }
    };
    child.stdout.on('data',onData);
    closed.then(()=>{clear();rejectOnExit();},error=>{clear();reject(error);});
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();
  });
  void ready.catch(()=>{});
  return {ready,spawned:once(child,'spawn'),async stop(){
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await closed;
  }};
}
