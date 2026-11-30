/**
 * 时间与文本展示格式化工具（frontend UI 层，无业务逻辑）。
 */

/** 一天的秒数 */
const DAY_SEC = 86400;
/** 中文周次 */
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

/** 补零两位 */
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Unix 秒 → 本地 Date */
function toDate(unixSec: number): Date {
  return new Date(unixSec * 1000);
}

/** HH:mm（消息气泡、时间分隔线用） */
export function formatTimeHHmm(unixSec: number): string {
  const d = toDate(unixSec);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 同一自然日判断（本地时区） */
function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * 会话列表相对时间：刚刚 / N分钟前 / 今天 HH:mm / 昨天 / 周X / YYYY/M/D。
 */
export function formatRelativeTime(unixSec: number, nowSec?: number): string {
  const d = toDate(unixSec);
  const now = nowSec !== undefined ? toDate(nowSec) : new Date();
  const diffSec = Math.floor(now.getTime() / 1000) - unixSec;
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (isSameDay(d, now)) return formatTimeHHmm(unixSec);
  const yesterday = new Date(now.getTime() - DAY_SEC * 1000);
  if (isSameDay(d, yesterday)) return '昨天';
  const diffDays = Math.floor((now.getTime() - d.getTime()) / (DAY_SEC * 1000));
  if (diffDays < 7) return WEEKDAYS[d.getDay()];
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * 消息流内的时间分隔线文案：
 * 首条或跨自然日 → 「YYYY年M月D日 周X HH:mm / 昨天 HH:mm / 今天 HH:mm」；
 * 同日内间隔 ≥ 5 分钟 → 「HH:mm」；其余返回 null（不插分隔线）。
 */
export function formatChatDivider(unixSec: number, prevUnixSec: number | null): string | null {
  const d = toDate(unixSec);
  const time = formatTimeHHmm(unixSec);
  if (prevUnixSec === null) {
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]} ${time}`;
  }
  const prev = toDate(prevUnixSec);
  if (!isSameDay(d, prev)) {
    const now = new Date();
    if (isSameDay(d, now)) return `今天 ${time}`;
    const yesterday = new Date(now.getTime() - DAY_SEC * 1000);
    if (isSameDay(d, yesterday)) return `昨天 ${time}`;
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]} ${time}`;
  }
  if (unixSec - prevUnixSec >= 300) return time;
  return null;
}

/** 头像首字母占位：取首个字符（中文即首字；拉丁取首字母大写） */
export function initialsOf(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const first = [...trimmed][0] ?? '?';
  return /[a-zA-Z]/.test(first) ? first.toUpperCase() : first;
}

/** 文本段拼接（发送重试时从段数组还原纯文本） */
export function segmentsTextOfTextOnly(segments: { type: string; data: unknown }[]): string {
  return segments
    .map((s) => (s.type === 'text' ? (s.data as { text: string }).text : ''))
    .join('');
}

/**
 * 字节数 → 人类可读体积（设置页「运行缓存」展示用）。
 * B 取整；KB 及以上保留 1 位小数；非正数/非法值显示 0 B。
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const shown = unitIndex === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${shown} ${units[unitIndex]}`;
}
