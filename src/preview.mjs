import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {isIP} from 'node:net';
import {projectPath,validWorkspaceId,previewType} from './workspace.mjs';

const diagnosticPath='/__dabi_preview.js';
const cors = {'Access-Control-Allow-Origin':'null','X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer','Cache-Control':'no-store'};
const publicHttps = /https:\/\/[a-z\d.-]+(?::443)?(?=[/?#"'()\s<>;\x60]|$)/gi;
const privateSuffix = /(?:^|\.)(?:localhost|local|localdomain|internal|lan|home|home\.arpa|test|invalid|example|onion)$/i;

export function previewOrigins(files) {
  const origins=new Set();
  for (const {content} of files) {
    for (const [value] of content.matchAll(publicHttps)) {
      let url;
      try { url=new URL(value); } catch { continue; }
      const host=url.hostname;
      if (!/^[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(host)||isIP(host)||privateSuffix.test(host)) continue;
      origins.add(url.origin);
    }
  }
  if (origins.has('https://fonts.googleapis.com')) origins.add('https://fonts.gstatic.com');
  return [...origins].sort().slice(0,32);
}

export function previewPolicy({base,origins,ancestors,diagnosticUrl}) {
  const resources=[base,...origins].join(' ');
  return [
    "default-src 'none'", "sandbox allow-scripts", 'frame-ancestors '+ancestors.join(' '),
    "form-action 'none'", "base-uri 'none'", "object-src 'none'", "frame-src 'none'",
    'connect-src '+resources,
    "script-src 'unsafe-inline' "+diagnosticUrl+' '+resources,
    "style-src 'unsafe-inline' "+resources,
    'img-src data: blob: '+resources, 'font-src data: '+resources, 'media-src data: blob: '+resources,
    'worker-src blob:'
  ].join('; ');
}

function documentWithDiagnostics(source,diagnosticUrl,ancestors,origins) {
  // Keep the doctype ahead of scripts so that regular documents still use standards mode.
  const prelude=source.match(/^(?:\uFEFF|[\t\n\f\r ]|<!--[\s\S]*?-->)*(?:<!doctype[^>]*>)?/i)?.[0].length||0;
  const script='<script src="'+diagnosticUrl+'" data-preview-parents="'+ancestors.join(' ')+
    '" data-preview-cdn="'+origins.join(' ')+'"></script>';
  return source.slice(0,prelude)+script+source.slice(prelude);
}

export async function startPreview({host,appPort,projectFor}) {
  const secret=randomBytes(32), originsCache=new WeakMap();
  const ancestors=['http://'+host+':'+appPort,'http://localhost:'+appPort];
  const diagnostics=await readFile(new URL('./preview-diagnostics.js',import.meta.url));
  const tokenFor=(chatId,projectId)=>createHmac('sha256',secret).update(chatId+'/'+projectId).digest('hex');
  let origin;
  function basePath(project) {
    return '/preview/'+project.chatId+'/'+project.id+'/'+tokenFor(project.chatId,project.id)+'/';
  }
  function url(project,file='') {
    return origin+basePath(project)+(file?projectPath(file).split('/').map(encodeURIComponent).join('/'):
      '?v='+encodeURIComponent(project.version));
  }
  const missing=res=>{
    res.writeHead(404,{...cors,'Content-Type':'text/plain; charset=utf-8'});
    res.end('Файл предпросмотра не найден.');
  };
  const server=createServer((req,res)=>{
    if ('http://'+req.headers.host!==origin || !req.url?.startsWith('/')) return missing(res);
    if (!['GET','HEAD'].includes(req.method)) {
      res.writeHead(405,{...cors,Allow:'GET, HEAD'});return res.end();
    }
    let address;
    try { address=new URL(req.url,origin); } catch { return missing(res); }
    if (address.origin!==origin) return missing(res);
    if (address.pathname===diagnosticPath) {
      res.writeHead(200,{...cors,'Content-Type':'text/javascript; charset=utf-8',
        'Content-Security-Policy':"default-src 'none'; sandbox"});
      return res.end(diagnostics);
    }
    const [,prefix,chatId,projectId,token,...parts]=address.pathname.split('/');
    if (prefix!=='preview'||!validWorkspaceId(chatId)||!validWorkspaceId(projectId)||!token||!/^[a-f0-9]{64}$/.test(token)||
      !timingSafeEqual(Buffer.from(token),Buffer.from(tokenFor(chatId,projectId)))) return missing(res);
    let project,file;
    try {
      project=projectFor(chatId,projectId);
      const name=parts.every(part=>!part)?'index.html':projectPath(parts.map(part=>decodeURIComponent(part)).join('/'));
      file=project.files.find(item=>item.path===name);
    } catch { return missing(res); }
    if (!file) return missing(res);
    const type=previewType(file.path);
    if (!originsCache.has(project)) originsCache.set(project,previewOrigins(project.files));
    const origins=originsCache.get(project);
    const diagnosticUrl=origin+diagnosticPath;
    res.writeHead(200,{...cors,'Content-Type':type+'; charset=utf-8',
      'Content-Security-Policy':previewPolicy({base:origin+basePath(project),origins,ancestors,diagnosticUrl}),
      'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'});
    return res.end(type==='text/html'?documentWithDiagnostics(file.content,diagnosticUrl,ancestors,origins):file.content);
  });
  server.listen(0,host);
  await once(server,'listening');
  // Tests and other local instances may choose an app port in the ephemeral range.
  if (server.address().port===appPort) {
    await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    return startPreview({host,appPort,projectFor});
  }
  origin='http://'+host+':'+server.address().port;
  return {origin,url};
}
