import {test} from 'node:test';
import assert from 'node:assert/strict';
import {toolRegistry} from '../src/tool-registry.mjs';
import {normalizeToolArguments} from '../src/tool-arguments.mjs';
import {workspaceTools,validateWorkspaceArguments,newProject,patchProjectFile,restoreProjectVersion,writeProjectFiles} from '../src/workspace.mjs';
import {searchTool,ToolCallCollector,strictPlannerJson} from '../src/model-tools.mjs';
import {createNativeDecoder,inboundToolCalls,prepareModelRequest,toolExchange} from '../src/model-protocol.mjs';

const definition=workspaceTools.write;
const schema=definition.function.parameters, tool=definition.function.name;
const edits=[{path:'index.html',content:'{"content":"preserve literal JSON"}'},{path:'src/main.js',content:''}];
function runtime(run=()=>({saved:true}), options={}) {
  const registry=toolRegistry([{name:tool,permission:'workspace',available:()=>true,
    describe:()=>definition,validate:validateWorkspaceArguments,run,mutates:true}],
  new Set(['workspace']),{chatId:'chat-1',provider:'fixture',model:'test-model',...options});
  const invoke=(rawArguments, name=tool)=>registry.invoke({id:'provider-123',name,rawArguments},registry.offer(),{projectId:'project-1'});
  return {registry,invoke};
}

test('DTR uses the advertised schema for object, string and nested serialized arguments',async()=>{
  const records=[];
  const {invoke}=runtime((args,call)=>{records.push(call);return {files:args.files};});
  const raw=JSON.stringify({files:JSON.stringify(edits)});
  const {result,call}=await invoke(raw);
  assert.deepEqual(result,{ok:true,files:edits});
  assert.deepEqual(call.arguments,{files:edits});
  assert.equal(call.rawArguments,raw);
  assert.equal(call.state,'succeeded');
  assert.equal(call.chatId,'chat-1');
  assert.equal(call.projectId,'project-1');
  assert.equal(call.wireId,'provider-123');
  assert.ok(call.id);
  assert.equal(records.length,1);
  assert.deepEqual(normalizeToolArguments({files:edits},schema),{files:edits});
  assert.deepEqual(normalizeToolArguments(JSON.stringify({files:edits}),schema),{files:edits});
  assert.deepEqual(normalizeToolArguments({files:edits.map(item=>JSON.stringify(item))},schema),{files:edits});
  assert.deepEqual(normalizeToolArguments({},workspaceTools.open.function.parameters),{mode:'code'});
  assert.equal(strictPlannerJson('Вот команда: {"files":[]}'),undefined);
});

test('DTR distinguishes parsing, normalization and every required input constraint',async()=>{
  for (const [raw,code,field,received] of [
    ['{"files":','INVALID_TOOL_JSON','$','invalid JSON string'],
    [{files:'[{"path":'},'TOOL_NORMALIZATION_FAILED','files','invalid JSON string'],
    [{path:'index.html',content:'hi'},'INVALID_TOOL_ARGUMENTS','files','missing'],
    [{files:{path:'index.html',content:'hi'}},'INVALID_TOOL_ARGUMENTS','files','object'],
    [{files:'arbitrary prose'},'INVALID_TOOL_ARGUMENTS','files','string'],
    [{files:[]},'INVALID_TOOL_ARGUMENTS','files','array with 0 elements'],
    [{files:Array(31).fill(edits[0])},'INVALID_TOOL_ARGUMENTS','files','array with 31 elements'],
    [{files:[{path:'index.html'}]},'INVALID_TOOL_ARGUMENTS','files[0].content','missing'],
    [{files:[{path:'index.html',content:true}]},'INVALID_TOOL_ARGUMENTS','files[0].content','boolean'],
    [{files:[{path:'../config.json',content:'x'}]},'INVALID_TOOL_ARGUMENTS','files[0].path','invalid path'],
    [{files:[edits[0],{...edits[0],path:'Index.html'}]},'INVALID_TOOL_ARGUMENTS','files[1].path','duplicate path']
  ]) {
    let writes=0;
    const {invoke}=runtime(()=>++writes);
    const {result}=await invoke(raw);
    assert.equal(result.ok,false);
    assert.equal(result.error.code,code);
    assert.equal(result.error.field,field);
    assert.equal(result.error.received,received);
    assert.equal(writes,0);
  }
  const {invoke}=runtime();
  assert.equal((await invoke({},'unsupported')).result.error.code,'UNKNOWN_TOOL');
});

