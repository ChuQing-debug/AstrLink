/**
 * 拖拽预览缩略图纯函数单测：
 * - dragPreviewSize：等比缩到最长边 ≤ maxEdge（小图不放大），非法尺寸返回 null；
 * - defaultDragPreviewMaxEdge：96 CSS px × devicePixelRatio（上限 2x；无 window 按 1x）；
 * - resolveDragIcon：字符串/同步函数/异步函数，失败或空值回落应用图标；
 * - buildDragPreviewDataUrl：Node 无 document 时返回 null 不抛错；
 * - startMediaDragOut 不再把导出原图路径当预览图（传入图片缩略图函数时 invoke image 为 PNG data URL）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const { fakeExport, fakeInvoke } = vi.hoisted(() => ({
  fakeExport: vi.fn(),
  fakeInvoke: vi.fn(),
}));

vi.mock('@/services', () => ({
  getServices: () => ({
    media: {
      exportMediaCopy: fakeExport,
    },
  }),
}));

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: ((payload: unknown) => void) | null = null;
  },
  invoke: fakeInvoke,
}));

import {
  DRAG_ICON_PNG_DATA_URL,
  DRAG_PREVIEW_MAX_EDGE,
  buildDragPreviewDataUrl,
  defaultDragPreviewMaxEdge,
  dragPreviewSize,
  resolveDragIcon,
  startMediaDragOut,
} from '@/lib/media-drag-out';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

function restoreWindow(): void {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else delete (globalThis as unknown as Record<string, unknown>).window;
}

afterEach(() => {
  restoreWindow();
  fakeExport.mockReset();
  fakeInvoke.mockReset();
});

describe('dragPreviewSize：拖拽预览等比缩放', () => {
  it('横向大图缩到最长边=上限并保持宽高比', () => {
    expect(dragPreviewSize(4000, 3000, 192)).toEqual({ width: 192, height: 144 });
  });

  it('纵向大图按高度缩放', () => {
    expect(dragPreviewSize(1000, 4000, 192)).toEqual({ width: 48, height: 192 });
  });

  it('小图不放大', () => {
    expect(dragPreviewSize(64, 32, 192)).toEqual({ width: 64, height: 32 });
    expect(dragPreviewSize(192, 192, 192)).toEqual({ width: 192, height: 192 });
  });

  it('最小 1px；非法尺寸返回 null', () => {
    expect(dragPreviewSize(1, 10000, 192)).toEqual({ width: 1, height: 192 });
    expect(dragPreviewSize(0, 100)).toBeNull();
    expect(dragPreviewSize(100, -1)).toBeNull();
    expect(dragPreviewSize(Number.NaN, 100)).toBeNull();
    expect(dragPreviewSize(100, Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('缺省上限：无 window 按 96px', () => {
    expect(defaultDragPreviewMaxEdge()).toBe(DRAG_PREVIEW_MAX_EDGE);
    expect(dragPreviewSize(4000, 2000)).toEqual({ width: 96, height: 48 });
  });

  it('缺省上限按 devicePixelRatio 换算（上限 2x）', () => {
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { devicePixelRatio: 1.5 } });
    expect(defaultDragPreviewMaxEdge()).toBe(144);
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { devicePixelRatio: 3 } });
    expect(defaultDragPreviewMaxEdge()).toBe(192);
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: {} });
    expect(defaultDragPreviewMaxEdge()).toBe(96);
  });
});

describe('resolveDragIcon：拖拽预览图解析', () => {
  it('字符串原样返回；空串回落应用图标', async () => {
    expect(await resolveDragIcon('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(await resolveDragIcon('   ')).toBe(DRAG_ICON_PNG_DATA_URL);
    expect(await resolveDragIcon(undefined)).toBe(DRAG_ICON_PNG_DATA_URL);
  });

  it('同步/异步函数惰性生成；返回 null/空串/抛错回落应用图标', async () => {
    expect(await resolveDragIcon(() => 'data:image/png;base64,BBBB')).toBe('data:image/png;base64,BBBB');
    expect(await resolveDragIcon(async () => 'data:image/png;base64,CCCC')).toBe('data:image/png;base64,CCCC');
    expect(await resolveDragIcon(() => null)).toBe(DRAG_ICON_PNG_DATA_URL);
    expect(await resolveDragIcon(() => '')).toBe(DRAG_ICON_PNG_DATA_URL);
    expect(
      await resolveDragIcon(() => {
        throw new Error('canvas 不可用');
      }),
    ).toBe(DRAG_ICON_PNG_DATA_URL);
    expect(await resolveDragIcon(async () => Promise.reject(new Error('decode 失败')))).toBe(DRAG_ICON_PNG_DATA_URL);
  });
});

describe('buildDragPreviewDataUrl：无 DOM 环境安全回落', () => {
  it('Node 环境无 document 返回 null 不抛错', () => {
    const fakeSource = {} as CanvasImageSource;
    expect(buildDragPreviewDataUrl(fakeSource, 4000, 3000)).toBeNull();
  });

  it('尺寸非法直接返回 null', () => {
    const fakeSource = {} as CanvasImageSource;
    expect(buildDragPreviewDataUrl(fakeSource, 0, 0)).toBeNull();
  });
});

describe('startMediaDragOut：拖拽预览图使用缩略图而非原图路径', () => {
  it('传入缩略图生成函数时 invoke image 为 data URL，item 仍为导出原图路径', async () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
    const exported = { path: 'C:/cache/exports/photo.png', fileName: 'photo.png' };
    fakeExport.mockResolvedValue(exported);
    fakeInvoke.mockResolvedValue(undefined);
    const preview = 'data:image/png;base64,iVBORw0KGgo=';
    await startMediaDragOut({
      source: 'base64://AAAA',
      kind: 'image',
      fileName: 'photo.png',
      icon: () => preview,
    });
    expect(fakeInvoke).toHaveBeenCalledTimes(1);
    const [cmd, args] = fakeInvoke.mock.calls[0] as [string, Record<string, unknown>];
    expect(cmd).toBe('plugin:drag|start_drag');
    expect(args.item).toEqual([exported.path]);
    expect(args.image).toBe(preview);
    expect(args.image).not.toBe(exported.path);
  });

  it('缩略图生成失败回落应用图标（不使用原图路径）', async () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
    fakeExport.mockResolvedValue({ path: 'C:/cache/exports/big.png', fileName: 'big.png' });
    fakeInvoke.mockResolvedValue(undefined);
    await startMediaDragOut({
      source: 'base64://AAAA',
      kind: 'image',
      icon: () => null,
    });
    const [, args] = fakeInvoke.mock.calls[0] as [string, Record<string, unknown>];
    expect(args.image).toBe(DRAG_ICON_PNG_DATA_URL);
  });
});
