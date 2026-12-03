import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanGenerationStats,clockText,createGenerationStats,providerTimings,statsMode,summarizeGeneration,unionMs} from '../src/generation-stats.mjs';
import {providerUsage} from '../src/context-manager.mjs';

test('generation stats separate parallel wall time, first provider fragment and client time',async()=>{
  let time=100;
  const stats=createGenerationStats(100,()=>time);
  stats.work({kind:'search_batch',id:'a',state:'running'});
  time+=7;
  stats.work({kind:'search_batch',id:'b',state:'running'});
  time+=26;
  stats.work({kind:'search_batch',id:'a',state:'completed'});
  time+=8;
  stats.work({kind:'search_batch',id:'b',state:'completed'});
  let during;
  await stats.model('answer',false,async wire=>{
    time+=2;
    wire.usage({input:3});
    assert.equal(stats.snapshot().firstProviderMs,null);
    wire.fragment();
    during=stats.snapshot().calls[0].status;
    time+=17;
    wire.fragment();
  });
  assert.equal(during,'running');
  const saved=cleanGenerationStats({...stats.snapshot({},'completed'),firstVisibleMs:112});
  assert.equal(saved.firstProviderMs,43);
  assert.equal(saved.firstVisibleMs,112);
  assert.equal(saved.calls[0].firstFragmentMs,2);
  assert.equal(saved.phases.search,41);
  assert.equal(saved.phases.answer,19);
  assert.equal(unionMs([[3,9],[1,4],[11,14]]),11);
});

test('generation stats aggregate usage once and use compatible provider counters for rates',async()=>{
  const stats=createGenerationStats(performance.now());
  const ollama={prompt_eval_count:100,prompt_eval_cached_count:80,eval_count:50,
    eval_duration:2e9,prompt_eval_duration:1e9,load_duration:5e8};
  await stats.model('answer',false,async wire=>{
    wire.usage(providerUsage(ollama,'ollama'));
    wire.usage(providerUsage(ollama,'ollama'));
    wire.timing(providerTimings(ollama,'ollama'));
  });
  await assert.rejects(stats.model('verify',false,async wire=>{
    wire.usage({input:30,output:40,total:75,reasoning:4});
    wire.timing({decodeMs:1000});
    throw Error('fixture private message');
  }));
  await stats.model('verify',true,async()=>{});
  stats.tool({outcome:'rejected',code:'INVALID_TOOL_ARGUMENTS',retry:0});
  stats.tool({outcome:'succeeded',retry:1});
  stats.note('SECRET_NOT_ALLOWED');
  const raw=stats.snapshot({requestId:'request'},'completed');
  const saved=cleanGenerationStats({...raw,privateData:'fixture private message'});
  const summary=summarizeGeneration(saved);
  assert.deepEqual(summary.tokens,{
    input:{value:130,partial:true},output:{value:90,partial:true},
    total:{value:225,partial:true},reasoning:{value:4,partial:true}
  });
  assert.deepEqual(summary.generation,{value:30,partial:true,ms:3000});
  assert.deepEqual(summary.prompt,{value:20,partial:true,ms:1000});
  assert.equal(summary.loadMs,500);
  assert.equal(summary.modelRetries,1);
  assert.deepEqual(saved.tools,{calls:2,success:1,errors:1,retries:1});
  assert.deepEqual(saved.issues,{INVALID_TOOL_ARGUMENTS:1});
  assert.equal(saved.calls[1].status,'failed');
  assert.doesNotMatch(JSON.stringify(saved),/fixture private|SECRET_/);
});

test('missing counts remain unknown and history preserves only the typed contract',()=>{
  assert.equal(cleanGenerationStats({firstTokenMs:36}),null);
  const partial=cleanGenerationStats({version:1,status:'cancelled',reason:'stopped',firstVisibleMs:0,
    clientTotalMs:603000,calls:[{role:'answer',status:'completed',usage:{input:0,output:null}}]});
  const summary=summarizeGeneration(partial);
  assert.deepEqual(summary.tokens.input,{value:0,partial:false});
  assert.deepEqual(summary.tokens.output,{value:null,partial:false});
  assert.equal(summary.generation.value,null);
  assert.equal(partial.firstVisibleMs,0);
  assert.equal(clockText(partial.clientTotalMs),'00:10:03');
  assert.equal(clockText(5109000),'01:25:09');
  assert.equal(statsMode('invalid'),'compact');
});

test('native adapter token categories preserve cache and reasoning semantics',()=>{
  assert.deepEqual(providerUsage({type:'message_start',message:{usage:{
    input_tokens:40,cache_read_input_tokens:10,cache_creation_input_tokens:5
  }}},'anthropic'),{input:55,output:undefined,reasoning:undefined});
  assert.deepEqual(providerUsage({usageMetadata:{promptTokenCount:120,candidatesTokenCount:45,thoughtsTokenCount:12}},
    'gemini'),{input:120,output:57,reasoning:12});
  assert.deepEqual(providerUsage({usage:{prompt_tokens:80,completion_tokens:30,completion_tokens_details:{reasoning_tokens:12}}},
    'openai'),{input:80,output:30,reasoning:12});
});

test('streamed estimates are visible mid-call and provider totals replace them exactly once',async()=>{
  let time=0,updates=0;
  const stats=createGenerationStats(0,()=>time);
  await stats.model('answer',false,async wire=>{
    time=900;
    wire.text('Fragment one');
    wire.tool('{"count":1}');
    const live=summarizeGeneration(cleanGenerationStats(stats.snapshot()));
    assert.ok(updates>=2);
    assert.equal(live.tokens.input.value,160);
    assert.equal(live.tokens.output.estimated,true);
    assert.equal(live.tokens.reasoning.value,null);
    wire.usage({input:180,output:40,reasoning:20});
  },()=>updates++,{input:160,window:4096,inputPrice:2,outputPrice:8});
  const summary=summarizeGeneration(cleanGenerationStats(stats.snapshot({},'completed')));
  assert.deepEqual(summary.tokens.total,{value:220,partial:false});
  assert.equal(summary.tokens.reasoning.value,20);
  assert.equal(summary.cost.value,0.00068);
});
