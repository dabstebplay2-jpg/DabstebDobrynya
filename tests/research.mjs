import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadingBudget, reviewFindings, applyResearchReview, datedPublications } from '../src/research.mjs';
import { sanitizeResearchDraft, validateCitations } from '../src/evidence.mjs';
import { requestedSource, rankResults } from '../src/search.mjs';
import { extractArticleText, pageDates } from '../src/reader.mjs';
import { toolRegistry } from '../src/tool-registry.mjs';

test('explicit domain and named organization lead reading and results ranking',()=>{
  const topic={title:'Northstar 4.7 release notes',snippet:'Changes in Northstar version 4.7'};
  const sources=[
    {...topic,url:'https://review.example.com/changes'},
    {...topic,url:'https://docs.northstar.org/version'},
    {...topic,url:'https://northstar.example.net.evil.example.com/lure'}
  ];
  const policy={domains:['northstar.org']};
  assert.equal(rankResults(sources,'Northstar 4.7 release notes',policy)[0].url,sources[1].url);
  assert.equal(requestedSource(sources[1].url,{organizationWords:['northstar']}),true);
  assert.equal(requestedSource(sources[2].url,policy),false);
  assert.equal(requestedSource(sources[2].url,{organizationWords:['northstar']}),false);
});

test('reading awaits a prioritized page, fills an insufficient wave, and allows further requested reads',async()=>{
  const order=[];
  const reader=createReadingBudget({attempts:16,readBatch:async(batch,signal,count,opts)=>{
    assert.equal(opts.minRead,Infinity);
    order.push(batch.map(row=>row.url));
    return batch.map(source=>{
      const works=source.url.includes('/ok');
      return {...source,readStatus:works?'read':'unavailable',excerpt:works?'Release notes support the change.':''};
    });
  }});
  const all=Array.from({length:8},(_,index)=>({
    url:index===6?'https://docs.primary.example.com/ok':`https://third.example.org/${index>2?'ok':'failed'}/${index}`,
    readStatus:'snippet',query:'release notes',preferred:index===6
  }));
  const result=await reader.read(all,{policy:{domains:['primary.example.com']},breadth:2});
  assert.equal(order[0][0],all[6].url);
  assert.ok(order.length>1);
  assert.ok(result.filter(source=>source.excerpt).length>2);
  const newPages=await reader.read([{url:'https://another.example.org/ok',readStatus:'snippet'}],{requested:true});
  assert.equal(newPages[0].readStatus,'read');
});

test('page hints keep metadata and structured article text separate',()=>{
  const text='A technical release article provides verifiable detail and descriptions. '.repeat(5);
  const html=`<meta property="article:published_time" content="2026-11-20T10:11:00Z"><script type="application/ld+json">${JSON.stringify({dateModified:'2026-11-21',articleBody:text})}</script><main>Shell</main>`;
  assert.equal(extractArticleText(html),text.trim());
  assert.deepEqual(pageDates(html),{datePublished:'2026-11-20',dateModified:'2026-11-21'});
});

const release={reference:'Sabcdef12',title:'Release notes',url:'https://northstar.org/releases/4',published:'2026-11-20', preferred:true,
  excerpt:'The release contains 18 minor changes. The next release is planned for 2026-12-01.'};
const report={reference:'Sabcdef34',title:'Independent report',url:'https://report.example.org/northstar',
  excerpt:'The release includes 17 minor changes. The next release date is not final.'};
const unavailable={reference:'Sabcdef56',title:'Unavailable page',url:'https://missing.example.org/story',
  snippet:'Major release, 23 changes.',readStatus:'unavailable',excerpt:''};
const evidence=new Map([release,report,unavailable].map(source=>[source.reference,source]));
const date='2026-11-21';
const ref=(source,quote)=>({reference:source.reference,...(quote?{quote}:{})});
const claim=(text,status,sources=[],extra={})=>({text,status,sources,...extra});
const apply=(draft,claims,options={})=>applyResearchReview(draft,reviewFindings({claims},evidence,{date,...options}));

test('supported paraphrases receive a real link without requiring a verbatim passage',()=>{
  const text='Релиз содержит 18 небольших изменений.';
  const draft='## Итоги\n\n'+text+'\n\nНиже — разбор.';
  const result=apply(draft,[claim(text,'supported',[ref(release,'fake passage not in excerpt')])]);
  assert.equal(result.confirmed.length,1);
  assert.equal(result.text,'## Итоги\n\n'+text+' ([Release notes](https://northstar.org/releases/4))\n\nНиже — разбор.');
  assert.equal(validateCitations(result.text,evidence).cited.size,0);
  assert.doesNotMatch(result.text,/fake passage/);
});

test('partial facts and inaccessible sources do not erase the answer or mark snippets as evidence',()=>{
  const partial='Релиз содержит 18 изменений, большинство в интерфейсе.';
  const missing='Подготовлено 23 дополнения.';
  const draft=`## Главное\n\n${partial}\n\n${missing}\n\nТаблицу обновим позже.`;
  const result=apply(draft,[claim(partial,'partial',[ref(release)]),claim(missing,'supported',[ref(unavailable)])]);
  assert.match(result.text,/Релиз содержит 18 изменений.*подтверждено лишь частично.*Release notes/);
  assert.match(result.text,/Подготовлено 23 дополнения.*не подтверждено/);
  assert.match(result.text,/Таблицу обновим позже/);
  assert.doesNotMatch(result.text,/missing\.example/);
  assert.equal(result.confirmed.length,0);
});

