import {appendFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';

export function trace(event,fields={}) {
  const directory=process.env.DD_TEST_LOGS;
  if(directory)appendFileSync(join(directory,process.pid+'.jsonl'),
    JSON.stringify({at:Date.now(),pid:process.pid,event,...fields})+'\n');
}

export function fixturePhases(t,file) {
  const scope={file:basename(fileURLToPath(file)),test:t.name};
  let phase,detail,started=performance.now();
  const current=()=>({...scope,phase,detail});
  function finish(){if(phase)trace('phase-end',{...current(),elapsedMs:performance.now()-started});phase=undefined;}
  function enter(next,nextDetail) {
    finish();
    phase=next;detail=nextDetail;started=performance.now();
    trace('phase-start',current());
  }
  t.signal.addEventListener('abort',()=>trace('phase-abort',current()),{once:true});
  return {enter,finish};
}
