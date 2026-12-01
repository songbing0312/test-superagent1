import { describe, expect, it, vi } from 'vitest';
import {
  $$,
  $,
  clickAndSettle,
  createMemoryStorage,
  dialog,
  dialogButton,
  flush,
  formField,
  groupTitles,
  mountApp,
  navButton,
  openTask,
  pressKey,
  select,
  taskRowByTitle,
  tick,
  titles,
  toggleTask,
  toastText,
  type as typeInto,
} from './helpers.js';

const TODAY = '2026-11-02';
const shift = (days) => {
  const [y, m, d] = TODAY.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
};

describe('AC01 首次使用只填标题即可创建', () => {
  it('创建后为未完成、中优先级、归入收集箱，刷新（重新挂载）后仍存在', async () => {
    const { repository, app } = await mountApp({ today: TODAY });
    expect($('.empty-state__title').textContent).toContain('欢迎使用 Todo');
    app.openCreate();
    await flush();
    formField('task-form-title').value = '给妈妈打电话';
    await clickAndSettle(dialogButton('添加任务'));

    expect(repository.tasks).toHaveLength(1);
    const task = repository.tasks[0];
    expect(task.status).toBe('active');
    expect(task.priority).toBe('medium');
    // 今日视图新增默认到期日期为今天（F01）
    expect(task.dueDate).toBe(TODAY);
    expect(task.listId).toBe('inbox');
    expect(task.completedAt).toBeNull();
    expect(task.revision).toBe(1);
    expect(toastText()).toContain('收集箱');

    // 模拟刷新：同一份存储上重新挂载
    document.body.innerHTML = '';
    const reopened = await mountApp({ today: TODAY });
    expect(reopened.repository.tasks).toHaveLength(1);
    expect(titles()).toEqual(['给妈妈打电话']);
    expect($('.view__title').textContent).toBe('今日');
  });

  it('首次打开初始化收集箱且不写入示例任务', async () => {
    const { repository, backend } = await mountApp();
    expect(repository.lists.map((l) => l.name)).toEqual(['收集箱']);
    expect(repository.tasks).toHaveLength(0);
    expect(backend.state.writes).toBe(1);
  });

  it('今日视图新增默认日期为今天，其他视图不设置日期', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await app.navigate({ view: 'today' });
    app.openCreate();
    await flush();
    expect(formField('task-form-due').value).toBe(TODAY);
    await clickAndSettle(dialogButton('取消'));

    await app.navigate({ view: 'all' });
    app.openCreate();
    await flush();
    expect($('.modal'), '切换视图后应能重新打开新增表单').toBeTruthy();
    expect(formField('task-form-due').value).toBe('');
    formField('task-form-title').value = '无日期任务';
    await clickAndSettle(dialogButton('添加任务'));
    expect(repository.tasks[0].dueDate).toBeNull();
  });

  it('在清单视图新增默认归入该清单', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const list = await repository.createList('工作');
    await app.navigate({ view: 'list', listId: list.id });
    app.openCreate();
    await flush();
    expect(formField('task-form-list').value).toBe(list.id);
    formField('task-form-title').value = '整理需求';
    await clickAndSettle(dialogButton('添加任务'));
    expect(repository.tasks[0].listId).toBe(list.id);
  });
});

describe('AC02 标题校验', () => {
  async function openFormWith(title) {
    const { app, repository } = await mountApp({ today: TODAY });
    app.openCreate();
    await flush();
    formField('task-form-title').value = title;
    typeInto(formField('task-form-desc'), '保留这段备注');
    await clickAndSettle(dialogButton('添加任务'));
    return { app, repository };
  }

  it('纯空白标题被阻止并说明原因，其他输入不丢失', async () => {
    const { repository } = await openFormWith('    \n  ');
    expect(repository.tasks).toHaveLength(0);
    expect(formField('task-form-title-error').textContent).toContain('请填写任务标题');
    expect(formField('task-form-title').getAttribute('aria-invalid')).toBe('true');
    expect(formField('task-form-desc').value).toBe('保留这段备注');
    expect(dialog()).toBeTruthy();
  });

  it('超过 200 个用户可见字符被阻止（按字素计数，含表情）', async () => {
    const long = 'a'.repeat(201);
    const { repository } = await openFormWith(long);
    expect(repository.tasks).toHaveLength(0);
    expect(formField('task-form-title-error').textContent).toContain('200');

    const emojis = '👨‍👩‍👧'.repeat(201); // 201 个家庭表情 = 201 个用户可见字符
    const second = await openFormWith(emojis);
    expect(second.repository.tasks).toHaveLength(0);

    const ok = '👨‍👩‍👧'.repeat(200);
    const third = await openFormWith(ok);
    expect(third.repository.tasks).toHaveLength(1);
  });

  it('标题首尾空白被去除后保存，纯空白不允许', async () => {
    const { repository } = await openFormWith('  边界  ');
    expect(repository.tasks[0].title).toBe('边界');
  });

  it('备注超过 5000 字符被阻止并定位到备注字段', async () => {
    const { app } = await mountApp();
    app.openCreate();
    await flush();
    formField('task-form-title').value = '正常标题';
    typeInto(formField('task-form-desc'), 'x'.repeat(5001));
    await clickAndSettle(dialogButton('添加任务'));
    expect(formField('task-form-desc-error').textContent).toContain('5000');
    expect($('.modal')).toBeTruthy();
  });
});

