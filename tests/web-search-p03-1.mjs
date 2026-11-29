import test from 'node:test';
import assert from 'node:assert/strict';
import {webIntent,planWebQueries,rankWebSources,makeEvidenceBundle,assessWebSource} from '../src/web-research.mjs';
import {answerMaterials,adjudicateMarkdown,answerSections,parseMarkdownAnswer,reviewInputs,verificationUnits} from '../src/research-answer.mjs';
import {storedSources} from '../src/evidence.mjs';
import {inspectPage,pageExcerpt} from '../src/reader.mjs';
import {cleanGenerationStats} from '../src/generation-stats.mjs';

const intent=(text,extra={})=>webIntent(text,{enhanced:true,...extra});
const first='Найди информацию в сети как собрать персонажа Лейла после версии 4.7';
const control=[
  [first,'explicit'],
  ['Кто такая Чжуань Фанъи?','entity'],
  ['Что ты знаешь про персонажа Анастасии Федеровне Снежной?','entity'],
  ['Актуальные новости мира локального ИИ за последнюю неделю','current'],
  ['Возможности Node.js 24 LTS и их применимость к конкретной версии','version'],
  ['Объясни принцип работы квантового компьютера простыми словами','ordinary'],
  ['Каковы основные причины распада Западной Римской империи?','ordinary'],
  ['Сравни RTX 3060 12 ГБ и RTX 4060 8 ГБ по скорости','comparison'],
  ['Объясни закон сохранения импульса с практическими примерами','ordinary'],
  ['Сравни PostgreSQL и SQLite с акцентом на одновременную запись','comparison'],
  ['Как установить Ollama по актуальной документации?','documentation'],
  ['Что такое Mercury?','entity'],
  ['Найди информацию о несуществующем Zorvatex Q198','explicit'],
  ['Проанализируй https://sqlite.org/wal.html','direct'],
  ['Look up static vs dynamic linking','explicit'],
  ['Кто такой Никало Тэсла?','entity'],
  ['Сравни SQLite, PostgreSQL и MariaDB','comparison'],
  ['Найди в сети источники с разными числами и объясни конфликт','explicit'],
  ['Проверь в интернете доступность документации OpenTofu','explicit'],
  ['Привет!','ordinary']
];
test('P03.1 intent matrix keeps routing bounded across games, news, science, history, tools and normal conversation',()=>{
  for(const [text,route] of control){
    const subject=intent(text);
    assert.equal(subject.route,route,text);
    const plan=planWebQueries(subject,5,'full');
    assert.ok(plan.initial.length<=3&&plan.pages<=8&&plan.max<=5,text);
  }
  assert.equal(intent(control[5][0]).selfContained,true);
  assert.equal(intent('Привет!').immediate,false);
  assert.equal(intent('Найди пароль: секретное', {privateTurn:true}).enabled,false);
  assert.equal(intent('Не ищи в интернете, кто такой Алан Тьюринг.').enabled,false);
});

test('new questions reset antecedents and genuine clarification inherits only the previous topic',()=>{
  const b=intent(control[1][0],{previous:first});
  const c=intent(control[2][0],{previous:control[1][0]});
  assert.deepEqual(b.entities,['Чжуань Фанъи']);
  assert.deepEqual(c.entities,['Анастасии Федеровне Снежной']);
  assert.deepEqual(b.context,[]);
  assert.deepEqual(c.context,[]);
  assert.equal(planWebQueries(c,5,'full').initial[0],'Анастасии Федеровне Снежной');
  assert.deepEqual(intent('А после версии 4.8?',{previous:first}).entities,['Лейла']);
  assert.deepEqual(intent('А какие команды ей подходят?',{previous:first}).context,['Лейла']);
  assert.deepEqual(intent('Точнее, Лорд Байрон.',{previous:first}).context,[]);
  assert.deepEqual(intent('Which is better, Hyper-V or VirtualBox?').context,[]);
  const direct=intent('Compare this page https://sqlite.org/wal.html?utm_source=test');
  assert.equal(direct.directUrl,'https://sqlite.org/wal.html');
  assert.ok(planWebQueries(direct,5,'full').initial.every(query=>!query.includes('sqlite.org')));
  assert.equal(intent('Read https://127.0.0.1/private').directUrl,'');
  assert.equal(intent('Изучи https://example.org/private',{privateTurn:true}).directUrl,'');
});

