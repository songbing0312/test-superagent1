/**
 * 本地日期与「跨午夜」检测（PRD 6.2）。
 * 「今天」始终以设备当前本地日期为准；页面跨过本地午夜或从后台返回前台时，
 * 重新读取日期并触发日期分组刷新（AC17）。
 */
export function todayString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 订阅日期变化：定时轮询 + 焦点/可见性变化 + 后台恢复 */
export function watchDayChange(onChange, { intervalMs = 15000, today = todayString } = {}) {
  let current = today();
  const check = () => {
    const next = today();
    if (next !== current) {
      current = next;
      onChange(next);
    }
  };
  const timer = setInterval(check, intervalMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  const handler = () => check();
  const target = globalThis.document || globalThis;
  target.addEventListener('visibilitychange', handler);
  globalThis.addEventListener('focus', handler);
  return () => {
    clearInterval(timer);
    target.removeEventListener('visibilitychange', handler);
    globalThis.removeEventListener('focus', handler);
  };
}
