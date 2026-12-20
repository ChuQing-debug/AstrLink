/**
 * Mock 媒体/会话/get_image 与假回复单测：
 * - MockMediaService base64 解析/失败占位/readBase64/clearCache；
 * - MockSessionService 三个只读查询；
 * - MockConnectionService get_image 三态 + 假回复（引用/图片）。
 */
import { describe, expect, it } from 'vitest';

import { createMockServices } from '@/services/adapters/mock';
import { MockMediaService } from '@/services/adapters/mock/mock-media';
import { MockSessionService } from '@/services/adapters/mock/mock-session';
import { MOCK_DEMO_IMAGE_BASE64, MOCK_BROKEN_IMAGE_URL, MOCK_FLAKY_IMAGE_URL, MOCK_INSTANCE_ID, MOCK_FRIEND_A, createMockWorld } from '@/services/adapters/mock/world';
import type { ImageStageEvent } from '@/services/media';
import { base64Encode } from '@/lib/media-sniff';
import { Retcode } from '@/types';
import { sleep, until } from '../helpers/fake-server';

const PNG_BASE64 = 'iVBORw0KGgoAAAAAckJHRggAAAANIUJBRRwAAAAAA/AAA//8AAAAA';

function asci(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) out.push(text.charCodeAt(i));
  return out;
}

/** 构造最小 WAV 魔数头 base64（RIFF + size + WAVE + fmt ） */
function wavBase64(): string {
  const bytes: number[] = [...asci('RIFF'), 36, 0, 0, 0, ...asci('WAVEfmt ')];
  return base64Encode(bytes);
}

function silkBase64(): string {
  const bytes: number[] = [...asci('#!SILK'), 2, 0];
  return base64Encode(bytes);
}

