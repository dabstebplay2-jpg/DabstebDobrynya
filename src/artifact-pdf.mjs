const width=1100,height=1556,margin=82,step=34;
const pageWidth=595,pageHeight=842;
const perPage=Math.floor((height-2*margin)/step);
const encoder=new TextEncoder();

export function pdfFromImages(pages) {
  const chunks=[];
  const offsets=[0];
  let length=0;
  const add=content=>{
    const bytes=typeof content==='string'?encoder.encode(content):content;
    chunks.push(bytes);length+=bytes.byteLength;
  };
  const object=(number,content)=>{
    offsets[number]=length;
    add(number+' 0 obj\n');
    for(const segment of content)add(segment);
    add('\nendobj\n');
  };
  add('%PDF-1.4\n');
  object(1,['<< /Type /Catalog /Pages 2 0 R >>']);
  const ids=pages.map((_image,i)=>3+i*3);
  object(2,['<< /Type /Pages /Count '+pages.length+' /Kids [ '+ids.map(id=>id+' 0 R').join(' ')+' ] >>']);
  for(const [i,image] of pages.entries()){
    const id=ids[i],stream='q '+pageWidth+' 0 0 '+pageHeight+' 0 0 cm /Im0 Do Q\n';
    object(id,['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+pageWidth+' '+pageHeight+
      '] /Resources << /XObject << /Im0 '+(id+1)+' 0 R >> >> /Contents '+(id+2)+' 0 R >>']);
    object(id+1,['<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+image.byteLength+' >>\nstream\n',image,'\nendstream']);
    object(id+2,['<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream']);
  }
  const xref=length;
  add('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
  for(const offset of offsets.slice(1))add(String(offset).padStart(10,'0')+' 00000 n \n');
  add('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
  return new Blob(chunks,{type:'application/pdf'});
}

function documentLines(source,context) {
  const lines=[];
  for(const raw of source.replace(/\r\n?/gu,'\n').split('\n')){
    let remaining=raw.replace(/^#{1,4}\s+/u,'').replace(/\t/gu,'    ');
    do{
      let end=Math.min(105,remaining.length);
      if(end>0&&/[\uD800-\uDBFF]/u.test(remaining[end-1]))end++;
      while(end>1&&context.measureText(remaining.slice(0,end)).width>width-2*margin)end--;
      if(end>1&&remaining.length>end){
        const space=remaining.lastIndexOf(' ',end);
        if(space>Math.floor(end*.5))end=space;
      }
      lines.push(remaining.slice(0,end));
      if(lines.length>perPage*28)throw Error('PDF поддерживает до 28 страниц. Разделите документ.');
      remaining=remaining.slice(end).trimStart();
    }while(remaining);
  }
  return lines;
}

export async function makeDocumentPdf(source) {
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const context=canvas.getContext('2d',{alpha:false});
  if(!context)throw Error('Браузер не смог открыть холст PDF.');
  context.font='25px Arial, sans-serif';
  context.textBaseline='top';
  const lines=documentLines(source,context),pages=[];
  for(let i=0;i<lines.length;i+=perPage){
    context.fillStyle='#fff';context.fillRect(0,0,width,height);
    context.fillStyle='#20202a';
    lines.slice(i,i+perPage).forEach((line,n)=>context.fillText(line,margin,margin+n*step));
    const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.92));
    if(!image)throw Error('Не удалось подготовить страницу PDF.');
    pages.push(new Uint8Array(await image.arrayBuffer()));
  }
  return pdfFromImages(pages);
}
