import { emptySnapshot, SCHEMA_VERSION, INBOX_ID, CorruptDataError } from './storage.js';
import { createId, trimText, nowIso } from './text.js';
import { validateTaskInput, validateListName, DEFAULT_PRIORITY } from './validation.js';

/**
 * 任务仓库：唯一允许修改持久化数据的地方。
 * 每次成功写库都会让 revision 前进，并把写入后的快照序号（seq）暴露给
 * 视图层做「提交前检查记录是否已改变或被删除」的多标签页冲突判断（F08 / AC15 / AC16）。
 */
// createdAt 由本地时钟驱动并保证严格递增：同一毫秒内创建的多条任务
// 仍有明确的创建先后，排序因此可判定（PRD F06「按创建时间倒序」）。
let stampSeed = 0;

function nextIso(base) {
  const nowMs = base.getTime();
  stampSeed = Math.max(nowMs, stampSeed + 1);
  return new Date(stampSeed);
}

function creationStamp(date) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${sign}` +
    `${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

export class TaskRepository {
  constructor(backend) {
    this.backend = backend;
    this.snapshot = emptySnapshot();
    this.seq = 0;
    this.loaded = false;
    this.#writing = false;
  }

  #writing = false;

  async load() {
    const stored = await this.backend.read();
    if (stored === null) {
      // 首次使用：初始化收集箱，不写入示例任务（F08）
      const initial = emptySnapshot();
      await this.backend.write(initial);
      this.snapshot = initial;
    } else {
      this.snapshot = stored;
    }
    this.loaded = true;
    this.seq = await this.backend.revision();
    return this.snapshot;
  }

  /** 重新读取（用于重试与外部变更同步），返回是否发生变化 */
  async reload() {
    const stored = await this.backend.read();
    if (stored === null) {
      this.snapshot = emptySnapshot();
    } else {
      this.snapshot = stored;
    }
    this.seq = await this.backend.revision();
    return this.snapshot;
  }

  async #commit(next, expectedSeq) {
    if (expectedSeq !== undefined && expectedSeq !== this.seq) {
      throw new ConflictError('数据已被其他标签页修改');
    }
    this.#writing = true;
    try {
      return await this.#writeCommit(next);
    } finally {
      this.#writing = false;
    }
  }

  async #writeCommit(next) {
    const payload = { ...next, schemaVersion: SCHEMA_VERSION, savedAt: nowIso() };
    await this.backend.write(payload);
    this.snapshot = payload;
    this.seq = await this.backend.revision();
    return payload;
  }

  // ---- 读 ----

  /**
   * 订阅其他标签页/实例的写入。保持打开中的表单不被打断：
   * 表单提交时会比对自身 revision，冲突时保留输入并提示重新载入（AC15 / AC16）。
   */
  /**
   * 订阅其他标签页/实例的写入。
   * 本实例没有进行中的写库时直接采用最新快照（同一浏览器内单实例场景）；
   * 有进行中的写库时只通知视图，由记录 revision 决定冲突提示（AC15 / AC16）。
   */
  onExternalChange(listener) {
    if (typeof this.backend.onChange !== 'function') return () => {};
    // 监听器返回 Promise 时等待其完成：视图需要「先看到最新数据，再响应操作」，
    // 否则用户可能在旧快照上提交。
    return this.backend.onChange(async (origin, originStorage) => {
      // 本实例自己的写入不需要再同步；其他存储池（不同站点的独立测试存储）也不影响本实例
      if (origin != null && origin === this.backend.__storage) return;
      if (originStorage && originStorage !== this.backend.__storage) return;
      if (!this.#writing) {
        try {
          await this.reload();
        } catch {
          /* 读取失败交给视图层的错误状态处理 */
        }
      }
      await listener();
    });
  }

  get lists() {
    return [...this.snapshot.lists].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  get inbox() {
    return this.snapshot.lists.find((l) => l.id === INBOX_ID);
  }

  listById(id) {
    return this.snapshot.lists.find((l) => l.id === id) || null;
  }

  get tasks() {
    return this.snapshot.tasks;
  }

  taskById(id) {
    return this.snapshot.tasks.find((t) => t.id === id) || null;
  }

  /** 各视图/入口的未完成任务数量（不受搜索筛选影响，F06） */
  counts(today) {
    const open = this.snapshot.tasks.filter((t) => t.status !== 'completed');
    const done = this.snapshot.tasks.filter((t) => t.status === 'completed');
    const withDue = open.filter((t) => t.dueDate);
    return {
      today: open.filter((t) => t.dueDate && t.dueDate <= today).length,
      next7: withDue.filter((t) => t.dueDate > today && t.dueDate <= shiftUpper(today)).length,
      allOpen: open.length,
      completed: done.length,
      inbox: open.filter((t) => t.listId === INBOX_ID).length,
      byList: this.snapshot.lists.reduce((acc, l) => {
        acc[l.id] = open.filter((t) => t.listId === l.id).length;
        return acc;
      }, {}),
    };
  }

  // ---- 写 ----

  async createTask(input, { expectedSeq } = {}) {
    const listIds = new Set(this.snapshot.lists.map((l) => l.id));
    // 未指定清单默认进入收集箱（F01）
    const normalized = { ...input, listId: input.listId || INBOX_ID, priority: input.priority || DEFAULT_PRIORITY };
    const { ok, values, errors } = validateTaskInput(normalized, { existingListIds: listIds });
    if (!ok) {
      const err = new ValidationError('任务信息有误');
      err.errors = errors;
      throw err;
    }
    const stamp = creationStamp(nextIso(new Date()));
    const task = {
      id: createId(),
      title: values.title,
      description: values.description,
      status: 'active',
      priority: values.priority || DEFAULT_PRIORITY,
      dueDate: values.dueDate,
      listId: values.listId,
      createdAt: stamp,
      updatedAt: stamp,
      completedAt: null,
      revision: 1,
    };
    await this.#commit({ ...this.snapshot, tasks: [...this.snapshot.tasks, task] }, expectedSeq);
    return task;
  }

  /**
   * 编辑任务。expectedSeq 为视图打开详情时记录的库序号；
   * 若库已变化或任务被删除则抛出冲突，不静默覆盖（AC15 / AC16）。
   */
  async updateTask(id, input, { expectedSeq, expectedRevision } = {}) {
    const current = this.taskById(id);
    if (!current) throw new StaleError('该任务已被删除');
    if (expectedRevision !== undefined && current.revision !== expectedRevision) {
      throw new ConflictError('该任务已在其他地方被修改');
    }
    const listIds = new Set(this.snapshot.lists.map((l) => l.id));
    const { ok, values, errors } = validateTaskInput(input, { existingListIds: listIds });
    if (!ok) {
      const err = new ValidationError('任务信息有误');
      err.errors = errors;
      throw err;
    }
    const updated = {
      ...current,
      title: values.title,
      description: values.description,
      dueDate: values.dueDate,
      priority: values.priority || current.priority,
      listId: values.listId,
      updatedAt: nowIso(),
      revision: current.revision + 1,
    };
    await this.#commit(
      { ...this.snapshot, tasks: this.snapshot.tasks.map((t) => (t.id === id ? updated : t)) },
      expectedSeq,
    );
    return updated;
  }

  /** 完成 / 重新打开（F03）：一次点击切换状态，保留其余字段 */
  async setStatus(id, status, { expectedSeq } = {}) {
    const current = this.taskById(id);
    if (!current) throw new StaleError('该任务已被删除');
    const stamp = nowIso();
    const updated = {
      ...current,
      status: status === 'completed' ? 'completed' : 'active',
      completedAt: status === 'completed' ? stamp : null,
      updatedAt: stamp,
      revision: current.revision + 1,
    };
    await this.#commit(
      { ...this.snapshot, tasks: this.snapshot.tasks.map((t) => (t.id === id ? updated : t)) },
      expectedSeq,
    );
    return updated;
  }

  async deleteTask(id, { expectedSeq } = {}) {
    const current = this.taskById(id);
    if (!current) throw new StaleError('该任务已被删除');
    await this.#commit(
      { ...this.snapshot, tasks: this.snapshot.tasks.filter((t) => t.id !== id) },
      expectedSeq,
    );
    return true;
  }

  async createList(name, { expectedSeq } = {}) {
    const { ok, name: cleaned, errors } = validateListName(name, {
      takenNames: this.snapshot.lists.map((l) => l.name),
    });
    if (!ok) {
      const err = new ValidationError('清单名称有误');
      err.errors = errors;
      throw err;
    }
    const list = { id: createId(), name: cleaned, system: false, createdAt: nowIso(), revision: 1 };
    await this.#commit({ ...this.snapshot, lists: [...this.snapshot.lists, list] }, expectedSeq);
    return list;
  }

  async renameList(id, name, { expectedSeq } = {}) {
    const list = this.listById(id);
    if (!list) throw new StaleError('该清单已被删除');
    if (list.system) {
      const err = new ValidationError('收集箱不可重命名');
      err.errors = { name: '收集箱不可重命名' };
      throw err;
    }
    const taken = this.snapshot.lists.filter((l) => l.id !== id).map((l) => l.name);
    const { ok, name: cleaned, errors } = validateListName(name, { takenNames: taken });
    if (!ok) {
      const err = new ValidationError('清单名称有误');
      err.errors = errors;
      throw err;
    }
    const updated = { ...list, name: cleaned, revision: list.revision + 1 };
    await this.#commit(
      { ...this.snapshot, lists: this.snapshot.lists.map((l) => (l.id === id ? updated : l)) },
      expectedSeq,
    );
    return updated;
  }

  /**
   * 删除清单：先迁移任务再删除清单，作为一次完整操作写库；
   * 写库失败时内存与磁盘都不留部分迁移结果（F05 / AC10）。
   */
  async deleteList(id, { expectedSeq } = {}) {
    const list = this.listById(id);
    if (!list) throw new StaleError('该清单已被删除');
    if (list.system) {
      const err = new ValidationError('收集箱不可删除');
      err.errors = { name: '收集箱不可删除' };
      throw err;
    }
    const next = {
      ...this.snapshot,
      tasks: this.snapshot.tasks.map((t) =>
        t.listId === id ? { ...t, listId: INBOX_ID, updatedAt: nowIso(), revision: t.revision + 1 } : t,
      ),
      lists: this.snapshot.lists.filter((l) => l.id !== id),
    };
    await this.#commit(next, expectedSeq);
    return true;
  }

  affectedTaskCount(id) {
    return this.snapshot.tasks.filter((t) => t.listId === id).length;
  }

  /** 重置全部数据（仅在用户二次确认后调用，AC18） */
  async reset() {
    const initial = emptySnapshot();
    await this.backend.write(initial);
    this.snapshot = initial;
    this.seq = await this.backend.revision();
    return initial;
  }
}

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.errors = {};
  }
}

export class ConflictError extends Error {
  constructor(message = '数据已变化，请重新载入后编辑') {
    super(message);
    this.name = 'ConflictError';
  }
}

export class StaleError extends Error {
  constructor(message = '该记录已不存在，请重新载入') {
    super(message);
    this.name = 'StaleError';
  }
}

function shiftUpper(today, days = 7) {
  const [y, m, d] = today.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${dt.getFullYear()}-${mm}-${dd}`;
}

export { INBOX_ID, CorruptDataError, trimText };
