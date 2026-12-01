import { h, taskRow, emptyState, toast, confirmDialog, createModal, priorityBadge, dueLabel } from './dom.js';
import { openTaskForm } from './taskForm.js';
import { openListManager } from './listManager.js';
import { VIEWS, selectView, dateLabel, isOverdue } from '../core/views.js';
import { INBOX_ID, CorruptDataError, StorageUnavailableError } from '../core/storage.js';
import { ConflictError, StaleError, ValidationError } from '../core/repository.js';
import { watchDayChange } from '../core/clock.js';
import { localDateString } from '../core/text.js';

const NAV = [
  { key: VIEWS.today, label: '今日', countKey: 'today' },
  { key: VIEWS.next7, label: '未来 7 天', countKey: 'next7' },
  { key: VIEWS.all, label: '全部待办', countKey: 'allOpen' },
  { key: VIEWS.completed, label: '已完成', countKey: 'completed' },
];

const VIEW_TITLES = {
  [VIEWS.today]: '今日',
  [VIEWS.next7]: '未来 7 天',
  [VIEWS.all]: '全部待办',
  [VIEWS.completed]: '已完成',
};

/**
 * 应用主体：状态、导航、列表渲染、跨标签页同步、异常状态（F06～F08、第 8 节）。
 */
export function createApp({ repository, container, clock = () => localDateString() }) {
  const state = {
    view: VIEWS.today,
    listId: INBOX_ID,
    listTab: 'open',
    search: '',
    priority: 'all',
    phase: 'loading', // loading | ready | error
    error: null,
    busyTasks: new Set(),
  };
  let openForm = null;
  let lastNavTrigger = null;

  // ---- 结构 ----
  const items = new Map();
  const listItems = new Map();

  const menuButton = h('button', {
    type: 'button',
    class: 'icon-button nav-toggle',
    'aria-label': '打开导航菜单',
    'aria-expanded': 'false',
    'aria-controls': 'sidebar',
    onclick: () => toggleNav(),
  }, '☰');
  const brand = h('div', { class: 'brand' }, [h('span', { class: 'brand__mark', 'aria-hidden': 'true' }, '✓'), h('span', {}, 'Todo')]);
  const navList = h('ul', { class: 'nav__list' });
  const listNavSection = h('li', { class: 'nav__section' });
  const listNavLabel = h('h2', { class: 'nav__section-title' }, '清单');
  const listNavUl = h('ul', { class: 'nav__list nav__list--lists' });
  const manageListsButton = h('button', {
    type: 'button',
    class: 'button button--ghost button--block',
    onclick: () => openLists(),
  }, '管理清单');
  listNavSection.append(listNavLabel, listNavUl, manageListsButton);

  const dataNoteButton = h('button', { type: 'button', class: 'link-button', onclick: () => showDataNote(), title: '数据保存说明' }, '数据保存在哪里？');
  const sidebar = h('nav', { class: 'sidebar', id: 'sidebar', 'aria-label': '视图导航' }, [
    h('div', { class: 'sidebar__top' }, [brand, h('span', {})]),
    h('ul', { class: 'nav__list' }, NAV.map((item) => navItem(item))),
    listNavSection,
    h('div', { class: 'sidebar__footer' }, [dataNoteButton]),
  ]);
  const navBackdrop = h('div', { class: 'nav-backdrop', hidden: true, onclick: () => setNav(false) });

  const viewTitle = h('h1', { class: 'view__title', id: 'view-title' }, '今日');
  const viewCount = h('span', { class: 'view__count' }, '');
  const searchInput = h('input', {
    type: 'search',
    class: 'input input--search',
    placeholder: '搜索当前视图',
    'aria-label': '搜索当前视图',
    oninput: (e) => {
      state.search = e.target.value;
      renderContent();
    },
  });
  const clearFiltersButton = h('button', {
    type: 'button',
    class: 'link-button',
    hidden: true,
    onclick: () => clearFilters(),
  }, '清空条件');
  const prioritySelect = h(
    'select',
    {
      class: 'input select select--filter',
      'aria-label': '按优先级筛选',
      onchange: (e) => {
        state.priority = e.target.value;
        renderContent();
      },
    },
    [
      h('option', { value: 'all' }, '全部优先级'),
      h('option', { value: 'high' }, '高优先级'),
      h('option', { value: 'medium' }, '中优先级'),
      h('option', { value: 'low' }, '低优先级'),
    ],
  );
  const newTaskButton = h('button', { type: 'button', class: 'button button--primary', onclick: () => openCreate() }, '新增任务');
  const toolbar = h('div', { class: 'toolbar' }, [
    h('div', { class: 'toolbar__left' }, [viewTitle, viewCount]),
    h('div', { class: 'toolbar__right' }, [searchInput, prioritySelect, clearFiltersButton, newTaskButton]),
  ]);
  const bannerRegion = h('div', { class: 'banner-region' });
  const content = h('div', { class: 'content', role: 'region', 'aria-label': '任务列表', 'aria-live': 'polite' });
  const main = h('main', { class: 'main' }, [h('header', { class: 'topbar' }, [menuButton, brand.cloneNode(true)]), toolbar, bannerRegion, content]);

  const fab = h('button', {
    type: 'button',
    class: 'fab',
    'aria-label': '新增任务',
    onclick: () => openCreate(),
  }, h('span', { 'aria-hidden': 'true' }, '＋'));

  const toastRegion = h('div', { id: 'toast-region', class: 'toast-region', 'aria-live': 'polite' });
  const skipLink = h('a', { class: 'skip-link', href: '#main-content', onclick: (e) => { e.preventDefault(); content.focus?.(); } }, '跳到任务列表');

  container.replaceChildren(h('div', { class: 'app' }, [skipLink, sidebar, navBackdrop, main, fab, toastRegion]));
  content.setAttribute('tabindex', '-1');
  content.id = 'main-content';

  function navItem(item) {
    const count = h('span', { class: 'nav__count' }, '');
    const button = h('button', {
      type: 'button',
      class: 'nav__link',
      dataset: { view: item.key },
      onclick: (event) => {
        lastNavTrigger = event.currentTarget;
        navigate({ view: item.key });
      },
    }, [h('span', { class: 'nav__label' }, item.label), count]);
    items.set(item.key, { button, count, countKey: item.countKey });
    return h('li', {}, button);
  }

  function renderListNav() {
    listNavUl.replaceChildren(
      ...repository.lists.map((list) => {
        const count = h('span', { class: 'nav__count' }, '');
        const button = h('button', {
          type: 'button',
          class: 'nav__link nav__link--list',
          dataset: { list: list.id },
          onclick: (event) => {
            lastNavTrigger = event.currentTarget;
            navigate({ view: VIEWS.list, listId: list.id });
          },
        }, [h('span', { class: 'nav__label' }, list.name), count]);
        listItems.set(list.id, { button, count });
        return h('li', {}, button);
      }),
    );
  }

  function toggleNav() {
    const open = sidebar.classList.contains('is-open');
    setNav(!open);
  }

  function setNav(open) {
    sidebar.classList.toggle('is-open', open);
    navBackdrop.hidden = !open;
    menuButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      const first = sidebar.querySelector('.nav__link');
      first?.focus();
    } else {
      menuButton.focus();
    }
  }

  globalThis.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && sidebar.classList.contains('is-open')) {
      setNav(false);
    }
  });

  // ---- 导航（切换视图/页签时清空搜索与筛选，F07 / AC09）----
  async function navigate({ view, listId = state.listId, listTab = 'open', keepFilters = false }) {
    if (currentForm()) {
      const closed = await openForm.requestClose();
      if (!closed) return;
      openForm = null;
      // 关闭弹窗期间可能又有新的待办流程打开，保持当前视图不破坏用户现场
      if (openForm) return;
    }
    state.view = view;
    state.listId = listId;
    state.listTab = listTab;
    if (!keepFilters) {
      state.search = '';
      state.priority = 'all';
      searchInput.value = '';
      prioritySelect.value = 'all';
    }
    if (sidebar.classList.contains('is-open')) setNav(false);
    render();
    content.focus?.();
  }

  function clearFilters() {
    state.search = '';
    state.priority = 'all';
    searchInput.value = '';
    prioritySelect.value = 'all';
    renderContent();
  }

  // ---- 打开表单 ----
  function currentForm() {
    if (openForm && !openForm.isOpen()) openForm = null;
    return openForm;
  }

  function closeAllDialogs() {
    $$('.modal-backdrop').forEach((el) => el.remove());
    document.body.classList.remove('modal-open');
    openForm = null;
  }

  function openCreate() {
    if (currentForm()) {
      openForm.focusTitle();
      return;
    }
    const inListView = state.view === VIEWS.list;
    openForm = openTaskForm({
      mode: 'create',
      lists: repository.lists,
      inboxId: INBOX_ID,
      defaultListId: inListView ? state.listId : INBOX_ID,
      // 今日视图新增默认今天，其他视图默认不设置日期（F01）
      defaultDueDate: state.view === VIEWS.today ? clock() : '',
      repository,
      onSaved: (task, { created }) => {
        openForm = null;
        afterMutation();
        toast(`已添加到${listNameFor(task.listId)}`, { type: 'success' });
        void created;
      },
      onDeleted: () => {
        openForm = null;
        afterMutation();
      },
    });
  }

  function openDetail(task) {
    if (currentForm()) {
      openForm.focusTitle();
      return;
    }
    const fresh = repository.taskById(task.id) || task;
    openForm = openTaskForm({
      mode: 'edit',
      task: fresh,
      lists: repository.lists,
      inboxId: INBOX_ID,
      repository,
      onSaved: () => {
        openForm = null;
        afterMutation();
        toast('任务已保存', { type: 'success' });
      },
      onDeleted: (id) => {
        openForm = null;
        afterMutation();
        toast(`任务已删除${id ? '' : ''}`, { type: 'success' });
      },
    });
  }

  function openLists() {
    openListManager({
      repository,
      lists: () => repository.lists,
      onChange: () => afterMutation(),
      onOpenList: (id) => {
        closeAllDialogs();
        navigate({ view: VIEWS.list, listId: id });
      },
    });
  }

  async function toggleTask(task) {
    if (state.busyTasks.has(task.id)) return;
    state.busyTasks.add(task.id);
    renderContent();
    try {
      const next = task.status === 'completed' ? 'active' : 'completed';
      await repository.setStatus(task.id, next);
      afterMutation();
      // 状态变更持久化成功后才从当前列表移除（F03）
      toast(next === 'completed' ? '任务已完成' : '任务已重新打开', { type: 'success' });
    } catch (error) {
      reportMutationError(error);
    } finally {
      state.busyTasks.delete(task.id);
      renderContent();
    }
  }

  function afterMutation() {
    showBanner(null);
    render();
  }

  function reportMutationError(error) {
    if (error instanceof ValidationError) {
      toast(Object.values(error.errors)[0] || '输入有误', { type: 'error' });
    } else if (error instanceof ConflictError || error instanceof StaleError) {
      showSyncBanner(`${error.message}。已重新载入最新数据，你的输入未被覆盖。`, { actionLabel: '重新载入', onAction: () => refreshFromStore() });
    } else {
      showSyncBanner('保存失败，请重试。已保存的数据保持不变。', { actionLabel: '重试', onAction: () => refreshFromStore() });
    }
  }

  function showBanner(node) {
    bannerRegion.replaceChildren(node || '');
    if (!node) bannerRegion.replaceChildren();
  }

  function showSyncBanner(message, { actionLabel, onAction } = {}) {
    showBanner(
      h('div', { class: 'banner banner--error', role: 'alert' }, [
        h('span', {}, message),
        actionLabel ? h('button', { type: 'button', class: 'button button--small button--ghost', onclick: onAction }, actionLabel) : null,
      ]),
    );
  }

  // ---- 渲染 ----
  function render() {
    if (state.phase !== 'ready') {
      renderPhase();
      return;
    }
    renderListNav();
    renderNavCounts();
    renderContent();
  }

  function renderPhase() {
    if (state.phase === 'loading') {
      content.replaceChildren(h('div', { class: 'skeleton' }, [
        h('p', { class: 'skeleton__line' }, '正在读取本地数据…'),
        h('div', { class: 'skeleton__bar' }),
        h('div', { class: 'skeleton__bar skeleton__bar--short' }),
      ]));
      toolbar.hidden = true;
      fab.hidden = true;
      return;
    }
    if (state.phase === 'error') {
      toolbar.hidden = true;
      fab.hidden = true;
      content.replaceChildren(renderErrorState(state.error));
    }
  }

  function renderErrorState(error) {
    const isStorage = error instanceof StorageUnavailableError;
    return h('div', { class: 'empty-state empty-state--error' }, [
      h('p', { class: 'empty-state__title' }, isStorage ? '无法使用本地存储' : '本地数据无法读取'),
      h('p', { class: 'empty-state__text' }, error?.message || '数据可能已损坏或来自不兼容的版本。'),
      h('p', { class: 'empty-state__text' }, '原始数据不会被自动覆盖或清空，可先尝试重新读取。'),
      h('div', { class: 'empty-state__actions' }, [
        h('button', { type: 'button', class: 'button button--primary', onclick: () => retryLoad() }, '重新读取'),
        h('button', { type: 'button', class: 'button button--danger-text', onclick: () => requestReset() }, '重置全部数据'),
      ]),
    ]);
  }

  async function retryLoad() {
    state.phase = 'loading';
    renderPhase();
    try {
      await repository.reload();
      state.phase = 'ready';
      state.error = null;
      render();
    } catch (error) {
      state.phase = 'error';
      state.error = error;
      renderPhase();
    }
  }

  async function requestReset() {
    const ok = await confirmDialog({
      title: '重置全部数据',
      message: '重置会清空当前浏览器中的全部任务和清单，且无法恢复。确定继续吗？',
      confirmLabel: '清空并重新初始化',
      cancelLabel: '保留数据',
      danger: true,
      requireCheckbox: '我确认要永久删除这些数据',
    });
    if (!ok) return;
    try {
      await repository.reset();
      state.phase = 'ready';
      state.error = null;
      state.view = VIEWS.today;
      render();
      toast('数据已重置', { type: 'success' });
    } catch (error) {
      toast(`重置失败：${error.message}`, { type: 'error' });
    }
  }

  function renderNavCounts() {
    const counts = repository.counts(clock());
    for (const { button, count, countKey } of items.values()) {
      const value = counts[countKey] ?? 0;
      count.textContent = value ? String(value) : '';
      count.hidden = !value;
    }
    for (const [id, entry] of listItems.entries()) {
      const value = counts.byList[id] ?? 0;
      entry.count.textContent = value ? String(value) : '';
      entry.count.hidden = !value;
    }
  }

  function renderContent() {
    if (state.phase !== 'ready') return;
    toolbar.hidden = false;
    fab.hidden = false;
    const today = clock();
    const listName = state.view === VIEWS.list ? listNameFor(state.listId) : '';
    viewTitle.textContent = state.view === VIEWS.list ? listName || '清单' : VIEW_TITLES[state.view];
    document.title = `${viewTitle.textContent} · Todo`;

    const result = selectView({
      view: state.view,
      listId: state.listId,
      listTab: state.listTab,
      tasks: repository.tasks,
      today,
      search: state.search,
      priority: state.priority,
    });
    viewCount.textContent = `${result.total} 个任务`;
    clearFiltersButton.hidden = !(state.search.trim() || state.priority !== 'all');

    for (const [key, entry] of items.entries()) {
      entry.button.classList.toggle('is-active', key === state.view && state.view !== VIEWS.list);
      if (key === state.view && state.view !== VIEWS.list) entry.button.setAttribute('aria-current', 'page');
      else entry.button.removeAttribute('aria-current');
    }
    for (const [id, entry] of listItems.entries()) {
      const active = state.view === VIEWS.list && id === state.listId;
      entry.button.classList.toggle('is-active', active);
      if (active) entry.button.setAttribute('aria-current', 'page');
      else entry.button.removeAttribute('aria-current');
    }

    const nodes = [];
    if (state.view === VIEWS.list) nodes.push(listTabs());

    const hasTasks = repository.tasks.length > 0;
    if (!result.total) {
      const filtering = Boolean(state.search.trim() || state.priority !== 'all');
      const key = filtering ? 'noResults' : state.phase === 'ready' && !hasTasks ? 'firstUse' : result.emptyKey;
      nodes.push(emptyState(key || 'allEmpty', { onCreate: () => openCreate(), onClearFilters: () => clearFilters() }));
    } else {
      for (const group of result.groups) {
        if (!group.tasks.length) continue;
        nodes.push(
          h('section', { class: 'group' }, [
            group.label
              ? h('h2', { class: 'group__title' }, [
                  h('span', { class: 'group__title-text' }, group.label),
                  group.hint ? h('span', { class: 'group__hint' }, group.hint) : null,
                ])
              : null,
            h(
              'ul',
              { class: 'task-list' },
              group.tasks.map((task) =>
                taskRow({
                  task,
                  today,
                  listName: state.view === VIEWS.list ? '' : listNameFor(task.listId),
                  onOpen: (t) => openDetail(t),
                  onToggle: (t) => toggleTask(t),
                  busy: state.busyTasks.has(task.id),
                }),
              ),
            ),
          ]),
        );
      }
    }
    content.replaceChildren(...nodes);
  }

  function listTabs() {
    const mk = (tab, label) =>
      h('button', {
        type: 'button',
        class: `tab${state.listTab === tab ? ' is-active' : ''}`,
        'aria-pressed': state.listTab === tab ? 'true' : 'false',
        onclick: () => navigate({ view: VIEWS.list, listId: state.listId, listTab: tab }),
      }, label);
    return h('div', { class: 'tabs', role: 'group', 'aria-label': '清单任务状态' }, [mk('open', '待完成'), mk('done', '已完成')]);
  }

  function listNameFor(id) {
    return repository.listById(id)?.name || '';
  }

  function showDataNote() {
    const modal = createModal({ title: '数据保存说明', onClose: () => modal.close() });
    modal.body.append(
      h('ul', { class: 'note-list' }, [
        h('li', {}, '任务与清单只保存在当前浏览器本地，不上传服务器。'),
        h('li', {}, '首版不提供账号登录与多端同步：清除网站数据、更换浏览器或设备后，数据不会自动恢复。'),
        h('li', {}, '无痕/隐私模式下，关闭窗口时数据可能不会保留。'),
        h('li', {}, '断网时仍可正常使用已加载页面的全部功能。'),
      ]),
    );
    modal.footer.append(h('button', { type: 'button', class: 'button button--primary', 'data-autofocus': '', onclick: () => modal.close() }, '知道了'));
  }

  // ---- 外部变更：其他标签页保存后同步（F08 / AC15）----
  async function refreshFromStore() {
    try {
      await repository.reload();
      render();
    } catch (error) {
      state.phase = 'error';
      state.error = error;
      renderPhase();
    }
  }

  const stopWatchingStorage = repository.onExternalChange(async () => {
    // 其他标签页写入后同步最新已保存数据（F08）。
    // 表单打开且尚未保存时不覆盖输入：提交时由记录 revision 检查给出冲突提示（AC15 / AC16）。
    if (currentForm() && openForm.hasUnsavedChanges()) {
      renderNavCounts();
      return;
    }
    await refreshFromStore();
  });

  // 跨午夜或从后台返回时按新的本地日期重新分组（PRD 6.2 / AC17）。
  const stopDayWatch = watchDayChange(() => render(), { today: clock });

  async function start() {
    renderPhase();
    try {
      await repository.load();
      state.phase = 'ready';
      render();
    } catch (error) {
      state.phase = 'error';
      state.error = error instanceof StorageUnavailableError || error instanceof CorruptDataError ? error : error;
      renderPhase();
    }
  }

  return {
    start,
    state,
    refreshFromStore,
    destroy() {
      stopDayWatch();
      stopWatchingStorage?.();
    },
    openCreate,
    openDetail,
    navigate,
  };
}
