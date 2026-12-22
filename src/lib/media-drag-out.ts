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
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAFPklEQVR4AbRXz28WVRQ9Z9qK1cRAazBoIrS6MCgFQk1NiJGIP3YsTIw/oVRESvGP0LhwoTsJtiSEglTRhAV7YqqJEYsVgsICxWKMrqCSKDS2dMZz3sz7vvn6TSExYfLO3HPPve+++97MfGkTVFxZlnUI/cLeNE1PCtfFM1mbgDK3UOFfl3ZSsY+EbUJHxVJoakCJLyjxgjAq7CHZJ7SLQ9YGyqnxIOgWY6JhyG8X+uS8LRwSLmiea4vWR60BBVcIxxU6JnQKiw4VXjR2k4BrHvMawoqYV2tAgrvcoqBoPiKvslWaZ1kvI2olu0X8oBBGaEAThuQ9KzQcbdzpQlvOWxizX0ZVrrTnteYbskhEHhL5QFh0KCc8dyeYewHzKjhuPVrzCGtG4X8ofn+iN/UlCXcJiw4vaDghWvMqxHi05RxrRqEtk92e6FonctuHdhvWiDY4wDo/grWFc1tN3Hm0xWKPJBJWFs7/Ngt21VRn8/hMk2ZB81b6K1hi52ZQYu0ljHnWItcmIm2ym8b/xfw88dSJmYYanq9597iBpkllIZOzcew3PHHkEvo+mSpwCRvHpuCYwugdmkbP0GXBNsea3VcUSjG+aQmSlgxfPdPe9Im7icoGHNBsZPMp+g5PYW4+U/dAmmYCxDPcmFNGlmH94DRmZeFfdXWUpXRCyFkz+Bfms1l8ualdyc1DJ+BZeSALRXLugFmfdm796/4uTGzrwqn+bqEr8ImBbgwcmUHv03cDKXB2XwfOftyBH4eXyXbi9L57VZxYu/tvl6qEa/srCMG4aHB023nsO92BtoQo9+9JDmizaG1r1YmkODviT9pqHW0J0Nqa6NiBHe+fqgdKzGsmvlmrFS5O4sy15UjFv3m9KxxnzHH+zk9n8eZRvVSYt4wdn81hYMw+GnIn9y5VnJj83T+2jTEFQm7TCXgBB+MbRj1SUjeJpG2KOQXVmwpIBOWlegoUA0j5CpKEL29Mr5BpiJmQeYwkFj2Bnrumw4R1h35BvFwMSDD66hIcePnOEG/R8ze3FvPIvImeXdOSiJ7lP8s2n4DFxDeDpE0oanLgxQ3wW59owesWBDLPEcUGfR2JZs+CIHNYN9zoHIh5ZjqlDGPv+u8SgMwbI4l4qUROPSln9ftE/yqoBp4c/RW9h6bQe/Ai1o9exOOHL0nXs535EwdfuQOrd13G6rem8ejglYDHBq9iffgdAH4aXhqacNXyGpE3vQNOjGhhgu+3Pwi0QM85Q6rOW5JE3/YNtLWm+EGfJZACWYt2p73I6vFD3QXt3HCndMcIXyTl07RmNSv4lTd3SbRicms3JrXYpH4PTm1dpYUfxrevdRc7S3B+/zKcG1kacH6kE+eGO2C/qqhrlvWEzJ9LWYyczLuNk0jWOidzTjKmFw3V3EpC1vOd4BO4QDaKDpRBNsZjQ+Ucc7Ixz1pEnBNtoU/4L6IzhXPLHXiyQdYXsu/50ZpXgcznkLktcs7oD6LkdOGE442Foo2xaMl6AeeQuU/mNuZF65zIK+xpP4L9CvgXQwahCegiqwsqVBtk/f3xQkYtWBCyMaeQbbzmF34JTfZYuRXIxqa8IFnXyDp3zPVsyVwnc2tNMf/XNe0T8K6PSjheBG76LsQc5XueTQCZFw+ObmTuk7mVFIbnk/xc8Jr6nQ1yuIWOioTKJmIsZN/i5lynRGtuaGGf+JC5EU7ARIE/hE5hUP4/sjKNo0przKh7MTdaRa4KA/K9hpuQi4YTCIISRkTuE54T3hPGheo/axVYOEo7vqbYCeEdYbPwgGqPyjaM/wAAAP//yxZiowAAAAZJREFUAwCe2LAOaxoazgAAAABJRU5ErkJggg==';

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