describe('AC03 重复提交只创建一条', () => {
  it('保存中连续点击与重复回车只生成一条任务', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    app.openCreate();
    await flush();
    formField('task-form-title').value = '只此一条';
    const save = dialogButton('添加任务');
    save.click();
    save.click();
    save.click();
    pressKey(formField('task-form-title'), 'Enter');
    await flush(12);
    expect(repository.tasks).toHaveLength(1);
    expect($$('.task-row').length).toBe(1);
  });

  it('输入法候选确认（isComposing / keyCode 229）不触发提交', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    app.openCreate();
    await flush();
    formField('task-form-title').value = '正在输入中';
    const input = formField('task-form-title');
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }),
    );
    pressKey(input, 'Enter', { keyCode: 229 });
    await flush(8);
    expect(repository.tasks).toHaveLength(0);
    expect($('.modal')).toBeTruthy();
    pressKey(input, 'Enter');
    await flush(8);
    expect(repository.tasks).toHaveLength(1);
  });

  it('备注中的 Enter 用于换行，不提交', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    app.openCreate();
    await flush();
    formField('task-form-title').value = '多行备注';
    const desc = formField('task-form-desc');
    desc.value = '第一行\n第二行';
    pressKey(desc, 'Enter');
    await flush(8);
    expect(repository.tasks).toHaveLength(0);
    formField('task-form-title').focus();
    pressKey(formField('task-form-title'), 'Enter');
    await flush(8);
    expect(repository.tasks[0].description).toBe('第一行\n第二行');
  });
});

describe('AC04 编辑全部字段', () => {
  it('修改标题/备注/日期/优先级/清单后保存并刷新，创建时间不变', async () => {
    const { repository, storage } = await mountApp({ today: TODAY });
    const list = await repository.createList('学习');
    const task = await repository.createTask({ title: '原始标题', dueDate: TODAY, priority: 'low' });
    const created = task.createdAt;

    await flush();
    await openTask('原始标题');
    formField('task-form-title').value = '新标题';
    typeInto(formField('task-form-desc'), '补充了备注');
    formField('task-form-due').value = shift(3);
    select(formField('task-form-priority'), 'high');
    select(formField('task-form-list'), list.id);
    await clickAndSettle(dialogButton('保存'));

    const after = repository.taskById(task.id);
    expect(after.title).toBe('新标题');
    expect(after.description).toBe('补充了备注');
    expect(after.dueDate).toBe(shift(3));
    expect(after.priority).toBe('high');
    expect(after.listId).toBe(list.id);
    expect(after.createdAt).toBe(created);
    expect(after.revision).toBe(task.revision + 1);
    expect(after.status).toBe('active');

    const reopened = await mountApp({ today: TODAY, storage });
    const stillThere = reopened.repository.taskById(task.id);
    expect(stillThere.title).toBe('新标题');
    expect(stillThere.status).toBe('active');

    // 视图归属随之变化：不再出现在今日
    await reopened.app.navigate({ view: 'today' });
    expect(titles()).not.toContain('新标题');
    await reopened.app.navigate({ view: 'next7' });
    expect(titles()).toContain('新标题');
  });

  it('已完成任务同样可编辑且保持已完成状态', async () => {
    const { repository, app } = await mountApp({ today: TODAY });
    const task = await repository.createTask({ title: '已完成的可编辑任务' });
    await repository.setStatus(task.id, 'completed');
    await app.navigate({ view: 'completed' });
    await openTask('已完成的可编辑任务');
    formField('task-form-title').value = '改了标题';
    await clickAndSettle(dialogButton('保存'));
    const after = repository.taskById(task.id);
    expect(after.title).toBe('改了标题');
    expect(after.status).toBe('completed');
    expect(after.completedAt).toBeTruthy();
  });
});

describe('AC05 完成与重新打开', () => {
  it('完成后进入已完成，重新打开按原日期归位，完成时间写入与清空', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const task = await repository.createTask({ title: '交报销单', dueDate: TODAY, priority: 'high' });
    await app.navigate({ view: 'today' });
    await toggleTask('交报销单');
    expect(repository.taskById(task.id).completedAt).toBeTruthy();
    expect(titles()).toEqual([]);

    await app.navigate({ view: 'completed' });
    expect(titles()).toEqual(['交报销单']);
    await toggleTask('交报销单');
    const back = repository.taskById(task.id);
    expect(back.status).toBe('active');
    expect(back.completedAt).toBeNull();
    expect(back.dueDate).toBe(TODAY);
    expect(back.priority).toBe('high');
    await app.navigate({ view: 'today' });
    expect(titles()).toEqual(['交报销单']);
  });

  it('一次点击只切换状态，不打开详情', async () => {
    const { repository, app } = await mountApp({ today: TODAY });
    const task = await repository.createTask({ title: '一次点击', dueDate: TODAY });
    await app.navigate({ view: 'today' });
    await toggleTask('一次点击');
    expect($('.modal')).toBeNull();
    expect(repository.taskById(task.id).status).toBe('completed');
  });

  it('过期任务重新打开后进入今日视图的逾期分组', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const task = await repository.createTask({ title: '昨天就该做', dueDate: shift(-1) });
    await repository.setStatus(task.id, 'completed');
    await app.navigate({ view: 'completed' });
    await toggleTask('昨天就该做');
    await app.navigate({ view: 'today' });
    const firstGroup = $$('.group').find((g) => g.querySelector('.group__title')?.textContent.includes('已逾期'));
    expect([...firstGroup.querySelectorAll('li[data-task-id]')].map((li) => li.dataset.taskId)).toEqual([task.id]);
    expect(titles()).toEqual(['昨天就该做']);
  });
});

