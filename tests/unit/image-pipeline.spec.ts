/**
 * 图片渐进加载数据层单测（Tauri/Mock openImage）：
 * - base64 源只出 thumb；full:true 出 thumb→full 顺序与回调对象；
 * - 同源二次 openImage 命中阶段缓存不重复 resolve/解码；full 订阅补解原图；
 * - 失败 failed 与 retry() 重试；非法来源 retryable=false；
 * - cancel() 退订后不再回调且任务继续进缓存；
 * - 并发限流（>3 任务在飞 media_resolve 恒 ≤3）；media://progress 事件转发；
 * - Mock base64 阶段、http/file 失败 retryable=true、缓存复用与 clearCache。
 */
import { describe, expect, it } from 'vitest';

import { TauriMediaService, type MediaListen, type MediaInvoke } from '@/services/adapters/tauri/media';
import { openAstrLinkDb, type SqlDriver } from '@/services/adapters/tauri/db';
import { MockMediaService } from '@/services/adapters/mock/mock-media';
import { createMemorySecretStore } from '@/services/adapters/tauri/secrets';
import type { ImageLoadProgress, ImageStageEvent } from '@/services/media';
import type { DecodedImage } from '@/lib/image-decode';
import { makeSqliteDriver, sleep, until } from '../helpers/fake-server';

const PNG_BASE64 =
  'iVBORw0KGgoAAAAAckJHRggAAAANIUJBRwAAAAAA/AAA//8AAAAA/////9/////2P///wAAAAD/////AAAAAAAAA';

interface Call {
  cmd: string;
  args: Record<string, unknown>;
}

interface FakeState {
  calls: Call[];
  failResolve: string | null;
  failRead: string | null;
  base64: string;
  info: Record<string, unknown>;
  resolveDelayMs: number;
  activeResolve: number;
  maxActiveResolve: number;
  invoke: MediaInvoke;
}

