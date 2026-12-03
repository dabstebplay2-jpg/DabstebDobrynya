import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {executeSkillModule,parseSkill,skillService} from '../src/agent-skills.mjs';
import {zipSync,strToU8} from '../vendor/fflate.mjs';

const wasm=Buffer.from('0061736d0100000001060160017f017f030201000707010372756e00000a09010700200041016a0b','hex');
const loop=Buffer.from('0061736d0100000001060160017f017f030201000707010372756e00000a0b01090003400c000b41000b','hex');

test('Agent Skills parses required names, folded YAML and metadata',()=>{
  const parsed=parseSkill('---\nname: read-charts\ndescription: >\n  Verify chart data\n  and captions.\nmetadata:\n  version: "1.2"\n---\nRead the chart.','read-charts');
  assert.equal(parsed.description,'Verify chart data and captions.');
  assert.equal(parsed.metadata.version,'1.2');
  assert.equal(parsed.body,'Read the chart.');
  assert.throws(()=>parseSkill('---\nname: wrong--name\ndescription: Test\n---\n','wrong--name'),/Agent Skills/);
});

test('skill resources require a grant, a matching scope and a valid confined path',async t=>{
  const root=await mkdtemp(join(tmpdir(),'dd-skills-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:120}));
  const location=join(root,'read-charts');
  await Promise.all(['assets','scripts','references'].map(name=>mkdir(join(location,name),{recursive:true})));
  await writeFile(join(location,'SKILL.md'),'---\nname: read-charts\ndescription: Review chart data.\n---\nPrivate reading instructions.');
  await writeFile(join(location,'assets','template.json'),'{"name":"chart"}');
  await writeFile(join(location,'scripts','increment.wasm'),wasm);
  let settings;
  const skills=skillService({defaultRoot:root,current:()=>settings});
  const list=await skills.list();
  assert.equal(list.skills[0].name,'read-charts');
  assert.equal(Object.hasOwn(list.skills[0],'body'),false);
  assert.equal((await skills.select('Review this chart.')).length,0);
  settings=await skills.settings({action:'grant',name:'read-charts',enabled:true});
  const [picked]=await skills.select('Review this chart.');
  assert.equal((await skills.read(picked)).content,'Private reading instructions.');
  assert.equal((await skills.read(picked,'assets/template.json')).content,'{"name":"chart"}');
  await assert.rejects(skills.read(picked,'references/../SKILL.md'),/относительный путь/);
  await assert.rejects(skills.read(picked,'SKILL.md',true),/недоступен/);
  assert.equal((await skills.select('Review this chart.',{temporary:true})).length,0);
  await assert.rejects(skills.run(picked,'scripts/increment.wasm',41),/отключены/);
  settings=await skills.settings({action:'grant',name:'read-charts',enabled:true,scripts:true},settings);
  assert.deepEqual(await skills.run(picked,'scripts/increment.wasm',41),{value:42});
  await assert.rejects(skills.run(picked,'scripts/run.py',41),/только файлы/);
});

test('skill WebAssembly rejects imports and an infinite loop is terminated',async()=>{
  const withImports=Buffer.from('0061736d01000000020701016d01660000','hex');
  await assert.rejects(executeSkillModule(withImports,0),/импорты/);
  await assert.rejects(executeSkillModule(loop,0),/тайм-аут/);
});

test('ZIP skill import validates relative names and keeps script permissions disabled',async t=>{
  const root=await mkdtemp(join(tmpdir(),'dd-skill-import-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const content='---\nname: csv-check\ndescription: Check CSV headers.\n---\nCheck the header.';
  const skill=skillService({defaultRoot:root,current:()=>({})});
  const zip=entries=>Buffer.from(zipSync(Object.fromEntries(Object.entries(entries).map(([path,data])=>[path,strToU8(data)])))).toString('base64');
  await assert.rejects(skill.importArchive(zip({'csv-check/SKILL.md':content,'csv-check/../escaped.txt':'blocked'})),/относительные пути/u);
  await skill.importArchive(zip({'csv-check/SKILL.md':content,'csv-check/scripts/check.py':'print("ok")'}));
  const [row]=(await skill.list()).skills;
  assert.equal(row.name,'csv-check');
  assert.equal(row.resources.scripts,true);
  assert.deepEqual(row.permissions,{});
  assert.deepEqual(await skill.select('Check the CSV headers.'),[]);
  await skill.saveSource('csv-check',content.replace('Check the header.', 'Check columns.'));
  assert.match((await skill.inspect('csv-check')).content,/Check columns/u);
});
