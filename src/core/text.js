/**
 * 文本工具：所有长度校验都按「用户可见字符」（字素簇）计算，
 * 满足 PRD F01 / 6.2「使用表情时，长度校验按用户可见字符计算」。
 */

const segmenterSupported = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function';
const segmenter = segmenterSupported ? new Intl.Segmenter('und', { granularity: 'grapheme' }) : null;

/** 去除首尾空白（含全角空白、零宽空白），与 String.prototype.trim 行为一致 */
export function trimText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 用户可见字符数量 */
export function visibleLength(value) {
  const text = typeof value === 'string' ? value : '';
  if (segmenter) {
    let count = 0;
    for (const _ of segmenter.segment(text)) count += 1;
    return count;
  }
  // 兜底：按码点计数
  return Array.from(text).length;
}

/** 单行化：标题不允许换行，把任何换行折叠为空格 */
export function toSingleLine(value) {
  return (typeof value === 'string' ? value : '').replace(/\r\n|\r|\n|\u2028|\u2029/g, ' ');
}

export function isBlank(value) {
  return trimText(value).length === 0;
}

/** 忽略英文大小写的比较（用于清单重名判断） */
export function normalizeForCompare(value) {
  return trimText(value).toLowerCase();
}

/** 生成唯一 ID：优先 crypto.randomUUID，其次回退实现 */
export function createId() {
  const c = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : null;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const rand = () =>
    Math.floor((1 + Math.random()) * 0x10000)
      .toString(16)
      .slice(1);
  return `${rand()}${rand()}-${rand()}-${rand()}-${rand()}-${rand()}${rand()}${rand()}`;
}

/**
 * 本地日历日期（YYYY-MM-DD）。到期日期按日历日期保存，
 * 「今天」以设备当前本地日期为准（PRD 6.2）。
 */
export function localDateString(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 解析 YYYY-MM-DD 为日历三元组；非法返回 null */
export function parseCalendarDate(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(year, month - 1, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) return null;
  return { year, month, day };
}

/** 日历日期加减（不依赖时间戳，避免夏令时偏移问题） */
export function shiftCalendarDate(iso, deltaDays) {
  const parts = parseCalendarDate(iso);
  if (!parts) return null;
  const d = new Date(parts.year, parts.month - 1, parts.day + deltaDays);
  return localDateString(d);
}

/** 当前时间戳（ISO） */
export function nowIso() {
  return new Date().toISOString();
}

/** 比较两个日历日期：a<b 返回 -1，相等 0，a>b 返回 1；无效日期视为更大（排在后面） */
export function compareCalendarDates(a, b) {
  const pa = parseCalendarDate(a);
  const pb = parseCalendarDate(b);
  if (!pa && !pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  const av = pa.year * 10000 + pa.month * 100 + pa.day;
  const bv = pb.year * 10000 + pb.month * 100 + pb.day;
  return av === bv ? 0 : av < bv ? -1 : 1;
}

/** a 是否早于 b（都按日历日期） */
export function isCalendarDateBefore(a, b) {
  return compareCalendarDates(a, b) < 0;
}
