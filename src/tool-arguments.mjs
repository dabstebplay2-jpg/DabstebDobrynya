const LIMIT = 8_000_000;
const unsafeKeys = new Set(['__proto__','constructor','prototype']);
export const argumentType = value => value===undefined?'missing':value===null?'null':
  Array.isArray(value)?'array':typeof value;
export const objectArguments = value => argumentType(value)==='object' &&
  [Object.prototype,null].includes(Object.getPrototypeOf(value));

export function toolProblem(code,field,expected,received,message,retryable=true) {
  return Object.assign(new Error(message),{toolProblem:{code,field,expected,received,message,retryable}});
}

function invalid(field,expected,received) {
  return toolProblem('INVALID_TOOL_ARGUMENTS',field,expected,received,
    'Проверьте аргумент '+field+'.');
}

function expectedType(schema) {
  if (schema.enum) return schema.enum.join(' | ');
  if (schema.type==='array' && (schema.minItems!==undefined||schema.maxItems!==undefined)) {
    const count = schema.minItems!==undefined && schema.maxItems!==undefined ?
      schema.minItems+'–'+schema.maxItems : schema.minItems!==undefined?'at least '+schema.minItems:'at most '+schema.maxItems;
    return 'array containing '+count+' '+(schema.items?.type||'item')+' elements';
  }
  return schema.type;
}

function parseJson(value,field,changes) {
  if (value.length>LIMIT) throw toolProblem('TOOL_ARGUMENT_LIMIT',field,'bounded JSON','oversized string',
    'Слишком большой объём аргументов.',false);
  let result;
  try { result=JSON.parse(value); }
  catch {
    throw toolProblem(field==='$'?'INVALID_TOOL_JSON':'TOOL_NORMALIZATION_FAILED',field,'valid JSON','invalid JSON string',
      'Некорректный JSON в '+field+'.');
  }
  changes.push({field,from:'string',to:argumentType(result)});
  return result;
}

function matchesType(value,type) {
  if (type==='integer') return Number.isSafeInteger(value);
  if (type==='object') return objectArguments(value);
  return !type || argumentType(value)===type;
}

export function normalizeToolArguments(raw,schema,changes=[]) {
  function visit(value, rule, field, depth) {
    if (depth>16) throw invalid(field,'at most 16 levels','deeper nesting');
    const type=rule.type;
    if (typeof value==='string' && (field==='$' ||
      (type==='array'&&value.trimStart().startsWith('[')) ||
      (type==='object'&&value.trimStart().startsWith('{')))) {
      value=parseJson(value,field,changes);
    }
    const actual=argumentType(value);
    if (!matchesType(value,type)) {
      throw invalid(field,expectedType(rule),actual);
    }
    if (rule.enum && !rule.enum.includes(value)) throw invalid(field,expectedType(rule),actual+' outside enum');
    if (type==='object') {
      const entries=[], properties=rule.properties||{};
      for (const key of rule.required||[]) {
        if (!Object.hasOwn(value,key)) throw invalid(field==='$'?key:field+'.'+key,expectedType(properties[key]||{}),'missing');
      }
      for (const key of Object.keys(value)) {
        const known=Object.hasOwn(properties,key), child=known?(field==='$'?key:field+'.'+key):field;
        if (unsafeKeys.has(key) || !known&&rule.additionalProperties===false) {
          throw invalid(child,'declared properties only','unexpected property');
        }
        entries.push([key,visit(value[key],known?properties[key]:{},child,depth+1)]);
      }
      for (const [key,property] of Object.entries(properties)) {
        if (!Object.hasOwn(value,key)&&Object.hasOwn(property,'default')) {
          entries.push([key,visit(property.default,property,field==='$'?key:field+'.'+key,depth+1)]);
        }
      }
      return Object.fromEntries(entries);
    }
    if (type==='array') {
      if (value.length<rule.minItems || value.length>rule.maxItems) {
        throw invalid(field,expectedType(rule),'array with '+value.length+' elements');
      }
      return value.map((item,index)=>visit(item,rule.items||{},field+'['+index+']',depth+1));
    }
    if (!type && actual==='object') return visit(value,{type:'object'},field,depth);
    if (!type && actual==='array') return visit(value,{type:'array'},field,depth);
    if (typeof value==='string' && (value.length<rule.minLength||value.length>rule.maxLength||
      (rule.pattern&&!new RegExp(rule.pattern,'u').test(value)))) {
      throw invalid(field,rule.description||'string matching the field constraints','string outside constraints');
    }
    if (type==='integer' && (value<rule.minimum||value>rule.maximum)) {
      throw invalid(field,'integer in range '+rule.minimum+'–'+rule.maximum,'integer outside range');
    }
    return value;
  }
  return visit(raw,schema,'$',0);
}