describe('MockMediaService', () => {
  it('base64 PNG/WAV/silk：嗅探 MIME → data URL；kind 不匹配 → failed', async () => {
    const media = new MockMediaService();
    const png = await media.resolve(`base64://${PNG_BASE64}`, { kind: 'image' });
    expect(png.status).toBe('resolved');
    expect(png.localPath).toBe(`data:image/png;base64,${PNG_BASE64}`);
    expect(png.mime).toBe('image/png');
    const wav = await media.resolve(`base64://${wavBase64()}`, { kind: 'record' });
    expect(wav.status).toBe('resolved');
    expect(wav.mime).toBe('audio/wav');
    expect((wav.localPath as string).startsWith('data:audio/wav;base64,')).toBe(true);
    const silk = await media.resolve(`base64://${silkBase64()}`, { kind: 'record' });
    expect(silk.status).toBe('resolved');
    expect(silk.mime).toBe('audio/silk');
    const media2 = new MockMediaService();
    const mismatch = await media2.resolve(`base64://${PNG_BASE64}`, { kind: 'record' });
    expect(mismatch.status).toBe('failed');
  });

  it('http/file → failed（mock 不支持）；未知源/畸形 base64 → failed 中文原因', async () => {
    const media = new MockMediaService();
    const http = await media.resolve('https://cdn.example.com/a.png', { kind: 'image' });
    expect(http.status).toBe('failed');
    expect(http.error).toBe('mock 不支持网络/本地文件媒体');
    const file = await media.resolve('file://C:/a.png', { kind: 'image', instanceId: 'x' });
    expect(file.status).toBe('failed');
    const unknown = await media.resolve('ftp://x/a.png');
    expect(unknown.status).toBe('failed');
    expect(unknown.error).toBe('不支持的媒体来源');
    const bad = await media.resolve('base64://!!!!');
    expect(bad.status).toBe('failed');
  });

  it('readBase64：base64 截 payload/mime；其它源抛错；clearCache 可重解析', async () => {
    const media = new MockMediaService();
    const res = await media.readBase64(`base64://${PNG_BASE64}`);
    expect(res.base64).toBe(PNG_BASE64);
    expect(res.mime).toBe('image/png');
    expect(res.size).toBeGreaterThan(0);
    let threw = false;
    try {
      await media.readBase64('https://cdn.example.com/a.png');
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
    await media.clearCache();
    const again = await media.resolve(`base64://${PNG_BASE64}`, { kind: 'image' });
    expect(again.status).toBe('resolved');
  });

  it('readLocalFile/exportMediaCopy/saveMediaCopy：浏览器 mock 明确不支持（中文提示）', async () => {
    const media = new MockMediaService();
    await expect(media.readLocalFile('C:/a.png')).rejects.toThrow('mock 不支持读取本地文件');
    await expect(media.exportMediaCopy(`base64://${PNG_BASE64}`, { kind: 'image' })).rejects.toThrow(
      '仅支持桌面端拖拽保存',
    );
    await expect(
      media.saveMediaCopy(`base64://${PNG_BASE64}`, { kind: 'image', destPath: 'C:/Users/me/a.png' }),
    ).rejects.toThrow('仅支持桌面端另存为');
  });
});

describe('MockSessionService：只读查询', () => {
  it('getMessageByMessageId / findMessageByMessageId / getSessionById；非法 ID 返回 null', async () => {
    const world = createMockWorld();
    const session = new MockSessionService(world);
    const seedSessionId = 'sess-inst-mock-1-private-20001';
    const first = (world.messages.get(seedSessionId) ?? [])[0];
    expect(first).toBeTruthy();
    const byInst = await session.getMessageByMessageId(MOCK_INSTANCE_ID, first.messageId as string);
    expect(byInst?.messageId).toBe(first.messageId);
    const cross = await session.findMessageByMessageId(first.messageId as string);
    expect(cross?.sessionId).toBe(seedSessionId);
    expect(await session.getMessageByMessageId(MOCK_INSTANCE_ID, 'nope')).toBeNull();
    expect(await session.findMessageByMessageId('')).toBeNull();
    const sess = await session.getSessionById(seedSessionId);
    expect(sess?.id).toBe(seedSessionId);
    expect(await session.getSessionById('no-such-session')).toBeNull();
  });
});

describe('MockWorld 种子演示（图片/语音/引用）', () => {
  it('私聊种子含 bot 图片（1×1 PON）、WAV 语音与一条带 reply 段的引用消息', () => {
    const world = createMockWorld();
    const list = world.messages.get('sess-inst-mock-1-private-20001') ?? [];
    const imageMsg = list.find((m) => m.segments.some((seg) => seg.type === 'image'));
    expect(imageMsg).toBeTruthy();
    const imageSeg = imageMsg!.segments.find((seg) => seg.type === 'image')!;
    expect((imageSeg as { data: { file: string } }).data.file).toBe('base64://' + MOCK_DEMO_IMAGE_BASE64);
    const recordMsg = list.find((m) => m.segments.some((seg) => seg.type === 'record'));
    expect(recordMsg).toBeTruthy();
    const recordSeg = recordMsg!.segments.find((seg) => seg.type === 'record')!;
    expect((recordSeg as { data: { file: string } }).data.file.startsWith('base64://')).toBe(true);
    const replyMsg = list.find((m) => m.segments.some((seg) => seg.type === 'reply'));
    expect(replyMsg).toBeTruthy();
    const replySeg = replyMsg!.segments.find((seg) => seg.type === 'reply')!;
    const quotedId = (replySeg as { data: { id: string } }).data.id;
    expect(list.some((m) => m.messageId === quotedId)).toBe(true);
  });

  it('演示会话含多图消息（≥3 张可加载图、≥2 条消息）与坏源/flaky 种子', () => {
    const world = createMockWorld();
    const list = world.messages.get('sess-inst-mock-1-private-20001') ?? [];
    const imageMessages = list.filter((m) => m.segments.some((seg) => seg.type === 'image'));
    const sources: string[] = [];
    for (const m of imageMessages) {
      for (const seg of m.segments) {
        if (seg.type === 'image') sources.push(seg.data.file);
      }
    }
    expect(sources.filter((src) => src.startsWith('base64://')).length).toBeGreaterThanOrEqual(3);
    expect(imageMessages.length).toBeGreaterThanOrEqual(2);
    expect(imageMessages.some((m) => m.segments.filter((seg) => seg.type === 'image').length >= 2)).toBe(true);
    expect(sources).toContain(MOCK_BROKEN_IMAGE_URL);
    expect(sources).toContain(MOCK_FLAKY_IMAGE_URL);
  });
});

describe('MockMediaService.openImage 演示源', () => {
  it('flaky 源首次失败后可重试成功；坏源重试仍失败（其它 http 语义不变）', async () => {
    const media = new MockMediaService();
    const flakyEvents: ImageStageEvent[] = [];
    const flaky = media.openImage(MOCK_FLAKY_IMAGE_URL, { onStage: (event) => flakyEvents.push(event) });
    await until(() => flakyEvents.length > 0, 3000, 'flaky 首次失败');
    expect(flakyEvents[0].stage).toBe('failed');
    expect(flakyEvents[0].retryable).toBe(true);
    flaky.retry();
    await until(() => flakyEvents.some((event) => event.stage === 'thumb'), 3000, 'flaky 重试成功');
    expect(flakyEvents.map((event) => event.stage)).toEqual(['failed', 'thumb']);
    expect(flakyEvents[1].src).toBe(`data:image/png;base64,${MOCK_DEMO_IMAGE_BASE64}`);

    const brokenEvents: ImageStageEvent[] = [];
    const broken = media.openImage(MOCK_BROKEN_IMAGE_URL, { onStage: (event) => brokenEvents.push(event) });
    await until(() => brokenEvents.length > 0, 3000, '坏源首次失败');
    expect(brokenEvents[0].stage).toBe('failed');
    expect(brokenEvents[0].retryable).toBe(true);
    broken.retry();
    await until(() => brokenEvents.length > 1, 3000, '坏源重试失败');
    expect(brokenEvents[1].stage).toBe('failed');
    expect(brokenEvents[1].retryable).toBe(true);
  });
});

describe('MockConnectionService：get_image 与假回复', () => {
  it('get_image：base64 直返；历史 image 段 fileName 命中；未知 → 1200；缺参 → 100', async () => {
    const mock = createMockServices();
    const send = await mock.connection.dispatchAction({
      action: 'send_private_msg',
      params: {
        user_id: MOCK_FRIEND_A,
        message: [{ type: 'image', data: { file: `base64://${PNG_BASE64}`, fileName: 'mock-pic.png' } }],
      },
      echo: 'mock-img-send',
    });
    expect(send.status).toBe('ok');

    const direct = await mock.connection.dispatchAction({
      action: 'get_image',
      params: { file: `base64://${PNG_BASE64}` },
      echo: 'mock-img-direct',
    });
    expect(direct.status).toBe('ok');
    expect((direct.data as Record<string, unknown>).file).toBe(`base64://${PNG_BASE64}`);

    const byName = await mock.connection.dispatchAction({
      action: 'get_image',
      params: { file_id: 'mock-pic.png' },
      echo: 'mock-img-name',
    });
    expect(byName.status).toBe('ok');
    expect((byName.data as Record<string, unknown>).file).toBe(`base64://${PNG_BASE64}`);

    const miss = await mock.connection.dispatchAction({
      action: 'get_image',
      params: { file: 'no-such.png' },
      echo: 'mock-img-miss',
    });
    expect(miss.status).toBe('failed');
    expect(miss.retcode).toBe(Retcode.DATA_NOT_FOUND);
    const bad = await mock.connection.dispatchAction({ action: 'get_image', params: {}, echo: 'mock-img-bad' });
    expect(bad.status).toBe('failed');
    expect(bad.retcode).toBe(Retcode.BAD_PARAM);
  });

  it('假回复：含 image/reply 段 → 回复含「（收到图片）」并引用被引 messageId', async () => {
    const mock = createMockServices();
    const cfg = (await mock.instance.list()).find((c) => c.id === MOCK_INSTANCE_ID)!;
    await mock.connection.connect({ ...cfg, heartbeatIntervalSec: 30 });
    try {
      const session = await mock.session.ensureSession(MOCK_INSTANCE_ID, 'private', MOCK_FRIEND_A, '星野');
      const before = (await mock.session.getMessages(session.id)).length;
      const quotedId = '1234567890123';
      await mock.session.appendMessage({
        localId: `mock-reply-${Date.now()}`,
        instanceId: MOCK_INSTANCE_ID,
        sessionId: session.id,
        direction: 'send',
        sender: { userId: '10001', nickname: 'AstrLink 用户' },
        segments: [
          { type: 'reply', data: { id: quotedId } },
          { type: 'image', data: { file: `base64://${PNG_BASE64}` } },
        ],
        status: 'pending',
        time: Math.floor(Date.now() / 1000),
      });
      let botReply: Message | undefined;
      const start = Date.now();
      while (!botReply) {
        if (Date.now() - start > 4000) throw new Error('等待 Mock 假回复超时');
        await sleep(20);
        const list = await mock.session.getMessages(session.id);
        botReply = list.slice(before).find((m) => m.direction === 'receive');
      }
      expect(botReply).toBeTruthy();
      expect(botReply!.segments[0]).toEqual({ type: 'reply', data: { id: quotedId } });
      const text = botReply!.segments.map((s) => (s.type === 'text' ? s.data.text : '')).join('');
      expect(text.includes('（收到图片）')).toBe(true);
    } finally {
      mock.connection.disconnect();
    }
  });
});

import type { Message } from '@/types';
