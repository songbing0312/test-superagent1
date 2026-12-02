/**
 * 测试夹具：内存存储后端 + 可注入的失败模式 + DOM 打开的测试应用。
 */
import { createLocalStorageSyncBackend } from '../src/core/storage.js';
import { TaskRepository } from '../src/core/repository.js';
import { createApp } from '../src/ui/app.js';

export const LS_KEY = 'todo.app.v1';

/** 每个测试独立的内存 localStorage，等价于「另一个标签页」的存储池 */
export function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
    __map: map,
  };
}

/** 构造带失败开关的后端，用于 AC13（写入失败）与 AC18（损坏数据） */
export function createBackend(storage, { failWrites = false } = {}) {
  const base = createLocalStorageSyncBackend(storage);
  // 每个「标签页」有独立的存储池，写入事件要标明来源存储池，否则同页多个实例会被
  // 误判成「另一个标签页」的写入（真实浏览器有 storageArea，内存存储需要补上）
  const backend = {
    ...base,
    onChange(listener) {
      return base.onChange(() => listener('write', storage));
    },
  };
  const state = { failWrites, writes: 0 };
  return {
    ...backend,
    get kind() {
      return 'test';
    },
    get state() {
      return state;
    },
    setFailWrites(value) {
      state.failWrites = value;
    },
    async read() {
      if (corruptNext.value !== null) {
        const raw = corruptNext.value;
          storage.setItem(LS_KEY, raw);
      }
      return backend.read();
    },
    async write(snapshot) {
      if (state.failWrites) {
        const error = new Error('模拟写入失败');
        error.name = 'QuotaExceededError';
        throw error;
      }
      state.writes += 1;
      return backend.write(snapshot);
    },
  };
}

export const corruptNext = { value: null };

export function flush(times = 6) {
  return new Promise((resolve) => {
    let n = 0;
    const step = () => {
      n += 1;
      if (n >= times) {
        resolve();
        return;
      }
      setTimeout(step, 0);
    };
    setTimeout(step, 0);
  });
}

export function tick(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 在 jsdom 中挂载一个应用实例；返回 app 与常用查询助手 */
export async function mountApp({
  today = '2026-11-02',
  clock = null,
  storage = globalThis.localStorage,
  failWrites = false,
} = {}) {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  const backend = createBackend(storage, { failWrites });
  const repository = new TaskRepository(backend);
  // clock 可传入可变时钟（例如 `() => clock.value`），用于跨午夜测试
  const app = createApp({ repository, container: root, clock: clock || (() => today) });
  await app.start();
  await flush();
  return { app, repository, backend, storage, root, today };
}

/** 同一存储池上的「第二个标签页」 */
export async function attachTab(storage) {
  const { TaskRepository } = await import('../src/core/repository.js');
  const repository = new TaskRepository(createBackend(storage));
  await repository.load();
  return { other: repository };
}

// ---- DOM 查询助手 ----
export const $ = (sel, scope = document) => scope.querySelector(sel);
export const $$ = (sel, scope = document) => [...scope.querySelectorAll(sel)];

export function taskRows() {
  return $$('.task-row');
}

export function taskRowByTitle(title, scope = document) {
  return $$('.task-row', scope).find((row) => $('.task-row__title', row)?.textContent.trim() === title);
}

export function titles(scope = document) {
  return $$('li[data-task-id] .task-row__title', scope).map((el) => el.textContent.trim());
}

export function click(el) {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

export async function clickAndSettle(el, times = 8) {
  click(el);
  await flush(times);
}

export function type(el, value) {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function select(el, value) {
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export function pressKey(el, key, init = {}) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
}

export function navButton(label) {
  return $$('.nav__link').find((b) => b.textContent.includes(label));
}

/** 分组标题文本（只取标题本身，不含「逾期」等提示文案） */
export function groupTitles() {
  return $$('.group__title').map((el) => (el.querySelector('.group__title-text') || el).textContent.trim());
}

export function openTask(title) {
  const row = taskRowByTitle(title);
  if (!row) throw new Error(`未找到任务：${title}`);
  return clickAndSettle($('.task-row__title', row));
}

export function toggleTask(title) {
  const row = taskRowByTitle(title);
  if (!row) throw new Error(`未找到任务：${title}`);
  return clickAndSettle($('.task-row__check', row));
}

export function formField(id) {
  return document.getElementById(id);
}

export function dialog() {
  return $('.modal');
}

export function dialogButton(label, scope = dialog() || document) {
  return $$('button', scope).find((b) => b.textContent.trim() === label);
}

export function toastText() {
  return $('.toast__text')?.textContent.trim() || '';
}

export { LS_KEY as STORAGE_KEY };
export { createLocalStorageSyncBackend };