test('web_search enforces optional freshnessDays at the tool boundary',async()=>{
  const name='web_search';
  for (const [value,valid] of [
    [undefined,true],[0,false],[1,true],[7,true],[365,true],
    [366,false],[-1,false],['7',false],[1.5,false],[null,false]
  ]) {
    const args={queries:['Saturn rings'],...(value===undefined?{}:{freshnessDays:value})};
    for (const rawArguments of [args,JSON.stringify(args)]) {
      const executed=[], diagnostics=[];
      const registry=toolRegistry([{name,permission:name,available:()=>true,
        describe:()=>searchTool(1),run:input=>{executed.push(input);}}],
        new Set([name]),{log:record=>diagnostics.push(record)});
      const {result}=await registry.invoke({name,rawArguments},registry.offer());
      const label=JSON.stringify(rawArguments);
      assert.equal(result.ok,valid,label);
      assert.deepEqual(executed,valid?[args]:[],label);
      if (!valid) {
        assert.equal(result.error.code,'INVALID_TOOL_ARGUMENTS',label);
        assert.equal(result.error.field,'freshnessDays',label);
        assert.equal(diagnostics[0].event,'dtr.tool',label);
        assert.equal(diagnostics[0].code,result.error.code,label);
        assert.equal(diagnostics[0].field,result.error.field,label);
      }
    }
  }
});

test('DTR bounds corrections and never executes malformed or repeated successful calls',async()=>{
  let attempts=0;
  const journal=[];
  const {invoke}=runtime(async()=>{attempts++;return {saved:true};},{log:record=>journal.push(record)});
  assert.equal((await invoke({files:[]})).result.error.retryable,true);
  const duplicate=await invoke('{"files":[]}');
  assert.equal(duplicate.result.error.code,'DUPLICATE_TOOL_ARGUMENTS');
  assert.equal(duplicate.result.error.originalCode,'INVALID_TOOL_ARGUMENTS');
  const [a,b]=await Promise.all([invoke({files:edits}),invoke({files:JSON.stringify(edits)})]);
  assert.equal(a.result.saved,true);
  assert.equal(b.result.saved,true);
  assert.equal(attempts,1);
  assert.ok(journal.some(record=>record.outcome==='replayed'));
  assert.ok(journal.some(record=>record.conversions.some(item=>item.field==='files')));
  assert.doesNotMatch(JSON.stringify(journal),/preserve literal JSON|index\.html/);
  const blocked=runtime(()=>assert.fail('must never write')).invoke;
  assert.equal((await blocked({files:[]})).result.error.retryable,true);
  assert.equal((await blocked({})).result.error.retryable,true);
  assert.equal((await blocked({files:null})).result.error.retryable,false);
  assert.equal((await blocked({files:edits})).result.error.code,'TOOL_RETRY_LIMIT');
});

test('DTR distinguishes execution errors and blocks further writes after an unknown outcome',async()=>{
  let attempts=0;
  const journal=[];
  const {invoke}=runtime(()=>{attempts++;throw Error('SECRET-API-KEY C:\\private\\project.json');},
    {log:record=>journal.push(record)});
  const {result}=await invoke({files:edits});
  assert.equal(result.error.code,'TOOL_EXECUTION_FAILED');
  assert.equal(result.error.retryable,false);
  assert.equal((await invoke({files:edits})).result.error.code,'TOOL_EXECUTION_FAILED');
  assert.equal((await invoke({files:edits.slice(1)})).result.error.code,'TOOL_OUTCOME_UNKNOWN');
  assert.equal(attempts,1);
  assert.equal(journal[0].validation,'valid');
  assert.doesNotMatch(JSON.stringify([journal,result]),/SECRET-API-KEY|private|project\.json/);
});

