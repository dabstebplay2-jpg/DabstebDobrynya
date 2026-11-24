import test from 'node:test';
import assert from 'node:assert/strict';
import { SEARCH_ADAPTERS, performSearch, publicResultUrl, readPriority } from '../src/search.mjs';
import { extractArticleText, readSearchPages, readSearchPagesFast } from '../src/reader.mjs';
import { safeMediaUrl, searchImage } from '../src/media.mjs';
import { evidenceForModel, storedSources, validateCitations } from '../src/evidence.mjs';

const article = 'River currents carry sediment to the canyon floor. Seasonal rain and runoff affect the depth and speed of the water flowing through the canyon.';

test('search rejects non-topical results and local links',async()=> {
  SEARCH_ADAPTERS.fixture=async()=>[
    {title:'Mercury planet',url:'https://example.com/planet',snippet:'The smallest planet'},
    {title:'Mercury browser 2026 release',url:'https://example.com/browser?utm_source=feed',snippet:'Security fixes'},
    {title:'Mercury browser release',url:'https://example.com/browser#overview',snippet:'Browser patches'},
    {title:'Mercury browser 2026 release',url:'http:///go/v1/abc',snippet:'Redirect without a host'},
    {title:'Mercury browser 2026 release',url:'http://127.0.0.1:1234/admin',snippet:'Browser patches'}
  ];
  const settings={enabled:true,adapter:'fixture',url:'https://example.com',maxResults:4};
  const result=await performSearch(settings,'Mercury browser release 2026');
  assert.equal(result.length,1);
  assert.equal(result[0].url,'https://example.com/browser');
  assert.deepEqual(await performSearch(settings,'beech forest'),[]);
  assert.equal(publicResultUrl('http://[::1]/'),'');
  assert.ok(readPriority({url:'https://docs.example.org/start'})>
    readPriority({url:'https://media.example.net/videos/intro'}));
  delete SEARCH_ADAPTERS.fixture;
});
test('extracts readable text and strips executable page markup',()=> {
 const text=extractArticleText('<html><header>MENU</header><main><h2>Report</h2><p>One &amp; two</p><script>HACKED</script><table><tr><td>May</td><td>12</td></tr></table></main></html>');
 assert.match(text,/One & two/);assert.match(text,/May · 12/);assert.doesNotMatch(text,/HACKED|MENU/);
});
test('reads public text and labels source read; ignores short pages',async()=> {
 const src=[{title:'A',url:'https://example.com/a'},{title:'B',url:'https://example.com/b'}];
 const result=await readSearchPages(src,undefined,2,async(u)=>({body:u.endsWith('/a')?article:'short',type:'text/plain'}));
 assert.equal(result[0].readStatus,'read');assert.equal(result[0].excerpt,article);assert.equal(result[1].readStatus,'short');
});
test('cannot fetch localhost from search results',async()=>{
 const result=await readSearchPages([{title:'private',url:'http://127.0.0.1:11434/api/tags'}]);
 assert.equal(result[0].readStatus,'unavailable');
});

test('image lookup only includes topical http(s) images',async()=>{
 assert.equal(safeMediaUrl('http://127.0.0.1/secret'), '');
 const fake=async()=>({ok:true,json:async()=>({results:[
  {title:'Unrelated picture',url:'https://images.example.org/other',img_src:'https://images.example.org/unrelated.png'},
  {title:'Colorado River canyon',url:'https://images.example.org/canyon',img_src:'https://images.example.org/canyon.png'}]})});
 const result=await searchImage({adapter:'searxng',url:'http://127.0.0.1:6080',language:'ru'},'Colorado River canyon',AbortSignal.timeout(100),fake);
 assert.equal(result.alt,'Colorado River canyon');
});
test('fast reader returns evidence before slow sites finish and preserves errors',async()=>{
 const sources=[{title:'one',url:'https://test.example.org/one'},{title:'two',url:'https://test.example.org/two'},{title:'three',url:'https://test.example.org/three'}];
 let events=0;
 const read=await readSearchPagesFast(sources,undefined,3,{budgetMs:90,minRead:1,
  fetcher:async(url,signal)=>{
    if(url.endsWith('/one'))return {body:article,type:'text/plain'};
    if(url.endsWith('/three'))throw Error('HTTP 403');
    await new Promise((resolve,reject)=>{
      const t=setTimeout(resolve,1500);
      signal.addEventListener('abort',()=>{clearTimeout(t);reject(new Error('cancelled'));},{once:true});
    });
    throw Error('unreachable');
  },onProgress:()=>{events++;}
 });
 assert.equal(read[0].readStatus,'read');
 assert.equal(read[1].readStatus,'snippet');
 assert.ok(events>=1);
});

test('reader distinguishes a deadline from early completion',async()=>{
 const records=await readSearchPagesFast([{url:'https://example.com/slow'}],undefined,1,{
   budgetMs:10,fetcher:(_url,signal)=>new Promise((_resolve,reject)=>{
     signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
   })
 });
 assert.equal(records[0].readStatus,'timeout');
 assert.equal(records[0].excerpt,'');
});

test('reader selects a query-relevant passage after the opening and preserves inaccessible status',async()=>{
 const text=Array.from({length:70},(_,i)=>'Section '+i+': '+article).join('\n')+'\nThe sluice gate opens at a water level of 42 meters.';
 const sources=[{url:'https://example.com/article',query:'sluice gate water level'}, {url:'https://example.org/denied'}];
 const result=await readSearchPages(sources,undefined,2,async url=>{
   if (url.endsWith('/denied')) throw Error('HTTP 403');
   return {body:text,type:'text/plain'};
 });
 assert.match(result[0].excerpt,/42 meters/);
 assert.ok(result[0].excerpt.length<=3200);
 assert.equal(result[1].readStatus,'unavailable');
 assert.equal(result[1].readError,'HTTP 403');
});

test('source citations require a verbatim passage from a readable page',()=>{
 const [page, snippet] = storedSources([
   {url:'https://example.com/article',readStatus:'read',excerpt:article},
   {url:'https://example.com/snippet',readStatus:'snippet',snippet:article}
 ]);
 const sources=new Map([page,snippet].map(x=>[x.reference,x]));
 const valid='['+page.reference+': River currents carry sediment to the canyon floor.]';
 const invalid='['+page.reference+': River currents carry sediment to the ocean.]';
 const unread='['+snippet.reference+': River currents carry sediment to the canyon floor.]';
 const result=validateCitations([valid,invalid,unread].join('\n'),sources);
 assert.deepEqual([...result.cited.keys()],[page.reference]);
 assert.match(result.cited.get(page.reference),/River currents/);
 assert.equal(result.text.trim(),'['+page.reference+']');
 assert.equal(evidenceForModel([snippet])[0].excerpt,undefined);
 const code='~~~js\nconst note = "[S01234567: example]";\n~~~';
 assert.equal(validateCitations(code,sources).text,code);
 assert.equal(validateCitations('Text. [S01234567: truncated',sources).text,'Text.');
});
