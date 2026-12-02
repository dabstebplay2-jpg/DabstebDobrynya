// Node's fetch transport normally times out headers and body after 300 seconds.
// Keep its connection pool and let the model request's signal own longer limits.
const longModelDispatcher = {
  dispatch(options, handler) {
    const dispatcher = globalThis[Symbol.for('undici.globalDispatcher.2')] ??
      globalThis[Symbol.for('undici.globalDispatcher.1')];
    return dispatcher.dispatch({...options,headersTimeout:0,bodyTimeout:0},handler);
  }
};

export async function withGenerationTimeout(parent, seconds, idleSeconds, run) {
  const elapsed=AbortSignal.timeout(seconds*1000);
  const idle=new AbortController();
  const signal=AbortSignal.any([parent,elapsed,idle.signal]);
  const timer=idleSeconds>0?setTimeout(()=>{
    idle.abort(new DOMException('Провайдер не присылал данные '+idleSeconds+' с.','TimeoutError'));
  },idleSeconds*1000).unref():null;
  try {
    return await run({signal,dispatcher:seconds>300?longModelDispatcher:undefined,
      onData:()=>timer?.refresh(),stopIdle:()=>clearTimeout(timer)});
  } catch(error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
