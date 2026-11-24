import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchCatalog, catalogRecord, effectiveModel } from '../src/providers.mjs';
import { prepareModelRequest, createNativeDecoder, extractChatPacket, reasoningParameters } from '../src/model-protocol.mjs';

const provider={id:'one',adapter:'openai',baseUrl:'https://gateway.example/v1',apiKey:'fake-test-key'};
const models=(prefix,count) => Array.from({length:count},(_,index)=>({id:prefix+index,owned_by:'Developer'}));
const payload={model:'example',messages:[{role:'system',content:'Base instructions'},{role:'user',content:'Question'}],stream:true};

test('catalog follows cursors and retains all models with independent connection metadata',async()=>{
  const seen=[];
  const fetcher=async(url,options)=>{
    seen.push(url.href);
    assert.equal(options.headers.Authorization,'Bearer fake-test-key');
    return Response.json(url.searchParams.get('after')==='a179' ?
      {data:models('b',180),has_more:false} : {data:models('a',180),has_more:true,last_id:'a179'});
  };
  const result=await fetchCatalog(provider,{fetcher});
  assert.equal(result.length,360);
  assert.deepEqual(seen,['https://gateway.example/v1/models','https://gateway.example/v1/models?after=a179']);
  const shared={id:'a0',capabilities:{text:true},reasoning:{modes:['high'],control:'reasoning_effort'}};
  const original=effectiveModel({...provider,catalog:[shared]},'a0');
  const other=effectiveModel({...provider,id:'two',catalog:[shared],modelOverrides:{a0:{contextWindow:64000,
    capabilities:{imageInput:true},reasoning:{control:'reasoning',modes:['low']}}}},'a0');
  assert.deepEqual(original.reasoning.modes,['auto','high']);
  assert.deepEqual(other.reasoning.modes,['auto','low']);
  assert.equal(other.contextWindow,64000);
  assert.equal(original.capabilities.imageInput,undefined);
});

test('catalog accepts Gemini tokens and does not follow credential-bearing links off endpoint',async()=>{
  const calls=[];
  const gemini={...provider,adapter:'gemini'};
  const found=await fetchCatalog(gemini,{fetcher:async(url,{headers})=>{
    calls.push(url.href);
    assert.equal(headers['x-goog-api-key'],'fake-test-key');
    assert.equal(headers.Authorization,undefined);
    return Response.json({models:[{name:url.searchParams.has('pageToken')?'models/second':'models/first',inputTokenLimit:50000}],
      ...(!url.searchParams.has('pageToken')?{nextPageToken:'page-2'}:{})});
  }});
  assert.deepEqual(found.map(model=>model.id),['first','second']);
  assert.match(calls[1],/pageToken=page-2/);
  let requests=0;
  await assert.rejects(fetchCatalog(provider,{fetcher:async()=>{
    requests++;
    return Response.json({data:[],next:'https://another.example/v1/models'});
  }}),/вне подключения/);
  assert.equal(requests,1);
});

test('Polza uses public capability metadata and distinct request encoding',async()=>{
  const p={...provider,adapter:'polza',modeParam:'reasoning_effort'};
  const result=await fetchCatalog(p,{fetcher:async(_url,{headers})=>{
    assert.equal(headers.Authorization,undefined);
    return Response.json({data:[{id:'vendor/model',context_length:32000,architecture:{input_modalities:['text','image'],output_modalities:['text']},
      top_provider:{supported_parameters:['reasoning','reasoning_effort','tools'],capabilities:{reasoning_effort:{values:['high','max']}},
        reasoning:{supported_efforts:['high','max']}}}]});
  }});
  const info=effectiveModel({...p,catalog:result},'vendor/model');
  assert.deepEqual(info.reasoning.modes,['auto','high','max']);
  assert.equal(info.capabilities.imageInput,true);
  assert.equal(info.capabilities.imageOutput,false);
  const params=reasoningParameters(info.reasoning.control,'high');
  assert.deepEqual(params,{reasoning:{effort:'high'}});
  assert.deepEqual(reasoningParameters('reasoning_effort','low'),{reasoning_effort:'low'});
  assert.equal(prepareModelRequest({...payload,...params},p,'https://gateway.example/v1/chat/completions','api').body.reasoning.effort,'high');
});

test('provider wire formats keep system instructions and text separate from reasoning',()=>{
  const anthropic={...provider,adapter:'anthropic'};
  const gemini={...provider,adapter:'gemini'};
  const a=prepareModelRequest({...payload,...reasoningParameters('anthropic_effort','high')},anthropic,null,'api');
  const g=prepareModelRequest({...payload,...reasoningParameters('gemini_level','low')},gemini,null,'api');
  assert.equal(a.body.system,'Base instructions');
  assert.equal(a.body.messages[0].role,'user');
  assert.deepEqual(a.body.output_config,{effort:'high'});
  assert.equal(a.headers['x-api-key'],'fake-test-key');
  assert.equal(g.body.systemInstruction.parts[0].text,'Base instructions');
  assert.equal(g.body.generationConfig.thinkingConfig.thinkingLevel,'LOW');
  assert.match(g.url.href,/streamGenerateContent\?alt=sse$/);
  const c=prepareModelRequest(payload,{...provider,systemRole:'developer'},null,'api');
  assert.equal(c.body.messages[0].role,'developer');
  assert.equal(extractChatPacket({choices:[{delta:{reasoning_content:'Compare',content:'Answer'}}]}).thought,'Compare');
  assert.equal(extractChatPacket({choices:[{message:{reasoning:'Hidden by field, visible by protocol',content:'Answer'}}]}).content,'Answer');
  assert.equal(extractChatPacket({usage:{completion_tokens_details:{reasoning_tokens:48}}}).thought,'');
  assert.equal(extractChatPacket({usage:{completion_tokens_details:{reasoning_tokens:48}}}).reasoningTokens,48);
  assert.equal(catalogRecord({name:'models/new',thinking:true,supportedGenerationMethods:['generateContent']},'gemini').capabilities.reasoning,true);
});

test('native streams preserve opaque thinking metadata only on the provider wire',()=>{
  const a=createNativeDecoder('anthropic'),g=createNativeDecoder('gemini');
  a.consume({type:'content_block_start',index:0,content_block:{type:'thinking',thinking:''}});
  assert.equal(a.consume({type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'Analysis'}}).thought,'Analysis');
  a.consume({type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:'opaque'}});
  a.consume({type:'content_block_start',index:1,content_block:{type:'tool_use',id:'tool1',name:'web_search',input:{}}});
  a.consume({type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:'{"queries":["one"]}'}});
  a.consume({type:'content_block_stop',index:1});
  assert.equal(a.finish().nativeParts[0].signature,'opaque');
  assert.equal(a.finish().calls[0].function.arguments,'{"queries":["one"]}');
  const piece=g.consume({candidates:[{content:{parts:[{thought:true,text:'Analysis'},{functionCall:{id:'g1',name:'web_search',args:{queries:['x']}},thoughtSignature:'preserve'},{text:'Answer'}]}}],usageMetadata:{thoughtsTokenCount:12}});
  assert.equal(piece.content,'Answer');
  assert.equal(piece.thought,'Analysis');
  assert.equal(piece.reasoningTokens,12);
  assert.equal(g.finish().nativeParts[1].thoughtSignature,'preserve');
});