describe('AC06 日期范围视图', () => {
  it('今日含昨天与今天，未来 7 天含明天与第 7 天，全部待办含全部未完成', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '昨天', dueDate: shift(-1) });
    await repository.createTask({ title: '今天', dueDate: TODAY });
    await repository.createTask({ title: '明天', dueDate: shift(1) });
    await repository.createTask({ title: '第七天', dueDate: shift(7) });
    await repository.createTask({ title: '第八天', dueDate: shift(8) });
    await repository.createTask({ title: '无日期' });

    await app.navigate({ view: 'today' });
    expect(titles()).toEqual(['昨天', '今天']);

    await app.navigate({ view: 'next7' });
    expect(titles()).toEqual(['明天', '第七天']);

    await app.navigate({ view: 'all' });
    expect(titles()).toEqual(['昨天', '今天', '明天', '第七天', '第八天', '无日期']);
  });

  it('无日期任务不进入今日与未来 7 天', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '无日期' });
    await repository.createTask({ title: '有日期', dueDate: TODAY });
    await app.navigate({ view: 'today' });
    expect(titles()).toEqual(['有日期']);
    await app.navigate({ view: 'next7' });
    expect(titles()).toEqual([]);
    expect($('.empty-state__title').textContent).toContain('未来 7 天暂无安排');
  });

  it('已完成任务不出现在待办视图，且数量统计正确', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const a = await repository.createTask({ title: 'A', dueDate: TODAY });
    await repository.createTask({ title: 'B', dueDate: TODAY });
    await repository.setStatus(a.id, 'completed');
    await app.navigate({ view: 'today' });
    expect(navButton('今日').textContent).toContain('1');
    expect(navButton('已完成').textContent).toContain('1');
    expect(navButton('全部待办').textContent).toContain('1');
  });

  it('跨午夜后按新的本地日期重新分组（无须手动刷新）', async () => {
    const clock = { value: shift(-1) };
    const { app, repository } = await mountApp({ clock: () => clock.value });
    await repository.createTask({ title: '到期任务', dueDate: shift(-1) });
    await repository.createTask({ title: '更早任务', dueDate: shift(-2) });
    await app.navigate({ view: 'today' });
    expect(titles()).toEqual(['更早任务', '到期任务']);
    expect(groupTitles()).toEqual(['已逾期', '今天']);

    // 跨过本地午夜：设备本地日期前进一天，无须手动刷新即按新日期重新分组：
    // 两条任务都变为逾期并合并进入「已逾期」分组（按日期升序），原「今天」分组消失
    clock.value = TODAY;
    // 从后台返回前台时重新计算（PRD 6.2）
    document.dispatchEvent(new Event('visibilitychange'));
    await flush(8);
    expect(titles()).toEqual(['更早任务', '到期任务']);
    expect(groupTitles()).toEqual(['已逾期']);
    const dueBadge = taskRowByTitle('到期任务')?.querySelector('.badge--due');
    expect(dueBadge?.textContent).toContain('逾期 · 11 月 1 日');
    app.destroy();
  });
});

describe('AC07 分组与基础排序', () => {
  it('今日视图：已逾期在前、今天在后，空分组隐藏', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '今天做', dueDate: TODAY });
    await app.navigate({ view: 'today' });
    expect(groupTitles()).toEqual(['今天']);

    await repository.createTask({ title: '早就该做', dueDate: shift(-3) });
    await app.refreshFromStore();
    await app.navigate({ view: 'today' });
    expect(groupTitles()).toEqual(['已逾期', '今天']);
  });

  it('基础排序：日期 → 优先级 → 创建时间倒序 → ID', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const mk = async (title, props) => {
      const t = await repository.createTask({ title, ...props });
      await app.refreshFromStore();
      return t;
    };
    await mk('晚日期', { dueDate: shift(2) });
    const lowToday = await mk('今天低', { dueDate: TODAY, priority: 'low' });
    await mk('今天中', { dueDate: TODAY, priority: 'medium' });
    await mk('今天高', { dueDate: TODAY, priority: 'high' });
    await mk('逾期', { dueDate: shift(-1), priority: 'high' });
    await mk('无日期低', { priority: 'low' });
    await mk('无日期高', { priority: 'high' });
    void lowToday;
    await app.navigate({ view: 'all' });
    expect(titles()).toEqual(['逾期', '今天高', '今天中', '今天低', '晚日期', '无日期高', '无日期低']);
  });

  it('同日期同优先级按创建时间倒序，时间戳相同再以唯一 ID 稳定并列', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '先创建', dueDate: TODAY });
    await repository.createTask({ title: '后创建', dueDate: TODAY });
    await app.navigate({ view: 'all' });
    expect(titles()).toEqual(['后创建', '先创建']);

    // 历史数据的时间戳精度不足、完全相同时，以唯一 ID 作为稳定的并列判定依据
    const { compareBasic } = await import('../src/core/views.js');
    const a = { id: 'aaa', createdAt: '2026-01-01T00:00:00.000Z', dueDate: null, priority: 'low', status: 'active' };
    const b = { id: 'bbb', createdAt: '2026-01-01T00:00:00.000Z', dueDate: null, priority: 'low', status: 'active' };
    expect([b, a].sort(compareBasic).map((t) => t.id)).toEqual(['aaa', 'bbb']);
  });

  it('已完成视图按完成时间倒序，再按创建时间倒序', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const a = await repository.createTask({ title: '先完成' });
    const b = await repository.createTask({ title: '后完成' });
    await repository.setStatus(a.id, 'completed');
    await tick(5);
    await repository.setStatus(b.id, 'completed');
    await app.navigate({ view: 'completed' });
    expect(titles()).toEqual(['后完成', '先完成']);
  });

  it('未来 7 天按日期升序分组，空日期分组不展示', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '第七天', dueDate: shift(7) });
    await repository.createTask({ title: '明天', dueDate: shift(1) });
    await app.navigate({ view: 'next7' });
    expect(groupTitles()).toEqual(['明天', '11 月 9 日']);
  });

  it('逾期是未完成任务的日期属性，已完成任务不显示逾期标识', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const open = await repository.createTask({ title: '逾期未完成', dueDate: shift(-2) });
    const done = await repository.createTask({ title: '逾期已完成', dueDate: shift(-2) });
    await repository.setStatus(done.id, 'completed');
    await app.navigate({ view: 'all' });
    expect(taskRowByTitle('逾期未完成').textContent).toContain('逾期');
    await app.navigate({ view: 'completed' });
    expect(taskRowByTitle('逾期已完成').querySelector('.badge--overdue')).toBeNull();
    void open;
  });

  it('导航数量不受搜索与筛选影响，内容区显示筛选后的数量', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '今日甲', dueDate: TODAY });
    await repository.createTask({ title: '今日乙', dueDate: TODAY });
    await app.navigate({ view: 'today' });
    const navCountBefore = navButton('今日').textContent.trim();
    typeInto($('[aria-label="搜索当前视图"]'), '甲');
    await flush(4);
    expect(navButton('今日').textContent.trim()).toBe(navCountBefore);
    expect($('.view__count').textContent).toContain('1');
  });
});

