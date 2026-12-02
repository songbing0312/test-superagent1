import { h, createModal, confirmDialog, toast } from './dom.js';
import { PRIORITIES, PRIORITY_LABELS } from '../core/validation.js';
import { toSingleLine } from '../core/text.js';
import { ConflictError, StaleError, ValidationError } from '../core/repository.js';
import { QuotaExceededError, StorageUnavailableError } from '../core/storage.js';

/**
 * 任务详情 / 新增任务表单（F01 / F02 / F04）。
 * - 显式「保存 / 取消」，关闭、返回、Esc 都遵循未保存修改提示（AC14）
 * - 保存中禁用提交，重复点击只产生一条（AC03）
 * - 校验失败保留输入并就地说明原因（AC02）
 * - 保存失败或冲突时保留输入并可重试（AC13 / AC15 / AC16）
 */
export function openTaskForm({ mode, task = null, lists, inboxId, defaultListId, defaultDueDate, repository, onSaved, onDeleted }) {
  let taskRef = task;
  const baseline = mode === 'edit' ? snapshotOfForm(task) : null;
  let saving = false;
  let closed = false;
  // 输入法候选确认期间的 Enter 一律不提交（AC20）；compositionend 后浏览器仍可能
  // 派发带 isComposing=false 的 keydown，用短暂抑制窗口兜底。
  let suppressEnterUntil = 0;

  const titleId = 'task-form-title';
  const descId = 'task-form-desc';
  const dueId = 'task-form-due';
  const priorityId = 'task-form-priority';
  const listId = 'task-form-list';

  const modal = createModal({
    title: mode === 'edit' ? '任务详情' : '新增任务',
    onClose: () => requestClose(),
    className: 'modal--task',
  });

  const titleInput = h('input', {
    id: titleId,
    type: 'text',
    class: 'input',
    autocomplete: 'off',
    'data-autofocus': '',
    placeholder: '要做什么？',
    value: task ? task.title : '',
  });
  const descInput = h('textarea', { id: descId, class: 'input textarea', rows: '4', placeholder: '补充说明（可选）' });
  descInput.value = task ? task.description : '';
  const dueInput = h('input', { id: dueId, type: 'date', class: 'input', value: task?.dueDate || defaultDueDate || '' });
  const prioritySelect = h(
    'select',
    { id: priorityId, class: 'input select' },
    PRIORITIES.map((p) => h('option', { value: p, selected: (task?.priority || 'medium') === p }, PRIORITY_LABELS[p])),
  );
  const listSelect = h(
    'select',
    { id: listId, class: 'input select' },
    lists.map((l) => h('option', { value: l.id, selected: (task ? task.listId : defaultListId || inboxId) === l.id }, l.name)),
  );

  const errorTitle = h('p', { class: 'field__error', id: `${titleId}-error`, role: 'alert' });
  const errorDesc = h('p', { class: 'field__error', id: `${descId}-error`, role: 'alert' });
  const errorDue = h('p', { class: 'field__error', id: `${dueId}-error`, role: 'alert' });
  const errorList = h('p', { class: 'field__error', id: `${listId}-error`, role: 'alert' });
  const banner = h('div', { class: 'banner banner--error', role: 'alert', hidden: true });

  const saveButton = h('button', { type: 'button', class: 'button button--primary', onclick: () => submit() }, mode === 'edit' ? '保存' : '添加任务');
  const cancelButton = h('button', { type: 'button', class: 'button button--ghost', onclick: () => requestClose() }, '取消');
  const deleteButton = mode === 'edit'
    ? h('button', { type: 'button', class: 'button button--danger-text', onclick: () => requestDelete() }, '删除任务')
    : null;

  modal.body.append(
    banner,
    h('div', { class: 'field' }, [
      h('label', { class: 'field__label', for: titleId }, [h('span', { 'aria-hidden': 'true' }, '* '), '标题']),
      titleInput,
      errorTitle,
    ]),
    h('div', { class: 'field' }, [h('label', { class: 'field__label', for: descId }, '备注'), descInput, errorDesc]),
    h('div', { class: 'field-grid' }, [
      h('div', { class: 'field' }, [h('label', { class: 'field__label', for: dueId }, '到期日期'), dueInput, errorDue]),
      h('div', { class: 'field' }, [h('label', { class: 'field__label', for: priorityId }, '优先级'), prioritySelect]),
      h('div', { class: 'field' }, [h('label', { class: 'field__label', for: listId }, '所属清单'), listSelect, errorList]),
    ]),
  );
  modal.footer.append(h('div', { class: 'modal__footer-left' }, deleteButton), cancelButton, saveButton);

  titleInput.addEventListener('compositionend', () => {
    suppressEnterUntil = Date.now() + 60;
  });
  titleInput.addEventListener('keydown', (event) => {
    // 标题 Enter 提交；输入法候选确认（isComposing / keyCode 229）不触发（AC20）
    if (event.key === 'Enter') {
      if (event.isComposing || event.keyCode === 229 || Date.now() < suppressEnterUntil) return;
      event.preventDefault();
      submit();
    }
  });
  // 标题不支持换行：粘贴的多行内容折叠为单行
  titleInput.addEventListener('input', () => {
    const single = toSingleLine(titleInput.value);
    if (single !== titleInput.value) {
      const pos = titleInput.selectionStart;
      titleInput.value = single;
      titleInput.setSelectionRange(pos, pos);
    }
  });

  const initial = snapshotOfForm(readForm());

  function readForm() {
    return {
      title: toSingleLine(titleInput.value),
      description: descInput.value,
      dueDate: dueInput.value,
      priority: prioritySelect.value,
      listId: listSelect.value,
    };
  }

  function clearErrors() {
    for (const el of [errorTitle, errorDesc, errorDue, errorList]) el.textContent = '';
    for (const input of [titleInput, descInput, dueInput, listSelect]) input.removeAttribute('aria-invalid');
    banner.hidden = true;
    banner.textContent = '';
  }

  function showErrors(errors = {}) {
    errorTitle.textContent = errors.title || '';
    errorDesc.textContent = errors.description || '';
    errorDue.textContent = errors.dueDate || '';
    errorList.textContent = errors.listId || '';
    if (errors.title) titleInput.setAttribute('aria-invalid', 'true');
    if (errors.description) descInput.setAttribute('aria-invalid', 'true');
    if (errors.dueDate) dueInput.setAttribute('aria-invalid', 'true');
    if (errors.listId) listSelect.setAttribute('aria-invalid', 'true');
    const first = errors.title ? titleInput : errors.description ? descInput : errors.dueDate ? dueInput : errors.listId ? listSelect : null;
    if (first) first.focus();
  }

  function showBanner(message, { retry = true } = {}) {
    banner.hidden = false;
    banner.textContent = '';
    banner.append(h('span', {}, message));
    if (retry) {
      banner.append(
        h('button', { type: 'button', class: 'button button--small button--ghost', onclick: () => submit() }, '重试'),
      );
    }
    saveButton.disabled = false;
    saving = false;
    saveButton.textContent = mode === 'edit' ? '保存' : '添加任务';
  }

  async function submit() {
    if (saving) return; // 保存中重复点击/重复提交只创建一条（AC03）
    saving = true;
    clearErrors();
    saveButton.disabled = true;
    saveButton.textContent = '保存中…';
    const values = readForm();
    try {
      if (mode === 'create') {
        const created = await repository.createTask(values);
        onSaved(created, { created: true });
        closeNow();
      } else {
        const updated = await repository.updateTask(taskRef.id, values, { expectedRevision: taskRef.revision });
        onSaved(updated, { created: false });
        closeNow();
      }
    } catch (error) {
      if (error instanceof ValidationError) {
        showErrors(error.errors);
        saveButton.disabled = false;
        saving = false;
        saveButton.textContent = mode === 'edit' ? '保存' : '添加任务';
      } else if (error instanceof ConflictError || error instanceof StaleError) {
        showBanner(
          `${error.message}。为避免覆盖他人的修改，请重新载入最新记录后再编辑，当前输入已保留。`,
          { retry: false },
        );
        banner.append(
          h('button', { type: 'button', class: 'button button--small button--ghost', onclick: () => reloadLatest() }, '重新载入最新记录'),
        );
      } else if (error instanceof QuotaExceededError || error instanceof StorageUnavailableError) {
        showBanner(`保存失败，请重试（${error.message}）`);
      } else {
        showBanner('保存失败，请重试');
      }
    }
  }

  async function reloadLatest() {
    try {
      await repository.reload();
    } catch {
      showBanner('重新载入失败，请检查浏览器存储后重试');
      return;
    }
    const fresh = repository.taskById(taskRef.id);
    if (!fresh) {
      showBanner('该任务已被删除，无法继续编辑。当前输入已保留。', { retry: false });
      return;
    }
    taskRef = fresh;
    Object.assign(baseline, snapshotOfForm(fresh));
    titleInput.value = fresh.title;
    descInput.value = fresh.description;
    dueInput.value = fresh.dueDate || '';
    prioritySelect.value = fresh.priority;
    listSelect.value = fresh.listId;
    clearErrors();
    toast('已载入最新记录，可继续编辑', { type: 'info' });
    titleInput.focus();
  }

  async function requestDelete() {
    const fresh = repository.taskById(taskRef.id);
    if (!fresh) {
      showBanner('该任务已被删除。', { retry: false });
      return;
    }
    const ok = await confirmDialog({
      title: '删除任务',
      message: `删除后无法恢复，确定删除吗？`,
      detail: fresh.title,
      confirmLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await repository.deleteTask(taskRef.id);
      onDeleted(taskRef.id);
      closeNow();
    } catch (error) {
      if (error instanceof ConflictError || error instanceof StaleError) {
        showBanner(`${error.message}。请重新载入后再操作。`, { retry: false });
      } else {
        showBanner('删除失败，请重试');
      }
    }
  }

  /** @returns {Promise<boolean>} 是否已关闭（false 表示用户选择继续编辑或正在保存） */
  async function requestClose() {
    if (closed) return true;
    if (saving) return false;
    while (hasUnsavedChanges()) {
      const choice = await unsavedChangesDialog();
      if (choice !== 'discard') return false;
      break;
    }
    return closeNow();
  }

  function closeNow() {
    if (closed) return false;
    closed = true;
    modal.close();
    return true;
  }

  function hasUnsavedChanges() {
    const current = snapshotOfForm(readForm());
    return mode === 'create' ? !sameForm(initial, current) : !sameForm(baseline, current);
  }

  return {
    modal,
    requestClose,
    hasUnsavedChanges,
    focusTitle: () => titleInput.focus(),
    // 已关闭或被外部移除时句柄失效，避免残留句柄阻塞后续所有弹窗
    isOpen: () => !closed && Boolean(modal.dialog?.isConnected),
  };
}

export function unsavedChangesDialog() {
  return new Promise((resolve) => {
    const modal = createModal({
      title: '放弃修改？',
      onClose: () => settle('continue'),
      className: 'modal--confirm',
    });
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      modal.close();
      resolve(value);
    };
    modal.body.append(h('p', { class: 'confirm__message' }, '当前修改尚未保存，放弃后不会保留。'));
    // 默认焦点与 Esc 都停留在「继续编辑」，避免误丢输入（AC14）
    modal.footer.append(
      h('button', { type: 'button', class: 'button button--primary', 'data-autofocus': '', onclick: () => settle('continue') }, '继续编辑'),
      h('button', { type: 'button', class: 'button button--danger', onclick: () => settle('discard') }, '放弃修改'),
    );
  });
}

function snapshotOfForm(task) {
  return {
    title: toSingleLine(task?.title || ''),
    description: task?.description || '',
    dueDate: task?.dueDate || '',
    priority: task?.priority || 'medium',
    listId: task?.listId || '',
  };
}

function sameForm(a, b) {
  if (!a || !b) return false;
  return (
    a.title === b.title &&
    a.description === b.description &&
    a.dueDate === b.dueDate &&
    a.priority === b.priority &&
    a.listId === b.listId
  );
}

