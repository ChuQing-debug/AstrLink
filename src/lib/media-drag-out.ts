/**
 * 聊天媒体拖出保存（图片 / 语音 → 拖到桌面等资源管理器窗口按展示文件名落盘）。
 *
 * 机制：Rust 注册 tauri-plugin-drag（Windows 走 OLE DoDragDrop / IDropDataObject）；
 * 前端先经 MediaService.exportMediaCopy 把缓存文件复制为 exports/ 下的展示文件名副本，
 * 再 invoke `plugin:drag|start_drag` 并把该绝对路径交给系统拖放。
 *
 * 手势：pointerdown 记录起点 → pointermove 超过阈值才启动（保留图片点击打开查看器、
 * 语音按钮/进度条点击等既有交互）；拖出进行中置模块级标记，避免窗口自身拖放监听
 * 把拖出的文件误当外部拖入。
 */
import { useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { t } from '@/lib/i18n';
import { toast } from '@/lib/toast';
import { getServices } from '@/services';

/** 应用图标（32×32 PNG data URL；音频/语音拖出时作拖拽预览图） */
export const DRAG_ICON_PNG_DATA_URL =
  'data:image/png;base64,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';

/** 拖拽预览图：字符串=自定义图标路径/data URL；函数=拖出开始时惰性生成（返回 null 回落应用图标） */
export type MediaDragIcon = string | (() => string | null | Promise<string | null>);

/** 拖拽预览缩略图最长边（CSS px；按 devicePixelRatio 换算物理像素，上限 2x） */
export const DRAG_PREVIEW_MAX_EDGE = 96;

/** 拖拽预览目标像素尺寸 */
export interface DragPreviewSize {
  width: number;
  height: number;
}

/** 启动拖出所需的媒体上下文 */
export interface MediaDragOutOptions {
  /** 媒体源：base64:// / http(s):// / file:// */
  source: string;
  /** 媒体类型 */
  kind: 'image' | 'record';
  /** file:// 实例上下文 */
  instanceId?: string;
  /** 消息段展示文件名（缺省按来源推导） */
  fileName?: string;
  /** 拖拽预览图（缺省应用图标；图片由调用方传惰性生成的缩略图，不再用原图路径） */
  icon?: MediaDragIcon;
}

/** 拖出进行中标记（供窗口拖入监听忽略自身拖出产生的 drag-drop 事件） */
let dragOutActive = false;
/** 拖出结束后短暂静默窗口（主线程阻塞期间排队的 enter/drop 事件在恢复后到达） */
let dragOutQuietUntil = 0;
const DRAG_OUT_QUIET_MS = 600;

/** 当前是否有拖出操作在进行（含结束后的短暂静默窗口） */
export function isNativeDragOutActive(): boolean {
  return dragOutActive || Date.now() < dragOutQuietUntil;
}

/** 是否运行在 Tauri 桌面运行时（浏览器 mock 无系统拖放能力） */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** plugin:drag|start_drag 的命令回调载荷（仅用于关闭 Channel，不消费字段） */
interface DragCallbackPayload {
  result?: 'Dropped' | 'Cancelled';
  cursorPos?: { x: number; y: number };
}

/**
 * 启动一次系统拖出：导出展示文件名副本 → invoke 插件命令（Rust 侧阻塞到拖放结束）。
 * 仅在鼠标左键按下期间调用才会被 OLE 视为有效拖动。
 */
export async function startMediaDragOut(options: MediaDragOutOptions): Promise<void> {
  if (!isTauriRuntime()) throw new Error(t('仅支持桌面端拖拽保存'));
  if (dragOutActive) return;
  const source = options.source?.trim() ?? '';
  if (!source) throw new Error(t('不支持的媒体来源'));
  dragOutActive = true;
  try {
    const exported = await getServices().media.exportMediaCopy(source, {
      kind: options.kind,
      ...(options.instanceId ? { instanceId: options.instanceId } : {}),
      ...(options.fileName ? { fileName: options.fileName } : {}),
    });
    const icon = await resolveDragIcon(options.icon);
    const { Channel, invoke } = await import('@tauri-apps/api/core');
    const channel = new Channel<DragCallbackPayload>();
    channel.onmessage = () => undefined;
    await invoke('plugin:drag|start_drag', {
      item: [exported.path],
      image: icon,
      options: { mode: 'copy' },
      onEvent: channel,
    });
  } finally {
    dragOutActive = false;
    dragOutQuietUntil = Date.now() + DRAG_OUT_QUIET_MS;
  }
}

/** 解析拖拽预览图：函数惰性生成（支持异步；失败/返回空回落应用图标），字符串原样使用 */
export async function resolveDragIcon(icon: MediaDragIcon | undefined): Promise<string> {
  if (typeof icon === 'function') {
    try {
      const generated = await icon();
      if (typeof generated === 'string' && generated.trim().length > 0) return generated;
    } catch {
      // 生成失败回落应用图标
    }
    return DRAG_ICON_PNG_DATA_URL;
  }
  if (typeof icon === 'string' && icon.trim().length > 0) return icon;
  return DRAG_ICON_PNG_DATA_URL;
}

/**
 * 拖拽预览尺寸：等比缩到最长边 ≤ maxEdge（默认 96 CSS px × devicePixelRatio，上限 2x），
 * 小图不放大；尺寸非法返回 null（调用方回落应用图标）。
 */
export function dragPreviewSize(width: number, height: number, maxEdge?: number): DragPreviewSize | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const edge = typeof maxEdge === 'number' && Number.isFinite(maxEdge) && maxEdge > 0 ? maxEdge : defaultDragPreviewMaxEdge();
  const scale = Math.min(1, edge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** 默认预览最长边物理像素：96 CSS px 按 devicePixelRatio 换算（上限 2x，非浏览器环境 1x） */
export function defaultDragPreviewMaxEdge(): number {
  const dpr =
    typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' && window.devicePixelRatio > 0
      ? Math.min(2, window.devicePixelRatio)
      : 1;
  return Math.round(DRAG_PREVIEW_MAX_EDGE * dpr);
}

/**
 * 生成拖拽预览缩略图（PNG data URL，tauri-plugin-drag 仅接受 data:image/png;base64, 前缀）。
 * 用已加载的缩略图 <img> 在 canvas 上等比缩小；canvas 不可用/绘制失败返回 null。
 */
export function buildDragPreviewDataUrl(
  source: CanvasImageSource,
  width: number,
  height: number,
  maxEdge?: number,
): string | null {
  const target = dragPreviewSize(width, height, maxEdge);
  if (!target) return null;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, target.width, target.height);
    const url = canvas.toDataURL('image/png');
    return url.startsWith('data:image/png;base64,') ? url : null;
  } catch {
    return null;
  }
}

