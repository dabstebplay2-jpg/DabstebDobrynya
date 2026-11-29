// Scope restrictions apply only to an explicit request to reuse the available materials.
export function useSavedEvidenceOnly(text) {
  return /(?:ответь|подведи итог|проверь|сформулируй)[\s\S]{0,70}(?:по|на основе|с уч[её]том)\s+(?:(?:уже\s+)?(?:полученн|собранн|сохран[её]нн|прочитанн|имеющ)\p{L}*|этим|этих)\s+(?:источник|материал|данн)\p{L}*/iu.test(text) ||
    /(?:\b(?:answer|respond|summarize|verify|check|finish)\b)[\s\S]{0,70}\b(?:from|against|using|based on)\s+(?:the\s+)?(?:saved|existing|collected|retrieved|already (?:read|found))\s+(?:sources?|evidence|materials?)\b/iu.test(text) ||
    /^(?:пожалуйста[,. ]+)?(?:заверши (?:веб-)?поиск|останови (?:веб-)?поиск|больше не ищи|stop searching)(?![\p{L}\p{N}_])/iu.test(text.trim());
}

export function canFinalizeProviderFailure(error) {
  if(error?.taskReason||error?.unsupportedTools)return false;
  const status=error?.upstreamStatus;
  if(status===401||status===403||status===429)return false;
  return ['network','interrupted','protocol'].includes(error?.type)||status===408||status>=500||
    (status===400||status===422)&&/reasoning_content|tool.call.id|tool.result|tool_use_id|tool messages?|function.response/iu.test(error.message||'');
}
