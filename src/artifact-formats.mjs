export function artifactKind(path) {
  if(/\.slides\.json$/iu.test(path))return 'slides';
  if(/\.csv$/iu.test(path))return 'sheet';
  if(/\.(?:txt|md|markdown)$/iu.test(path))return 'document';
  return '';
}

export function csvRows(source) {
  const text=source.replace(/^\uFEFF/u,'');
  if(!text.trim())return [];
  const rows=[];
  let row=[],cell='',quoted=false,closed=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'&&text[i+1]==='"'){cell+='"';i++;}
      else if(ch==='"'){quoted=false;closed=true;}
      else cell+=ch;
    }else if(ch===','||ch==='\n'||ch==='\r'){
      row.push(cell);cell='';closed=false;
      if(ch!==','){
        rows.push(row);row=[];
        if(ch==='\r'&&text[i+1]==='\n')i++;
      }
    }else if(ch==='"'&&!cell&&!closed)quoted=true;
    else if(closed||ch==='"')throw Error('Проверьте кавычки и разделители CSV.');
    else cell+=ch;
  }
  if(quoted)throw Error('Найдена незакрытая кавычка в CSV.');
  if(cell||row.length||closed)rows.push([...row,cell]);
  if(rows.length>5000||rows.some(item=>item.length>200||item.some(value=>value.length>32767)))throw Error('Таблица превышает 5000 строк, 200 столбцов или размер ячейки Excel.');
  return rows;
}

export function slideRows(source) {
  let rows;
  try {rows=JSON.parse(source);}catch {throw Error('Презентация должна быть JSON-массивом с полями title и body.');}
  if(!Array.isArray(rows)||!rows.length||rows.length>40||rows.some(row=>
    typeof row?.title!=='string'||row.title.length>140||typeof row.body!=='string'||row.body.length>1300)){
    throw Error('Укажите от 1 до 40 слайдов с короткими title и body.');
  }
  return rows;
}

export const artifactTemplates={
  document:{label:'Документ',path:'Документ.md',content:'# Заголовок\n\nТекст документа.'},
  sheet:{label:'Таблица',path:'Таблица.csv',content:'Название,Количество\nПример,1\n'},
  slides:{label:'Презентация',path:'Презентация.slides.json',content:'[\n  {"title":"Заголовок","body":"Основная мысль"}\n]\n'},
  html:{label:'HTML',path:'index.html',content:'<!doctype html>\n<html lang="ru"><meta charset="utf-8"><title>Проект</title><h1>Заголовок</h1></html>\n'}
};

export function artifactIntent(text) {
  if(!/(?:создай|сделай|подготовь|составь|сгенерируй|обнови|исправь|добавь|\b(?:create|make|prepare|generate|update|edit)\b)/iu.test(text))return '';
  if(/презентаци|слайды|\bpptx\b|\bpresentation\b/iu.test(text))return 'slides';
  if(/таблиц|\b(?:xlsx|csv|spreadsheet)\b/iu.test(text))return 'sheet';
  if(/документ|\b(?:docx|pdf|document)\b/iu.test(text))return 'document';
  return '';
}
