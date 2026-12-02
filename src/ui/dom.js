import { localDateString, shiftCalendarDate, isBlank, trimText } from '../core/text.js';
import { PRIORITY_LABELS } from '../core/validation.js';
import { VIEWS, dateLabel, isOverdue } from '../core/views.js';

export function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'value') el.value = value;
    else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'autofocus' || key === 'required') el[key] = Boolean(value);
    else el.setAttribute(key, String(value));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** 可访问的模态容器：打开时聚焦、Tab 循环、Esc 关闭、关闭后焦点回到触发入口 */
export function createModal({ title, onClose, className = '' }) {
  const previouslyFocused = document.activeElement;
  // 打开弹窗时把焦点带到第一个有意义的控件；没有显式目标时落在标题上。
  // 内容在 createModal 返回后才填充，因此焦点目标延迟到内容挂载后再解析，
  // data-autofocus 只标记一个控件，避免「关闭」按钮抢走首个焦点。
  const focusPending = typeof queueMicrotask === 'function' ? queueMicrotask : (fn) => Promise.resolve().then(fn);
  let contentSettled = false;
  focusPending(() => {
    contentSettled = true;
  });
  const autofocusTarget = () =>
    dialog.querySelector('[data-autofocus]') ||
    dialog.querySelector('.modal__body input, .modal__body textarea') ||
    (contentSettled ? titleEl : null);
  const headingId = `modal-title-${Math.random().toString(36).slice(2)}`;
  const closeButton = h('button', {
    type: 'button',
    class: 'icon-button',
    'aria-label': '关闭',
    title: '关闭',
    onclick: () => onClose(),
  }, '×');
  const titleEl = h('h2', { id: headingId, class: 'modal__title', tabindex: '-1' }, title);
  const body = h('div', { class: 'modal__body' });
  const footer = h('div', { class: 'modal__footer' });
  const dialog = h('div', {
    class: `modal ${className}`.trim(),
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': headingId,
  }, [h('div', { class: 'modal__header' }, [titleEl, closeButton]), body, footer]);
  const backdrop = h('div', { class: 'modal-backdrop' }, [dialog]);

  const onKeydown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusables = [...dialog.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!focusables.length) {
      event.preventDefault();
      titleEl.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  backdrop.addEventListener('keydown', onKeydown);

  document.body.append(backdrop);
  document.body.classList.add('modal-open');
  // 打开后焦点立即进入弹窗（同步，便于测试与键盘连续操作），
  // 下一帧再校正一次，覆盖渲染后才可聚焦的元素。
  focusPending(() => {
    const target = autofocusTarget();
    if (target && document.contains(backdrop) && !dialog.contains(document.activeElement)) target.focus();
  });

  return {
    dialog,
    body,
    footer,
    focusTarget: () => autofocusTarget() || titleEl,
    close() {
      backdrop.removeEventListener('keydown', onKeydown);
      backdrop.remove();
      if (!document.querySelector('.modal-backdrop')) document.body.classList.remove('modal-open');
      if (previouslyFocused && typeof previouslyFocused.focus === 'function' && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    },
  };
}

export function confirmDialog({
  title,
  message,
  detail = null,
  confirmLabel = '确定',
  cancelLabel = '取消',
  danger = false,
  requireCheckbox = null,
}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      modal.close();
      resolve(value);
    };
    const modal = createModal({ title, onClose: () => finish(false), className: 'modal--confirm' });
    const checkboxId = `confirm-check-${Math.random().toString(36).slice(2)}`;
    const checkbox = requireCheckbox
      ? h('div', { class: 'checkbox-row' }, [
          h('input', { type: 'checkbox', id: checkboxId, onchange: (e) => { confirmButton.disabled = !e.target.checked; } }),
          h('label', { for: checkboxId }, requireCheckbox),
        ])
      : null;
    modal.body.append(
      h('p', { class: 'confirm__message' }, message),
      detail ? h('p', { class: 'confirm__detail' }, detail) : null,
      checkbox,
    );
    const cancelButton = h('button', { type: 'button', class: 'button button--ghost', onclick: () => finish(false) }, cancelLabel);
    const confirmButton = h('button', {
      type: 'button',
      class: `button ${danger ? 'button--danger' : 'button--primary'}`,
      disabled: Boolean(requireCheckbox),
      'data-autofocus': '',
      onclick: () => finish(true),
    }, confirmLabel);
    modal.footer.append(cancelButton, confirmButton);
  });
}

