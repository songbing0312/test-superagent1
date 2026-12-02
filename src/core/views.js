import { compareCalendarDates, shiftCalendarDate } from './text.js';

export const VIEWS = {
  today: 'today',
  next7: 'next7',
  all: 'all',
  completed: 'completed',
  list: 'list',
};

export const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

/**
 * 基础排序（PRD F06）：
 * 有日期在前、越早越靠前；同日按 高→中→低；再按创建时间倒序；
 * 无日期任务放在最后，按优先级、创建时间倒序；最后以唯一 ID 稳定并列。
 */
export function compareBasic(a, b) {
  const aHasDue = Boolean(a.dueDate);
  const bHasDue = Boolean(b.dueDate);
  if (aHasDue !== bHasDue) return aHasDue ? -1 : 1;
  if (aHasDue && bHasDue) {
    const byDate = compareCalendarDates(a.dueDate, b.dueDate);
    if (byDate !== 0) return byDate;
  }
  const byPriority = (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3);
  if (byPriority !== 0) return byPriority;
  const byCreated = compareCreationDesc(a, b);
  if (byCreated !== 0) return byCreated;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 创建先后：时间戳相同（同毫秒批量创建）时用本地递增序号，仍相同则时间更早者在前 */
function compareCreationDesc(a, b) {
  const byIso = compareIsoDesc(a.createdAt, b.createdAt);
  if (byIso !== 0) return byIso;
  const aSeq = Number(a.createdAtSeq);
  const bSeq = Number(b.createdAtSeq);
  if (Number.isFinite(aSeq) && Number.isFinite(bSeq) && aSeq !== bSeq) return bSeq - aSeq;
  return 0;
}

/** 已完成排序：完成时间倒序 → 创建时间倒序 → ID */
export function compareCompleted(a, b) {
  const byCompleted = compareIsoDesc(a.completedAt, b.completedAt);
  if (byCompleted !== 0) return byCompleted;
  const byCreated = compareCreationDesc(a, b);
  if (byCreated !== 0) return byCreated;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareIsoDesc(a, b) {
  const av = typeof a === 'string' ? a : '';
  const bv = typeof b === 'string' ? b : '';
  if (av === bv) return 0;
  if (!av) return 1;
  if (!bv) return -1;
  return av < bv ? 1 : -1;
}

export function isOpen(task) {
  return task.status !== 'completed';
}

export function isOverdue(task, today) {
  return isOpen(task) && Boolean(task.dueDate) && compareCalendarDates(task.dueDate, today) < 0;
}

export function matchesSearch(task, keyword) {
  const needle = (keyword || '').trim().toLowerCase();
  if (!needle) return true;
  const title = (task.title || '').toLowerCase();
  const description = (task.description || '').toLowerCase();
  return title.includes(needle) || description.includes(needle);
}

export function matchesPriority(task, priority) {
  if (!priority || priority === 'all') return true;
  return task.priority === priority;
}

/**
 * 计算视图内容。
 * 返回 { groups: [{ key, label, hint, tasks }], total }，
 * 以及 emptyKey（对应第 8 节的空状态文案）。
 */
export function selectView({ view, listId, tasks, today, search = '', priority = 'all', listTab = 'open' }) {
  const filtered = tasks.filter((t) => matchesSearch(t, search) && matchesPriority(t, priority));
  const inScope = scopeFor({ view, listId, listTab, today }, filtered);
  const sorted = [...inScope].sort(view === VIEWS.completed || (view === VIEWS.list && listTab === 'done') ? compareCompleted : compareBasic);

  if (view === VIEWS.today) {
    const overdue = sorted.filter((t) => compareCalendarDates(t.dueDate, today) < 0);
    const dueToday = sorted.filter((t) => compareCalendarDates(t.dueDate, today) === 0);
    const groups = [];
    if (overdue.length) groups.push({ key: 'overdue', label: '已逾期', hint: '', tasks: overdue });
    if (dueToday.length) groups.push({ key: 'today', label: '今天', hint: '', tasks: dueToday });
    return { groups, total: sorted.length, emptyKey: sorted.length ? null : 'todayEmpty' };
  }

  if (view === VIEWS.next7) {
    const byDate = new Map();
    for (const task of sorted) {
      if (!byDate.has(task.dueDate)) byDate.set(task.dueDate, []);
      byDate.get(task.dueDate).push(task);
    }
    const groups = [...byDate.entries()]
      .sort((a, b) => compareCalendarDates(a[0], b[0]))
      .map(([date, items]) => ({ key: date, label: dateLabel(date, today), hint: '', tasks: items }));
    return { groups, total: sorted.length, emptyKey: sorted.length ? null : 'next7Empty' };
  }

  const emptyKey = view === VIEWS.completed
    ? (sorted.length ? null : 'completedEmpty')
    : view === VIEWS.list
      ? (sorted.length ? null : 'listEmpty')
      : sorted.length
        ? null
        : 'allEmpty';
  return { groups: [{ key: 'main', label: '', hint: '', tasks: sorted }], total: sorted.length, emptyKey };
}

function scopeFor(context, tasks) {
  const { view, listId, listTab, today } = context;
  switch (view) {
    case VIEWS.today:
      // 无到期日期的任务不进入今日视图；今日含逾期（F06）
      return tasks.filter((t) => isOpen(t) && t.dueDate && compareCalendarDates(t.dueDate, today) <= 0);
    case VIEWS.next7: {
      const upper = shiftCalendarDate(today, 7);
      return tasks.filter(
        (t) => isOpen(t) && t.dueDate && compareCalendarDates(t.dueDate, today) > 0 && compareCalendarDates(t.dueDate, upper) <= 0,
      );
    }
    case VIEWS.all:
      return tasks.filter(isOpen);
    case VIEWS.completed:
      return tasks.filter((t) => !isOpen(t));
    case VIEWS.list:
      return tasks.filter((t) => t.listId === listId && (listTab === 'done' ? !isOpen(t) : isOpen(t)));
    default:
      return tasks;
  }
}

export function dateLabel(iso, today) {
  if (!iso) return '';
  const tomorrow = shiftCalendarDate(today, 1);
  if (iso === today) return '今天';
  if (iso === tomorrow) return '明天';
  const [, m, d] = iso.split('-');
  return `${Number(m)} 月 ${Number(d)} 日`;
}