function makeFake(resolveDelayMs = 6): FakeState {
  const state: FakeState = {
    calls: [],
    failResolve: null,
    failRead: null,
    base64: PNG_BASE64,
    info: {
      status: 'resolved',
      kind: 'image',
      path: 'C:/cache/astrlink-media/abcdef1234567890.png',
      mime: 'image/png',
      size: 68,
      hash: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
    },
    resolveDelayMs,
    activeResolve: 0,
    maxActiveResolve: 0,
    invoke: async (cmd, args) => {
      state.calls.push({ cmd, args });
      if (cmd === 'media_clear_cache') return 0;
      if (cmd === 'media_resolve') {
        state.activeResolve += 1;
        if (state.activeResolve > state.maxActiveResolve) state.maxActiveResolve = state.activeResolve;
        try {
          await sleep(state.resolveDelayMs);
          if (state.failResolve) throw new Error(state.failResolve);
          return state.info;
        } finally {
          state.activeResolve -= 1;
        }
      }
      if (cmd === 'media_read_base64') {
        await sleep(1);
        if (state.failRead) throw new Error(state.failRead);
        return state.base64;
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    },
  };
  return state;
}

interface DecoderState {
  thumbCalls: Array<[string, number | undefined]>;
  fullCalls: string[];
  failThumb: boolean;
  failFull: boolean;
  decodeThumbnail: (dataUrl: string, maxEdge?: number) => Promise<DecodedImage>;
  decodeFull: (dataUrl: string) => Promise<DecodedImage>;
}

function makeFakeDecoders(): DecoderState {
  const state: DecoderState = {
    thumbCalls: [],
    fullCalls: [],
    failThumb: false,
    failFull: false,
    decodeThumbnail: async (dataUrl: string, maxEdge?: number) => {
      state.thumbCalls.push([dataUrl, maxEdge]);
      if (state.failThumb) throw new Error('略缩图解码失败');
      return { src: `thumb:${dataUrl}`, width: 96, height: 64 };
    },
    decodeFull: async (dataUrl: string) => {
      state.fullCalls.push(dataUrl);
      if (state.failFull) throw new Error('原图解码失败');
      return { src: `full:${dataUrl}`, width: 1024, height: 768 };
    },
  };
  return state;
}

async function makeTauri(opts?: { listen?: MediaListen; resolveDelayMs?: number }): Promise<{
  service: TauriMediaService;
  fake: FakeState;
  decoders: DecoderState;
  db: SqlDriver;
}> {
  const driver = makeSqliteDriver();
  const db = await openAstrLinkDb({ driver });
  const secrets = createMemorySecretStore();
  const fake = makeFake(opts?.resolveDelayMs);
  const decoders = makeFakeDecoders();
  const service = new TauriMediaService({
    db: Promise.resolve(db),
    secrets,
    invoke: fake.invoke,
    decodeThumbnail: decoders.decodeThumbnail,
    decodeFull: decoders.decodeFull,
    ...(opts?.listen ? { listen: opts.listen } : {}),
  });
  return { service, fake, decoders, db };
}

function resolveCalls(fake: FakeState): Call[] {
  return fake.calls.filter((call) => call.cmd === 'media_resolve');
}

describe('TauriMediaService.openImage：阶段/缓存/重试/取消/限流', () => {
  it('base64 源只出 thumb，不回调 full；media_resolve 带 image+progressKey', async () => {
    const { service, fake, decoders } = await makeTauri();
    const source = `base64://${PNG_BASE64}`;
    const events: ImageStageEvent[] = [];
    service.openImage(source, { onStage: (event) => events.push(event) });
    await until(() => events.length > 0, 3000, 'thumb 事件');
    await sleep(30);
    expect(events).toHaveLength(1);
    expect(events[0].stage).toBe('thumb');
    const dataUrl = `data:image/png;base64,${PNG_BASE64}`;
    expect(events[0].src).toBe(`thumb:${dataUrl}`);
    expect(events[0].width).toBe(96);
    expect(events[0].height).toBe(64);
    expect(decoders.thumbCalls).toHaveLength(1);
    expect(decoders.thumbCalls[0][0]).toBe(dataUrl);
    expect(decoders.thumbCalls[0][1]).toBe(480);
    expect(decoders.fullCalls).toHaveLength(0);
    const calls = resolveCalls(fake);
    expect(calls).toHaveLength(1);
    expect(calls[0].args.kind).toBe('image');
    expect(typeof calls[0].args.progressKey).toBe('string');
    expect((calls[0].args.progressKey as string).startsWith('img-')).toBe(true);
    expect(fake.calls.some((call) => call.cmd === 'media_read_base64')).toBe(false);
  });

  it('full:true 出 thumb→full 顺序与回调对象；只对 full 订阅回调 full', async () => {
    const { service, decoders } = await makeTauri();
    const source = `base64://${PNG_BASE64}`;
    const listEvents: ImageStageEvent[] = [];
    const viewerEvents: ImageStageEvent[] = [];
    service.openImage(source, { onStage: (event) => listEvents.push(event) });
    await until(() => listEvents.length > 0, 3000, '列表 thumb');
    service.openImage(source, { full: true, onStage: (event) => viewerEvents.push(event) });
    await until(() => viewerEvents.some((event) => event.stage === 'full'), 3000, '查看器 full');
    expect(viewerEvents.map((event) => event.stage)).toEqual(['thumb', 'full']);
    const dataUrl = `data:image/png;base64,${PNG_BASE64}`;
    expect(viewerEvents[0].src).toBe(`thumb:${dataUrl}`);
    expect(viewerEvents[0].width).toBe(96);
    expect(viewerEvents[0].height).toBe(64);
    expect(viewerEvents[1].src).toBe(`full:${dataUrl}`);
    expect(viewerEvents[1].width).toBe(1024);
    expect(viewerEvents[1].height).toBe(768);
    expect(listEvents).toHaveLength(1);
    expect(listEvents[0].stage).toBe('thumb');
    expect(decoders.thumbCalls).toHaveLength(1);
    expect(decoders.fullCalls).toHaveLength(1);
  });

  it('同源二次 openImage 命中阶段缓存，不重复 media_resolve/解码', async () => {
    const { service, fake, decoders } = await makeTauri();
    const source = 'https://cdn.example.com/pics/a.png';
    const first: ImageStageEvent[] = [];
    service.openImage(source, { onStage: (event) => first.push(event) });
    await until(() => first.length > 0, 3000, '首次 thumb');
    const second: ImageStageEvent[] = [];
    service.openImage(source, { full: true, onStage: (event) => second.push(event) });
    await until(() => second.some((event) => event.stage === 'full'), 3000, '补解 full');
    expect(second.map((event) => event.stage)).toEqual(['thumb', 'full']);
    expect(resolveCalls(fake)).toHaveLength(1);
    expect(decoders.thumbCalls).toHaveLength(1);
    expect(decoders.fullCalls).toHaveLength(1);
    const third: ImageStageEvent[] = [];
    service.openImage(source, { full: true, onStage: (event) => third.push(event) });
    await sleep(5);
    expect(third.map((event) => event.stage)).toEqual(['thumb', 'full']);
    expect(resolveCalls(fake)).toHaveLength(1);
    expect(decoders.thumbCalls).toHaveLength(1);
    expect(decoders.fullCalls).toHaveLength(1);
  });

  it('失败 failed(retryable=true) → retry() 重试成功；非法来源 failed(retryable=false)', async () => {
    const { service, fake, decoders } = await makeTauri();
    const source = 'https://cdn.example.com/pics/retry.png';
    fake.failResolve = '媒体下载失败';
    const events: ImageStageEvent[] = [];
    const handle = service.openImage(source, { onStage: (event) => events.push(event) });
    await until(() => events.some((event) => event.stage === 'failed'), 3000, 'failed 事件');
    expect(events[0].stage).toBe('failed');
    expect(events[0].error).toBe('媒体下载失败');
    expect(events[0].retryable).toBe(true);
    expect(resolveCalls(fake)).toHaveLength(1);
    fake.failResolve = null;
    handle.retry();
    await until(() => events.some((event) => event.stage === 'thumb'), 3000, '重试 thumb');
    expect(events.map((event) => event.stage)).toEqual(['failed', 'thumb']);
    expect(resolveCalls(fake)).toHaveLength(2);
    expect(decoders.thumbCalls).toHaveLength(1);

    const badEvents: ImageStageEvent[] = [];
    service.openImage('ftp://example.com/a.png', { onStage: (event) => badEvents.push(event) });
    await until(() => badEvents.length > 0, 3000, '非法源 failed');
    expect(badEvents[0].stage).toBe('failed');
    expect(badEvents[0].retryable).toBe(false);
    expect(resolveCalls(fake)).toHaveLength(2);

    const missingInstanceEvents: ImageStageEvent[] = [];
    service.openImage('file://C:/pics/a.png', { onStage: (event) => missingInstanceEvents.push(event) });
    await until(() => missingInstanceEvents.length > 0, 3000, '缺实例 failed');
    expect(missingInstanceEvents[0].stage).toBe('failed');
    expect(missingInstanceEvents[0].retryable).toBe(false);
  });

  it('解码失败 failed(retryable=true)，retry() 复用已解析 data URL 只重跑解码', async () => {
    const { service, fake, decoders } = await makeTauri();
    decoders.failThumb = true;
    const events: ImageStageEvent[] = [];
    const handle = service.openImage('https://cdn.example.com/pics/decode.png', {
      onStage: (event) => events.push(event),
    });
    await until(() => events.some((event) => event.stage === 'failed'), 3000, '解码失败');
    expect(events[0].retryable).toBe(true);
    expect(typeof events[0].error).toBe('string');
    decoders.failThumb = false;
    handle.retry();
    await until(() => events.some((event) => event.stage === 'thumb'), 3000, '重试解码成功');
    expect(events.map((event) => event.stage)).toEqual(['failed', 'thumb']);
    expect(resolveCalls(fake)).toHaveLength(1);
    expect(decoders.thumbCalls).toHaveLength(2);
  });

  it('cancel() 退订后不再回调；在飞任务继续完成并进缓存供他处复用', async () => {
    const { service, fake } = await makeTauri({ resolveDelayMs: 40 });
    const source = 'https://cdn.example.com/pics/cancele.png';
    const canceledEvents: ImageStageEvent[] = [];
    const handle = service.openImage(source, { onStage: (event) => canceledEvents.push(event) });
    handle.cancel();
    handle.cancel();
    await sleep(80);
    expect(canceledEvents).toHaveLength(0);
    expect(resolveCalls(fake)).toHaveLength(1);
    const reused: ImageStageEvent[] = [];
    service.openImage(source, { onStage: (event) => reused.push(event) });
    await sleep(5);
    expect(reused).toHaveLength(1);
    expect(reused[0].stage).toBe('thumb');
    expect(resolveCalls(fake)).toHaveLength(1);
  });

  it('并发限流：同时开启 6 个 http 任务，在飞 media_resolve 恒 ≤3 且 FIFO 放行', async () => {
    const { service, fake } = await makeTauri({ resolveDelayMs: 60 });
    const events: ImageStageEvent[] = [];
    for (let i = 0; i < 6; i += 1) {
      service.openImage(`https://cdn.example.com/pics/${i}.png`, {
        onStage: (event) => events.push(event),
      });
    }
    await until(() => resolveCalls(fake).length >= 3, 1000, '首批 3 个解析');
    await sleep(10);
    expect(resolveCalls(fake)).toHaveLength(3);
    expect(fake.maxActiveResolve).toBe(3);
    await until(() => events.length >= 6, 4000, '全部 thumb');
    expect(fake.maxActiveResolve).toBe(3);
    expect(resolveCalls(fake)).toHaveLength(6);
  });

  it('media://progress 懒订阅一次并按 progressKey 转发进度（未知 key 忽略）', async () => {
    const listenHandles: Array<(event: { payload: unknown }) => void> = [];
    let listenCalls = 0;
    const listen: MediaListen = (eventName, handler) => {
      listenCalls += 1;
      expect(eventName).toBe('media://progress');
      listenHandles.push(handler);
    };
    const { service, fake } = await makeTauri({ listen, resolveDelayMs: 20 });
    const events: ImageStageEvent[] = [];
    const progress: ImageLoadProgress[] = [];
    service.openImage('https://cdn.example.com/pics/progress.png', {
      onStage: (event) => events.push(event),
      onProgress: (item) => progress.push(item),
    });
    await until(() => listenCalls === 1 && resolveCalls(fake).length > 0, 2000, '懒订阅与解析');
    const key = resolveCalls(fake)[0].args.progressKey as string;
    listenHandles[0]({ payload: { key, downloaded: 50, total: 100 } });
    listenHandles[0]({ payload: { key: 'img-other', downloaded: 1, total: 2 } });
    listenHandles[0]({ payload: { key, downloaded: 100, total: null } });
    expect(progress).toEqual([
      { downloaded: 50, total: 100 },
      { downloaded: 100, total: null },
    ]);
    service.openImage('https://cdn.example.com/pics/progress2.png', {
      onStage: (event) => events.push(event),
      onProgress: (item) => progress.push(item),
    });
    await sleep(5);
    expect(listenCalls).toBe(1);
    await until(() => events.length >= 2, 3000, '两个 thumb');
  });

  it('clearCache 同时清空 jobs/阶段缓存并可重新解析', async () => {
    const { service, fake, decoders } = await makeTauri();
    const source = `base64://${PNG_BASE64}`;
    const first: ImageStageEvent[] = [];
    service.openImage(source, { onStage: (event) => first.push(event) });
    await until(() => first.length > 0, 3000, '首次 thumb');
    await service.clearCache();
    expect(fake.calls.some((call) => call.cmd === 'media_clear_cache')).toBe(true);
    const second: ImageStageEvent[] = [];
    service.openImage(source, { onStage: (event) => second.push(event) });
    await until(() => second.length > 0, 3000, '清缓存后重新 thumb');
    expect(resolveCalls(fake)).toHaveLength(2);
    expect(decoders.thumbCalls).toHaveLength(2);
  });
});

describe('MockMediaService.openImage：base64 阶段、失败与缓存', () => {
  it('base64：thumb/ full:true 依次 thumb→full；二次命中缓存；clearCache 清空', async () => {
    const media = new MockMediaService();
    const source = `base64://${PNG_BASE64}`;
    const events: ImageStageEvent[] = [];
    media.openImage(source, { onStage: (event) => events.push(event) });
    await until(() => events.length > 0, 3000, 'mock thumb');
    await sleep(20);
    expect(events).toHaveLength(1);
    expect(events[0].stage).toBe('thumb');
    expect(events[0].src).toBe(`data:image/png;base64,${PNG_BASE64}`);
    expect(events[0].width).toBe(0);
    expect(events[0].height).toBe(0);

    const fullEvents: ImageStageEvent[] = [];
    media.openImage(source, { full: true, onStage: (event) => fullEvents.push(event) });
    await until(() => fullEvents.some((event) => event.stage === 'full'), 3000, 'mock full');
    expect(fullEvents.map((event) => event.stage)).toEqual(['thumb', 'full']);

    const cachedEvents: ImageStageEvent[] = [];
    media.openImage(source, { full: true, onStage: (event) => cachedEvents.push(event) });
    await sleep(5);
    expect(cachedEvents.map((event) => event.stage)).toEqual(['thumb', 'full']);

    await media.clearCache();
    const again: ImageStageEvent[] = [];
    media.openImage(source, { onStage: (event) => again.push(event) });
    await until(() => again.length > 0, 3000, 'mock 清缓存后 thumb');
    expect(again[0].stage).toBe('thumb');
  });

  it('http/file 失败 failed retryable=true；非法源 retryable=false；cancel 退订后不回调', async () => {
    const media = new MockMediaService();
    const httpEvents: ImageStageEvent[] = [];
    media.openImage('https://cdn.example.com/a.png', { onStage: (event) => httpEvents.push(event) });
    expect(httpEvents).toHaveLength(0);
    await until(() => httpEvents.length > 0, 3000, 'mock http failed');
    expect(httpEvents[0].stage).toBe('failed');
    expect(httpEvents[0].error).toBe('mock 不支持网络/本地文件媒体');
    expect(httpEvents[0].retryable).toBe(true);

    const fileEvents: ImageStageEvent[] = [];
    media.openImage('file://C:/pics/a.png', { onStage: (event) => fileEvents.push(event) });
    await until(() => fileEvents.length > 0, 3000, 'mock file failed');
    expect(fileEvents[0].stage).toBe('failed');
    expect(fileEvents[0].retryable).toBe(true);

    const badEvents: ImageStageEvent[] = [];
    media.openImage('ftp://example.com/a.png', { onStage: (event) => badEvents.push(event) });
    await until(() => badEvents.length > 0, 3000, 'mock 非法源 failed');
    expect(badEvents[0].stage).toBe('failed');
    expect(badEvents[0].retryable).toBe(false);

    const cancelEvents: ImageStageEvent[] = [];
    const source = `base64://${PNG_BASE64}`;
    const handle = media.openImage(source, { onStage: (event) => cancelEvents.push(event) });
    handle.cancel();
    await sleep(20);
    expect(cancelEvents).toHaveLength(0);
    const reused: ImageStageEvent[] = [];
    media.openImage(source, { onStage: (event) => reused.push(event) });
    await sleep(5);
    expect(reused).toHaveLength(1);
    expect(reused[0].stage).toBe('thumb');
  });
});
