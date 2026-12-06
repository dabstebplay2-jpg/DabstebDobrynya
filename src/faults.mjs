export function safeDiagnostic(value, secrets = []) {
  let text = String(value || '').slice(0,6000);
  for (const secret of secrets.filter(Boolean).sort((a,b)=>b.length-a.length)) text = text.replaceAll(secret,'[скрыто]');
  return text.replace(/\bBearer\s+[^\s,;]+/gi,'Bearer [скрыто]')
    .replace(/([?&](?:api[_-]?key|key|token|access_token|password)=)[^&#\s]+/gi,'$1[скрыто]')
    .replace(/((?:x-(?:goog-)?api-key|api[_-]?key|authorization)\s*["']?\s*[:=]\s*["']?)[^\s"',;]+/gi,'$1[скрыто]')
    .slice(0,1000);
}

export function faultPacket(error, {adapter, secrets = []} = {}) {
  const detail = safeDiagnostic(error?.detail||error?.message,secrets);
  let category = error?.type;
  if (!category) {
    if (error?.code==='RESOURCE_GUARD') category='resources';
    else if (error?.name==='TimeoutError') category='timeout';
    else if (adapter==='ollama' && /\b(?:CUDA|CUBLAS|HIPBLAS|GPU|VRAM)\b|out of device memory/i.test(detail)) category='gpu';
    else if (error?.upstreamStatus) category=adapter==='ollama'?'ollama':'provider';
    else category='server';
  }
  const status = error?.upstreamStatus;
  const label = adapter==='ollama'?'Ollama':adapter==='llamacpp'?'llama.cpp':'API-провайдер';
  const messages = {
    reasoning:'Провайдер отклонил режим мышления. Измените настройку и отправьте сообщение снова.',
    network:'Не удалось подключиться к '+label+'.',
    interrupted:label+' прервал генерацию. Сохранённую часть ответа можно перечитать или повторить запрос.',
    protocol:label+' вернул ответ в несовместимом формате. Сохранённый текст доступен в истории.',
    timeout:'Модель не успела завершить ответ. Повторите запрос или выберите другую модель.',
    gpu:'Ollama не смогла запустить или продолжить расчёт на GPU. Повторите запрос или выберите другую модель.',
    ollama:'Ollama не смогла завершить ответ. Вы можете повторить запрос.',
    provider:status===401 || status===403 ? label+' отклонил доступ. Проверьте ключ и разрешения модели.' :
      status===429 ? label+' ограничил частоту запросов. Повторите позже.' : label+' не смог завершить ответ.',
    search:'Поиск временно недоступен.',
    server:'Сервер DD не смог обработать запрос.'
  };
  const storeCode=/^(?:CONFIG_STORAGE_UNAVAILABLE|ENGINE_CATALOG_FAILED|EXTENSION_STORAGE|STORE_UNAVAILABLE|CHAT_STORAGE_UNAVAILABLE|TASK_(?:STORAGE_[A-Z_]+|COMMAND_CONFLICT|REVISION_CONFLICT|COMMIT_UNCERTAIN|SOURCE_UNVERIFIED))$/u.test(error?.code||'');
  const text = storeCode || error?.status>=400 && error.status<500 ? safeDiagnostic(error.message,secrets) : messages[category]||messages.server;
  return { type:'error',category,text,...(detail&&detail!==text?{detail}:{}),...(status?{status}:{}) ,...(storeCode||typeof error?.code==='string'&&/^(?:MODEL_REASONING_[A-Z_]+|RESOURCE_GUARD)$/.test(error.code)?{code:error.code}:{}) };
}