test('disagreement displays both documented accounts and removes an individually refuted claim',()=>{
  const conflict='В релизе 18 изменений.';
  const refuted='Дата следующего релиза окончательно определена.';
  const result=apply(`${conflict}\n\n${refuted}\n\nСписок можно разбить по категориям.`,[
    claim(conflict,'supported',[ref(release)]),
    claim(conflict,'conflicting',[ref(release,'The release contains 18 minor changes.'),ref(report,'The release includes 17 minor changes.')]),
    claim(refuted,'supported',[ref(release)]),
    claim(refuted,'contradicted',[ref(report,'The next release date is not final.')])
  ]);
  assert.match(result.text,/источники расходятся.*18 minor changes.*17 minor changes/);
  assert.match(result.text,/Вместо этого.*The next release date is not final/);
  assert.doesNotMatch(result.text,/окончательно определена/);
  assert.match(result.text,/Список можно разбить по категориям/);
  assert.deepEqual(result.confirmed,[]);
});

test('wrong numbers, stale dates and future events as past become provisional, with unaffected Markdown intact',()=>{
  const overcount='Релиз содержит 19 изменений';
  const future='Релиз вышел 2026-12-01';
  const draft=`| Версия | Данные |\n|---|---|\n| Текущая | ${overcount} |\n\n${future}\n\n\`Релиз содержит 19 изменений\``;
  const result=apply(draft,[claim(overcount,'supported',[ref(release)]),claim(future,'supported',[ref(release)],{state:'occurred',eventDate:'2026-12-01'})]);
  assert.equal(result.confirmed.length,0);
  assert.equal((result.text.match(/подтверждено лишь частично/g)||[]).length,2);
  assert.match(result.text,/^\| Текущая \| .+ \|$/m);
  assert.ok(result.text.endsWith('`Релиз содержит 19 изменений`'));
  assert.equal(apply('Новый релиз', [claim('Новый релиз','supported',[ref(release)],{state:'occurred',eventDate:'2026-10-15'})],{freshnessDays:3}).confirmed.length,0);
  const planned='Релиз запланирован на 2026-12-01';
  assert.match(apply(planned,[claim(planned,'supported',[ref(release)],{state:'planned'})]).text,/По объявленному плану/);
});

test('historical access and an unspecified end date do not certify current or permanent availability',()=>{
  const current='Доступ открыт и сегодня.';
  const permanent='Предложение **действует** бессрочно.';
  const result=apply(`${current}\n${permanent}`,[claim(current,'supported',[ref(release)],{state:'current'}),
    claim('Предложение действует бессрочно.','supported',[ref(release)],{state:'permanent'})]);
  assert.equal(result.confirmed.length,0);
  assert.equal(result.matched,2);
  assert.match(result.text,/\*\*действует\*\* бессрочно.*срок действия требуют уточнения/);
});

test('a validated inline reference is still checked when followed by a colon',()=>{
  const text='Вывод';
  const reviewed=apply(text+': детали',[claim(text,'supported',[ref(release,'The release contains 18 minor changes.')])]);
  const final=validateCitations(reviewed.text,evidence);
  assert.equal(final.text,'Вывод [Sabcdef12]: детали');
  assert.equal(final.cited.get(release.reference),'The release contains 18 minor changes.');
});

test('untrusted research links and fabricated citation markers are removed while code and the narrative stay intact',()=>{
  const draft='## Что известно\n\nСведения [отчёт](https://invented.example.org/foo(a) "название") [Sabcdef12: выдумка] [1] [С01010101].\n'+
    'В отчёте сказано: «Подложная формулировка про релиз».\nВ документе сказано: «The release contains 18 minor changes.»\n'+
    'Ещё <https://fake.example/test>, [x](//fake.example/x) и пример \`https://code.example\`.\n\n```chart\n{"title":"https://code.example"}\n```';
  const clean=sanitizeResearchDraft(draft,evidence);
  assert.match(clean,/Сведения отчёт/);
  assert.match(clean,/```chart\n\{"title":"https:\/\/code\.example"\}/);
  assert.doesNotMatch(clean,/invented|fake\.example|выдумка|01010101|\[1\]/);
  assert.match(clean,/Подложная формулировка про релиз \*\(дословность не сверена\)/);
  assert.match(clean,/«The release contains 18 minor changes\.»/);
  assert.equal(applyResearchReview(clean,[]).text,clean);
});

test('discovered tool cannot run without its permission or when it was not offered',async()=>{
  let count=0;
  const permission=new Set();
  const registry=toolRegistry([{name:'lookup',permission:'web.search',available:()=>true,
    describe:()=>({function:{name:'lookup',parameters:{type:'object'}}}),run:()=>({count:++count})}],permission);
  const call={name:'lookup',rawArguments:{}};
  assert.equal(registry.offer().size,0);
  assert.equal((await registry.invoke(call,registry.offer())).result.error.code,'TOOL_PERMISSION_REQUIRED');
  permission.add('web.search');
  assert.equal((await registry.invoke(call,new Map())).result.error.code,'TOOL_NOT_AVAILABLE');
  assert.equal(count,0);
  assert.equal((await registry.invoke(call,registry.offer())).result.count,1);
});

test('news fallback links only to readable dated publications within the requested period',()=>{
  const title='Readable publication';
  const links=datedPublications([
    {title,url:'https://example.org/news/report',readStatus:'read',datePublished:'2026-11-20'},
    {title:'Old story',url:'https://example.org/news/old',readStatus:'read',datePublished:'2026-11-05'},
    {title:'Unread story',url:'https://example.org/news/unread',readStatus:'short',datePublished:'2026-11-20'},
    {title:'Index',url:'https://example.org/tags/news',readStatus:'read',datePublished:'2026-11-20'}
  ],'2026-11-21',3);
  assert.match(links,/Readable publication.*2026-11-20/);
  assert.doesNotMatch(links,/Old story|Unread story|Index/);
});
