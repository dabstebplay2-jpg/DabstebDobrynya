import {estimateTokens} from './context-manager.mjs';

function source(result){
  return result?.ok&&typeof result.path==='string'&&typeof result.revision==='string'&&
    Number.isSafeInteger(result.offset)&&typeof result.text==='string'&&!result.contextCompacted;
}

function payload(message,evidence){
  if(typeof message.content!=='string')return null;
  const {content}=message;
  const prefix=message.role==='assistant'&&evidence?.has(message)&&content.startsWith('Result of folder_read ');
  if(message.role!=='tool'&&!prefix)return null;
  try{return JSON.parse(prefix?content.slice(content.indexOf('\n')+1):content);}
  catch{return null;}
}

export function codingReadVisibility(messages,evidence){
  const reads=messages.map(message=>payload(message,evidence)).filter(source);
  return {
    ranges:reads.map(({path,offset,text})=>({path,offset,length:text.length})),
    contains(result){
      return source(result)&&reads.some(read=>{
        const from=result.offset-read.offset;
        return read.path===result.path&&read.revision===result.revision&&from>=0&&
          from+result.text.length<=read.text.length&&read.text.slice(from,from+result.text.length)===result.text;
      });
    },
    duplicateOutput(stdout){
      if(typeof stdout!=='string'||stdout.length<80)return null;
      let output=stdout;
      if(output.trimStart().startsWith('"')){
        try {const decoded=JSON.parse(output);if(typeof decoded==='string')output=decoded;}
        catch {}
      }
      const unnumber=line=>line.replace(/^\s*\d+(?:\t| {2,})/u,'');
      const lines=output.split(/\r?\n/u).filter(line=>line.trim());
      if(lines.length<4)return null;
      const known=new Map();
      for(const row of reads){
        const all=known.get(row.path)||new Set();
        for(const line of row.text.split(/\r?\n/u).filter(line=>line.trim()))all.add(line);
        known.set(row.path,all);
      }
      const matches=new Set();
      const distinct=new Set();
      const unknown=[];
      for(const line of lines){
        const unnumbered=unnumber(line);
        const paths=[...known].filter(([,list])=>list.has(line)||list.has(unnumbered));
        if(paths.length){
          if(unnumbered.trim().length>=10)distinct.add(unnumbered);
          for(const [path] of paths)matches.add(path);
        }
        else unknown.push(line);
      }
      if(distinct.size<4||unknown.length>Math.min(3,lines.length*.1))return null;
      return {paths:[...matches],remainder:unknown.join('\n')};
    }
  };
}

// Keep recent exact ranges across unrelated output, within a fraction of the window.
export function retainCodingReads(results,allowance){
  const files=new Map();
  let room=Math.min(16000,Math.floor(allowance*.50));
  const revisions=new Map();
  for(const {message,value} of [...results].reverse()){
    if(!source(value))continue;
    if(!revisions.has(value.path))revisions.set(value.path,value.revision);
    if(revisions.get(value.path)!==value.revision)continue;
    const key=value.path+'\0'+value.offset;
    const cost=estimateTokens(message.content)+130;
    if(files.has(key)||cost>room)continue;
    files.set(key,message);
    room-=cost;
    if(files.size===12)break;
  }
  return new Set(files.values());
}

export function codingWireTools(definitions){
  const narrow=schema=>{
    const {type,enum:values,description,required,properties,items}=schema;
    return {type,...(values?{enum:values}:{}),...(description?{description}:{}),
      ...(required?.length?{required}:{}),...(items?{items:narrow(items)}:{}),
      ...(properties?{properties:Object.fromEntries(Object.entries(properties).map(([name,value])=>[name,narrow(value)]))}:{})};
  };
  return definitions.map(({type,function:{name,description,parameters}})=>{
    if(name!=='folder_read')return {type,function:{name,description,parameters:narrow(parameters)}};
    // Keep the existing dispatcher schema for older calls. Advertise line ranges first,
    // since models otherwise tend to read an arbitrary number of characters at offset 1.
    const {path,startLine,endLine,offset}=parameters.properties;
    return {type,function:{name,description:'Read the opening page or a 1-based inclusive range of source lines. '+
      'If a range is paginated, continue with nextLine when provided, or nextOffset for a partial line. Do not reread completed ranges.',parameters:narrow({...parameters,properties:{
        path,startLine:{...startLine,description:'First line, inclusive.'},
        endLine:{...endLine,description:'Last line, inclusive.'},
        offset:{...offset,description:'Character continuation from nextOffset. Omit when specifying lines.'}
      }})}};
  });
}

const outputShortenedMarker='\n[output shortened]\n';

// A UTF-16 surrogate pair (emoji, astral symbols, some CJK extensions) occupies two code
// units. Slicing between them leaves half a pair in the output, which renders as a broken
// character. Both cut helpers move a boundary inwards by one code unit only when that
// boundary actually falls between a high and a low surrogate, so plain text is untouched.
const isHighSurrogate=code=>code>=0xd800&&code<=0xdbff;
const isLowSurrogate=code=>code>=0xdc00&&code<=0xdfff;

function headEnd(text,size){
  if(size<=0)return 0;
  if(size>=text.length)return text.length;
  return isHighSurrogate(text.charCodeAt(size-1))&&isLowSurrogate(text.charCodeAt(size))?size-1:size;
}

function tailStart(text,size){
  if(size<=0)return text.length;
  if(size>=text.length)return 0;
  const start=text.length-size;
  return isHighSurrogate(text.charCodeAt(start-1))&&isLowSurrogate(text.charCodeAt(start))?start+1:start;
}

export function boundedCodingOutput(text,limit){
  if(typeof text!=='string')return text;
  const numeric=Number(limit);
  const size=Number.isNaN(numeric)?0:Math.max(0,Math.floor(numeric));
  if(text.length<=size)return text;
  const marker=outputShortenedMarker;
  if(size<=marker.length)return text.slice(0,headEnd(text,size));
  const room=size-marker.length,head=Math.floor(room/3),tail=room-head;
  const headText=text.slice(0,headEnd(text,head));
  const tailText=tail>0?text.slice(tailStart(text,tail)):'';
  return headText+marker+tailText;
}
