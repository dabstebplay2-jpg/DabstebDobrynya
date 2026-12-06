import {createHash, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {open, readFile, realpath, rename, unlink} from 'node:fs/promises';
import {createServer} from 'node:net';
import {dirname} from 'node:path';

export const chatLimit = 500;
export const chatRequestLimit = 45_000_000;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 80;
const validToken = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');
const problem = (message, status = 400, code = 'CHAT_STORAGE_INPUT', chatId) =>
  Object.assign(new Error(message), {status, code, chatId});
const conflict = id => problem('Диалог изменён или удалён в другой вкладке. Сохраните нужный текст перед обновлением страницы.', 409, 'CHAT_CONFLICT', id);
const writers=new WeakMap();
export const isChatWriter=(claim,path)=>{
  const held=writers.get(claim);
  return held?.path===path&&held.listener.listening&&!held.closing;
};
export async function withChatWriter(claim,path,work) {
  if(!isChatWriter(claim,path))throw Object.assign(Error('Владелец каталога недоступен.'),{code:'TASK_STORAGE_READ_ONLY',status:503});
  const held=writers.get(claim);
  held.writes++;
  try {return await work();}
  finally {
    if(--held.writes===0)held.drained?.();
  }
}

function loadRecords(saved) {
  const rows = Array.isArray(saved)
    ? saved.map(chat => ({id:chat?.id, revision:digest(JSON.stringify(chat)), chat}))
    : saved?.version === 1 && Array.isArray(saved.records) ? saved.records : null;
  if (!rows) throw new Error('Неподдерживаемый формат chats.json.');
  const records = new Map();
  for (const row of rows) {
    if (!object(row) || !validId(row.id) || !validToken(row.revision) || records.has(row.id) ||
        (row.chat !== null && (!object(row.chat) || row.chat.id !== row.id)) ||
        (row.receipt !== undefined && (!validToken(row.receipt?.id) || !validToken(row.receipt?.digest)))) {
      throw new Error('Некорректная запись в chats.json.');
    }
    records.set(row.id, row);
  }
  return records;
}

// An OS-owned local IPC address is released even when the process is killed.
export async function claimChatWriter(directory) {
  const [major,minor] = process.versions.node.split('.').map(Number);
  const windows = process.platform === 'win32';
  const linux = process.platform === 'linux' && (major > 20 || major === 20 && minor >= 8);
  if (!windows && !linux) return;
  const path = await realpath(directory);
  const namespace = 'dd-chat-storage-' + digest(windows ? path.toLowerCase() : path);
  const address = windows ? '\\\\.\\pipe\\' + namespace : '\0' + namespace;
  const listener = createServer(socket => socket.destroy());
  try {
    listener.listen({path:address,exclusive:true});
    await once(listener,'listening');
    listener.unref();
    const held={path,listener,writes:0};
    const claim={close:()=>held.closing||=(async()=>{
      if(held.writes)await new Promise(resolve=>{held.drained=resolve;});
      await new Promise(resolve=>listener.close(resolve));
    })()};
    writers.set(claim,held);
    return Object.freeze(claim);
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      throw new Error('Каталог данных DD уже открыт другим экземпляром.',{cause:error});
    }
    throw error;
  }
}

