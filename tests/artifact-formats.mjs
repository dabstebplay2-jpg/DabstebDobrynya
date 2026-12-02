import assert from 'node:assert/strict';
import {test} from 'node:test';
import {unzipSync,strFromU8} from '../vendor/fflate.mjs';
import {artifactIntent,csvRows,slideRows} from '../src/artifact-formats.mjs';
import {pdfFromImages} from '../src/artifact-pdf.mjs';
import {officeExport} from '../src/office-export.mjs';

const text=(part,name)=>strFromU8(part[name]);

test('CSV supports quoted commas, newlines and escaped quotes with bounded cells',()=>{
  assert.deepEqual(csvRows('A,B\r\n"Текст, русский","Line 1\nLine ""2"""\n001,=DDE()\n'),
    [['A','B'],['Текст, русский','Line 1\nLine "2"'],['001','=DDE()']]);
  assert.throws(()=>csvRows('"not closed'),/кавычка/);
  assert.throws(()=>csvRows('"closed"tail'),/кавычки/);
  assert.equal(artifactIntent('Сделай таблицу цен в XLSX.'),'sheet');
  assert.equal(artifactIntent('Объясни, что такое PDF.'),'');
});

test('Office export packages keep Unicode, escaped data and workbook numeric types',()=>{
  const doc=unzipSync(officeExport({path:'Тест.md',content:'# Заголовок\n<A&B>'},'docx').bytes);
  assert.match(text(doc,'word/document.xml'),/Заголовок.*&lt;A&amp;B&gt;/);
  assert.match(text(doc,'_rels/.rels'),/word\/document.xml/);
  const sheet=unzipSync(officeExport({path:'Тест.csv',content:'Товар,Цена\nВода,42\n001,=1+2'},'xlsx').bytes);
  const sheetXml=text(sheet,'xl/worksheets/sheet1.xml');
  assert.match(sheetXml,/<c r="B2"><v>42<\/v>/);
  assert.match(sheetXml,/<c r="B3" t="inlineStr"><is><t xml:space="preserve">=1\+2</);
  assert.match(sheetXml,/>001</);
  assert.throws(()=>officeExport({path:'input.js',content:'code'},'xlsx'),/не подходит/);
});

test('presentation export references individual slides and the real slide master and layout',()=>{
  const content=JSON.stringify([{title:'Введение',body:'Первый слайд'},{title:'Итоги',body:'Второй слайд'}]);
  assert.equal(slideRows(content).length,2);
  const ppt=unzipSync(officeExport({path:'Deck.slides.json',content},'pptx').bytes);
  assert.match(text(ppt,'ppt/presentation.xml'),/sldMasterId.*sldId/);
  assert.match(text(ppt,'ppt/slides/slide2.xml'),/Итоги/);
  assert.match(text(ppt,'ppt/slides/_rels/slide2.xml.rels'),/slideLayouts\/slideLayout1.xml/);
  assert.match(text(ppt,'[Content_Types].xml'),/\/ppt\/slides\/slide2.xml/);
  assert.throws(()=>slideRows('[{"title":"Test"}]'),/короткими title и body/);
});

test('PDF export tracks byte offsets with binary image data and multiple A4 pages',async()=>{
  const blob=pdfFromImages([Uint8Array.of(255,216,255,217),Uint8Array.of(255,216,0,255,217)]);
  const buffer=Buffer.from(await blob.arrayBuffer());
  const raw=buffer.toString('latin1');
  assert.match(raw,/^%PDF-1\.4/);
  assert.match(raw,/\/Count 2/);
  const index=Number(/startxref\n(\d+)/u.exec(raw)[1]);
  assert.equal(raw.slice(index,index+4),'xref');
  for(const [i,row] of raw.slice(index).split('\n').slice(3,11).entries()){
    const offset=Number(row.substring(0,10));
    assert.ok(raw.slice(offset).startsWith((i+1)+' 0 obj'));
  }
});