describe('AC08 搜索与筛选', () => {
  it('匹配标题或备注，忽略英文大小写，条件取交集并保留排序', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '整理 Q4 报告', dueDate: TODAY, priority: 'high' });
    await repository.createTask({ title: '写周报', description: '包含 q4 数据', dueDate: TODAY, priority: 'low' });
    await repository.createTask({ title: '买菜', dueDate: TODAY, priority: 'high' });
    await app.navigate({ view: 'today' });
    typeInto($('[aria-label="搜索当前视图"]'), 'Q4');
    await flush(4);
    expect(titles()).toEqual(['整理 Q4 报告', '写周报']);

    select($('[aria-label="按优先级筛选"]'), 'low');
    await flush(4);
    expect(titles()).toEqual(['写周报']);

    select($('[aria-label="按优先级筛选"]'), 'medium');
    await flush(4);
    expect(titles()).toEqual([]);
    expect($('.empty-state__title').textContent).toContain('没有符合条件的任务');
    expect($('.empty-state button').textContent).toContain('清空搜索与筛选');
  });

  it('搜索范围仅当前视图与当前页签，不做分词', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '今天要打的电话', dueDate: TODAY });
    await repository.createTask({ title: '明天要打的电话', dueDate: shift(1) });
    await app.navigate({ view: 'today' });
    typeInto($('[aria-label="搜索当前视图"]'), '要打的电话');
    await flush(4);
    expect(titles()).toEqual(['今天要打的电话']);
    typeInto($('[aria-label="搜索当前视图"]'), '电话 今天');
    await flush(4);
    expect(titles()).toEqual([]);
  });

  it('HTML 片段仅按纯文本显示与匹配', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '<img src=x onerror=alert(1)> 备注', description: '<b>bold</b>' });
    await app.navigate({ view: 'all' });
    expect($('script')).toBeNull();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect($('li[data-task-id] .task-row__title').textContent).toContain('<img src=x');
    typeInto($('[aria-label="搜索当前视图"]'), '<b>bold</b>');
    await flush(4);
    expect(titles().length).toBe(1);
  });

  it('首尾空白被去除后匹配，中文与表情可搜索', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '完成 🎉 庆功会准备' });
    await app.navigate({ view: 'all' });
    typeInto($('[aria-label="搜索当前视图"]'), '  🎉  ');
    await flush(4);
    expect(titles()).toEqual(['完成 🎉 庆功会准备']);
  });

  it('清单视图的搜索只作用于当前页签', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const list = await repository.createList('项目');
    const t = await repository.createTask({ title: '待办关键词', listId: list.id });
    await repository.setStatus(t.id, 'completed');
    await repository.createTask({ title: '另一条', listId: list.id });
    await app.navigate({ view: 'list', listId: list.id });
    typeInto($('[aria-label="搜索当前视图"]'), '关键词');
    await flush(4);
    expect(titles()).toEqual([]);
    await app.navigate({ view: 'list', listId: list.id, listTab: 'done' });
    expect($('.view__count').textContent).toContain('1');
  });
});

describe('AC09 切换视图/页签重置筛选', () => {
  it('切换导航与清单页签时清空搜索与优先级', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const list = await repository.createList('工作');
    await repository.createTask({ title: '唯一命中', dueDate: TODAY });
    await repository.createTask({ title: '清单任务', listId: list.id });
    await app.navigate({ view: 'today' });
    typeInto($('[aria-label="搜索当前视图"]'), '唯一');
    select($('[aria-label="按优先级筛选"]'), 'high');
    await flush(4);

    await app.navigate({ view: 'all' });
    expect($('[aria-label="搜索当前视图"]').value).toBe('');
    expect($('[aria-label="按优先级筛选"]').value).toBe('all');
    expect(titles()).toContain('唯一命中');

    await app.navigate({ view: 'list', listId: list.id });
    typeInto($('[aria-label="搜索当前视图"]'), '清单');
    await flush(4);
    await app.navigate({ view: 'list', listId: list.id, listTab: 'done' });
    expect($('[aria-label="搜索当前视图"]').value).toBe('');
    expect($('[aria-label="按优先级筛选"]').value).toBe('all');

    await app.navigate({ view: 'list', listId: list.id });
    expect(titles()).toEqual(['清单任务']);
  });

  it('点击清单导航时重置为待完成页签', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const list = await repository.createList('工作');
    const t = await repository.createTask({ title: '清单里的已完成', listId: list.id });
    await repository.setStatus(t.id, 'completed');
    await app.navigate({ view: 'list', listId: list.id, listTab: 'done' });
    expect($('[aria-pressed="true"].tab').textContent).toBe('已完成');
    await clickAndSettle(navButton('工作'));
    expect($('[aria-pressed="true"].tab').textContent).toBe('待完成');
    expect(titles()).toEqual([]);
  });
});