export async function readChatSnapshot(path) {
  try {
    return JSON.parse(await readFile(path,'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

// The temp file is never read as history. Only a successful replacement publishes a snapshot.
export async function writeChatSnapshot(path, rows) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  let file;
  let created = false;
  try {
    file = await open(temporary,'wx',0o600);
    created = true;
    await file.writeFile('{"version":1,"records":[\n');
    let separator = '';
    for (const row of rows) {
      await file.writeFile(separator + JSON.stringify(row));
      separator = ',\n';
    }
    await file.writeFile('\n]}\n');
    await file.sync();
    await file.close();
    file = undefined;
    await rename(temporary,path);
  } catch (error) {
    await file?.close().catch(() => {});
    if (created) await unlink(temporary).catch(() => {});
    const full = error.code === 'ENOSPC' || error.code === 'EDQUOT';
    throw problem(full ? 'Недостаточно места для сохранения диалогов.' : 'Не удалось сохранить диалоги на диск.',
      full ? 507 : 503, full ? 'CHAT_STORAGE_FULL' : 'CHAT_STORAGE_IO');
  }

  // The replacement is already visible. A directory flush is extra protection where supported.
  if (process.platform !== 'win32') {
    let directory;
    try {
      directory = await open(dirname(path),'r');
      await directory.sync();
    } catch (error) {
      console.warn('Chat snapshot directory sync:', error.code || error.name);
    } finally {
      await directory?.close().catch(() => {});
    }
  }
}

export function createChatStore(saved, {persist, normalize, onCommitted}) {
  let records = loadRecords(saved);
  const liveRows = rows => [...rows.values()].filter(row => row.chat !== null);
  let live = liveRows(records);
  let queue = Promise.resolve();

  function transact(operations) {
    const task = queue.catch(() => {}).then(async () => {
      const changes = operations();
      const next = new Map(records);
      const acknowledged = [];
      const seen = new Set();
      for (const item of changes) {
        const {id, baseRevision, operationId, chat} = item;
        if (seen.has(id)) throw problem('Диалог указан в операции несколько раз.');
        seen.add(id);
        const previous = records.get(id);
        if (item.legacy && previous?.chat && JSON.stringify(normalize(previous.chat)) === JSON.stringify(chat)) continue;

        const fingerprint = operationId && digest(JSON.stringify([baseRevision, chat]));
        if (operationId && previous?.receipt?.id === operationId) {
          if (previous.receipt.digest !== fingerprint) {
            throw problem('Идентификатор уже использован для другой записи.',409,'CHAT_OPERATION_REUSED',id);
          }
          acknowledged.push([id,previous.revision]);
          continue;
        }
        if (previous?.chat === null || (previous?.revision ?? null) !== baseRevision || (!previous && chat === null)) {
          throw conflict(id);
        }
        const revision = randomUUID();
        next.set(id,{
          id, revision, chat:chat === null || item.legacy ? chat : normalize(chat),
          ...(operationId ? {receipt:{id:operationId,digest:fingerprint}} : {})
        });
        acknowledged.push([id,revision]);
      }

      if (acknowledged.some(([id,revision]) => records.get(id)?.revision !== revision)) {
        const nextLive = liveRows(next);
        if (nextLive.length > Math.max(chatLimit,live.length)) throw problem('Достигнут лимит сохранённых диалогов.');
        await persist(next.values());
        records = next;
        live = nextLive;
        onCommitted?.(nextLive.map(row => row.chat));
      }
      return {ok:true, count:live.length, revisions:Object.fromEntries(acknowledged)};
    });
    queue = task;
    return task;
  }

  return {
    snapshot() {
      return {
        chats:live.map(row => row.chat),
        revisions:Object.fromEntries(live.map(row => [row.id,row.revision])),
        canImportLegacy:records.size === 0
      };
    },
    patch(input) {
      return transact(() => {
        if (!Array.isArray(input?.operations) || !input.operations.length || input.operations.length > chatLimit) {
          throw problem('Некорректный набор операций с диалогами.');
        }
        for (const operation of input.operations) {
          if (!object(operation) || !validId(operation.id) || !validToken(operation.operationId) ||
              (operation.baseRevision !== null && !validToken(operation.baseRevision)) ||
              (operation.chat !== null && (!object(operation.chat) || operation.chat.id !== operation.id))) {
            throw problem('Некорректная операция с диалогом.');
          }
        }
        return input.operations;
      });
    },
    upsertLegacy(input) {
      return transact(() => {
        if (!Array.isArray(input?.chats) || input.chats.length > chatLimit ||
            (input.revisions !== undefined && !object(input.revisions))) {
          throw problem('Некорректная история чатов.');
        }
        return input.chats.map(chat => {
          if (!object(chat) || !validId(chat.id)) throw problem('Некорректный идентификатор диалога.');
          const baseRevision = Object.hasOwn(input.revisions ?? {},chat.id) ? input.revisions[chat.id] : null;
          if (baseRevision !== null && !validToken(baseRevision)) throw problem('Некорректная ревизия диалога.');
          return {id:chat.id, baseRevision, chat:normalize(chat), legacy:true};
        });
      });
    }
  };
}
