import 'fake-indexeddb/auto';
import { afterEach, beforeEach } from 'vitest';

// jsdom 不提供 BroadcastChannel，补齐以便验证跨实例通知路径
if (typeof globalThis.BroadcastChannel !== 'function') {
  const channels = new Map();
  globalThis.BroadcastChannel = class BroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      this.closed = false;
      if (!channels.has(name)) channels.set(name, new Set());
      channels.get(name).add(this);
    }
    postMessage(data) {
      for (const other of channels.get(this.name) || []) {
        if (other === this || other.closed) continue;
        const handler = other.onmessage;
        if (handler) queueMicrotask(() => handler({ data }));
      }
    }
    close() {
      this.closed = true;
      channels.get(this.name)?.delete(this);
    }
    addEventListener() {}
    removeEventListener() {}
  };
}

function clearStorage() {
  const storage = globalThis.localStorage;
  if (storage && typeof storage.clear === 'function') {
    try {
      storage.clear();
    } catch {
      /* ignore */
    }
  }
}

beforeEach(() => {
  clearStorage();
});

afterEach(() => {
  document.body.innerHTML = '';
  document.body.className = '';
});
