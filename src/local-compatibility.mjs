export const prismQuant = quant => ['PQ2_0','PQ1_0','PTQ1_0'].includes(quant);
export const formatFailure = /unsupported tensor|unknown model architecture|unsupported GGUF|unsupported model architecture/iu;

function inklingSupport(version) {
  const match=String(version||'').match(/(?:^|[\s:])v?(\d+)\.(\d+)\.(\d+)(?:\s|$|\()/u);
  return !!match && (Number(match[1])>1 || Number(match[1])===1 && Number(match[2])>=1);
}

export function modelCompatibility(meta={},engines={},observed={},failures={},ollamaRejected=false) {
  return ['llama','prism','ollama'].map(id=>{
    const engine=engines[id];
    let compatible=null, recommended=false, reason='Запуск этой модели не подтверждён.';
    if(failures[id] && failures[id]===engine?.hash || id==='ollama'&&ollamaRejected) {
      compatible=false;
      reason='Эта сборка отклонила формат при загрузке.';
    } else if(observed.tested===id && observed.engineHash && observed.engineHash===engine?.hash) {
      compatible=true;
      reason='На этой сборке модель запускалась.';
    } else if(prismQuant(meta.quantization)){
      if(id==='llama') {compatible=false;reason='Для этой упаковки требуется форк Prism ML.';}
      if(id==='prism') {recommended=true;reason='Prism ML поддерживает эту упаковку. Проверьте версию сборки.';}
      if(id==='ollama')reason='Поддержка этой упаковки в установленной Ollama не подтверждена.';
    } else if(meta.architecture==='inkling2_loop') {
      if(id==='llama') {
        recommended=true;
        reason=inklingSupport(engine?.version)?'В этой ветке заявлена поддержка Inkling 2. Загрузка файла не проверена.':
          'Поддержка Inkling 2 объявлена в официальной llama.cpp v1.1.0. Проверьте версию перед запуском.';
      } else reason='Нужна сборка с поддержкой inkling2_loop.';
    } else if(id==='llama')recommended=true;
    return {id,installed:engine?.installed??!!engine?.path,verified:!!engine?.hash&&!engine?.pending,
      version:engine?.version||null,compatible,recommended,reason};
  });
}
