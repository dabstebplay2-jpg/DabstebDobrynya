import Ajv from './dabi-ajv.cjs';
import {lookup} from 'node:dns/promises';
import {request} from 'node:https';
import {BlockList, isIP} from 'node:net';

export const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
export const extensionError=(code,message,status=400)=>Object.assign(new Error(message),{code,status});
const err=extensionError;
const types=['string','number','integer','boolean','array','object'];
const rules={
  string:['minLength','maxLength'],number:['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'],
  array:['minItems','maxItems','items','uniqueItems'],object:['properties','required','additionalProperties','minProperties','maxProperties']
};
rules.integer=rules.number;
const keys=/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/u;
const unsafeKeys=new Set(['__proto__','prototype','constructor']);
const header=/^(?:accept|accept-language|x-[a-z0-9][a-z0-9-]{0,37})$/u;
const privateHeader=/(?:^|[-_])(?:token|auth|authorization|cookie|key|secret|password|forwarded|host|method|override|origin|target|redirect|url|location)(?:$|[-_])/iu;
const secretHeaders=new Set(['x-api-key','api-key','x-auth-token','x-access-token']);
const sensitiveField=/(?:^|[-_])(?:api[-_]?key|authorization|password|access[-_]?token|secret|cookie)(?:$|[-_])/iu;
const limits={maxDepth:10,maxNodes:1000};
const ajv=new Ajv({strict:true,ownProperties:true,useDefaults:true,coerceTypes:false,logger:false});

function bounded(value,byteLimit) {
  const wire=JSON.stringify(value);
  if (wire===undefined||Buffer.byteLength(wire)>byteLimit) throw err('EXTENSION_LIMIT','Превышен допустимый размер данных.');
  const clone=JSON.parse(wire);
  let nodes=0;
  function walk(current,depth) {
    if (++nodes>limits.maxNodes||depth>limits.maxDepth) throw err('EXTENSION_LIMIT','Слишком сложные данные.');
    if (object(current)||Array.isArray(current)) for (const [key,child] of Object.entries(current)) {
      if (unsafeKeys.has(key)) throw err('EXTENSION_ARGUMENTS','Недопустимое имя свойства.');
      walk(child,depth+1);
    }
  }
  walk(clone,0);
  return clone;
}

export function compileExtensionSchema(input) {
  const schema=bounded(input,12_288);
  let total=0;
  function walk(node,depth,root=false) {
    if (!object(node)||!types.includes(node.type)||depth>5||++total>65||
        Object.keys(node).some(key=>!['type','title','description','enum','default',...(rules[node.type]||[]),...(root?['$schema']:[])].includes(key))) {
      throw err('EXTENSION_SCHEMA','Схема содержит неподдерживаемую конструкцию или превышает лимит сложности.');
    }
    if (node.$schema&&node.$schema!=='http://json-schema.org/draft-07/schema#') throw err('EXTENSION_SCHEMA','Поддерживается ограниченный профиль JSON Schema Draft-07.');
    if (node.enum&&(!Array.isArray(node.enum)||node.enum.length>35||node.enum.some(value=>value===null||typeof value==='object'))) {
      throw err('EXTENSION_SCHEMA','Enum поддерживает до 35 простых значений.');
    }
    if (node.type==='array') walk(node.items,depth+1);
    if (node.type==='object') {
      if (node.additionalProperties!==undefined&&typeof node.additionalProperties!=='boolean') throw err('EXTENSION_SCHEMA','additionalProperties должен быть логическим значением.');
      if (node.properties!==undefined&&!object(node.properties)) throw err('EXTENSION_SCHEMA','properties должен быть объектом.');
      for (const [key,rule] of Object.entries(node.properties||{})) {
        if (!keys.test(key)||unsafeKeys.has(key)||sensitiveField.test(key)) throw err('EXTENSION_SCHEMA','Недопустимое имя параметра.');
        walk(rule,depth+1);
      }
    }
  }
  walk(schema,0,true);
  if (schema.type!=='object') throw err('EXTENSION_SCHEMA','Корень схемы должен иметь тип object.');
  let validate;
  try {validate=ajv.compile(schema);}
  catch (e) {throw err('EXTENSION_SCHEMA','Некорректная схема Draft-07: '+String(e.message).slice(0,220));}
  ajv.removeSchema(schema);
  function checkDefaults(node) {
    if (Object.hasOwn(node,'default')) {
      const {$schema,default:_default,...rule}=node;
      const check=ajv.compile(rule);
      const valid=check(structuredClone(node.default));
      ajv.removeSchema(rule);
      if (!valid) throw err('EXTENSION_SCHEMA','Значение по умолчанию должно соответствовать схеме.');
    }
    for (const child of Object.values(node.properties||{})) checkDefaults(child);
    if (node.items) checkDefaults(node.items);
  }
  try {checkDefaults(schema);} catch(e) {if(e.code)throw e;throw err('EXTENSION_SCHEMA','Некорректное значение по умолчанию.');}
  return {schema, parse(raw) {
    let value=raw;
    if (typeof raw==='string') {
      if (Buffer.byteLength(raw)>16_384) throw err('EXTENSION_LIMIT','Превышен размер аргументов.');
      try {value=JSON.parse(raw);} catch {throw err('EXTENSION_ARGUMENTS','Аргументы должны быть корректным JSON.');}
    }
    value=bounded(value,16_384);
    if (!validate(value)) {
      const issue=validate.errors[0];
      throw err('EXTENSION_ARGUMENTS','Аргументы не соответствуют схеме: '+(issue.instancePath||'/')+' ('+issue.keyword+').');
    }
    return bounded(value,16_384);
  }};
}
const blocked=/(?:^|\.)(?:localhost|local|internal|intranet|lan|home|test|invalid|arpa|onion)$/iu;
export function endpointUrl(value) {
  let url;
  try {url=new URL(value);} catch {throw err('EXTENSION_ENDPOINT','Нужен полный URL публичного HTTPS API.');}
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.search||url.hash||
     url.hostname.endsWith('.')||!url.hostname.includes('.')||!/^[-.a-z0-9]+$/iu.test(url.hostname)||isIP(url.hostname)||blocked.test(url.hostname)) {
    throw err('EXTENSION_ENDPOINT','Допускается публичный домен HTTPS на порту 443 без ключей, query и фрагмента в URL.');
  }
  if (/%(?:00|0a|0d|2f|5c)/iu.test(url.pathname)||url.pathname.length>768) throw err('EXTENSION_ENDPOINT','Недопустимый путь endpoint.');
  return url;
}

