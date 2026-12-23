/**
 * 图片查看器 UI 状态与纯函数：
 * - collectChatImages：按消息/段顺序收集当前会话已加载消息里的全部图片段（多图浏览数据源）；
 * - viewerWindow：当前索引 ±radius 的合法窗口（查看器预加载/原图触发范围）；
 * - slideVisualForStages：阶段 → 幻灯片 src 选择（原图 > 略缩图 > 占位图）；
 * - useImageViewerStore：开关、当前索引、条目序列与各源最新加载阶段（缩略/原图/失败）。
 */
import { create } from 'zustand';

import type { ImageStageEvent } from '@/services/media';
import type { Message } from '@/types';

/** 图片查看器条目（来自某消息的某个 image 段） */
export interface ImageViewerItem {
  /** 图片源：base64:// / http(s):// / file:// 原文 */
  source: string;
  /** file:// / 实例上下文 */
  instanceId?: string;
  fileName?: string;
  /** 来源消息（用于点图定位） */
  messageLocalId?: string;
  segIndex?: number;
}

/** 占位图（32×32 小灰 PNG data URL；CSP 已允许 data:） */
export const PLACEHOLDER_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJ0lEQVR4nO3NMQ0AAAwDoPqt/78qdiwBA6THIhAIBAKBQCAQCL4EAxRWBEy8Rj+1AAAAAElFTkSuQmCC';

/** 阶段缓存键：实例上下文 + 源原文 */
export function imageStageKey(instanceId: string | undefined, source: string): string {
  return `${instanceId ?? ''}|${source}`;
}

/** 条目阶段缓存键 */
export function viewerItemStageKey(item: ImageViewerItem): string {
  return imageStageKey(item.instanceId, item.source);
}

/**
 * 收集当前会话已加载消息中的全部图片段：
 * - 按消息顺序；同条消息多图按段顺序；segIndex 记录段在消息 segments 中的原始下标；
 * - 跳过缺 file/url 的坏段；不修改入参。
 */
export function collectChatImages(messages: readonly Message[]): ImageViewerItem[] {
  const out: ImageViewerItem[] = [];
  for (const message of messages ?? []) {
    const segments = message.segments ?? [];
    for (let segIndex = 0; segIndex < segments.length; segIndex += 1) {
      const seg = segments[segIndex];
      if (!seg || seg.type !== 'image') continue;
      const source = seg.data.file?.trim() || seg.data.url?.trim() || '';
      if (!source) continue;
      out.push({
        source,
        ...(message.instanceId ? { instanceId: message.instanceId } : {}),
        ...(seg.data.fileName ? { fileName: seg.data.fileName } : {}),
        messageLocalId: message.localId,
        segIndex,
      });
    }
  }
  return out;
}

/**
 * 当前索引 ±radius 的合法索引窗口（边界夹取、升序、去重）：
 * 仅该窗口内索引会触发 openImage（查看器只预加载前后各 2 张）。
 */
export function viewerWindow(index: number, total: number, radius = 2): number[] {
  if (!Number.isFinite(index) || !Number.isFinite(total) || total <= 0) return [];
  const current = Math.min(Math.max(0, Math.floor(index)), total - 1);
  const r = Number.isFinite(radius) ? Math.max(0, Math.floor(radius)) : 0;
  const out: number[] = [];
  for (let i = Math.max(0, current - r); i <= Math.min(total - 1, current + r); i += 1) {
    out.push(i);
  }
  return out;
}

/** 幻灯片视觉状态（src + 可选像素尺寸） */
export interface ViewerSlideVisual {
  src: string;
  width?: number;
  height?: number;
}

/**
 * 阶段 → 幻灯片 src 选择（占位 → 略缩图 → 原图优先级）：
 * full 就绪取原图；否则 thumb 就绪取略缩图；失败/缺失回落占位图。
 */
export function slideVisualForStage(
  stages: ReadonlyMap<string, ImageStageEvent>,
  key: string,
): ViewerSlideVisual {
  const stage = stages.get(key);
  if (stage && stage.src && (stage.stage === 'full' || stage.stage === 'thumb')) {
    return {
      src: stage.src,
      ...(stage.width !== undefined && stage.width > 0 ? { width: stage.width } : {}),
      ...(stage.height !== undefined && stage.height > 0 ? { height: stage.height } : {}),
    };
  }
  return { src: PLACEHOLDER_DATA_URL };
}

/** 图片查看器 store 状态 */
export interface ImageViewerState {
  open: boolean;
  items: ImageViewerItem[];
  index: number;
  /** 每次 openAt 自增（查看器组件按此 key 重新挂载，保证新初始索引生效） */
  openSeq: number;
  /** 阶段键 → 该源最新阶段事件（随查看器关闭保留，供列表/再次打开复用） */
  stages: Map<string, ImageStageEvent>;
  openAt: (items: readonly ImageViewerItem[], index: number) => void;
  close: () => void;
  setIndex: (index: number) => void;
  setStage: (key: string, event: ImageStageEvent) => void;
  clearStage: (key: string) => void;
}

export const useImageViewerStore = create<ImageViewerState>()((set) => ({
  open: false,
  items: [],
  index: 0,
  openSeq: 0,
  stages: new Map(),

  openAt: (items, index) => {
    const list = [...items];
    if (list.length === 0) return;
    const total = list.length;
    const safeIndex = Math.min(Math.max(0, Math.floor(index)), total - 1);
    set((state) => ({ open: true, items: list, index: safeIndex, openSeq: state.openSeq + 1 }));
  },

  close: () => {
    set((state) => (state.open ? { open: false } : state));
  },

  setIndex: (index) => {
    set((state) => {
      if (state.items.length === 0) return state;
      const safeIndex = Math.min(Math.max(0, Math.floor(index)), state.items.length - 1);
      return safeIndex === state.index ? state : { index: safeIndex };
    });
  },

  setStage: (key, event) => {
    set((state) => {
      const previous = state.stages.get(key);
      // 已收到过略缩/原图后再收到 failed（如原图解码失败向全部订阅者广播）：保持已有图，不切失败占位
      if (
        event.stage === 'failed' &&
        previous &&
        previous.src &&
        (previous.stage === 'thumb' || previous.stage === 'full')
      ) {
        return state;
      }
      const stages = new Map(state.stages);
      // 容量上限：超出后按插入序淘汰最旧条目，避免常驻缓存无限增长
      if (!stages.has(key) && stages.size >= 200) {
        const oldest = stages.keys().next().value;
        if (oldest !== undefined) stages.delete(oldest);
      }
      stages.set(key, event);
      return { stages };
    });
  },

  clearStage: (key) => {
    set((state) => {
      if (!state.stages.has(key)) return state;
      const stages = new Map(state.stages);
      stages.delete(key);
      return { stages };
    });
  },
}));
