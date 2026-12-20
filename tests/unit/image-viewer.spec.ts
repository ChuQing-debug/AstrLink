/**
 * 图片查看器 UI 层纯函数与 store 单测：
 * - collectChatImages：消息/段顺序、一消息多图 segIndex、坏段跳过；
 * - viewerWindow：当前 ±radius 夹取边界；
 * - slideVisualForStage：占位 → 略缩图 → 原图优先级；
 * - useImageViewerStore：openAt/close/setIndex/setStage/clearStage 与 failed 保护。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  PLACEHOLDER_DATA_URL,
  collectChatImages,
  imageStageKey,
  slideVisualForStage,
  useImageViewerStore,
  viewerItemStageKey,
  viewerWindow,
} from '@/lib/image-viewer';
import type { ImageStageEvent } from '@/services/media';
import type { Message, Segment } from '@/types';

function makeMessage(localId: string, segments: Segment[], instanceId = 'inst-1'): Message {
  return {
    localId,
    instanceId,
    sessionId: 'sess-1',
    direction: 'receive',
    sender: { userId: '20001', nickname: '星野' },
    segments,
    status: 'sent',
    time: 1,
  };
}

const text = (value: string): Segment => ({ type: 'text', data: { text: value } });
const image = (file: string, extra?: { url?: string; fileName?: string }): Segment => ({
  type: 'image',
  data: { file, ...extra },
});

describe('collectChatImages', () => {
  it('按消息顺序与段顺序收集全部图片段，记录 segIndex 与元数据，跳过坏段', () => {
    const messages: Message[] = [
      makeMessage('m1', [
        text('hello'),
        image('base64://AAA', { fileName: 'a.png' }),
        image('base64://BBB'),
      ]),
      makeMessage('m2', [text('x'), image(''), image('   ', { url: 'https://cdn.example.com/c.png', fileName: 'c.png' })]),
      makeMessage('m3', [image('file:///tmp/d.png')]),
      makeMessage('m4', [text('no image')]),
    ];
    expect(collectChatImages(messages)).toEqual([
      {
        source: 'base64://AAA',
        instanceId: 'inst-1',
        fileName: 'a.png',
        messageLocalId: 'm1',
        segIndex: 1,
      },
      { source: 'base64://BBB', instanceId: 'inst-1', messageLocalId: 'm1', segIndex: 2 },
      {
        source: 'https://cdn.example.com/c.png',
        instanceId: 'inst-1',
        fileName: 'c.png',
        messageLocalId: 'm2',
        segIndex: 2,
      },
      { source: 'file:///tmp/d.png', instanceId: 'inst-1', messageLocalId: 'm3', segIndex: 0 },
    ]);
  });

  it('空消息列表与无图消息返回空数组，不修改入参', () => {
    expect(collectChatImages([])).toEqual([]);
    const messages = [makeMessage('m1', [text('a'), image('base64://AAA')])];
    const snapshot = JSON.stringify(messages);
    collectChatImages(messages);
    expect(JSON.stringify(messages)).toBe(snapshot);
  });
});

describe('viewerWindow', () => {
  it('返回当前 ±2 的合法索引（夹取边界、升序、去重）', () => {
    expect(viewerWindow(0, 5, 2)).toEqual([0, 1, 2]);
    expect(viewerWindow(1, 5, 2)).toEqual([0, 1, 2, 3]);
    expect(viewerWindow(2, 5, 2)).toEqual([0, 1, 2, 3, 4]);
    expect(viewerWindow(3, 5, 2)).toEqual([1, 2, 3, 4]);
    expect(viewerWindow(4, 5, 2)).toEqual([2, 3, 4]);
    expect(viewerWindow(0, 2, 2)).toEqual([0, 1]);
    expect(viewerWindow(0, 1, 2)).toEqual([0]);
    const window = viewerWindow(2, 7, 2);
    expect(window).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(window).size).toBe(window.length);
  });

  it('边界夹取、radius=0 与空列表', () => {
    expect(viewerWindow(-5, 5, 2)).toEqual([0, 1, 2]);
    expect(viewerWindow(99, 5, 2)).toEqual([2, 3, 4]);
    expect(viewerWindow(2, 5, 0)).toEqual([2]);
    expect(viewerWindow(2, 5, 1)).toEqual([1, 2, 3]);
    expect(viewerWindow(0, 0, 2)).toEqual([]);
    expect(viewerWindow(Number.NaN, 5, 2)).toEqual([]);
  });
});

describe('imageStageKey / slideVisualForStage', () => {
  it('阶段键包含实例上下文与源原文', () => {
    expect(imageStageKey(undefined, 'base64://x')).toBe('|base64://x');
    expect(imageStageKey('inst-1', 'https://a/b.png')).toBe('inst-1|https://a/b.png');
    expect(viewerItemStageKey({ source: 'https://a/b.png', instanceId: 'inst-1' })).toBe('inst-1|https://a/b.png');
  });

  it('占位 → 略缩图 → 原图优先级与 failed 回落占位图', () => {
    const key = imageStageKey('inst-1', 'base64://AAA');
    const stages = new Map<string, ImageStageEvent>();
    expect(slideVisualForStage(stages, key)).toEqual({ src: PLACEHOLDER_DATA_URL });

    stages.set(key, { stage: 'failed', error: 'bad', retryable: true });
    expect(slideVisualForStage(stages, key)).toEqual({ src: PLACEHOLDER_DATA_URL });

    stages.set(key, { stage: 'thumb', src: 'data:image/png;base64,THUMB', width: 96, height: 64 });
    expect(slideVisualForStage(stages, key)).toEqual({
      src: 'data:image/png;base64,THUMB',
      width: 96,
      height: 64,
    });

    stages.set(key, { stage: 'full', src: 'data:image/png;base64,FULL', width: 1024, height: 768 });
    expect(slideVisualForStage(stages, key)).toEqual({
      src: 'data:image/png;base64,FULL',
      width: 1024,
      height: 768,
    });

    // 尺寸缺省/为 0 时不带尺寸字段
    stages.set(key, { stage: 'thumb', src: 'data:image/png;base64,T2', width: 0, height: 0 });
    expect(slideVisualForStage(stages, key)).toEqual({ src: 'data:image/png;base64,T2' });
  });
});

describe('useImageViewerStore', () => {
  beforeEach(() => {
    useImageViewerStore.setState({ open: false, items: [], index: 0, openSeq: 0, stages: new Map() });
  });

  it('openAt 打开并夹取索引、复制条目、递增 openSeq；空列表不打开', () => {
    const items = [
      { source: 'base64://A', messageLocalId: 'm1', segIndex: 0 },
      { source: 'base64://B', messageLocalId: 'm1', segIndex: 1 },
      { source: 'base64://C', messageLocalId: 'm2', segIndex: 0 },
    ];
    useImageViewerStore.getState().openAt(items, 1);
    let state = useImageViewerStore.getState();
    expect(state.open).toBe(true);
    expect(state.items).toEqual(items);
    expect(state.index).toBe(1);
    expect(state.openSeq).toBe(1);
    expect(state.items).not.toBe(items);
    items.push({ source: 'base64://D' });
    expect(useImageViewerStore.getState().items).toHaveLength(3);

    useImageViewerStore.getState().openAt(items, 99);
    state = useImageViewerStore.getState();
    expect(state.index).toBe(3);
    expect(state.openSeq).toBe(2);

    useImageViewerStore.getState().openAt(items, -1);
    expect(useImageViewerStore.getState().index).toBe(0);

    useImageViewerStore.getState().close();
    expect(useImageViewerStore.getState().open).toBe(false);
    useImageViewerStore.getState().openAt([], 0);
    expect(useImageViewerStore.getState().open).toBe(false);
  });

  it('setIndex 夹取边界；空条目时忽略', () => {
    const items = [{ source: 'base64://A' }, { source: 'base64://B' }, { source: 'base64://C' }];
    useImageViewerStore.getState().openAt(items, 0);
    useImageViewerStore.getState().setIndex(2);
    expect(useImageViewerStore.getState().index).toBe(2);
    useImageViewerStore.getState().setIndex(99);
    expect(useImageViewerStore.getState().index).toBe(2);
    useImageViewerStore.getState().setIndex(-3);
    expect(useImageViewerStore.getState().index).toBe(0);
    useImageViewerStore.setState({ items: [] });
    useImageViewerStore.getState().setIndex(1);
    expect(useImageViewerStore.getState().index).toBe(0);
  });

  it('setStage 保存最新阶段；已有略缩/原图后再收到 failed 不覆盖；clearStage 清除', () => {
    const key = imageStageKey(undefined, 'https://mock/retry.png');
    const thumb: ImageStageEvent = { stage: 'thumb', src: 'data:image/png;base64,T', width: 48, height: 48 };
    const full: ImageStageEvent = { stage: 'full', src: 'data:image/png;base64,F', width: 480, height: 480 };
    const failed: ImageStageEvent = { stage: 'failed', error: 'boom', retryable: true };

    useImageViewerStore.getState().setStage(key, failed);
    expect(useImageViewerStore.getState().stages.get(key)).toEqual(failed);

    useImageViewerStore.getState().setStage(key, thumb);
    expect(useImageViewerStore.getState().stages.get(key)).toEqual(thumb);

    const afterThumb = useImageViewerStore.getState().stages;
    useImageViewerStore.getState().setStage(key, failed);
    expect(useImageViewerStore.getState().stages).toBe(afterThumb);
    expect(useImageViewerStore.getState().stages.get(key)).toEqual(thumb);

    useImageViewerStore.getState().setStage(key, full);
    expect(useImageViewerStore.getState().stages.get(key)).toEqual(full);
    useImageViewerStore.getState().setStage(key, failed);
    expect(useImageViewerStore.getState().stages.get(key)).toEqual(full);

    useImageViewerStore.getState().clearStage(key);
    expect(useImageViewerStore.getState().stages.has(key)).toBe(false);
    const emptyMap = useImageViewerStore.getState().stages;
    useImageViewerStore.getState().clearStage(key);
    expect(useImageViewerStore.getState().stages).toBe(emptyMap);
  });
});