const permissions=new Set(['ask','auto','deny']);
const scopes=new Set(['all','models','chat','project']);
const safeText=(value,max)=>typeof value==='string'?value.trim().slice(0,max):'';
const numeric=(value,fallback,min,max)=>{
  const number=value??fallback;
  if(!Number.isInteger(number)||number<min||number>max) throw err('EXTENSION_LIMIT','Числовое ограничение вне допустимого диапазона.');
  return number;
};
export function configuration(raw) {
  if (!object(raw)||raw.type!=='http') throw err('EXTENSION_CONFIG','Поддерживается конфигурация HTTP API.');
  const title=safeText(raw.title,120), description=safeText(raw.description,1400), instruction=safeText(raw.instruction,1600);
  if(!title||!description) throw err('EXTENSION_CONFIG','Заполните название и описание.');
  const {schema,parse}=compileExtensionSchema(raw.schema);
  const input=raw.connection||{};
  const url=endpointUrl(input.url);
  const domains=[...new Set((Array.isArray(input.domains)?input.domains:[]).map(name=>String(name).toLowerCase()))];
  if (domains.length!==1||domains[0]!==url.hostname) throw err('EXTENSION_ENDPOINT','Разрешённый домен должен точно совпадать с доменом endpoint.');
  const method=input.method||'GET', format=input.format||'json';
  if(!['GET','POST'].includes(method)||!['json','text'].includes(format)) throw err('EXTENSION_CONFIG','Выберите GET или POST и один из форматов ответа.');
  const auth=input.auth||'none', authHeader=auth==='header'?String(input.authHeader||'').toLowerCase():'';
  if(!['none','bearer','header'].includes(auth)||(auth==='header'&&!secretHeaders.has(authHeader))) throw err('EXTENSION_CONFIG','Выберите поддерживаемый заголовок ключа.');
  const fixed={};
  if(input.headers!==undefined&&!object(input.headers)) throw err('EXTENSION_CONFIG','Ожидается объект заголовков.');
  for(const [name,value] of Object.entries(input.headers||{})){
    const key=name.toLowerCase();
    if(!header.test(key)||privateHeader.test(key)||typeof value!=='string'||value.length>160||!/^[-\x20-\x7e]+$/u.test(value)) {
      throw err('EXTENSION_HEADER','В конфигурации допустимы только разрешённые публичные заголовки.');
    }
    fixed[key]=value;
  }
  const bindings={};
  if(input.bindings!==undefined&&!object(input.bindings)) throw err('EXTENSION_CONFIG','Ожидается объект привязок полей.');
  for (const [arg,target] of Object.entries(input.bindings||{})) {
    if(!Object.hasOwn(schema.properties||{},arg)||!object(target)||!['query','body','header'].includes(target.in)||
       !keys.test(target.name||'')||sensitiveField.test(target.name)||unsafeKeys.has(target.name)) {
      throw err('EXTENSION_BINDING','Каждая привязка должна указывать объявленное поле и допустимое имя назначения.');
    }
    const scalar=!['object','array'].includes(schema.properties[arg].type);
    if ((target.in==='body'&&method!=='POST')||(target.in!=='body'&&!scalar)||
        (target.in==='header'&&(!header.test(target.name)||privateHeader.test(target.name)||Object.hasOwn(fixed,target.name)))) {
      throw err('EXTENSION_BINDING','Недопустимое назначение аргумента для выбранного метода.');
    }
    if(Object.values(bindings).some(existing=>existing.in===target.in&&existing.name===target.name)) throw err('EXTENSION_BINDING','Дублирование привязки.');
    bindings[arg]={in:target.in,name:target.name};
  }
  const permission=raw.permission||'ask';
  const scope=raw.scope||{kind:'all',values:[]};
  if(!permissions.has(permission)||!scopes.has(scope.kind)) throw err('EXTENSION_PERMISSION','Недопустимый режим или область доступа.');
  const values=[...new Set(Array.isArray(scope.values)?scope.values:[])];
  if(values.length>20||values.some(value=>typeof value!=='string'||!/^[\w.:/@-]{1,150}$/u.test(value))||
     (scope.kind==='all'?values.length:(scope.kind==='models'?!values.length:values.length!==1))) {
    throw err('EXTENSION_SCOPE','Укажите значения для выбранной области доступа.');
  }
  const effect=raw.effect==='read'?'read':'change';
  if((effect!=='read'||method==='POST')&&permission==='auto') throw err('EXTENSION_PERMISSION','POST и потенциально изменяющие операции требуют подтверждения.');
  return {parse,config:{type:'http',title,description,instruction,schema,scope:{kind:scope.kind,values},permission,effect,
    enabled:raw.enabled===true,connection:{url:url.href,method,domains,format,auth,authHeader,headers:fixed,bindings,
      timeoutMs:numeric(input.timeoutMs,8000,250,25000),maxBytes:numeric(input.maxBytes,16384,256,65536)}}};
}

