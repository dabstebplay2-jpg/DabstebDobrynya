import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {imageService,imageSettings,publicImageSettings} from '../src/image-providers.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==','base64');
const promptId='74c053a1-6427-4a14-85f4-ba64ddfe847a';
const graph={1:{class_type:'CLIPTextEncode',inputs:{text:'$DD_PROMPT',width:'$DD_WIDTH'}},
  2:{class_type:'LoadImage',inputs:{image:'$DD_IMAGE'}}};
async function service(t,options) {
  const directory=await mkdtemp(join(tmpdir(),'dd-images-'));
  t.after(()=>rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  return imageService({directory,interval:1,...options});
}

test('ComfyUI discovers checkpoint and workflows and exchanges both generation and edit images',async t=>{
  let uploaded, queued, outputs=0;
  const runtime=await service(t,{fetcher:async(raw,options)=>{
    const url=new URL(raw);
    if(url.pathname==='/object_info/CheckpointLoaderSimple')return Response.json({CheckpointLoaderSimple:{input:{required:{ckpt_name:[['model.safetensors']]}}}});
    if(url.pathname==='/userdata')return Response.json(['Example.json']);
    if(url.pathname==='/upload/image'){
      uploaded=Buffer.from(await options.body.get('image').arrayBuffer());
      return Response.json({name:'dd-source.png'});
    }
    if(url.pathname==='/prompt'){
      queued=JSON.parse(options.body).prompt;
      return Response.json({prompt_id:promptId});
    }
    if(url.pathname==='/history/'+promptId)return Response.json({[promptId]:{outputs:{
      '31':{images:[{filename:'preview.png',subfolder:'',type:'output'}]}
    }}});
    if(url.pathname==='/view'){outputs++;return new Response(png);}
    assert.fail(raw);
  }});
  const settings=imageSettings({provider:'comfyui',generateWorkflow:graph,editWorkflow:graph,ratio:'3:2'});
  assert.deepEqual(await runtime.discover(settings),{models:['model.safetensors'],workflows:['Example.json']});
  const first=await runtime.run(settings,{chatId:'example',prompt:'An image'});
  assert.equal(queued[1].inputs.text,'An image');
  assert.equal(queued[1].inputs.width,1536);
  assert.equal(first.generated,true);
  assert.deepEqual((await runtime.file(first.url)).content,png);
  const second=await runtime.run(settings,{chatId:'example',prompt:'Edit it',source:png,ratio:'1:1'});
  assert.deepEqual(uploaded,png);
  assert.equal(queued[2].inputs.image,'dd-source.png');
  assert.equal(queued[1].inputs.width,1024);
  assert.equal(outputs,2);
  assert.notEqual(first.url,second.url);
  await assert.rejects(runtime.file(first.url.replace('/example/','/other/')),/не найдено/);
});

test('ComfyUI cancellation requests deletion of only the submitted queue item',async t=>{
  const controller=new AbortController();
  let removal;
  const queuedCancel=new Promise(resolve=>{removal=resolve;});
  const runtime=await service(t,{fetcher:async(raw,options)=>{
    const url=new URL(raw);
    if(url.pathname==='/prompt')return Response.json({prompt_id:promptId});
    if(url.pathname==='/history/'+promptId){
      controller.abort();
      return Response.json({});
    }
    if(url.pathname==='/queue'){removal(JSON.parse(options.body));return Response.json({});}
    assert.fail(raw);
  }});
  const settings=imageSettings({provider:'comfyui',generateWorkflow:graph});
  await assert.rejects(runtime.run(settings,{chatId:'example',prompt:'An image',signal:controller.signal}),{name:'AbortError'});
  assert.deepEqual(await queuedCancel,{delete:[promptId]});
});

test('provider absence, resource pressure, unsupported output and missing consent do not report image success',async t=>{
  let calls=0;
  const runtime=await service(t,{guard:()=>true,fetcher:async(raw,request)=>{
    calls++;
    assert.equal(raw,'https://api.openai.com/v1/images/generations');
    assert.equal(request.headers.Authorization,'Bearer key-test');
    return Response.json({data:[{b64_json:Buffer.from('<html>bad</html>').toString('base64')}]});
  }});
  assert.throws(()=>imageSettings({provider:'comfyui',url:'http://192.0.2.1:8188'}),/локальному/);
  const settings=imageSettings({provider:'openai',model:'gpt-image-1',apiKey:'key-test'});
  assert.equal(Object.hasOwn(publicImageSettings(settings),'apiKey'),false);
  await assert.rejects(runtime.run({}, {chatId:'example',prompt:'A picture'}),/настройте/i);
  await assert.rejects(runtime.run(settings,{chatId:'example',prompt:'A picture'}),/платный/);
  await assert.rejects(runtime.run(imageSettings({provider:'comfyui',generateWorkflow:graph}),
    {chatId:'example',prompt:'A picture'}),/свободной памяти/);
  assert.equal(calls,0);
  await assert.rejects(runtime.run(settings,{chatId:'example',prompt:'A picture',approved:true}),/неподдерживаемый/);
  assert.equal(calls,1);
});
