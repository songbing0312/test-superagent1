import { trimText, visibleLength, toSingleLine, parseCalendarDate } from './text.js';

export const LIMITS = {
  titleMin: 1,
  titleMax: 200,
  descriptionMax: 5000,
  listNameMin: 1,
  listNameMax: 30,
};

export const PRIORITIES = ['high', 'medium', 'low'];
export const PRIORITY_LABELS = { high: '高', medium: '中', low: '低' };
export const DEFAULT_PRIORITY = 'medium';

/**
 * 校验任务字段（PRD F01 / F02 / 6.1）。
 * 返回 { ok, values, errors }：errors 为字段 → 中文原因，供表单就地展示。
 * 校验失败时调用方必须保留输入（AC02）。
 */
export function validateTaskInput(input = {}, { existingListIds = null, inboxId = null } = {}) {
  const errors = {};
  const values = {};

  const rawTitle = typeof input.title === 'string' ? input.title : '';
  const title = trimText(toSingleLine(rawTitle));
  if (title.length === 0) {
    errors.title = '请填写任务标题';
  } else {
    const len = visibleLength(title);
    if (len > LIMITS.titleMax) {
      errors.title = `标题最多 ${LIMITS.titleMax} 个字符，当前 ${len} 个`;
    }
  }
  values.title = title;

  const rawDescription = typeof input.description === 'string' ? input.description : '';
  const descLen = visibleLength(rawDescription);
  if (descLen > LIMITS.descriptionMax) {
    errors.description = `备注最多 ${LIMITS.descriptionMax} 个字符，当前 ${descLen} 个`;
  }
  values.description = rawDescription;

  const dueRaw = typeof input.dueDate === 'string' ? trimText(input.dueDate) : '';
  if (dueRaw === '') {
    values.dueDate = null;
  } else if (parseCalendarDate(dueRaw)) {
    values.dueDate = parseCalendarDate(dueRaw) ? `${dueRaw.slice(0, 10)}` : null;
  } else {
    errors.dueDate = '到期日期格式应为 YYYY-MM-DD';
    values.dueDate = dueRaw;
  }

  if (PRIORITIES.includes(input.priority)) {
    values.priority = input.priority;
  } else {
    errors.priority = '请选择高、中或低优先级';
    values.priority = input.priority ?? null;
  }

  const listId = typeof input.listId === 'string' ? input.listId : '';
  if (!listId) {
    errors.listId = '请选择所属清单';
  } else if (existingListIds && !existingListIds.has(listId)) {
    errors.listId = '所选清单不存在，请重新选择';
  } else if (existingListIds && inboxId && listId !== inboxId && !existingListIds.has(listId)) {
    errors.listId = '所选清单不存在，请重新选择';
  }
  values.listId = listId || null;

  return { ok: Object.keys(errors).length === 0, values, errors };
}

/**
 * 校验清单名称（PRD F05）：
 * 去首尾空白后 1～30 个可见字符；忽略英文大小写判重；不合并中间空格；
 * 不可与收集箱重名。
 */
export function validateListName(name, { takenNames = [] } = {}) {
  const errors = {};
  const trimmed = trimText(name);
  if (trimmed.length === 0) {
    errors.name = '请填写清单名称';
  } else {
    const len = visibleLength(trimmed);
    if (len > LIMITS.listNameMax) {
      errors.name = `清单名称最多 ${LIMITS.listNameMax} 个字符，当前 ${len} 个`;
    }
  }
  if (!errors.name) {
    const lowered = trimmed.toLowerCase();
    const clash = takenNames.some((n) => String(n).trim().toLowerCase() === lowered);
    if (clash) errors.name = '已存在同名清单，请换一个名称';
  }
  return { ok: Object.keys(errors).length === 0, name: trimmed, errors };
}
