import { h, confirmDialog, promptDialog, toast, createModal } from './dom.js';
import { ConflictError, StaleError, ValidationError } from '../core/repository.js';
import { INBOX_ID } from '../core/storage.js';
import { validateListName } from '../core/validation.js';

/** 清单管理（F05）：新建、重命名、删除；收集箱不可重命名或删除（AC11） */
export function openListManager({ repository, lists, onChange, onOpenList }) {
  const refresh = () => {
    body.replaceChildren(...renderItems());
  };
  const errorText = h('p', { class: 'field__error', role: 'alert' });

  const newButton = h('button', { type: 'button', class: 'button button--ghost', onclick: () => createList() }, '新建清单');
  const body = h('div', { class: 'list-manager' });

  function renderItems() {
    return lists().map((list) => {
      const count = repository.affectedTaskCount(list.id);
      const system = list.system || list.id === INBOX_ID;
      return h('div', { class: 'list-manager__row', 'data-list-id': list.id }, [
        h('button', {
          type: 'button',
          class: 'list-manager__name',
          onclick: () => {
            onOpenList(list.id);
          },
          title: '打开该清单',
        }, list.name),
        h('span', { class: 'list-manager__count' }, system ? '系统清单' : `${count} 个任务`),
        system
          ? h('span', { class: 'list-manager__system' }, '收集箱不可重命名或删除')
          : h('div', { class: 'list-manager__actions' }, [
              h('button', { type: 'button', class: 'button button--small button--ghost', onclick: () => rename(list) }, '重命名'),
              h('button', { type: 'button', class: 'button button--small button--danger-text', onclick: () => remove(list) }, '删除'),
            ]),
      ]);
    });
  }

  async function createList() {
    const name = await promptDialog({
      title: '新建清单',
      label: '清单名称（1～30 个字符）',
      value: '',
      validate: (value) => {
        const result = validateListName(value, lists().map((l) => l.name));
        return result.ok ? null : result.errors;
      },
    });
    if (name === null) return;
    try {
      await repository.createList(name);
      errorText.textContent = '';
      onChange();
      refresh();
      toast('清单已创建', { type: 'success' });
    } catch (error) {
      showListError(error);
    }
  }

  async function rename(list) {
    const name = await promptDialog({
      title: '重命名清单',
      label: '新名称',
      value: list.name,
      validate: (value) => {
        const result = validateListName(value, lists().filter((l) => l.id !== list.id).map((l) => l.name));
        return result.ok ? null : result.errors;
      },
    });
    if (name === null) return;
    try {
      await repository.renameList(list.id, name);
      errorText.textContent = '';
      onChange();
      refresh();
      toast('清单已重命名', { type: 'success' });
    } catch (error) {
      showListError(error);
    }
  }

  async function remove(list) {
    const affected = repository.affectedTaskCount(list.id);
    const ok = await confirmDialog({
      title: '删除清单',
      message: '清单内的全部任务将移至收集箱，任务会保留。',
      detail: `清单“${list.name}”中共有 ${affected} 个任务（含已完成），删除后都会移入收集箱。`,
      confirmLabel: '删除清单',
      danger: true,
    });
    if (!ok) return;
    try {
      await repository.deleteList(list.id);
      errorText.textContent = '';
      onChange();
      refresh();
      toast('清单已删除，任务已移至收集箱', { type: 'success' });
    } catch (error) {
      showListError(error);
    }
  }

  function showListError(error) {
    if (error instanceof ValidationError) {
      errorText.textContent = Object.values(error.errors)[0] || '名称无效';
    } else if (error instanceof ConflictError || error instanceof StaleError) {
      errorText.textContent = `${error.message}，请刷新后重试`;
    } else {
      errorText.textContent = '操作失败，请重试';
    }
  }

  const modal = createModal({ title: '清单管理', onClose: () => modal.close() });
  modal.body.append(newButton, errorText, body);
  modal.footer.append(h('button', { type: 'button', class: 'button button--primary', onclick: () => modal.close() }, '完成'));
  refresh();
  return modal;
}