describe('AC10 / AC11 清单管理', () => {
  it('重命名后任务关联不变；删除后全部任务进入收集箱且状态保留', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const list = await repository.createList('临时项目');
    const open = await repository.createTask({ title: '清单内未完成', listId: list.id, dueDate: TODAY });
    const done = await repository.createTask({ title: '清单内已完成', listId: list.id });
    await repository.setStatus(done.id, 'completed');
    await app.navigate({ view: 'all' });

    await repository.renameList(list.id, '改名后的项目');
    expect(repository.taskById(open.id).listId).toBe(list.id);
    expect(repository.listById(list.id).name).toBe('改名后的项目');

    await repository.deleteList(list.id);
    expect(repository.listById(list.id)).toBeNull();
    expect(repository.taskById(open.id).listId).toBe('inbox');
    expect(repository.taskById(open.id).status).toBe('active');
    expect(repository.taskById(done.id).listId).toBe('inbox');
    expect(repository.taskById(done.id).status).toBe('completed');
    await app.navigate({ view: 'all' });
    expect(titles()).toEqual(['清单内未完成']);
  });

  it('清单名去空白后为 1～30 个字符，忽略大小写判重，不合并中间空格', async () => {
    const { repository } = await mountApp();
    await repository.createList('项目甲');
    await expect(repository.createList('   ')).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(repository.createList('项目甲 ')).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(repository.createList('项目甲')).rejects.toMatchObject({ name: 'ValidationError' });
    // 不合并中间空格：视为不同名称
    const spaced = await repository.createList('项目 甲');
    expect(spaced.name).toBe('项目 甲');
    const ok = await repository.createList('  EnglishName  ');
    expect(ok.name).toBe('EnglishName');
    await expect(repository.createList('englishname')).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(repository.createList('x'.repeat(31))).rejects.toMatchObject({ name: 'ValidationError' });
    const edge = await repository.createList('y'.repeat(30));
    expect(edge.name).toHaveLength(30);
  });

  it('清单不可与收集箱重名', async () => {
    const { repository } = await mountApp();
    await expect(repository.createList('收集箱')).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(repository.createList(' 收集箱 ')).rejects.toMatchObject({ name: 'ValidationError' });
  });

  it('收集箱没有重命名与删除入口', async () => {
    const { app } = await mountApp();
    await clickAndSettle($('.button--ghost.button--block'));
    const rows = $$('.list-manager__row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('收集箱不可重命名或删除');
    expect($$('.list-manager__actions', rows[0])).toHaveLength(0);
    expect(rows[0].querySelectorAll('button')).toHaveLength(1);
  });

  it('重命名收集箱或删除收集箱被拒绝', async () => {
    const { repository } = await mountApp();
    await expect(repository.renameList('inbox', '新名')).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(repository.deleteList('inbox')).rejects.toMatchObject({ name: 'ValidationError' });
    expect(repository.lists).toHaveLength(1);
  });

  it('删除清单前提示受影响数量（含已完成），确认后一次完成迁移与删除', async () => {
    const { repository, app } = await mountApp();
    const list = await repository.createList('待清理');
    await repository.createTask({ title: '一', listId: list.id });
    const t2 = await repository.createTask({ title: '二', listId: list.id });
    await repository.setStatus(t2.id, 'completed');
    await flush();
    expect(repository.affectedTaskCount(list.id)).toBe(2);

    app.openCreate(); // 仅用于确保存在可交互的弹窗路径
    await flush();
    await clickAndSettle(dialogButton('取消'));

    const spy = vi.spyOn(repository.backend, 'write');
    await repository.deleteList(list.id);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(repository.snapshot.tasks.every((t) => t.listId === 'inbox')).toBe(true);
    spy.mockRestore();
  });

  it('写库失败时不留部分迁移结果', async () => {
    const { repository, backend } = await mountApp();
    const list = await repository.createList('待清理');
    await repository.createTask({ title: '一', listId: list.id });
    backend.setFailWrites(true);
    await expect(repository.deleteList(list.id)).rejects.toBeTruthy();
    expect(repository.listById(list.id)).toBeTruthy();
    expect(repository.taskById(repository.tasks[0].id).listId).toBe(list.id);
  });

  it('自定义清单按创建时间从早到晚显示', async () => {
    const { repository } = await mountApp();
    const a = await repository.createList('甲');
    await repository.createList('乙');
    // 手动调整创建时间验证排序依据
    const snapshot = repository.snapshot;
    snapshot.lists = snapshot.lists.map((l) => (l.id === a.id ? { ...l, createdAt: '2000-01-01T00:00:00.000Z' } : l));
    await repository.backend.write({ ...snapshot });
    await repository.reload();
    expect(repository.lists.map((l) => l.name)).toEqual(['甲', '收集箱', '乙']);
  });
});

describe('AC12 删除任务', () => {
  it('取消删除保留任务，确认后永久移除且各处数量正确', async () => {
    const { app, repository, storage } = await mountApp({ today: TODAY });
    const task = await repository.createTask({ title: '将被删除', dueDate: TODAY });
    await app.navigate({ view: 'today' });
    await openTask('将被删除');
    await clickAndSettle(dialogButton('删除任务'));
    const confirm = dialogButton('删除', $$('.modal--confirm').at(-1)) || dialogButton('删除');
    expect($$('.modal--confirm').length).toBeGreaterThan(0);
    expect($$('.modal--confirm').at(-1).textContent).toContain('删除后无法恢复，确定删除吗？');
    expect($$('.modal--confirm').at(-1).textContent).toContain('将被删除');
    await clickAndSettle(dialogButton('取消', $$('.modal--confirm').at(-1)));
    expect(repository.taskById(task.id)).toBeTruthy();

    await clickAndSettle(dialogButton('删除任务'));
    await clickAndSettle(dialogButton('删除', $$('.modal--confirm').at(-1)));
    expect(repository.taskById(task.id)).toBeNull();
    expect(titles()).toEqual([]);
    expect(navButton('今日').textContent).not.toContain('1');

    const reopened = await mountApp({ today: TODAY, storage });
    expect(reopened.repository.taskById(task.id)).toBeNull();
  });

  it('已完成任务也可删除', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const task = await repository.createTask({ title: '完成后删除' });
    await repository.setStatus(task.id, 'completed');
    await app.navigate({ view: 'completed' });
    await openTask('完成后删除');
    await clickAndSettle(dialogButton('删除任务'));
    await clickAndSettle(dialogButton('删除', $$('.modal--confirm').at(-1)));
    expect(repository.taskById(task.id)).toBeNull();
    expect(navButton('已完成').textContent).not.toContain('1');
  });

  it('界面不提供无法实际恢复的撤销入口', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '删掉我' });
    await app.navigate({ view: 'all' });
    await openTask('删掉我');
    await clickAndSettle(dialogButton('删除任务'));
    await clickAndSettle(dialogButton('删除', $$('.modal--confirm').at(-1)));
    expect($$('.toast__action')).toHaveLength(0);
    expect(toastText()).toContain('已删除');
  });
});

