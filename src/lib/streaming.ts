/**
 * 输出模式「流式」纯函数：逐条打字机的可见字符推进与段截断。
 * 只服务 UI 渲染，不触碰消息落库/OneBot 协议。
 *
 * 时钟口径：以消息到达时刻（UI-only `liveAt`）为动画起点——新消息在活跃会话里
 * 立即逐字出现；切走再回来按已流逝时间续播/直接完整，不重播。
 */
import type { MessageDirection, Segment } from '@/types';
import type { StreamMode } from './settings';

/** 新到达消息的流式有效窗口（毫秒）：超过后首次可见也直接完整，避免旧消息重播 */
export const LIVE_WINDOW_MS = 10_000;

/** 打字机总时长下限（毫秒） */
export const TYPEWRITER_MIN_MS = 800;

/** 打字机总时长上限（毫秒）：长文本按字符数缩放但封顶，避免分段连发时明显滞后 */
export const TYPEWRITER_MAX_MS = 1200;

/** 全消息可见文本字符数（仅 text 段；非文本段不参与进度，按 Unicode 码点计数） */
export function totalTextChars(segments: Segment[]): number {
  let total = 0;
  for (const seg of segments) {
    if (seg.type === 'text') total += Array.from(seg.data.text).length;
  }
  return total;
}

/** 打字机总时长：0.8s 起，长文本每字符 +8ms，1.2s 封顶；无文本时为 0 */
export function typewriterDurationMs(charCount: number): number {
  if (!Number.isFinite(charCount) || charCount <= 0) return 0;
  return Math.min(TYPEWRITER_MAX_MS, Math.max(TYPEWRITER_MIN_MS, TYPEWRITER_MIN_MS + (charCount - 1) * 8));
}

/**
 * 是否对这条消息启用逐字流式：
 * 仅流式模式 + 新到达的接收消息（10s 窗口内）+ 非 reduced-motion。
 * 历史消息（无 live 标记）与自己发送的消息恒不启用。
 */
export function shouldStreamMessage(input: {
  streamMode: StreamMode;
  direction: MessageDirection;
  live: boolean | undefined;
  liveAt: number | undefined;
  reducedMotion: boolean;
  now?: number;
}): boolean {
  if (input.streamMode !== 'streaming') return false;
  if (input.direction !== 'receive') return false;
  if (!input.live || typeof input.liveAt !== 'number') return false;
  if (input.reducedMotion) return false;
  const now = input.now ?? Date.now();
  const elapsed = now - input.liveAt;
  return elapsed >= 0 && elapsed <= LIVE_WINDOW_MS;
}

/**
 * 按已流逝时间计算可见文本字符数：
 * - 文本为空 / 已播完 → null（调用方按完整显示处理）；
 * - 未开始 → 0；进行中 → 按码点比例截断。
 */
export function streamVisibleChars(input: {
  liveAt: number;
  totalChars: number;
  now?: number;
}): number | null {
  const { liveAt, totalChars } = input;
  if (!Number.isFinite(totalChars) || totalChars <= 0) return null;
  const duration = typewriterDurationMs(totalChars);
  const elapsed = (input.now ?? Date.now()) - liveAt;
  if (elapsed >= duration) return null;
  if (elapsed <= 0) return 0;
  // 向上取整：短文本（如单字）在首帧就能出现，不会因比例截断长时间空泡
  return Math.min(totalChars, Math.ceil((elapsed / duration) * totalChars));
}

/**
 * 按可见文本字符数截断段数组：text 段按顺序消费字符额度，非文本段（图片/表情/引用等）
 * 原样保留并立即显示、不占用额度；未到达的文本段不渲染。
 */
export function revealSegments(segments: Segment[], visibleChars: number): Segment[] {
  let remaining = Number.isFinite(visibleChars)
    ? Math.max(0, Math.floor(visibleChars))
    : Number.POSITIVE_INFINITY;
  const out: Segment[] = [];
  for (const seg of segments) {
    if (seg.type !== 'text') {
      out.push(seg);
      continue;
    }
    if (remaining <= 0) continue;
    const chars = Array.from(seg.data.text);
    if (chars.length <= remaining) {
      out.push(seg);
      remaining -= chars.length;
      continue;
    }
    const visible = chars.slice(0, remaining).join('');
    remaining = 0;
    out.push({ ...seg, data: { ...seg.data, text: visible } });
  }
  return out;
}

/** 系统是否开启「减少动态效果」（无 matchMedia 环境按未开启处理） */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
