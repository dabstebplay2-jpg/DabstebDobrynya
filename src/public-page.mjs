import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import {BlockList, isIP} from 'node:net';
import {gunzipSync, inflateSync, brotliDecompressSync} from 'node:zlib';

const denied = new BlockList();
for (const [ip,prefix] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]
]) denied.addSubnet(ip,prefix,'ipv4');
for (const [ip,prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])
  denied.addSubnet(ip,prefix,'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::',3,'ipv6');

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family===4) return !denied.check(address,'ipv4');
  return family===6 && globalV6.check(address,'ipv6') && !denied.check(address,'ipv6') && !address.includes('%');
}

export function publicPageLocation(raw) {
  const url = new URL(raw);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password)
    throw Error('Недопустимый адрес страницы.');
  const host=url.hostname.replace(/^\[|\]$/g,'').replace(/\.$/u,'');
  if (url.port || isIP(host) || !host.includes('.') || /\.(?:localhost|local|internal|lan|test|home\.arpa)$/iu.test(host))
    throw Error('Локальные адреса и нестандартные порты не открываются.');
  url.hostname=host;
  return url;
}

async function resolvePage(host, lookup, signal) {
  signal.throwIfAborted();
  const resolved=await new Promise((resolve,reject)=>{
    const stop=()=>reject(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
    Promise.resolve().then(()=>lookup(host,{all:true,verbatim:true})).then(resolve,reject)
      .finally(()=>signal.removeEventListener('abort',stop));
  });
  signal.throwIfAborted();
  if (!Array.isArray(resolved) || !resolved.length || resolved.some(row=>!isPublicAddress(row.address) || isIP(row.address)!==row.family))
    throw Error('Недопустимый DNS-адрес страницы.');
  return resolved.find(row=>row.family===4) || resolved[0];
}

function pinnedAddressMatches(address, record) {
  const family=record.family===4?'ipv4':'ipv6';
  if (record.family===4 && address?.toLowerCase().startsWith('::ffff:')) {
    const mapped = new BlockList();
    mapped.addAddress(record.address, 'ipv4');
    return mapped.check(address,'ipv6');
  }
  if (!address || !isPublicAddress(address) || isIP(address)!==record.family) return false;
  const allowed=new BlockList();
  allowed.addAddress(record.address,family);
  return allowed.check(address,family);
}

function getPage(url, record, signal, transport) {
  return new Promise((resolve,reject) => {
    const {address,family}=record;
    const request=transport(url,{
      signal, timeout:7000, family, agent:false,
      lookup(_host,options,callback) {
        if (options.all) callback(null,[{address,family}]);
        else callback(null,address,family);
      },
      headers:{'User-Agent':'Mozilla/5.0 (compatible; DD; local research)',
        Accept:'text/html,application/xhtml+xml,text/plain;q=0.8','Accept-Encoding':'gzip, deflate, br'}
    }, response=>{
      if (!pinnedAddressMatches(response.socket?.remoteAddress,record)) {
        request.destroy(Error('Адрес соединения отличается от проверенного DNS-адреса.'));
        return;
      }
      const status=response.statusCode;
      const headers=response.headers;
      if ([301,302,303,307,308].includes(status)) {
        response.destroy();
        if (!headers.location) reject(Error('Перенаправление без адреса.'));
        else resolve({location:headers.location});
        return;
      }
      if (status!==200) {
        response.destroy();
        reject(Object.assign(Error('HTTP '+status),{unavailable:true,code:'PAGE_HTTP_'+status}));
        return;
      }
      const type=String(headers['content-type'] || '').toLowerCase();
      if (!/^(?:text\/(?:html|plain)|application\/xhtml\+xml)(?:\s*;|$)/u.test(type)) {
        response.destroy();
        reject(Object.assign(Error('Страница не текстовая.'),{code:'PAGE_CONTENT_TYPE'}));
        return;
      }
      const max=850_000;
      if (Number(headers['content-length'])>max) {
        request.destroy(Object.assign(Error('Страница слишком большая.'),{code:'PAGE_SIZE'}));
        return;
      }
      let size=0;
      const chunks=[];
      response.on('data',chunk=>{
        size+=chunk.length;
        if (size>max) request.destroy(Object.assign(Error('Страница слишком большая.'),{code:'PAGE_SIZE'}));
        else chunks.push(chunk);
      });
      response.on('end',()=>{
        try {
          signal.throwIfAborted();
          let buffer=Buffer.concat(chunks);
          const coding=String(headers['content-encoding']||'').toLowerCase();
          const decompress={gzip:gunzipSync,deflate:inflateSync,br:brotliDecompressSync};
          if (Object.hasOwn(decompress,coding)) buffer=decompress[coding](buffer,{maxOutputLength:1_700_000});
          else if (coding && coding!=='identity') throw Error('Неизвестное сжатие.');
          const charset=type.match(/charset\s*=\s*["']?([\w-]+)/u)?.[1] ||
            buffer.subarray(0,2048).toString('latin1').match(/<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/iu)?.[1] || 'utf-8';
          let decoder;
          try {decoder=new TextDecoder(charset);}
          catch {decoder=new TextDecoder();}
          resolve({body:decoder.decode(buffer),type,finalUrl:url.href});
        } catch(error) {
          if(error?.code==='ERR_BUFFER_TOO_LARGE')error.code='PAGE_SIZE';
          reject(error);
        }
      });
      response.on('error',reject);
    });
    request.on('socket',socket=>{
      socket.once('connect',()=>{
        if (!pinnedAddressMatches(socket.remoteAddress,record))
          request.destroy(Error('Адрес соединения отличается от проверенного DNS-адреса.'));
      });
    });
    request.on('timeout',()=>request.destroy(Error('Тайм-аут чтения страницы.')));
    request.on('error',reject);
  });
}

export function createPublicPageFetcher({lookup=dns.lookup, transport=(url,...args)=>(url.protocol==='https:'?https:http).get(url,...args)}={}) {
  return async function fetchPublicPage(address, signal) {
    const timeout=AbortSignal.timeout(8000);
    const combined=signal ? AbortSignal.any([signal,timeout]) : timeout;
    let url=publicPageLocation(address);
    for (let redirects=0; redirects<=2; redirects++) {
      combined.throwIfAborted();
      const record=await resolvePage(url.hostname,lookup,combined);
      const page=await getPage(url,record,combined,transport);
      if (!page.location) return page;
      url=publicPageLocation(new URL(page.location,url));
    }
    throw Error('Слишком много перенаправлений.');
  };
}

export const fetchPublicPage=createPublicPageFetcher();