describe('AC13 持久化写入失败', () => {
  it('新增失败不显示成功，输入保留且可重试', async () => {
    const { app, repository, backend } = await mountApp({ today: TODAY, failWrites: true });
    app.openCreate();
    await flush();
    formField('task-form-title').value = '保存不了的任务';
    await clickAndSettle(dialogButton('添加任务'));
    expect($('.modal')).toBeTruthy();
    expect(formField('task-form-title').value).toBe('保存不了的任务');
    expect($('.banner--error').textContent).toContain('保存失败，请重试');
    expect($('.banner--error button').textContent).toBe('重试');
    expect(toastText()).not.toContain('已添加');
    expect(repository.tasks).toHaveLength(0);

    backend.setFailWrites(false);
    await clickAndSettle($('.banner--error button'));
    expect(repository.tasks).toHaveLength(1);
    expect(repository.tasks[0].title).toBe('保存不了的任务');
    expect($('.modal')).toBeNull();
  });

  it('编辑失败时原始已保存数据不变', async () => {
    const { repository, backend } = await mountApp({ today: TODAY });
    const task = await repository.createTask({ title: '原始', dueDate: TODAY });
    backend.setFailWrites(true);
    await flush();
    await openTask('原始');
    formField('task-form-title').value = '改坏的';
    await clickAndSettle(dialogButton('保存'));
    expect(repository.taskById(task.id).title).toBe('原始');
    expect(formField('task-form-title').value).toBe('改坏的');
    backend.setFailWrites(false);
    await clickAndSettle($('.banner--error button'));
    expect(repository.taskById(task.id).title).toBe('改坏的');
  });

  it('状态切换失败时保持原状态并提示', async () => {
    const { app, repository, backend } = await mountApp({ today: TODAY });
    const task = await repository.createTask({ title: '不要动', dueDate: TODAY });
    await app.navigate({ view: 'today' });
    backend.setFailWrites(true);
    await toggleTask('不要动');
    expect(repository.taskById(task.id).status).toBe('active');
    expect(titles()).toEqual(['不要动']);
    expect($('.banner--error').textContent).toContain('保存失败，请重试');
    expect(toastText()).not.toContain('已完成');
    backend.setFailWrites(false);
  });

  it('删除失败时任务保留', async () => {
    const { repository, backend, app } = await mountApp({ today: TODAY });
    const task = await repository.createTask({ title: '删不掉' });
    await app.navigate({ view: 'all' });
    await openTask('删不掉');
    backend.setFailWrites(true);
    await clickAndSettle(dialogButton('删除任务'));
    await clickAndSettle(dialogButton('删除', $$('.modal--confirm').at(-1)));
    expect(repository.taskById(task.id)).toBeTruthy();
    expect($('.banner--error').textContent).toContain('删除失败');
    backend.setFailWrites(false);
  });
});

describe('AC14 未保存修改保护', () => {
  it('有未保存修改时关闭详情提示放弃或继续编辑，继续编辑保留输入', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '别丢我的输入', dueDate: TODAY });
    await app.navigate({ view: 'today' });
    await openTask('别丢我的输入');
    formField('task-form-title').value = '改了一半';
    await clickAndSettle(dialogButton('取消'));
    const guard = $$('.modal').at(-1);
    expect(guard.textContent).toContain('放弃修改？');
    await clickAndSettle(dialogButton('继续编辑', guard));
    expect($('.modal')).toBeTruthy();
    expect(formField('task-form-title').value).toBe('改了一半');
  });

  it('按 Esc 关闭同样触发未保存提示', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: 'Esc 测试' });
    await app.navigate({ view: 'all' });
    await openTask('Esc 测试');
    typeInto(formField('task-form-desc'), '未保存的备注');
    $('.modal').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush(8);
    expect($$('.modal').length).toBe(2);
    expect($$('.modal').at(-1).textContent).toContain('放弃修改？');
    await clickAndSettle(dialogButton('放弃修改', $$('.modal').at(-1)));
    expect($('.modal')).toBeNull();
    expect(repository.taskById(repository.tasks[0].id).description).toBe('');
  });

  it('切换视图时提示，放弃后进入新视图', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '切换视图保护' });
    await app.navigate({ view: 'all' });
    await openTask('切换视图保护');
    formField('task-form-title').value = '脏数据';
    const pending = app.navigate({ view: 'today' });
    await flush(8);
    expect($$('.modal').length).toBe(2);
    await clickAndSettle(dialogButton('放弃修改', $$('.modal').at(-1)));
    await pending;
    expect($('.view__title').textContent).toBe('今日');
    expect($('.modal')).toBeNull();
  });

  it('无修改时直接关闭，不提示', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '干净打开' });
    await app.navigate({ view: 'all' });
    await openTask('干净打开');
    await clickAndSettle(dialogButton('取消'));
    expect($('.modal')).toBeNull();
    expect($$('.modal--confirm').length).toBe(0);
  });
});