test('source quality is evaluated after topic matching, direct pages remain scoped and versions keep their facets',()=>{
  const task=intent('Найди документацию PostgreSQL версии 18 по блокировкам.');
  const doc={url:'https://postgresql.example/docs/18/explicit-locking.html',title:'PostgreSQL 18: Explicit Locking',
    snippet:'PostgreSQL row locking in version 18'};
  const unrelated={url:'https://authority.example/docs/18/',title:'Water sports release 18',snippet:'Paddling in the lake.'};
  const forum={url:'https://example.org/forum/postgres',title:'PostgreSQL locking version 18',snippet:'Discussion by readers'};
  assert.equal(assessWebSource(doc,task).kind,'documentation');
  assert.equal(assessWebSource(forum,task).kind,'community');
  assert.ok(assessWebSource(doc,task).score>assessWebSource(forum,task).score);
  assert.equal(rankWebSources(task,[unrelated,doc,forum]).some(source=>source.url===unrelated.url),false);
  const mixed=intent('Сравни PostgreSQL и SQLite с акцентом на одновременную запись.');
  assert.ok(mixed.facets.some(facet=>facet.id==='focus'));
  const person=intent('Кто такая Полины Семеновне Дубовой?');
  const profile={url:'https://site.example/people/dubova',title:'Полина Семёновна Дубовая',
    snippet:'Полина Семёновна Дубовая руководит лабораторией.'};
  assert.equal(rankWebSources(person,[profile]).length,1);
  assert.equal(rankWebSources(intent('Read https://sqlite.org/wal.html'),[{url:'https://sqlite.org/wal.html',direct:true,title:'sqlite.org'}]).length,1);
});

test('reader distinguishes HTML shells, short text, empty bodies, damage, challenges and structured content',()=>{
  const inspect=body=>inspectPage({type:'text/html',body});
  assert.equal(inspect('').readCode,'PAGE_EMPTY');
  assert.equal(inspect('<p>Коротко.</p>').readCode,'PAGE_SHORT');
  assert.equal(inspect('<title>Just a moment...</title><body>Checking your browser</body>').readCode,'PAGE_CHALLENGE');
  assert.equal(inspect('<div id="root"></div><script src="/assets/entry.js"></script>'+ ' '.repeat(200)).readCode,'PAGE_DYNAMIC');
  assert.equal(inspect('<main>'+'\uFFFD'.repeat(180)+'</main>').readCode,'PAGE_ENCODING');
  assert.equal(inspect('<style>'+ 'p { margin:0;} '.repeat(10)+'</style>').readCode,'PAGE_EXTRACT_EMPTY');
  const body='Public research article with a detailed and meaningful description of the installation process and compatible operating systems. This content has enough words to distinguish a structured article from a script shell.';
  const parsed=inspect('<script type="application/ld+json">'+JSON.stringify({articleBody:body})+'</script><div id="root"></div>');
  assert.equal(parsed.extractMethod,'structured');
  assert.equal(parsed.text,body);
  const conventional='<head><script>const inert = "<script>";</script></head><main><p>'+body+'</p></main>';
  assert.equal(inspect(conventional).text,body);
  assert.equal(inspect('<body class="site sidebar-right"><main>'+body+'</main><aside>Nav</aside></body>').text,body);
  assert.equal(inspect('<main class="paywall">'+body+'</main>').text,'');
  const sent='<template id="B:1"></template><div hidden id="S:1"><p>'+body+'</p></div>'+
    '<div hidden id="S:2">This unrelated hidden section is excluded.</div><script>$RC("B:1","S:1")</script>';
  assert.equal(inspect(sent).text,body);
  assert.equal(inspect(sent.replace('B:1"></template>','B:3"></template>')).text,'');
  const large=['Обычное введение','Сводка', ...Array(28).fill(' '.padEnd(230,' Слова документа об общих деталях и настройках.')),
    'Состав команды, поддержка и живучесть дают разные роли в группе.'].join('\n');
  assert.match(pageExcerpt(large,'настройках',['состав команды']),/живучесть/);
});

const read=(url,title,excerpt)=>({...storedSources([{url,title,readStatus:'read',excerpt}])[0],domain:new URL(url).hostname,
  quality:{kind:'documentation',score:3}});
const table='| Mode | What happens |\n| --- | --- |\n| WAL | Readers may proceed during a write. |\n| Exclusive | A write can block other access. |';
const acceptedCheck=id=>({id,status:'supported',reason:'grounded'});
const json=checks=>JSON.stringify({checks});
test('verified source paraphrases keep paragraphs, headings and Markdown tables, with original links',()=>{
  const a=read('https://primary.example/reference','Concurrency guide',
    'Readers can run while a write is in progress in WAL mode. In exclusive mode, a write can block shared access.');
  const b=read('https://second.example/reference','Writer constraints',
    'A single writer is allowed at any time. Pending writers must wait until the active transaction has completed.');
  const bundle=makeEvidenceBundle(intent('Explain how writes affect concurrent reads.'),[a,b],[],[],8192);
  const materials=answerMaterials(bundle,8192);
  const aRef=materials.find(row=>row.row.url===a.url).ref;
  const bRef=materials.find(row=>row.row.url===b.url).ref;
  const draft=parseMarkdownAnswer(JSON.stringify({blocks:[
    {markdown:'В режиме WAL чтение продолжается во время записи. Остальные записи ждут завершения активной транзакции.',refs:[aRef,bRef]},
    {markdown:'## Modes\n\n'+table,refs:[aRef]}
  ]}),materials);
  const checks=adjudicateMarkdown(draft.blocks,json([acceptedCheck(1),acceptedCheck(2)]));
  const result=answerSections(checks.accepted,bundle,checks.issues);
  assert.ok(!result.partial);
  assert.match(result.sections[0].text,/чтение продолжается/);
  assert.match(result.sections[1].text,/\| --- \| --- \|/);
  assert.match(result.sections[1].text,/https:\/\/primary\.example\/reference/);
  assert.deepEqual(result.sections[0].references.length,2);
  assert.deepEqual(reviewInputs(draft.blocks,bundle).materials.map(item=>item.ref),[aRef,bRef]);
});