export function makeHttpRequest(config,args) {
  const {connection}=config;
  const url=endpointUrl(connection.url);
  const headers={...connection.headers};
  const body={};
  for(const [key,value] of Object.entries(args)){
    const binding=connection.bindings[key];
    if (!binding) continue;
    if(binding.in==='body') body[binding.name]=value;
    else if(binding.in==='query') url.searchParams.set(binding.name,String(value));
    else {
      if(!/^[\x20-\x7e]{1,250}$/u.test(String(value))) throw err('EXTENSION_HEADER','Недопустимое значение заголовка.');
      headers[binding.name]=String(value);
    }
  }
  if(url.href.length>2500) throw err('EXTENSION_LIMIT','Слишком длинный адрес запроса.');
  return {url,method:connection.method,headers,body:connection.method==='POST'?JSON.stringify(body):undefined};
}

const denied=new BlockList();
for (const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],
  ['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]]) denied.addSubnet(ip,bits,'ipv4');
denied.addAddress('168.63.129.16','ipv4');

export async function resolvePublicAddress(host,signal,resolve=lookup) {
  signal.throwIfAborted();
  let abort;
  const cancelled=new Promise((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});});
  let rows;
  try { rows=await Promise.race([resolve(host,{all:true,family:4}),cancelled]); }
  catch {if(signal.aborted)throw signal.reason;throw err('EXTENSION_DNS','Не удалось разрешить публичный домен.');}
  finally {signal.removeEventListener('abort',abort);}
  if (!rows.length||rows.length>32||rows.some(row=>row.family!==4||isIP(row.address)!==4||denied.check(row.address,'ipv4'))) {
    throw err('EXTENSION_ADDRESS_BLOCKED','DNS вернул недопустимый или внутренний адрес.');
  }
  signal.throwIfAborted();
  return rows[0].address;
}

