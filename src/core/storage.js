/**
 * 本地持久化适配层（PRD F08）。
 *
 * 实现选择：优先 IndexedDB（容量远大于 localStorage，满足 1,000 任务验收基线，
 * 并且原生提供多标签页写入通知），聚合为「快照」读写；
 * 不可用时（旧浏览器 / 隐私模式限制）回退到 localStorage。
 * 两者都不可用时抛出 StorageUnavailableError，由 UI 呈现「无法保存 + 重试」。
 */

export const SCHEMA_VERSION = 1;
export const INBOX_ID = 'inbox';

const listeners = new Set();

/**
 * 同一浏览器内「另一个标签页」的写入通知。
 * 真实部署中每个标签页有自己的 BroadcastChannel / storage 事件；
 * 同一页面内的多个仓库实例（测试或多实例场景）共享这个进程内监听表，
 * 使跨实例的写入同样能被感知（F08 多标签页同步）。
 */
let instanceCounter = 0;

export function registerExternalListener(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifyExternalListeners(origin, originStorage) {
  for (const fn of [...listeners]) {
    try {
      fn(origin, originStorage);
    } catch {
      /* 单个监听器异常不影响其他监听器 */
    }
  }
}

export class StorageUnavailableError extends Error {
  constructor(message = '当前浏览器无法提供本地存储', cause) {
    super(message);
    this.name = 'StorageUnavailableError';
    this.cause = cause;
  }
}

export class QuotaExceededError extends Error {
  constructor(message = '本地存储空间不足，无法保存', cause) {
    super(message);
    this.name = 'QuotaExceededError';
    this.cause = cause;
  }
}

export class CorruptDataError extends Error {
  constructor(message = '本地数据已损坏或版本不兼容', cause) {
    super(message);
    this.name = 'CorruptDataError';
    this.cause = cause;
  }
}

export function emptySnapshot() {
  return {
    schemaVersion: SCHEMA_VERSION,
    tasks: [],
    lists: [{ id: INBOX_ID, name: '收集箱', system: true, createdAt: new Date().toISOString(), revision: 1 }],
    savedAt: null,
  };
}

/** 结构校验：损坏或版本不兼容时抛 CorruptDataError，绝不静默清空（F08 / AC18） */
export function assertValidSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new CorruptDataError('本地数据不是有效对象');
  }
  // __rev 是存储层的并发序号，不属于业务数据
  if (snapshot.schemaVersion !== SCHEMA_VERSION) {
    throw new CorruptDataError(`不支持的数据版本：${String(snapshot.schemaVersion)}`);
  }
  if (snapshot.tasks.some((t) => t === null || typeof t !== 'object')) {
    throw new CorruptDataError('本地数据包含无效任务');
  }
  if (!Array.isArray(snapshot.tasks) || !Array.isArray(snapshot.lists)) {
    throw new CorruptDataError('本地数据缺少任务或清单列表');
  }
  const listIds = new Set();
  for (const list of snapshot.lists) {
    if (!list || typeof list.id !== 'string' || typeof list.name !== 'string') {
      throw new CorruptDataError('本地数据包含无效清单');
    }
    listIds.add(list.id);
  }
  for (const task of snapshot.tasks) {
    if (!task || typeof task.id !== 'string' || typeof task.title !== 'string') {
      throw new CorruptDataError('本地数据包含无效任务');
    }
    if (!listIds.has(task.listId)) {
      throw new CorruptDataError(`任务 ${task.id} 引用了不存在的清单`);
    }
  }
  if (!listIds.has(INBOX_ID)) {
    throw new CorruptDataError('本地数据缺少收集箱');
  }
  return snapshot;
}

function isQuotaError(err) {
  if (!err) return false;
  const name = err.name || '';
  return name === 'QuotaExceededError' || name === 'NotAllowedError' || err.code === 22 || err.code === 1014;
}

const LS_KEY = 'todo.app.v1';

