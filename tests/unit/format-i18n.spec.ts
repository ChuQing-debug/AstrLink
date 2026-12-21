/**
 * 日期/相对时间本地化单测（node 环境）：
 * - formatRelativeTime：刚刚 / N分钟前 / 昨天 / 周次 / 绝对日期按 zh-CN / en / zh-TW 输出；
 * - formatChatDivider：首条与跨天的绝对日期 + 周次（Intl）、今天/昨天固定词、同日内间隔阈值；
 * - formatTimeHHmm：24 小时制不随语言变化。
 * 固定 nowSec / vi.setSystemTime，避免依赖真实时钟与时区（日期均按本地时间构造）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatChatDivider, formatGroupIdLabel, formatGroupMemberCountLabel, formatRelativeTime, formatTimeHHmm, truncateChars } from '@/lib/format';
import { useLocaleStore } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n';

/** 固定“现在”：2026-12-13（周日）10:24 本地时间 */
const NOW = new Date(2026, 11, 13, 10, 24, 0);
const NOW_SEC = Math.floor(NOW.getTime() / 1000);

/** 2026 年内某本地时刻的 Unix 秒 */
function secAt(month: number, day: number, hour = 0, minute = 0): number {
  return Math.floor(new Date(2026, month - 1, day, hour, minute, 0).getTime() / 1000);
}

/** 切换当前界面语言（不落 localStorage） */
function setLocale(locale: Locale): void {
  useLocaleStore.setState({ mode: locale, locale });
}

/** 用例前的语言态（测试后复原，避免污染其它测试文件） */
const originalLocaleState = useLocaleStore.getState();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  useLocaleStore.setState({ mode: originalLocaleState.mode, locale: originalLocaleState.locale });
});

describe('formatRelativeTime（相对时间本地化）', () => {
  it('zh-CN：刚刚 / N分钟前 / 昨天', () => {
    setLocale('zh-CN');
    expect(formatRelativeTime(NOW_SEC - 30, NOW_SEC)).toBe('刚刚');
    expect(formatRelativeTime(NOW_SEC - 120, NOW_SEC)).toBe('2分钟前');
    expect(formatRelativeTime(secAt(12, 12, 9, 0), NOW_SEC)).toBe('昨天');
  });

  it('en：Just now / N min ago / Yesterday', () => {
    setLocale('en');
    expect(formatRelativeTime(NOW_SEC - 30, NOW_SEC)).toBe('Just now');
    expect(formatRelativeTime(NOW_SEC - 120, NOW_SEC)).toBe('2 min ago');
    expect(formatRelativeTime(NOW_SEC - 60, NOW_SEC)).toBe('1 min ago');
    expect(formatRelativeTime(secAt(12, 12, 9, 0), NOW_SEC)).toBe('Yesterday');
  });

  it('zh-TW：剛剛 / N 分鐘前 / 昨天', () => {
    setLocale('zh-TW');
    expect(formatRelativeTime(NOW_SEC - 30, NOW_SEC)).toBe('剛剛');
    expect(formatRelativeTime(NOW_SEC - 120, NOW_SEC)).toBe('2 分鐘前');
    expect(formatRelativeTime(secAt(12, 12, 9, 0), NOW_SEC)).toBe('昨天');
  });

  it('7 天内：周次按语言输出（Dec 10, 2026 为周四）', () => {
    const thu = secAt(12, 10, 10, 0);
    setLocale('zh-CN');
    expect(formatRelativeTime(thu, NOW_SEC)).toBe('周四');
    setLocale('en');
    expect(formatRelativeTime(thu, NOW_SEC)).toBe('Thu');
    setLocale('zh-TW');
    expect(formatRelativeTime(thu, NOW_SEC)).toBe('週四');
  });

  it('更早：绝对日期按语言输出', () => {
    const older = secAt(11, 1, 10, 0);
    setLocale('zh-CN');
    expect(formatRelativeTime(older, NOW_SEC)).toBe('2026/11/1');
    setLocale('en');
    expect(formatRelativeTime(older, NOW_SEC)).toBe('11/1/2026');
    setLocale('zh-TW');
    expect(formatRelativeTime(older, NOW_SEC)).toBe('2026/11/1');
  });

  it('今天：24 小时制 HH:mm（不随语言变化）', () => {
    for (const locale of ['zh-CN', 'en', 'zh-TW'] as const) {
      setLocale(locale);
      expect(formatRelativeTime(secAt(12, 13, 9, 5), NOW_SEC)).toBe('09:05');
    }
  });
});