export function promptDialog({ title, label, value = '', error = null, validate, confirmLabel = '保存' }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      modal.close();
      resolve(v);
    };
    const modal = createModal({ title, onClose: () => finish(null), className: 'modal--prompt' });
    const id = `prompt-${Math.random().toString(36).slice(2)}`;
    const input = h('input', { id, type: 'text', class: 'input', value, maxlength: '40', 'data-autofocus': '' });
    const errorEl = h('p', { class: 'field__error', role: 'alert', hidden: !error }, error || '');
    const submit = () => {
      const message = validate ? validate(input.value) : null;
      if (message) {
        errorEl.textContent = typeof message === 'string' ? message : message.name || '输入无效';
        errorEl.hidden = false;
        input.focus();
        return;
      }
      finish(trimText(input.value));
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    });
    modal.body.append(h('label', { for: id, class: 'field__label' }, label), input, errorEl);
    modal.footer.append(
      h('button', { type: 'button', class: 'button button--ghost', onclick: () => finish(null) }, '取消'),
      h('button', { type: 'button', class: 'button button--primary', onclick: submit }, confirmLabel),
    );
    modal.focusTarget().focus();
    input.select();
  });
}

export function toast(message, { type = 'info', action = null } = {}) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const existing = region.querySelector('.toast');
  if (existing) existing.remove();
  const el = h('div', { class: `toast toast--${type}`, role: type === 'error' ? 'alert' : 'status' }, [
    h('span', { class: 'toast__text' }, message),
    action
      ? h('button', {
          type: 'button',
          class: 'toast__action',
          onclick: () => {
            el.remove();
            action.onClick();
          },
        }, action.label)
      : null,
    h('button', { type: 'button', class: 'icon-button icon-button--small', 'aria-label': '关闭提示', onclick: () => el.remove() }, '×'),
  ]);
  region.append(el);
  const timeout = type === 'error' ? 8000 : 4000;
  setTimeout(() => el.remove(), timeout);
}

export function priorityBadge(priority) {
  const label = PRIORITY_LABELS[priority] || PRIORITY_LABELS.medium;
  return h('span', { class: `badge badge--priority badge--${priority}`, title: `优先级：${label}` }, [
    h('span', { 'aria-hidden': 'true' }, '▲'),
    ` ${label}`,
  ]);
}

export function dueLabel(task, today) {
  if (!task.dueDate) return null;
  const overdue = isOverdue(task, today);
  const text = overdue ? `逾期 · ${dateLabel(task.dueDate, today)}` : dateLabel(task.dueDate, today);
  return h('span', { class: `badge badge--due${overdue ? ' badge--overdue' : ''}` }, [
    h('span', { 'aria-hidden': 'true' }, overdue ? '⏰' : '📅'),
    ` ${text}`,
  ]);
}

export function taskRow({ task, today, listName, onOpen, onToggle, busy }) {
  const completed = task.status === 'completed';
  const toggleLabel = completed ? `重新打开任务：${task.title}` : `完成任务：${task.title}`;
  return h('li', { class: `task-row${completed ? ' is-completed' : ''}`, 'data-task-id': task.id }, [
    h('button', {
      type: 'button',
      class: 'task-row__check',
      'aria-pressed': completed ? 'true' : 'false',
      'aria-label': toggleLabel,
      title: toggleLabel,
      disabled: busy,
      onclick: () => onToggle(task),
    }, h('span', { class: 'checkmark', 'aria-hidden': 'true' }, completed ? '✓' : '')),
    h('div', { class: 'task-row__main' }, [
      h('button', {
        type: 'button',
        class: 'task-row__title',
        onclick: () => onOpen(task),
        title: '打开任务详情',
      }, task.title),
      h('div', { class: 'task-row__meta' }, [
        priorityBadge(task.priority),
        dueLabel(task, today),
        listName ? h('span', { class: 'badge badge--list' }, listName) : null,
        completed && task.completedAt ? h('span', { class: 'badge badge--done' }, `完成于 ${formatTime(task.completedAt)}`) : null,
      ]),
    ]),
  ]);
}

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function emptyState(key, { onCreate, onClearFilters }) {
  const map = {
    todayEmpty: { title: '今天没有待办事项', text: '享受清闲，或记录一件新任务。' },
    next7Empty: { title: '未来 7 天暂无安排', text: '需要提前安排的事情可以在这时添加。' },
    allEmpty: { title: '还没有待办事项', text: '点击“新增任务”开始记录。' },
    completedEmpty: { title: '还没有已完成的任务', text: '任务完成后会出现在这里。' },
    listEmpty: { title: '这个清单还没有任务', text: '' },
    firstUse: {
      title: '欢迎使用 Todo',
      text: '只需填写标题即可新增任务，数据保存在当前浏览器，无需登录。',
    },
    noResults: { title: '没有符合条件的任务', text: '' },
  };
  const info = map[key] || map.allEmpty;
  return h('div', { class: 'empty-state' }, [
    h('p', { class: 'empty-state__title' }, info.title),
    info.text ? h('p', { class: 'empty-state__text' }, info.text) : null,
    key === 'noResults'
      ? h('button', { type: 'button', class: 'button button--ghost', onclick: onClearFilters }, '清空搜索与筛选')
      : onCreate && key !== 'completedEmpty' && key !== 'next7Empty'
        ? h('button', { type: 'button', class: 'button button--primary', onclick: onCreate }, '新增任务')
        : null,
  ]);
}

export function todayDefault() {
  return localDateString();
}

export { shiftCalendarDate, trimText, isBlank, VIEWS };