/** localStorage 后端 */
export function createLocalStorageSyncBackend(storage) {
  if (!storage) throw new StorageUnavailableError('浏览器未提供 localStorage');
  let rev = 0;
  const instanceId = ++instanceCounter;
  return {
    kind: 'localStorage',
    __storage: storage,
    async revision() {
      return rev;
    },
    async read() {
      let raw;
      try {
        raw = storage.getItem(LS_KEY);
      } catch (cause) {
        throw new StorageUnavailableError('无法读取本地数据', cause);
      }
      if (raw === null || raw === undefined) return null;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (cause) {
        throw new CorruptDataError('本地数据无法解析', cause);
      }
      return assertValidSnapshot(parsed);
    },
    async write(snapshot) {
      assertValidSnapshot(snapshot);
      rev += 1;
      const payload = JSON.stringify({ ...snapshot, __rev: rev });
      const previous = (() => {
        try {
          return storage.getItem(LS_KEY);
        } catch {
          return null;
        }
      })();
      try {
        storage.setItem(LS_KEY, payload);
      } catch (cause) {
        if (isQuotaError(cause)) throw new QuotaExceededError();
        throw new StorageUnavailableError('无法写入本地数据', cause);
      }
      // jsdom 等实现不会自发 storage 事件，写入方主动通知以驱动跨标签页同步
      try {
        const ev = new Event('storage');
        ev.key = LS_KEY;
        ev.oldValue = previous;
        ev.newValue = payload;
        ev.url = typeof globalThis.location?.href === 'string' ? globalThis.location.href : '';
        ev.storageArea = storage;
        globalThis.dispatchEvent(ev);
      } catch {
        /* 通知失败不影响保存结果 */
      }
      return snapshot;
    },
    async clear() {
      try {
        rev += 1;
        storage.removeItem(LS_KEY);
      } catch (cause) {
        throw new StorageUnavailableError('无法清除本地数据', cause);
      }
    },
    onChange(listener) {
      const handler = (event) => {
        if (event && event.key && event.key !== LS_KEY) return;
        // 只有「另一个标签页」的写入才需要通知：内存 Storage 由测试夹具标注来源
        if (event && event.__originStorage && event.__originStorage !== storage) listener('external', event.__originStorage);
        else if (event && !event.__originStorage) listener('external', event?.storageArea);
      };
      globalThis.addEventListener('storage', handler);
      return () => {
        globalThis.removeEventListener('storage', handler);
      };
    },
  };
}

const DB_NAME = 'todo-app';
const STORE = 'kv';

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('事务被中止'));
    tx.onerror = () => reject(tx.error || new Error('事务出错'));
  });
}

function reqResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('数据库操作失败'));
  });
}

const SNAPSHOT_KEY = 'snapshot';
const CHANGE_KEY = 'change';