describe('formatChatDivider（时间分隔线本地化）', () => {
  it('首条：绝对日期 + 周次 + HH:mm', () => {
    const first = secAt(12, 13, 10, 24);
    setLocale('zh-CN');
    expect(formatChatDivider(first, null)).toBe('2026年12月13日 周日 10:24');
    setLocale('en');
    expect(formatChatDivider(first, null)).toBe('Sun, December 13, 2026 10:24');
    setLocale('zh-TW');
    expect(formatChatDivider(first, null)).toBe('2026年12月13日 週日 10:24');
  });

  it('今天 / 昨天：固定词 + HH:mm', () => {
    const today = secAt(12, 13, 9, 5);
    const yesterday = secAt(12, 12, 20, 0);
    const prevOfToday = secAt(12, 12, 21, 0);
    const prevOfYesterday = secAt(12, 11, 21, 0);

    setLocale('zh-CN');
    expect(formatChatDivider(today, prevOfToday)).toBe('今天 09:05');
    expect(formatChatDivider(yesterday, prevOfYesterday)).toBe('昨天 20:00');

    setLocale('en');
    expect(formatChatDivider(today, prevOfToday)).toBe('Today 09:05');
    expect(formatChatDivider(yesterday, prevOfYesterday)).toBe('Yesterday 20:00');

    setLocale('zh-TW');
    expect(formatChatDivider(today, prevOfToday)).toBe('今天 09:05');
    expect(formatChatDivider(yesterday, prevOfYesterday)).toBe('昨天 20:00');
  });

  it('跨天的更早日期：绝对日期 + 周次 + HH:mm', () => {
    setLocale('en');
    expect(formatChatDivider(secAt(12, 10, 10, 24), secAt(12, 9, 23, 0))).toBe(
      'Thu, December 10, 2026 10:24',
    );
  });

  it('同一天：间隔 ≥5 分钟输出 HH:mm，否则 null', () => {
    setLocale('en');
    expect(formatChatDivider(secAt(12, 13, 10, 24), secAt(12, 13, 10, 19))).toBe('10:24');
    expect(formatChatDivider(secAt(12, 13, 10, 24), secAt(12, 13, 10, 22))).toBeNull();
  });
});

describe('formatTimeHHmm', () => {
  it('仍为补零的 24 小时制 HH:mm', () => {
    expect(formatTimeHHmm(secAt(12, 13, 9, 5))).toBe('09:05');
    expect(formatTimeHHmm(secAt(12, 13, 23, 59))).toBe('23:59');
  });
});

describe('truncateChars（来源实例徽标按字符数截断）', () => {
  it('不超过上限原样返回；超出时截断并以省略号结尾（总字符数 ≤ 上限）', () => {
    expect(truncateChars('MockBot', 7)).toBe('MockBot');
    expect(truncateChars('MockBot 本地实例', 7)).toBe('MockBo…');
    expect(truncateChars('一二三四五六七', 7)).toBe('一二三四五六七');
    expect(truncateChars('一二三四五六七八', 7)).toBe('一二三四五六…');
    expect([...truncateChars('abcdefghij', 7)]).toHaveLength(7);
  });

  it('按 Unicode 码点计数（emoji 不被劈成半个代理对）；边界值处理', () => {
    expect(truncateChars('😀😀😀😀😀😀😀😀', 5)).toBe('😀😀😀😀…');
    expect(truncateChars('abcdef', 1)).toBe('…');
    expect(truncateChars('abcdef', 0)).toBe('');
  });
});

describe('群聊副文本格式（联系人页群号 / 聊天窗群人数）', () => {
  it('formatGroupIdLabel：固定 ID:number 格式（保留前导零原样）', () => {
    expect(formatGroupIdLabel('30001')).toBe('ID:30001');
    expect(formatGroupIdLabel('00123')).toBe('ID:00123');
    expect(formatGroupIdLabel('9007199254740993')).toBe('ID:9007199254740993');
  });

  it('formatGroupMemberCountLabel：括号包裹的群人数', () => {
    expect(formatGroupMemberCountLabel(0)).toBe('(0)');
    expect(formatGroupMemberCountLabel(3)).toBe('(3)');
    expect(formatGroupMemberCountLabel(500)).toBe('(500)');
  });
});
