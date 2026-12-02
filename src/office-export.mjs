import {zipSync,strToU8} from '../vendor/fflate.mjs';
import {artifactKind,csvRows,slideRows} from './artifact-formats.mjs';

const xml='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const pkg='http://schemas.openxmlformats.org/package/2006';
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const x='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const p='http://schemas.openxmlformats.org/presentationml/2006/main';
const a='http://schemas.openxmlformats.org/drawingml/2006/main';
const schemas=`xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${rel}"`;
const application='application/vnd.openxmlformats-officedocument.';
const safe=value=>String(value??'').replace(/[^\u0009\u000a\u000d\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,'')
  .replace(/[&<>"']/gu,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'})[char]);
const relationships=entries=>xml+`<Relationships xmlns="${pkg}/relationships">`+
  entries.map(([type,target],i)=>`<Relationship Id="rId${i+1}" Type="${rel}/${type}" Target="${target}"/>`).join('')+'</Relationships>';
const manifest=entries=>xml+`<Types xmlns="${pkg}/content-types">`+
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
  '<Default Extension="xml" ContentType="application/xml"/>'+
  entries.map(([path,mime])=>`<Override PartName="/${path}" ContentType="${mime}"/>`).join('')+'</Types>';

function documentParts(content) {
  const paragraphs=content.replace(/\r\n?/gu,'\n').split('\n').map(line=>{
    const heading=/^(#{1,4})\s+(.*)$/u.exec(line), size=heading?Math.max(28,48-6*heading[1].length):22;
    return `<w:p><w:r><w:rPr>${heading?'<w:b/>':''}<w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${safe(heading?.[2]??line)}</w:t></w:r></w:p>`;
  }).join('');
  return {'word/document.xml':xml+`<w:document xmlns:w="${w}"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1250" w:right="1250" w:bottom="1250" w:left="1250" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`};
}

function columnName(index) {
  let result='';
  for(let value=index+1;value;value=Math.floor((value-1)/26))result=String.fromCharCode(65+(value-1)%26)+result;
  return result;
}
function sheetParts(content) {
  const rows=csvRows(content).map((row,ri)=>`<row r="${ri+1}">`+row.map((value,ci)=>{
    const address=columnName(ci)+(ri+1);
    if(/^-?(?:0|[1-9]\d{0,13})(?:\.\d{1,8})?$/u.test(value)&&value.replace(/[^\d]/gu,'').length<=15){
      return `<c r="${address}"><v>${value}</v></c>`;
    }
    return `<c r="${address}" t="inlineStr"><is><t xml:space="preserve">${safe(value)}</t></is></c>`;
  }).join('')+'</row>').join('');
  return {
    'xl/workbook.xml':xml+`<workbook xmlns="${x}" xmlns:r="${rel}"><sheets><sheet name="Лист 1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':relationships([['worksheet','worksheets/sheet1.xml']]),
    'xl/worksheets/sheet1.xml':xml+`<worksheet xmlns="${x}"><sheetData>${rows}</sheetData></worksheet>`
  };
}

const group='<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'+
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const colorMap='accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" folHlink="folHlink" hlink="hlink" tx1="dk1" tx2="dk2"';
const override='<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';
const height=6858000,width=12192000;
const shape=(id,name,text,y,cy,size,weight)=>`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>
  <a:xfrm><a:off x="732000" y="${y}"/><a:ext cx="10800000" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
  <p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:lstStyle/>${text.replace(/\r\n?/gu,'\n').split('\n').map(line=>
  `<a:p><a:r><a:rPr sz="${size}" b="${weight}"><a:solidFill><a:srgbClr val="242332"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>${safe(line)}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
const csld=(shapes='')=>`<p:cSld><p:spTree>${group}${shapes}</p:spTree></p:cSld>`;
function theme() {
  const colors={dk1:'242332',lt1:'FFFFFF',dk2:'2D2A42',lt2:'F3F0FB',accent1:'7763A9',accent2:'3C6797',accent3:'508774',
    accent4:'AA5F53',accent5:'C5894F',accent6:'9B70AE',hlink:'185A9D',folHlink:'754A9F'};
  const fill='<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const lines=[9525,25400,38100].map(width=>`<a:ln w="${width}">${fill}<a:prstDash val="solid"/></a:ln>`).join('');
  const font=key=>`<a:${key}Font><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:${key}Font>`;
  return xml+`<a:theme xmlns:a="${a}" name="DD"><a:themeElements><a:clrScheme name="DD">`+
    Object.entries(colors).map(([key,value])=>`<a:${key}><a:srgbClr val="${value}"/></a:${key}>`).join('')+
    `</a:clrScheme><a:fontScheme name="DD">${font('major')}${font('minor')}</a:fontScheme><a:fmtScheme name="DD"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst>`+
    `<a:lnStyleLst>${lines}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst>`+
    `<a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}
function slidesParts(content) {
  const rows=slideRows(content);
  const files={
    'ppt/presentation.xml':xml+`<p:presentation ${schemas}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>`+
      rows.map((_row,i)=>`<p:sldId id="${256+i}" r:id="rId${i+3}"/>`).join('')+
      `</p:sldIdLst><p:sldSz cx="${width}" cy="${height}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels':relationships([['slideMaster','slideMasters/slideMaster1.xml'],['presProps','presProps.xml'],
      ...rows.map((_row,i)=>['slide','slides/slide'+(i+1)+'.xml'])]),
    'ppt/presProps.xml':xml+`<p:presentationPr ${schemas}/>`,
    'ppt/slideMasters/slideMaster1.xml':xml+`<p:sldMaster ${schemas}>${csld()}<p:clrMap ${colorMap}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels':relationships([['slideLayout','../slideLayouts/slideLayout1.xml'],['theme','../theme/theme1.xml']]),
    'ppt/slideLayouts/slideLayout1.xml':xml+`<p:sldLayout ${schemas} type="blank" preserve="1">${csld()}${override}</p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels':relationships([['slideMaster','../slideMasters/slideMaster1.xml']]),
    'ppt/theme/theme1.xml':theme()
  };
  for(const [i,row] of rows.entries()){
    const number=i+1;
    files['ppt/slides/slide'+number+'.xml']=xml+`<p:sld ${schemas}>${csld(
      shape(2,'Title',row.title,495000,1180000,3600,1)+shape(3,'Body',row.body,1850000,4320000,2300,0))}${override}</p:sld>`;
    files['ppt/slides/_rels/slide'+number+'.xml.rels']=relationships([['slideLayout','../slideLayouts/slideLayout1.xml']]);
  }
  return files;
}

const configs={
  docx:['document','word/document.xml',application+'wordprocessingml.document',documentParts,
    {'word/document.xml':application+'wordprocessingml.document.main+xml'}],
  xlsx:['sheet','xl/workbook.xml',application+'spreadsheetml.sheet',sheetParts,
    {'xl/workbook.xml':application+'spreadsheetml.sheet.main+xml','xl/worksheets/sheet1.xml':application+'spreadsheetml.worksheet+xml'}],
  pptx:['slides','ppt/presentation.xml',application+'presentationml.presentation',slidesParts,{
    'ppt/presentation.xml':application+'presentationml.presentation.main+xml','ppt/presProps.xml':application+'presentationml.presProps+xml',
    'ppt/slideMasters/slideMaster1.xml':application+'presentationml.slideMaster+xml',
    'ppt/slideLayouts/slideLayout1.xml':application+'presentationml.slideLayout+xml',
    'ppt/theme/theme1.xml':application+'theme+xml'
  }]
};
export function officeExport(file,format) {
  if(!Object.hasOwn(configs,format)||configs[format][0]!==artifactKind(file.path))throw Error('Формат экспорта не подходит для этого файла.');
  const [,main,type,parts,baseManifest]=configs[format];
  const files=parts(file.content);
  const extra=Object.keys(files).filter(path=>/^ppt\/slides\/slide\d+\.xml$/u.test(path))
    .map(path=>[path,application+'presentationml.slide+xml']);
  files['[Content_Types].xml']=manifest([...Object.entries(baseManifest),...extra]);
  files['_rels/.rels']=relationships([['officeDocument',main]]);
  const name=file.path.split('/').at(-1).replace(/(?:\.slides\.json|\.[^.]+)$/iu,'')+'.'+format;
  return {type,name,bytes:zipSync(Object.fromEntries(Object.entries(files).map(([path,content])=>[path,strToU8(content)])),{level:6})};
}