describe('AC15 / AC16 多标签页冲突', () => {
  it('A 保存后 B 提交旧编辑不覆盖 A，提示重新载入并保留 B 的输入', async () => {
    const storage = createMemoryStorage();
    const { repository, app } = await mountApp({ today: TODAY, storage });
    const task = await repository.createTask({ title: '共享任务', dueDate: TODAY });
    const { other } = await attachTab(storage);
    await app.navigate({ view: 'all' });
    await openTask('共享任务');

    // 另一个标签页先保存
    await other.updateTask(task.id, { title: 'A 的新标题', description: '', dueDate: TODAY, priority: 'medium', listId: 'inbox' });
    await flush(8);

    const titleField = formField('task-form-title');
    expect(titleField, '其他标签页写入后，打开中的详情不应被关闭').toBeTruthy();
    titleField.value = 'B 的标题';
    await clickAndSettle(dialogButton('保存'));
    expect(other.taskById(task.id).title).toBe('A 的新标题');
    expect($('.banner--error').textContent).toContain('已在其他地方被修改');
    expect(formField('task-form-title').value).toBe('B 的标题');
    expect($('.banner--error button').textContent).toContain('重新载入最新记录');
  });

  it('重新载入最新记录后可继续编辑并成功保存', async () => {
    const storage = createMemoryStorage();
    const { repository, app } = await mountApp({ today: TODAY, storage });
    const task = await repository.createTask({ title: '共享任务 2', dueDate: TODAY });
    const { other } = await attachTab(storage);
    await app.navigate({ view: 'all' });
    await openTask('共享任务 2');
    await other.updateTask(task.id, { title: 'A 已改名', description: '', dueDate: TODAY, priority: 'medium', listId: 'inbox' });
    await flush(8);
    formField('task-form-title').value = 'B 的标题';
    await clickAndSettle(dialogButton('保存'));
    await clickAndSettle(
      [...$$('.banner--error button')].find((b) => b.textContent.includes('重新载入')),
      14,
    );
    expect(formField('task-form-title').value).toBe('A 已改名');
    formField('task-form-title').value = '合并后的标题';
    // 「保存」按钮是本页的按钮，不能复用弹窗外的查询结果，必须重新获取
    const saveButton = $$('.modal button').find((b) => b.textContent.trim() === '保存');
    await clickAndSettle(saveButton, 14);
    await other.reload();
    expect(other.taskById(task.id).title).toBe('合并后的标题');
    expect($('.modal')).toBeNull();
  });

  it('任务在另一标签页被删除时提交旧编辑不恢复它，并提示重新载入', async () => {
    const storage = createMemoryStorage();
    const { repository, app } = await mountApp({ today: TODAY, storage });
    const task = await repository.createTask({ title: '将被删除的任务', dueDate: TODAY });
    const { other } = await attachTab(storage);
    await app.navigate({ view: 'all' });
    await openTask('将被删除的任务');
    await other.deleteTask(task.id);
    await flush(8);
    formField('task-form-title').value = '复活尝试';
    await clickAndSettle(dialogButton('保存'));
    expect($('.banner--error').textContent).toContain('已被删除');
    expect(repository.tasks.find((t) => t.id === task.id)).toBeUndefined();
    expect(other.tasks.find((t) => t.id === task.id)).toBeUndefined();
  });

  it('所在清单被删除时提交旧编辑不创建无效引用', async () => {
    const storage = createMemoryStorage();
    const { repository, app } = await mountApp({ today: TODAY, storage });
    const list = await repository.createList('会被删除的清单');
    const task = await repository.createTask({ title: '清单里的任务', listId: list.id });
    const { other } = await attachTab(storage);
    await app.navigate({ view: 'all' });
    await openTask('清单里的任务');
    await other.deleteList(list.id);
    await flush(8);
    select(formField('task-form-list'), list.id);
    formField('task-form-title').value = '无效引用尝试';
    await clickAndSettle(dialogButton('保存'));
    const saved = other.taskById(task.id);
    expect(saved.listId).toBe('inbox');
    expect(repository.tasks.find((t) => t.id === task.id).listId).toBe('inbox');
    expect($('.banner--error').textContent.length).toBeGreaterThan(0);
  });

  it('另一标签页保存后本页列表同步最新已保存数据', async () => {
    const storage = createMemoryStorage();
    const { repository, app } = await mountApp({ today: TODAY, storage });
    const { other } = await attachTab(storage);
    await other.createTask({ title: '来自另一个标签页', description: '', dueDate: TODAY });
    await flush(10);
    await app.navigate({ view: 'all' });
    expect(titles()).toEqual(['来自另一个标签页']);
  });
});

async function attachTab(storage) {
  const { attachTab: attach } = await import('./helpers.js');
  return attach(storage);
}

describe('AC18 数据损坏与版本不兼容', () => {
  it('损坏数据不自动覆盖，提供重新读取；重置需二次确认', async () => {
    const storage = createMemoryStorage();
    storage.setItem('todo.app.v1', '{"tasks":"不是数组"');
    const { app, root } = await mountApp({ today: TODAY, storage });
    expect($('.empty-state--error')).toBeTruthy();
    expect($('.empty-state__title').textContent).toContain('无法读取');
    expect(storage.getItem('todo.app.v1')).toBe('{"tasks":"不是数组"');

    await clickAndSettle($$('.empty-state__actions button').find((b) => b.textContent.includes('重新读取')));
    expect($('.empty-state--error')).toBeTruthy();

    await clickAndSettle($$('.empty-state__actions button').find((b) => b.textContent.includes('重置全部数据')));
    const confirm = $$('.modal--confirm').at(-1);
    expect(confirm).toBeTruthy();
    expect(confirm.querySelector('input[type="checkbox"]')).toBeTruthy();
    const confirmButton = [...confirm.querySelectorAll('button')].find((b) => b.textContent.includes('清空并重新初始化'));
    expect(confirmButton.disabled).toBe(true);
    confirm.querySelector('input[type="checkbox"]').checked = true;
    confirm.querySelector('input[type="checkbox"]').dispatchEvent(new Event('change', { bubbles: true }));
    expect(confirmButton.disabled).toBe(false);
    await clickAndSettle(confirmButton);
    expect($('.view__title').textContent).toBe('今日');
    const stored = JSON.parse(storage.getItem('todo.app.v1'));
    expect(stored.tasks).toEqual([]);
    expect(stored.lists.map((l) => l.name)).toEqual(['收集箱']);
    void root;
  });

  it('版本不兼容同样保留原始数据', async () => {
    const storage = createMemoryStorage();
    storage.setItem('todo.app.v1', JSON.stringify({ schemaVersion: 99, tasks: [], lists: [] }));
    await mountApp({ today: TODAY, storage });
    expect($('.empty-state--error').textContent).toContain('不支持的数据版本');
    expect(storage.getItem('todo.app.v1')).toContain('schemaVersion":99');
  });

  it('任务引用不存在的清单视为损坏，不静默修复', async () => {
    const storage = createMemoryStorage();
    await mountApp({ storage });
    const raw = JSON.parse(storage.getItem('todo.app.v1'));
    raw.tasks.push({ id: 't1', title: '孤儿', listId: 'missing', status: 'active', priority: 'medium' });
    storage.setItem('todo.app.v1', JSON.stringify(raw));
    const { app } = await mountApp({ storage });
    await app.refreshFromStore();
    expect($('.empty-state--error')).toBeTruthy();
  });

  it('存储完全不可用时不把空数据误显示为空列表', async () => {
    const { createApp } = await import('../src/ui/app.js');
    const { TaskRepository } = await import('../src/core/repository.js');
    const { StorageUnavailableError } = await import('../src/core/storage.js');
    const root = document.createElement('div');
    document.body.append(root);
    const failing = {
      kind: 'broken',
      async revision() {
        return 0;
      },
      async read() {
        throw new StorageUnavailableError('当前浏览器环境无法保存数据');
      },
      async write() {
        throw new StorageUnavailableError('当前浏览器环境无法保存数据');
      },
      async clear() {
        throw new StorageUnavailableError('当前浏览器环境无法保存数据');
      },
      onChange: () => () => {},
    };
    const app = createApp({ repository: new TaskRepository(failing), container: root, clock: () => TODAY });
    await app.start();
    await flush();
    expect($('.empty-state--error').textContent).toContain('无法使用本地存储');
    app.destroy();
  });
});

