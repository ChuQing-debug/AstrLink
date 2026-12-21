/**
 * 时间与文本展示格式化工具（frontend UI 层，无业务逻辑）。
 * 周次/日期按当前界面语言经 Intl 格式化（zh-CN / zh-TW / en）；
 * 固定词（刚刚/昨天/今天…）走 i18n 字典，中文原文作 key。
 */
import { getLocale, t } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n';

/** 一天的秒数 */
const DAY_SEC = 86400;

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

/** Intl.DateTimeFormat 是否可用（老运行时降级用） */
function hasIntl(): boolean {
  return typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function';
}

/** 按当前语言格式化日期；Intl 不可用/格式化失败返回 null（调用方回落 HH:mm） */
function formatDateByLocale(locale: Locale, d: Date, options: Intl.DateTimeFormatOptions): string | null {
  if (!hasIntl()) return null;
  try {
    return new Intl.DateTimeFormat(locale, options).format(d);
  } catch {
    return null;
  }
}

/**
 * 「YYYY年M月D日 周X」/「Sun, December 13, 2026」：一次 Intl 调用，
 * 中日韩日历与周次之间无空格（2026年12月13日周日），补一个空格保留 zh-CN 现有观感。
 */
function formatDateWithWeekday(locale: Locale, d: Date): string | null {
  if (!hasIntl()) return null;
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'short',
    }).formatToParts(d);
    let text = '';
    parts.forEach((part, index) => {
      if (part.type === 'weekday' && index > 0 && !/\s$/.test(text)) text += ' ';
      text += part.value;
    });
    return text;
  } catch {
    return null;
  }
}

/**
 * 会话列表相对时间：刚刚 / N分钟前 / 今天 HH:mm / 昨天 / 周X / YYYY/M/D
 * （周次与绝对日期按当前界面语言格式化，固定词走 i18n 字典）。
 */
export function formatRelativeTime(unixSec: number, nowSec?: number): string {
  const d = toDate(unixSec);
  const now = nowSec !== undefined ? toDate(nowSec) : new Date();
  const diffSec = Math.floor(now.getTime() / 1000) - unixSec;
  if (diffSec < 60) return t('刚刚');
  if (diffSec < 3600) return t('{count}分钟前', { count: Math.floor(diffSec / 60) });
  if (isSameDay(d, now)) return formatTimeHHmm(unixSec);
  const yesterday = new Date(now.getTime() - DAY_SEC * 1000);
  if (isSameDay(d, yesterday)) return t('昨天');
  const diffDays = Math.floor((now.getTime() - d.getTime()) / (DAY_SEC * 1000));
  const locale = getLocale();
  if (diffDays < 7) {
    return formatDateByLocale(locale, d, { weekday: 'short' }) ?? formatTimeHHmm(unixSec);
  }
  return (
    formatDateByLocale(locale, d, { year: 'numeric', month: 'numeric', day: 'numeric' }) ??
    formatTimeHHmm(unixSec)
  );
}

/** 首条或跨天分隔线的绝对日期 + 时间（Intl 不可用时仅回落 HH:mm） */
function fullDateTimeLabel(locale: Locale, d: Date, time: string): string {
  const date = formatDateWithWeekday(locale, d);
  return date === null ? time : `${date} ${time}`;
}

/**
 * 消息流内的时间分隔线文案：
 * 首条或跨自然日 → 「YYYY年M月D日 周X HH:mm / 昨天 HH:mm / 今天 HH:mm」；
 * 同日内间隔 ≥ 5 分钟 → 「HH:mm」；其余返回 null（不插分隔线）。
 */
export function formatChatDivider(unixSec: number, prevUnixSec: number | null): string | null {
  const d = toDate(unixSec);
  const time = formatTimeHHmm(unixSec);
  const locale = getLocale();
  if (prevUnixSec === null) return fullDateTimeLabel(locale, d, time);
  const prev = toDate(prevUnixSec);
  if (!isSameDay(d, prev)) {
    const now = new Date();
    if (isSameDay(d, now)) return t('今天 {time}', { time });
    const yesterday = new Date(now.getTime() - DAY_SEC * 1000);
    if (isSameDay(d, yesterday)) return t('昨天 {time}', { time });
    return fullDateTimeLabel(locale, d, time);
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

/**
 * 按字符数（Unicode 码点）截断文本：超出时末位换成省略号，结果字符数恒不超过 maxChars。
 * 用于徽标等定宽短标签，避免长名称撑破布局（完整内容由 title 悬停提示承载）。
 */
export function truncateChars(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  if (maxChars === 1) return '…';
  return `${chars.slice(0, maxChars - 1).join('')}…`;
}

/** 联系人页群聊列表行副文本：群号，固定格式 ID:number（如 ID:30001） */
export function formatGroupIdLabel(groupId: string): string {
  return `ID:${groupId}`;
}

/** 聊天窗群聊标题后的群人数：括号包裹（如 (3)） */
export function formatGroupMemberCountLabel(count: number): string {
  return `(${count})`;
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
