import {test} from 'node:test';
import assert from 'node:assert/strict';
import {previewOrigins,previewPolicy} from '../src/preview.mjs';

test('preview admits referenced HTTPS origins and excludes mixed content and local addresses',()=>{
  const origins=previewOrigins([
    {content:'<link href="https://cdn.jsdelivr.net/theme.css"><script src="https://unpkg.com/three/index.js">'},
    {content:'{"imports":{"three":"https://unpkg.com/three/index.js"}}'},
    {content:'url(https://fonts.googleapis.com/css2?family=Test)'},
    {content:'http://cdn.jsdelivr.net/legacy https://localhost/file https://127.0.0.1/file https://127.1/file'},
    {content:'https://app.internal/url https://192.168.0.1/url https://999.999.999.999/url https://other.net:3000/api'},
    {content:'https://evil.net@localhost/ https://unpkg.com.evil.local/'}
  ]);
  assert.deepEqual(origins,[
    'https://cdn.jsdelivr.net','https://fonts.googleapis.com','https://fonts.gstatic.com','https://unpkg.com'
  ]);
});

test('preview CSP scopes local assets and CDN access, with the opaque sandbox intact',()=>{
  const origin='http://127.0.0.1:49160';
  const base=origin+'/preview/chat/project/signature/';
  const diagnosticUrl=origin+'/__dabi_preview.js';
  const ancestors=['http://127.0.0.1:3000','http://localhost:3000'];
  const origins=['https://unpkg.com'];
  const policy=previewPolicy({base,diagnosticUrl,ancestors,origins});
  const directives=new Map(policy.split('; ').map(rule=>{const [name,...values]=rule.split(' ');return [name,values];}));
  assert.deepEqual(directives.get('sandbox'),['allow-scripts']);
  assert.deepEqual(directives.get('frame-ancestors'),ancestors);
  assert.deepEqual(directives.get('connect-src'),[base,...origins]);
  assert.deepEqual(directives.get('script-src'),["'unsafe-inline'",diagnosticUrl,base,...origins]);
  for (const key of ['default-src','object-src','form-action','frame-src','base-uri']) {
    assert.deepEqual(directives.get(key),["'none'"]);
  }
});