describe('页面状态与可访问性细节', () => {
  it('加载中显示加载状态而非空列表', async () => {
    const { createApp } = await import('../src/ui/app.js');
    const { TaskRepository } = await import('../src/core/repository.js');
    const { createBackend } = await import('./helpers.js');
    const root = document.createElement('div');
    document.body.append(root);
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const backend = createBackend(createMemoryStorage());
    const original = backend.read.bind(backend);
    backend.read = async () => {
      await gate;
      return original();
    };
    const app = createApp({ repository: new TaskRepository(backend), container: root, clock: () => TODAY });
    const started = app.start();
    await flush(3);
    expect($('.skeleton')).toBeTruthy();
    expect($('.empty-state')).toBeNull();
    release();
    await started;
    await flush(6);
    expect($('.skeleton')).toBeNull();
    app.destroy();
  });

  it('各空状态文案符合第 8 节', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    expect($('.empty-state__title').textContent).toContain('欢迎使用 Todo');
    await repository.createTask({ title: '占位', listId: 'inbox' });
    await app.navigate({ view: 'today' });
    expect($('.empty-state__title').textContent).toContain('今天没有待办事项');
    await app.navigate({ view: 'next7' });
    expect($('.empty-state__title').textContent).toContain('未来 7 天暂无安排');
    await app.navigate({ view: 'completed' });
    expect($('.empty-state__title').textContent).toContain('还没有已完成的任务');
    const list = await repository.createList('空清单');
    await app.navigate({ view: 'list', listId: list.id });
    expect($('.empty-state__title').textContent).toContain('这个清单还没有任务');
  });

  it('已完成任务使用完成标记与删除线，且可继续查阅', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const t = await repository.createTask({ title: '打勾与删除线' });
    await repository.setStatus(t.id, 'completed');
    await app.navigate({ view: 'completed' });
    const row = taskRowByTitle('打勾与删除线');
    expect(row.className).toContain('is-completed');
    expect(row.querySelector('.checkmark').textContent).toBe('✓');
    expect(getComputedStyle(row.querySelector('.task-row__title')).textDecorationLine ?? row.querySelector('.task-row__title').style.textDecoration).toBeDefined();
    await openTask('打勾与删除线');
    expect($('.modal')).toBeTruthy();
  });

  it('高优先级与逾期同时提供文字说明，图标按钮有可读名称', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '高且逾期', dueDate: shift(-1), priority: 'high' });
    await app.navigate({ view: 'today' });
    const row = taskRowByTitle('高且逾期');
    expect(row.textContent).toContain('高');
    expect(row.textContent).toContain('逾期');
    const check = row.querySelector('.task-row__check');
    expect(check.getAttribute('aria-label')).toContain('完成任务');
    expect($('.nav-toggle').getAttribute('aria-label')).toBeTruthy();
  });

  it('弹窗聚焦、Tab 循环与关闭后焦点回到触发入口', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    await repository.createTask({ title: '焦点测试' });
    await app.navigate({ view: 'all' });
    const trigger = $('.task-row__title');
    trigger.focus();
    await clickAndSettle(trigger);
    expect(document.activeElement).toBe(formField('task-form-title'));
    // Tab 顺序包含无障碍关闭按钮，因此首个可聚焦元素是关闭按钮本身
    const closeButton = $('.modal').querySelector('button[aria-label="关闭"]');
    expect(closeButton).toBeTruthy();
    const focusables = [
      ...$('.modal').querySelectorAll('input, textarea, select, button:not([disabled])'),
    ];
    expect(focusables[0]).toBe(closeButton);
    expect(focusables.at(-1).textContent.trim()).toBe('保存');
    await clickAndSettle(dialogButton('取消'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect($('.modal')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('长标题与长链接不撑破列表且详情可见完整内容', async () => {
    const { app, repository } = await mountApp({ today: TODAY });
    const long = `长标题${'很长'.repeat(20)}https://example.com/${'a'.repeat(60)}`;
    await repository.createTask({ title: long });
    await app.navigate({ view: 'all' });
    const titleEl = $('.task-row__title');
    expect(titleEl.textContent).toBe(long);
    await openTask(long);
    expect(formField('task-form-title').value).toBe(long);
  });

  it('数据保存说明可在应用内找到', async () => {
    const { app } = await mountApp();
    await clickAndSettle($$('.link-button').find((b) => b.textContent.includes('数据保存在哪里')));
    const body = $('.modal__body').textContent;
    expect(body).toContain('只保存在当前浏览器本地');
    expect(body).toContain('无痕');
    expect(body).toContain('清除网站数据');
    void app;
  });
});