test('failed audit, hallucinated numbers, conflicts, untrusted links and duplicate blocks stay out of the response',()=>{
  const a=read('https://primary.example/reference','Version 2.5 configuration',
    'In version 2.5 the system accepts 64 requests only if the optional backend is enabled. With the default backend, 16 requests are accepted.');
  const bundle=makeEvidenceBundle(intent('Look up version 2.5.'),[a],[],[],8192);
  const materials=answerMaterials(bundle,8192);
  const markdown='The system accepts 64 requests by default.';
  const parsed=parseMarkdownAnswer(JSON.stringify({blocks:[
    {markdown,refs:[1]},{markdown,refs:[1]},{markdown:'The system accepts 91 requests.',refs:[1]},
    {markdown:'Unsafe [external link](https://example.net/thing).',refs:[1]},{markdown:'Text with an invented source.',refs:[99]}
  ]}),materials);
  assert.equal(parsed.blocks.length,2);
  assert.equal(parsed.issues.length,3);
  assert.equal(adjudicateMarkdown(parsed.blocks,json([acceptedCheck(1),acceptedCheck(3)])).accepted.length,1);
  const audit=adjudicateMarkdown(parsed.blocks,json([{id:1,status:'contradicted',reason:'condition',
    replacement:'The system accepts 64 requests only if the optional backend is enabled.'}]));
  assert.equal(audit.repairs.length,1);
  const invalidRepair=adjudicateMarkdown(audit.repairs,'{"checks":[]}',{allowRepair:false});
  assert.equal(invalidRepair.accepted.length,0);
  const repaired=adjudicateMarkdown(audit.repairs,json([acceptedCheck(1)]),{allowRepair:false});
  assert.match(answerSections(repaired.accepted,bundle,[]).sections[0].text,/only if the optional backend/);
  const duplicate=adjudicateMarkdown(parsed.blocks,json([acceptedCheck(1),{id:1,status:'conflicting',reason:'conflict'}]));
  assert.equal(duplicate.accepted.length,0);
  assert.equal(answerSections([],bundle,[{status:'conflicting'}]).partial,true);
});

test('repair can remove one unsupported sentence while preserving its supported sibling and heading',()=>{
  const a=read('https://manual.example/reference','Concurrent processing',
    'The system accepts 64 requests while optional processing is enabled. Standard mode accepts 16 requests.');
  const bundle=makeEvidenceBundle(intent('Look up concurrent processing mode.'),[a],[],[],8192);
  const draft=parseMarkdownAnswer(JSON.stringify({blocks:[{markdown:'## Capacity\n\nThe system accepts 64 requests while optional processing is enabled. Standard mode accepts 91 requests under the same load.',refs:[1]}]}),
    answerMaterials(bundle,8192));
  const units=verificationUnits(draft.blocks);
  assert.equal(units.length,2);
  const audit=adjudicateMarkdown(units,json([acceptedCheck(1),acceptedCheck(2)]));
  assert.match(answerSections(audit.accepted,bundle,audit.issues).sections[0].text,/^## Capacity\n\nThe system accepts 64 requests/);
  assert.equal(audit.issues[0].reason,'number');
});

test('finished partial statistics survive cleaning separately from paused and cancelled states',()=>{
  for(const status of ['partial','paused','cancelled','completed']){
    const stats=cleanGenerationStats({version:1,status,reason:'evidence_partial',search:{firstSearchMs:28,publishedBlocks:2,repaired:1}});
    assert.equal(stats.status,status);
    assert.equal(stats.search.publishedBlocks,2);
  }
});


test('progressive publication preserves emitted text on cancellation',async()=>{
  const {publishVerifiedSections}=await import('../src/research-answer.mjs');
  const controller=new AbortController();
  const packets=[];
  const sections=[{text:'First audited paragraph.',references:['S12345678']},
    {text:'Second audited paragraph.',references:['S87654321']}];
  await assert.rejects(publishVerifiedSections(sections,controller.signal,(text,references)=>{
    packets.push({text,references});
    controller.abort();
  }),{name:'AbortError'});
  assert.deepEqual(packets,[{text:'First audited paragraph.',references:['S12345678']}]);
});
