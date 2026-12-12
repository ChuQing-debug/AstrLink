/**
 * 输出模式流式纯函数单测（无 DOM）：
 * - 旧 StreamMode 值读取回落 default；
 * - 打字机文本截断/非文本段保留/完成与 reduced-motion 全量；
 * - 时长边界、live 窗口判定与可见字符推进。
 */
import { describe, expect, it } from 'vitest';

import { normalizeStreamMode } from '@/lib/settings';
import {
  LIVE_WINDOW_MS,
  TYPEWRITER_MAX_MS,
  TYPEWRITER_MIN_MS,
  revealSegments,
  shouldStreamMessage,
  streamVisibleChars,
  totalTextChars,
  typewriterDurationMs,
} from '@/lib/streaming';
import type { Segment } from '@/types';

const text = (value: string): Segment => ({ type: 'text', data: { text: value } });
const image: Segment = { type: 'image', data: { file: 'pic.png' } };
const face: Segment = { type: 'face', data: { id: 14 } };
const reply: Segment = { type: 'reply', data: { id: '42' } };

describe('输出模式归一化', () => {
  it('新值 default / streaming 原样保留', () => {
    expect(normalizeStreamMode('default')).toBe('default');
    expect(normalizeStreamMode('streaming')).toBe('streaming');
  });

  it('旧值 typewriter / segment 回落 default（旧设置从未实装，不擅自切流式）', () => {
    expect(normalizeStreamMode('typewriter')).toBe('default');
    expect(normalizeStreamMode('segment')).toBe('default');
  });

  it('缺失/脏值回落 default', () => {
    expect(normalizeStreamMode(undefined)).toBe('default');
    expect(normalizeStreamMode(null)).toBe('default');
    expect(normalizeStreamMode('')).toBe('default');
    expect(normalizeStreamMode(1)).toBe('default');
  });
});

describe('打字机：字符计数与时长', () => {
  it('只统计 text 段字符数（非文本段不占进度；按码点计数）', () => {
    expect(totalTextChars([text('abc'), face, text('你好')])).toBe(5);
    expect(totalTextChars([image, reply])).toBe(0);
    expect(totalTextChars([text('😀a')])).toBe(2);
  });

  it('时长 0.8s 起、随字符数增长、1.2s 封顶', () => {
    expect(typewriterDurationMs(0)).toBe(0);
    expect(typewriterDurationMs(-3)).toBe(0);
    expect(typewriterDurationMs(1)).toBe(TYPEWRITER_MIN_MS);
    expect(typewriterDurationMs(30)).toBeGreaterThan(TYPEWRITER_MIN_MS);
    expect(typewriterDurationMs(30)).toBeLessThan(TYPEWRITER_MAX_MS);
    expect(typewriterDurationMs(1000)).toBe(TYPEWRITER_MAX_MS);
  });
});

describe('打字机：可见字符推进', () => {
  it('未开始显示 0 字符，进行中按比例推进，播完返回 null（完整显示）', () => {
    const total = 10;
    const liveAt = 1_000;
    const duration = typewriterDurationMs(total);
    expect(streamVisibleChars({ liveAt, totalChars: total, now: liveAt })).toBe(0);
    expect(streamVisibleChars({ liveAt, totalChars: total, now: liveAt + duration / 2 })).toBe(5);
    expect(streamVisibleChars({ liveAt, totalChars: total, now: liveAt + duration })).toBeNull();
    expect(streamVisibleChars({ liveAt, totalChars: total, now: liveAt + duration + 1 })).toBeNull();
  });

  it('无文本 / 时钟早于到达时刻：0 或完整，不出现负数', () => {
    expect(streamVisibleChars({ liveAt: 1_000, totalChars: 0, now: 1_000 })).toBeNull();
    expect(streamVisibleChars({ liveAt: 1_000, totalChars: 5, now: 900 })).toBe(0);
  });
});

describe('打字机：段截断', () => {
  it('按可见字符数截断文本段，非文本段原样保留', () => {
    const segments = [text('你好世界'), image, text('再见')];
    expect(revealSegments(segments, 2)).toEqual([text('你好'), image]);
  });

  it('0 字符时文本段不渲染，非文本段（图片/表情/引用）立即显示', () => {
    expect(revealSegments([text('abc'), image, face, reply], 0)).toEqual([image, face, reply]);
  });

  it('多文本段按顺序消费额度，非文本段不阻塞后续文本', () => {
    const segments = [text('ab'), image, text('cd')];
    expect(revealSegments(segments, 3)).toEqual([text('ab'), image, text('c')]);
  });

  it('额度用尽后不再渲染后续文本段', () => {
    const segments = [text('ab'), text('cd')];
    expect(revealSegments(segments, 2)).toEqual([text('ab')]);
  });

  it('完成时全量：可见字符 >= 总字符（含 Infinity，reduced-motion 口径）返回原段', () => {
    const segments = [text('你好'), image, text('世界')];
    expect(revealSegments(segments, totalTextChars(segments))).toEqual(segments);
    expect(revealSegments(segments, Number.POSITIVE_INFINITY)).toEqual(segments);
  });

  it('按 Unicode 码点截断，不劈开代理对（emoji）', () => {
    expect(revealSegments([text('😀a')], 1)).toEqual([text('😀')]);
  });
});

describe('流式启用判定', () => {
  const base = {
    streamMode: 'streaming' as const,
    direction: 'receive' as const,
    live: true,
    liveAt: 10_000,
    reducedMotion: false,
  };

  it('流式 + 新到达的接收消息 → 启用', () => {
    expect(shouldStreamMessage({ ...base, now: 10_100 })).toBe(true);
    expect(shouldStreamMessage({ ...base, now: base.liveAt + LIVE_WINDOW_MS })).toBe(true);
  });

  it('默认模式 / 发出消息 / 无 live 标记 / 超出 10s 窗口 → 不启用', () => {
    expect(shouldStreamMessage({ ...base, streamMode: 'default', now: 10_100 })).toBe(false);
    expect(shouldStreamMessage({ ...base, direction: 'send', now: 10_100 })).toBe(false);
    expect(shouldStreamMessage({ ...base, live: undefined, now: 10_100 })).toBe(false);
    expect(shouldStreamMessage({ ...base, liveAt: undefined, now: 10_100 })).toBe(false);
    expect(shouldStreamMessage({ ...base, now: base.liveAt + LIVE_WINDOW_MS + 1 })).toBe(false);
    expect(shouldStreamMessage({ ...base, now: base.liveAt - 1 })).toBe(false);
  });

  it('reduced-motion 下不启用（直接完整显示）', () => {
    expect(shouldStreamMessage({ ...base, reducedMotion: true, now: 10_100 })).toBe(false);
  });
});
