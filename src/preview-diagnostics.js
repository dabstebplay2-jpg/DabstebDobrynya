(() => {
  'use strict';
  if (window.parent===window || !document.currentScript) return;
  const {previewParents,previewCdn}=document.currentScript.dataset;
  const parents=(previewParents||'').split(' ').filter(Boolean);
  const cdn=new Set((previewCdn||'').split(' ').filter(Boolean));
  const scope=location.pathname.match(/^\/preview\/[^/]+\/[^/]+\/[a-f0-9]{64}\//)?.[0];
  const nativeFetch=window.fetch.bind(window);
  const post=window.parent.postMessage.bind(window.parent);
  const sent=new Set(), probed=new Set();
  const resolved=value=>{try {return new URL(value,document.baseURI);} catch {return null;}};
  function asset(value) {
    if (!value) return '';
    const url=resolved(value);
    if (url?.origin===location.origin && scope && url.pathname.startsWith(scope)) {
      return './'+url.pathname.slice(scope.length);
    }
    return url && /^https?:$/.test(url.protocol) ? url.origin+url.pathname : '';
  }
  function report(kind,text,url) {
    text=String(text||'').replace(/https?:\/\/[^\s<>"']+/g,value=>asset(value)||'URL').slice(0,360);
    url=asset(url).slice(0,260);
    const key=[kind,text,url].join('\n');
    if (sent.size>=24 || sent.has(key)) return;
    sent.add(key);
    for (const origin of parents) post({type:'dabi-preview-error',kind,text,url},origin);
  }
  async function diagnose(value,expectedType='') {
    const url=resolved(value);
    if (!url || probed.size>=6 || probed.has(url.href) ||
      !(cdn.has(url.origin) || scope&&url.origin===location.origin&&url.pathname.startsWith(scope))) return;
    probed.add(url.href);
    const options={method:'HEAD',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(3500)};
    try {
      const response=await nativeFetch(url,{...options,mode:'cors'});
      if (response.status>=400) report('http','HTTP '+response.status+' при проверке ресурса (HEAD).',url.href);
      else if (response.ok && expectedType) {
        const mime=response.headers.get('content-type')?.split(';')[0]?.trim()||'';
        const matches=expectedType==='js'?/(?:javascript|ecmascript|jscript|livescript)/i.test(mime):mime==='text/css';
        if (mime && !matches) {
          report('mime','Ответ на HEAD имеет Content-Type '+mime+'. Ожидался '+(expectedType==='js'?'JavaScript.':'CSS.'),url.href);
        }
      }
    } catch {
      if (options.signal.aborted) {
        report('network','Истекло время проверки ответа ресурса (HEAD).',url.href);
        return;
      }
      if (cdn.has(url.origin)) {
        try {
          const response=await nativeFetch(url,{...options,mode:'no-cors'});
          if (response.type==='opaque') {
            report('cors','Браузер получил ответ на HEAD. Политика CORS скрывает его статус и содержимое.',url.href);
            return;
          }
        } catch { /* Browser does not expose the underlying network or CORS failure. */ }
      }
      report('network','Браузер не предоставил ответ при проверке ресурса (HEAD). Сетевой код доступен в DevTools.',url.href);
    }
  }
  window.addEventListener('securitypolicyviolation',event=>{
    const target=asset(event.blockedURI);
    report('policy','Заблокировано правилом '+event.effectiveDirective+
      (target?'': ' · '+(event.blockedURI||'без URL')),target?event.blockedURI:'');
  });
  window.addEventListener('error',event=>{
    if (event instanceof ErrorEvent) {
      const message=event.message||'Исключение в коде страницы.';
      const kind=/webgl/i.test(message)?'webgl':'script';
      report(kind,message+(event.lineno?' · строка '+event.lineno:''),event.filename);
      const moduleUrl=message.match(/dynamically imported module:\s*(https?:\/\/\S+)/i)?.[1];
      if (moduleUrl) void diagnose(moduleUrl);
      return;
    }
    const element=event.target;
    const url=element?.currentSrc||element?.src||element?.href;
    if (typeof url==='string'&&url) {
      report('resource','Ошибка загрузки '+element.tagName.toLowerCase()+'.',url);
      const expected=element.tagName==='SCRIPT'&&element.type==='module'?'js':
        element.tagName==='LINK'&&element.rel==='stylesheet'?'css':'';
      void diagnose(url,expected);
    } else if (element?.tagName==='SCRIPT'&&element.type==='module') {
      report('resource','Встроенный ES-модуль или его зависимость не загрузились.');
      for (const map of document.querySelectorAll('script[type=importmap]')) {
        try {
          const config=JSON.parse(map.textContent);
          for (const target of Object.values(config.imports||{})) {
            if (typeof target==='string'&&!target.endsWith('/')) void diagnose(target);
          }
        } catch { report('script','Некорректный JSON в importmap.'); }
      }
    }
  },true);
  window.addEventListener('unhandledrejection',event=>{
    const message=String(event.reason?.message||event.reason||'Необработанное отклонение Promise.');
    const moduleUrl=message.match(/dynamically imported module:\s*(https?:\/\/\S+)/i)?.[1];
    report(/webgl/i.test(message)?'webgl':'script',message,moduleUrl);
    if (moduleUrl) void diagnose(moduleUrl);
  });
  window.addEventListener('webglcontextcreationerror',event=>{
    report('webgl',event.statusMessage||'Браузер не создал контекст WebGL.');
  },true);
  window.addEventListener('webglcontextlost',()=>report('webgl','Контекст WebGL потерян.'),true);
  if (window.PerformanceObserver) {
    try {
      const observer=new PerformanceObserver(list=>{
        for (const entry of list.getEntries()) {
          if (entry.responseStatus>=400) report('http','HTTP '+entry.responseStatus+' при загрузке ресурса.',entry.name);
        }
      });
      observer.observe({type:'resource',buffered:true});
    } catch { /* Resource timings may be unavailable. */ }
  }
})();