/** 指针移动超过该阈值（CSS px）才启动拖出，避免吞掉点击 */
const DRAG_OUT_THRESHOLD_PX = 5;

export interface MediaDragOutHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}

/**
 * 拖出手势 hook：返回可展开到拖拽手柄元素上的指针事件处理器与 dragging 状态。
 * enabled=false（加载中/无来源/非桌面端）时不启用。
 */
export function useMediaDragOut(options: {
  enabled: boolean;
  source: string;
  kind: 'image' | 'record';
  instanceId?: string;
  fileName?: string;
  icon?: MediaDragIcon;
}): {
  dragging: boolean;
  handlers: MediaDragOutHandlers;
  /** 本次手势是否触发了拖出（click 处理器据此抑制「点击打开」，避免拖拽后误触） */
  consumeDragGesture: () => boolean;
} {
  const [dragging, setDragging] = useState(false);
  const pendingRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const draggedRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const handlers = useMemo<MediaDragOutHandlers>(
    () => ({
      onPointerDown: (event) => {
        draggedRef.current = false;
        const current = optionsRef.current;
        if (!current.enabled || !current.source || event.button !== 0 || !event.isPrimary) return;
        pendingRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // 指针捕获失败不影响阈值判断（指针仍在元素内移动即可触发）
        }
      },
      onPointerMove: (event) => {
        const pending = pendingRef.current;
        if (!pending || pending.pointerId !== event.pointerId) return;
        if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < DRAG_OUT_THRESHOLD_PX) return;
        pendingRef.current = null;
        const current = optionsRef.current;
        if (!current.enabled || !current.source) return;
        draggedRef.current = true;
        setDragging(true);
        void startMediaDragOut({
          source: current.source,
          kind: current.kind,
          ...(current.instanceId ? { instanceId: current.instanceId } : {}),
          ...(current.fileName ? { fileName: current.fileName } : {}),
          ...(current.icon ? { icon: current.icon } : {}),
        })
          .catch((err: unknown) => {
            toast('error', err instanceof Error ? err.message : t('无法保存到桌面'));
          })
          .finally(() => {
            setDragging(false);
          });
      },
      onPointerUp: (event) => {
        pendingRef.current = null;
        try {
          if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        } catch {
          // 已释放忽略
        }
      },
      onPointerCancel: () => {
        pendingRef.current = null;
      },
    }),
    [],
  );

  const consumeDragGesture = useMemo(
    () => () => {
      const result = draggedRef.current;
      draggedRef.current = false;
      return result;
    },
    [],
  );

  return { dragging, handlers, consumeDragGesture };
}