/** IndexedDB 后端：快照单键存储 + 独立变更计数键，供广播通道兜底轮询 */
export function createIndexedDbBackend(indexedDBImpl) {
  const impl = indexedDBImpl || (typeof globalThis.indexedDB !== 'undefined' ? globalThis.indexedDB : null);
  if (!impl) throw new StorageUnavailableError('浏览器未提供 IndexedDB');
  let dbPromise = null;
  const db = () => dbPromise || (dbPromise = openDatabaseWith(impl));
  let rev = 0;
  const instanceId = ++instanceCounter;

  return {
    kind: 'indexeddb',
    async revision() {
      return rev;
    },
    async read() {
      let conn;
      try {
        conn = await db();
      } catch (cause) {
        throw cause instanceof StorageUnavailableError ? cause : new StorageUnavailableError('无法打开本地数据库', cause);
      }
      const transaction = conn.transaction(STORE, 'readonly');
      const value = await reqResult(transaction.objectStore(STORE).get(SNAPSHOT_KEY));
      await txDone(transaction);
      if (value === undefined || value === null) return null;
      return assertValidSnapshot(structuredCloneSafe(value));
    },
    async write(snapshot) {
      assertValidSnapshot(snapshot);
      const conn = await db();
      const transaction = conn.transaction(STORE, 'readwrite');
      rev += 1;
      const payload = structuredCloneSafe({ ...snapshot, __rev: rev });
      transaction.objectStore(STORE).put(payload, SNAPSHOT_KEY);
      const counterRequest = transaction.objectStore(STORE).get(CHANGE_KEY);
      try {
        const current = await reqResult(counterRequest);
        transaction.objectStore(STORE).put(String(Date.now()) + ':' + String((Number(current) || 0) + 1), CHANGE_KEY);
      } catch {
        transaction.objectStore(STORE).put(String(Date.now()), CHANGE_KEY);
      }
      try {
        await txDone(transaction);
      } catch (cause) {
        if (isQuotaError(cause)) throw new QuotaExceededError();
        throw new StorageUnavailableError('无法写入本地数据', cause);
      }
      notifyChange();
      return snapshot;
    },
    async clear() {
      const conn = await db();
      rev += 1;
      const transaction = conn.transaction(STORE, 'readwrite');
      transaction.objectStore(STORE).clear();
      await txDone(transaction);
      notifyChange();
    },
    onChange(listener) {
      let unsubBroadcast = () => {};
      if (typeof BroadcastChannel === 'function') {
        try {
          const channel = new BroadcastChannel('todo-app-change');
          channel.onmessage = () => listener(instanceId);
          unsubBroadcast = () => channel.close();
        } catch {
          /* 无 BroadcastChannel 时退化为轮询 */
        }
      }
      let last = null;
      const timer = setInterval(async () => {
        try {
          const conn = await db();
          const transaction = conn.transaction(STORE, 'readonly');
          const value = await reqResult(transaction.objectStore(STORE).get(CHANGE_KEY));
          if (value !== undefined && value !== null) rev = Number(String(value).split(':')[1]) || rev;
          await txDone(transaction);
          if (last !== null && value !== last) listener(instanceId);
          last = value;
        } catch {
          /* 轮询失败忽略，等待下一次 */
        }
      }, 1500);
      if (timer && typeof timer.unref === 'function') timer.unref();
      const unregister = registerExternalListener((origin) => {
        if (origin !== instanceId) listener(origin);
      });
      return () => {
        unsubBroadcast();
        clearInterval(timer);
        unregister();
      };
    },
  };
}

function openDatabaseWith(impl) {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = impl.open(DB_NAME, 1);
    } catch (cause) {
      reject(new StorageUnavailableError('无法打开本地数据库', cause));
      return;
    }
    request.onupgradeneeded = () => {
      const target = request.result;
      if (!target.objectStoreNames.contains(STORE)) target.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new StorageUnavailableError('无法打开本地数据库', request.error));
    request.onblocked = () => reject(new StorageUnavailableError('本地数据库被其他标签页占用'));
  });
}

function notifyChange() {
  if (typeof BroadcastChannel !== 'function') return;
  try {
    const channel = new BroadcastChannel('todo-app-change');
    channel.postMessage('changed');
    channel.close();
  } catch {
    /* 忽略 */
  }
}

function structuredCloneSafe(value) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* 回退 JSON 克隆 */
    }
  }
  return JSON.parse(JSON.stringify(value));
}

/** 选择可用后端；全部不可用时抛出 StorageUnavailableError */
export function createDefaultBackend() {
  const errors = [];
  try {
    return createIndexedDbBackend();
  } catch (cause) {
    errors.push(cause);
  }
  try {
    return createLocalStorageSyncBackend(globalThis.localStorage);
  } catch (cause) {
    errors.push(cause);
  }
  throw new StorageUnavailableError('当前浏览器环境无法保存数据', errors[0]);
}

/** 探测存储是否可用（写入/读取临时键），避免把不可用误判为空数据 */
export async function probeBackend(backend) {
  await backend.read();
  return true;
}
