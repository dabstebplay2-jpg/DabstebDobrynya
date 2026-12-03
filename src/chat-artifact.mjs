import {csvRows} from './artifact-formats.mjs';
import {projectPath} from './workspace.mjs';
import {toolProblem} from './tool-arguments.mjs';

const sourceExtensions={docx:'md',xlsx:'csv',pptx:'slides.json'};
const types=['docx','xlsx','pptx','csv','txt','md','json','html','svg','zip'];
const fail=message=>toolProblem('ARTIFACT_INVALID','content','valid content for the requested format','invalid',message);
const text={type:'string',maxLength:150000};
export const chatArtifactTool={type:'function',function:{name:'artifact_create',description:
  'Create and attach a real downloadable file in the exact requested format. Supply text once, use the existing workspacePath, or supply entries for a ZIP. ' +
  'DOCX accepts Markdown, XLSX accepts CSV, PPTX accepts a JSON array of {title,body}. Use Python for rich files, text PDFs or computed images.',
parameters:{type:'object',additionalProperties:false,required:['name','format'],properties:{
  name:{type:'string',minLength:1,maxLength:100,description:'Filename ending in the exact target extension.'},
  format:{type:'string',enum:types},content:text,workspacePath:{type:'string',maxLength:220},
  entries:{type:'array',minItems:1,maxItems:20,items:{type:'object',required:['path','content'],additionalProperties:false,
    properties:{path:{type:'string',minLength:1,maxLength:220},content:text}}}
}}}};

export async function makeChatArtifact({name,format,content,workspacePath,entries},readWorkspace){
  try {
    name=projectPath(name);
    if(!types.includes(format)||name.includes('/')||
      !name.toLowerCase().endsWith('.'+format))throw Error('Укажите имя файла с выбранным расширением.');
    if(format==='zip'){
      if(entries===undefined||workspacePath!==undefined||content!==undefined)throw Error('Для ZIP укажите список текстовых файлов.');
      const {zipSync}=await import('../vendor/fflate.mjs');
      const parts=Object.create(null), paths=new Set();
      for(const row of entries){
        const path=projectPath(row.path), key=path.toLowerCase();
        if(paths.has(key))throw Error('В архиве повторяется путь.');
        paths.add(key);
        parts[path]=Buffer.from(row.content);
      }
      return {name,bytes:Buffer.from(zipSync(parts))};
    }
    if(entries!==undefined||(workspacePath===undefined)===(content===undefined))throw Error('Передайте текст или путь файла Workspace.');
    if(workspacePath!==undefined)content=readWorkspace(workspacePath).content;
    if(Object.hasOwn(sourceExtensions,format)){
      const {officeExport}=await import('./office-export.mjs');
      return {name,bytes:Buffer.from(officeExport({path:'source.'+sourceExtensions[format],content},format).bytes)};
    }
    if(format==='json')JSON.parse(content);
    if(format==='csv')csvRows(content);
    if(format==='html'&&!/<(?:!doctype\s+html|html\b|[a-z][^>]*>)/iu.test(content))throw Error('Нет HTML-разметки.');
    if(format==='svg'&&!/<svg\b[\s\S]*?(?:<\/svg\s*>|\/>)/iu.test(content))throw Error('Нет корневого элемента SVG.');
    return {name,bytes:Buffer.from(content)};
  }catch(error){
    if(error.toolProblem)throw error;
    throw fail(error instanceof SyntaxError?'JSON файла содержит синтаксическую ошибку.':error.message);
  }
}