function withoutSecrets(value,secrets) {
  const variants=secrets.filter(Boolean).flatMap(secret=>[secret,encodeURIComponent(secret),Buffer.from(secret).toString('base64'),
    Buffer.from(secret).toString('base64url')]).sort((a,b)=>b.length-a.length);
  const clean=text=>variants.reduce((result,secret)=>result.replaceAll(secret,'[скрыто]'),String(text));
  function visit(data,depth=0) {
    if(depth>14) return null;
    if(typeof data==='string') return clean(data);
    if(Array.isArray(data)) return data.map(value=>visit(value,depth+1));
    if (object(data)) return Object.fromEntries(Object.entries(data).filter(([key])=>!unsafeKeys.has(key)&&!sensitiveField.test(key))
      .map(([key,value])=>[clean(key),visit(value,depth+1)]));
    if(typeof data==='number'&&clean(data)!==String(data)) return '[скрыто]';
    return data;
  }
  return visit(value);
}
export function requestContainsSecret(spec,secrets) {
  const data={url:spec.url.href,headers:spec.headers,body:spec.body};
  return JSON.stringify(withoutSecrets(data,secrets))!==JSON.stringify(data);
}

export function containsPrivateFields(value) {
  if (Array.isArray(value)) return value.some(containsPrivateFields);
  return object(value)&&Object.entries(value).some(([key,child])=>sensitiveField.test(key)||containsPrivateFields(child));
}

export async function executeHttp(config,spec,{secret,redactSecrets=[],signal,resolve,transport=request}) {
  const timer=AbortSignal.timeout(config.connection.timeoutMs);
  const combined=signal?AbortSignal.any([signal,timer]):timer;
  const started=performance.now();
  try {
    const expected=endpointUrl(config.connection.url);
    if (spec.url.origin!==expected.origin||spec.url.pathname!==expected.pathname||spec.method!==config.connection.method) {
      throw err('EXTENSION_ENDPOINT','Адрес и метод должны совпадать с настройкой инструмента.');
    }
    const address=await resolvePublicAddress(spec.url.hostname,combined,resolve);
    const headers={'accept-encoding':'identity',...spec.headers,...(spec.body!==undefined?{'content-type':'application/json','content-length':Buffer.byteLength(spec.body)}:{})};
    if(secret) headers[config.connection.auth==='bearer'?'authorization':config.connection.authHeader]=config.connection.auth==='bearer'?'Bearer '+secret:secret;
    const response=await new Promise((finish,reject)=>{
      const outgoing=transport(spec.url,{method:spec.method,headers,signal:combined,agent:false,family:4,rejectUnauthorized:true,
        lookup(_host,options,callback){if(options.all)callback(null,[{address,family:4}]);else callback(null,address,4);}
      }, incoming=>{
        const status=incoming.statusCode;
        incoming.on('error',reject);
        const refuse=(code,message)=>{incoming.destroy();reject(err(code,message));};
        if(status>=300&&status<400) return refuse('EXTENSION_REDIRECT','Перенаправления HTTP запрещены.');
        if(status<200||status>=300) return refuse('EXTENSION_HTTP_'+status,'Внешний API вернул HTTP '+status+'.');
        if(String(incoming.headers['content-encoding']||'identity').toLowerCase()!=='identity') return refuse('EXTENSION_FORMAT','Сжатые ответы не принимаются.');
        const type=String(incoming.headers['content-type']||'').split(';')[0].trim().toLowerCase();
        const wanted=config.connection.format;
        if (type&&!(wanted==='json'?/^(?:application\/json|application\/[a-z0-9.-]+\+json)$/u.test(type):type.startsWith('text/'))) {
          return refuse('EXTENSION_FORMAT','Ответ имеет неподдерживаемый тип содержимого.');
        }
        let size=0;
        const chunks=[];
        incoming.on('data',chunk=>{
          if((size+=chunk.length)>config.connection.maxBytes) refuse('EXTENSION_RESPONSE_LIMIT','Ответ превысил установленный лимит.');
          else chunks.push(chunk);
        });
        incoming.on('aborted',()=>reject(err('EXTENSION_NETWORK','Соединение с внешним API прервалось.')));
        incoming.on('end',()=>finish({status,text:Buffer.concat(chunks).toString('utf8')}));
      });
      outgoing.on('error',reject);
      outgoing.end(spec.body);
    });
    let value=response.text;
    if(config.connection.format==='json') {
      try {value=JSON.parse(value);} catch {throw err('EXTENSION_FORMAT','Внешний API вернул некорректный JSON.');}
    }
    return {status:response.status,durationMs:Math.round(performance.now()-started),data:withoutSecrets(value,[secret,...redactSecrets])};
  } catch(error) {
    if(signal?.aborted) throw err('TOOL_CANCELLED','Внешний вызов отменён.');
    if(timer.aborted) throw err('EXTENSION_TIMEOUT','Истекло время внешнего запроса.');
    if(error.code?.startsWith('EXTENSION_')) throw error;
    throw err('EXTENSION_NETWORK','Не удалось выполнить HTTPS-запрос.');
  }
}
