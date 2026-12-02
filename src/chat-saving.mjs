export function createChatSaving({send, findChat, operationId, onRemoved}) {
  const versions = new Map();
  const dirty = new Map();
  const conflicts = new Map();
  let pending;
  let queue = Promise.resolve();

  function mark(id, remove = false) {
    if (!dirty.get(id)?.remove) dirty.set(id,{remove});
  }

  function acknowledge(id, draft, revision) {
    if (revision !== undefined) versions.set(id,revision);
    if (dirty.get(id) === draft) dirty.delete(id);
    if (draft.remove) onRemoved(id);
  }

  async function deliver() {
    try {
      const current = pending;
      const reply = await send(current.body).catch(error => {
        if (error instanceof TypeError || error instanceof SyntaxError) return send(current.body);
        throw error;
      });
      if (current.drafts.some(([id]) => !Object.hasOwn(reply.revisions ?? {},id))) {
        throw Error('Сервер не подтвердил ревизию сохранённого диалога.');
      }
      pending = undefined;
      for (const [id,draft] of current.drafts) acknowledge(id,draft,reply.revisions[id]);
      return true;
    } catch (error) {
      if (error.code === 'CHAT_CONFLICT' && pending?.drafts.some(([id]) => id === error.chatId)) {
        conflicts.set(error.chatId,error);
        pending = undefined;
        return false;
      }
      if (error.status >= 400 && error.status < 500) pending = undefined;
      throw error;
    }
  }

  function save(ids = [...dirty.keys()].filter(id => !conflicts.has(id))) {
    const requested = [...new Set(ids)];
    const task = queue.catch(() => {}).then(async () => {
      if (pending) await deliver();

      for (;;) {
        const operations = [];
        const drafts = [];
        for (const id of requested) {
          const draft = dirty.get(id);
          if (!draft || conflicts.has(id)) continue;
          const baseRevision = versions.get(id) ?? null;
          if (draft.remove && baseRevision === null) {
            acknowledge(id,draft);
            continue;
          }
          const chat = draft.remove ? null : findChat(id);
          if (chat === undefined) continue;
          operations.push({id,baseRevision,operationId:operationId(),chat});
          drafts.push([id,draft]);
        }
        if (!operations.length) break;
        pending = {drafts, body:JSON.stringify({operations})};
        if (await deliver()) break;
      }
      for (const id of requested) if (conflicts.has(id)) throw conflicts.get(id);
    });
    queue = task;
    return task;
  }

  return {
    load(revisions) {
      for (const [id,revision] of Object.entries(revisions)) versions.set(id,revision);
    },
    mark, save,
    isDeleting: id => dirty.get(id)?.remove === true
  };
}