test('DTR executes Ollama, OpenAI, Anthropic and Gemini arguments through the same contract',async()=>{
  const responses=[];
  const ollama=new ToolCallCollector();
  ollama.pushOllama([{function:{index:0,name:tool,arguments:{files:JSON.stringify(edits)}}}]);
  responses.push({adapter:'ollama',calls:ollama.finish('ollama')});
  const compatible=new ToolCallCollector(), json=JSON.stringify({files:edits}), midpoint=Math.floor(json.length/2);
  compatible.pushOpenAI([{index:0,id:'call_api',function:{name:tool,arguments:json.slice(0,midpoint)}}]);
  compatible.pushOpenAI([{index:0,function:{arguments:json.slice(midpoint)}}]);
  responses.push({adapter:'openai',calls:compatible.finish('api')});
  const anthropic=createNativeDecoder('anthropic');
  anthropic.consume({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'toolu_test',name:tool,input:{}}});
  anthropic.consume({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:json.slice(0,midpoint)}});
  anthropic.consume({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:json.slice(midpoint)}});
  anthropic.consume({type:'content_block_stop',index:0});
  responses.push({adapter:'anthropic',...anthropic.finish()});
  const gemini=createNativeDecoder('gemini');
  gemini.consume({candidates:[{content:{parts:[{functionCall:{id:'f_test',name:tool,args:{files:edits}},thoughtSignature:'opaque'}]}}]});
  responses.push({adapter:'gemini',...gemini.finish()});
  for (const answer of responses) {
    const {registry}=runtime(args=>({files:args.files}));
    const [call]=inboundToolCalls(answer), exchange=await registry.invoke(call,registry.offer());
    assert.deepEqual(exchange.result.files,edits,answer.adapter);
    const kind=answer.adapter==='ollama'?'ollama':'api';
    const messages=toolExchange(answer,[{...exchange,nativeId:call.nativeId}],kind);
    const provider={adapter:answer.adapter,baseUrl:'http://example.org/v1'};
    const {body}=prepareModelRequest({model:'test',stream:true,messages,tools:[definition]},provider,provider.baseUrl,kind);
    assert.match(JSON.stringify(body),/"ok\\?":true/);
    if (answer.adapter==='gemini') {
      assert.equal(body.contents[0].parts[0].thoughtSignature,'opaque');
      assert.equal(body.contents[1].parts[0].functionResponse.id,'f_test');
      assert.deepEqual(body.tools[0].functionDeclarations[0].parametersJsonSchema,schema);
    } else if (answer.adapter==='anthropic') {
      assert.equal(body.messages[1].content[0].tool_use_id,'toolu_test');
      assert.deepEqual(body.tools[0].input_schema,schema);
    } else assert.deepEqual(body.tools[0].function.parameters,schema);
  }
});

test('incomplete and conflicting tool stream inputs never reach the handler',async()=>{
  const decoder=createNativeDecoder('anthropic');
  decoder.consume({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'toolu_partial',name:tool,input:{}}});
  decoder.consume({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{"files":'}});
  decoder.consume({type:'content_block_stop',index:0});
  const answer=decoder.finish(), [call]=inboundToolCalls(answer);
  const {registry}=runtime(()=>assert.fail('must never write'));
  const result=await registry.invoke(call,registry.offer());
  assert.equal(result.result.error.code,'INVALID_TOOL_JSON');
  assert.deepEqual(answer.nativeParts[0].input,{});
  const messages=toolExchange(answer,[result],'api');
  const provider={adapter:'anthropic',baseUrl:'http://example.org/v1'};
  const body=prepareModelRequest({model:'test',messages,stream:true},provider,provider.baseUrl,'api').body;
  assert.equal(body.messages[1].content[0].is_error,true);
  const collector=new ToolCallCollector();
  collector.pushOllama([{function:{index:0,name:tool,arguments:{files:edits}}}]);
  collector.pushOllama([{function:{index:0,name:tool,arguments:{files:edits.slice(1)}}}]);
  assert.equal(inboundToolCalls({calls:collector.finish('ollama')})[0].invalid,true);
  assert.equal(inboundToolCalls({calls:[answer.calls[0]],finishReason:'length'})[0].invalid,true);
});

test('Workspace file batches stay atomic on version or path conflict',()=>{
  const project=writeProjectFiles(newProject('chat-1','Fixture'),edits);
  for(const bad of [{path:'index.html',content:'stale',revision:'older'},{path:'../config.json',content:'invalid'}]) {
    assert.throws(()=>writeProjectFiles(project,[{path:'new.html',content:'new'},bad],{checkRevision:true}));
    assert.equal(project.files.length,2);
    assert.deepEqual(project.files.map(({path,content})=>({path,content})),edits);
    assert.equal(project.version,1);
  }
});

test('Workspace restores a previous version using the current revision and retains the replaced text',()=>{
  const path='index.html';
  const original=writeProjectFiles(newProject('history','Fixture'),[{path,content:'before'}]);
  const initial=original.files[0];
  const edited=patchProjectFile(original,{path,oldText:'before',newText:'after',offset:0},{...initial,offset:0,end:6});
  assert.throws(()=>restoreProjectVersion(edited,{path,revision:initial.revision,version:initial.revision}),{status:409});
  const current=edited.files[0];
  const restored=restoreProjectVersion(edited,{path,revision:current.revision,version:initial.revision}).files[0];
  assert.equal(restored.content,'before');
  assert.ok(restored.versions.some(version=>version.revision===current.revision&&version.content==='after'));
});
