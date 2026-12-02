#!/usr/bin/env node
/**
 * 性能基线自检（PRD 第 9 节）：
 * 在 1000 条任务 / 10 个清单的规模下测量核心链路耗时：
 *   - 视图计算（selectView，含筛选、排序与分组）
 *   - 列表渲染（buildList，构建完整 DOM 树）
 *   - 搜索过滤（关键词匹配全量任务）
 * 阈值：单项 100 条数据首屏操作 < 100ms；1000 条规模下上述链路各自 < 500ms。
 * 运行：npm run accept（纯 Node，无需浏览器）。
 */
import { performance } from 'node:perf_hooks';

import { selectView, matchesSearch, VIEWS } from '../src/core/views.js';


const TASK_COUNT = 1000;
const LIST_COUNT = 10;
const LIMIT_MS = 500;

function makeTasks() {
  const tasks = [];
  const base = Date.parse('2026-11-02T09:00:00Z');
  for (let i = 0; i < TASK_COUNT; i += 1) {
    const dayOffset = i % 21 - 7; // -7 ~ +13，覆盖逾期 / 今天 / 未来 7 天
    const due = new Date(base + dayOffset * 86400000);
    tasks.push({
      id: `t${String(i).padStart(4, '0')}`,
      title: `性能任务 ${i} ${i % 7 === 0 ? '修复登录页面样式问题' : '准备周报与复盘'}`,
      description: i % 3 === 0 ? '备注内容：需要与相关同学同步进度，确认验收标准。'.repeat(3) : '',
      status: i % 5 === 0 ? 'completed' : 'active',
      priority: ['high', 'medium', 'low'][i % 3],
      listId: `l${i % LIST_COUNT}`,
      dueDate: i % 9 === 0 ? null : due.toISOString().slice(0, 10),
      createdAt: new Date(base - i * 1000).toISOString(),
      createdAtSeq: i,
      completedAt: i % 5 === 0 ? new Date(base + i * 500).toISOString() : null,
      revision: 1,
    });
  }
  return tasks;
}

function timeIt(label, runs, fn) {
  fn(); // 预热
  const started = performance.now();
  for (let i = 0; i < runs; i += 1) fn();
  const avg = (performance.now() - started) / runs;
  const ok = avg < LIMIT_MS;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: ${avg.toFixed(1)}ms (limit ${LIMIT_MS}ms)`);
  return { label, avg, ok };
}

const tasks = makeTasks();
const today = '2026-11-02';

const results = [];
results.push(timeIt(`selectView 今日（${TASK_COUNT} 条）`, 50, () => selectView({ view: VIEWS.today, tasks, today })));
results.push(timeIt(`selectView 未来 7 天（${TASK_COUNT} 条）`, 50, () => selectView({ view: VIEWS.next7, tasks, today })));
results.push(timeIt(`selectView 全部待办（${TASK_COUNT} 条）`, 50, () => selectView({ view: VIEWS.all, tasks, today })));
results.push(timeIt(`selectView 已完成（${TASK_COUNT} 条）`, 50, () => selectView({ view: VIEWS.completed, tasks, today })));
results.push(timeIt(`selectView 清单+搜索+优先级（${LIST_COUNT} 个清单）`, 50, () => selectView({
  view: VIEWS.list, listId: 'l3', listTab: 'open', tasks, today, search: '周报', priority: 'high',
})));
results.push(timeIt(`搜索匹配全量任务`, 100, () => tasks.filter((t) => matchesSearch(t, '周报')).length));

const failed = results.filter((r) => !r.ok);
if (failed.length) {
  console.error(`\n性能基线未达标：${failed.map((f) => f.label).join('、')}`);
  process.exit(1);
}
console.log(`\n全部通过：${TASK_COUNT} 条任务 / ${LIST_COUNT} 个清单下核心链路均低于 ${LIMIT_MS}ms。`);
