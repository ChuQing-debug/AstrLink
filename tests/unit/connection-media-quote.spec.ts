/**
 * 媒体/引用协议层单测（M2）：
 * - 入站 reply 段 → replyToMessageId + reply_to 落库；
 * - 出站含 base64 媒体帧省略 raw_message（保留字段位）；
 * - 含 base64 消息 get_msg 回查 raw_message=''；
 * - 群消息扇出共用同一 message_id + 跨实例 get_msg 回查；
 * - get_image 三态（base64 直返 / http 取字节 / 历史 image 段与 media_cache 命中 / 未知 1200）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import type { MediaInvoke } from '@/services/adapters/tauri/media';
import { deriveBotSelfId } from '@/services/utils';
import { Retcode } from '@/types';

import { FakeServer, makeSqliteDriver, parseFrames, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown, type Harness } from '../helpers/harness';

const PNG_BASE64 =
  'iVBORw0KGgoAAAAAckJHRggAAAANIUJBRRwAAAAAA/AAA//8AAAAA/////9/////2P///wAAAAD/////AAAAAAAAA';

async function roundtrip(h: Harness, action: string, params: Record<string, unknown>, echo: string): Promise<Record<string, unknown>> {
  const before = h.server.frames.length;
  h.server.deliver({ action, params, echo });
  await until(
    () => parseFrames(h.server.frames.slice(before)).some((f) => f.echo === echo),
    3000,
    `action ${action} 响应`,
  );
  return parseFrames(h.server.frames.slice(before)).find((f) => f.echo === echo) as Record<string, unknown>;
}

describe('reply 段与 base64 wire 协议', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeConnectedHarness({ instanceId: 'inst-m2-proto', selfId: '100001', nickname: '媒体协议QA' });
  });
  afterAll(() => {
    teardown(h);
  });

  it('入站 reply 段写 replyToMessageId 并落库 reply_to 列', async () => {
    const quotedId = '123456789012345';
    const resp = await roundtrip(
      h,
      'send_private_msg',
      {
        user_id: '100001',
        message: [
          { type: 'reply', data: { id: quotedId } },
          { type: 'text', data: { text: '引用回复正文' } },
        ],
      },
      'm2-reply-in',
    );
    expect(resp.status).toBe('ok');
    const messageId = (resp.data as Record<string, unknown>).message_id as string;
    const sessions = await h.services.session.listSessions('inst-m2-proto');
    const session = sessions.find((s) => s.type === 'private' && s.peerId === '100001')!;
    const list = await h.services.session.getMessages(session.id);
    const msg = list.find((m) => m.messageId === messageId)!;
    expect(msg).toBeTruthy();
    expect(msg.replyToMessageId).toBe(quotedId);
    expect(msg.segments[0]).toEqual({ type: 'reply', data: { id: quotedId } });
    const rows = await h.driver.select<{ reply_to: string | null }>(
      'SELECT reply_to FROM messages WHERE message_id = $1',
      [messageId],
    );
    expect(rows[0].reply_to).toBe(quotedId);
  });

  it('出站含 base64 图片段：wire 帧保留 raw_message 字段位但值为空串', async () => {
    const sessions = await h.services.session.listSessions('inst-m2-proto');
    const session = sessions.find((s) => s.type === 'private' && s.peerId === '100001')!;
    const before = h.server.frames.length;
    await h.services.session.appendMessage({
      localId: `m2-out-img-${Date.now()}`,
      instanceId: 'inst-m2-proto',
      sessionId: session.id,
      direction: 'send',
      sender: { userId: '100001', nickname: '媒体协议QA' },
      segments: [{ type: 'image', data: { file: `base64://${PNG_BASE64}` } }],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    });
    const frames = parseFrames(h.server.frames.slice(before)).filter((f) => f.post_type === 'message');
    expect(frames).toHaveLength(1);
    expect(frames[0].raw_message).toBe('');
    expect('raw_message' in frames[0]).toBe(true);
    const wireMessage = frames[0].message as Array<Record<string, unknown>>;
    expect(wireMessage[0].type).toBe('image');
    expect(((wireMessage[0].data as Record<string, unknown>).file as string).startsWith('base64://')).toBe(true);
  });

  it('含 base64 消息 get_msg 回查 raw_message 为空串（无 base64 消息维持 CQ 原样）', async () => {
    const resp = await roundtrip(
      h,
      'send_private_msg',
      {
        user_id: '100001',
        message: [{ type: 'image', data: { file: `base64://${PNG_BASE64}` } }],
      },
      'm2-img-in',
    );
    expect(resp.status).toBe('ok');
    const messageId = (resp.data as Record<string, unknown>).message_id as string;
    const got = await roundtrip(h, 'get_msg', { message_id: messageId }, 'm2-img-get');
    expect(got.status).toBe('ok');
    const data = got.data as Record<string, unknown>;
    expect(data.raw_message).toBe('');
    expect((data.message as Array<Record<string, unknown>>)[0].type).toBe('image');

    const textResp = await roundtrip(h, 'send_private_msg', { user_id: '100001', message: '普通文本' }, 'm2-txt-in');
    const textId = (textResp.data as Record<string, unknown>).message_id as string;
    const textGot = await roundtrip(h, 'get_msg', { message_id: textId }, 'm2-txt-get');
    expect((textGot.data as Record<string, unknown>).raw_message).toBe('普通文本');
  });
});

describe('get_image 三态（Tauri）', () => {
  let h: Harness;
  let calls: Array<{ cmd: string; args: Record<string, unknown> }>;
  let failResolve: string | null;

  beforeAll(async () => {
    calls = [];
    failResolve = null;
    const mediaInvoke: MediaInvoke = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'media_resolve') {
        if (failResolve) throw new Error(failResolve);
        return {
          status: 'resolved',
          kind: 'image',
          path: 'C:/cache/astrlink-media/getimg.png',
          mime: 'image/png',
          size: 68,
          hash: 'feedface1234567890feedface1234567890feedface1234567890feedface123456',
        };
      }
      if (cmd === 'media_read_base64') return PNG_BASE64;
      if (cmd === 'media_clear_cache') return 0;
      throw new Error(`unexpected cmd ${cmd}`);
    };
    h = await makeConnectedHarness({
      instanceId: 'inst-m2-img',
      selfId: '100001',
      nickname: '图片QA',
      mediaInvoke,
    });
  });
  afterAll(() => {
    teardown(h);
  });

  it('base64 候选直接 ok；缺参数 → BAD_PARAM；未知文件名 → 1200', async () => {
    const b64 = `base64://${PNG_BASE64}`;
    const resp = await roundtrip(h, 'get_image', { file: b64 }, 'm2-gimg-base64');
    expect(resp.status).toBe('ok');
    expect((resp.data as Record<string, unknown>).file).toBe(b64);
    const bad = await roundtrip(h, 'get_image', {}, 'm2-gimg-bad');
    expect(bad.status).toBe('failed');
    expect(bad.retcode).toBe(Retcode.BAD_PARAM);
    const miss = await roundtrip(h, 'get_image', { file: 'unknown-pic.png' }, 'm2-gimg-miss');
    expect(miss.status).toBe('failed');
    expect(miss.retcode).toBe(Retcode.DATA_NOT_FOUND);
  });

  it('http(s) 候选经 media.readBase64 → data file=base64://<字节>', async () => {
    const resp = await roundtrip(
      h,
      'get_image',
      { file_id: 'https://cdn.example.com/pics/a.png' },
      'm2-gimg-http',
    );
    expect(resp.status).toBe('ok');
    expect((resp.data as Record<string, unknown>).file).toBe(`base64://${PNG_BASE64}`);
    expect(calls.some((c) => c.cmd === 'media_resolve' && c.args.source === 'https://cdn.example.com/pics/a.png')).toBe(true);
    expect(calls.some((c) => c.cmd === 'media_read_base64')).toBe(true);
  });

  it('历史 image 段 fileName 命中 → 返回其 base64 file；file 末尾命中 → 递归读取', async () => {
    const session = (await h.services.session.listSessions('inst-m2-img')).find(
      (s) => s.type === 'private' && s.peerId === '100001',
    )!;
    await h.services.session.appendMessage({
      localId: 'm2-img-msg-1',
      instanceId: 'inst-m2-img',
      sessionId: session.id,
      direction: 'receive',
      sender: { userId: '100001', nickname: 'AstrBot' },
      segments: [{ type: 'image', data: { file: `base64://${PNG_BASE64}`, fileName: 'demo-pic.png' } }],
      status: 'sent',
      time: Math.floor(Date.now() / 1000),
    });
    const byName = await roundtrip(h, 'get_image', { id: 'demo-pic.png' }, 'm2-gimg-name');
    expect(byName.status).toBe('ok');
    expect((byName.data as Record<string, unknown>).file).toBe(`base64://${PNG_BASE64}`);

    await h.services.session.appendMessage({
      localId: 'm2-img-msg-2',
      instanceId: 'inst-m2-img',
      sessionId: session.id,
      direction: 'receive',
      sender: { userId: '100001', nickname: 'AstrBot' },
      segments: [{ type: 'image', data: { file: 'https://cdn.example.com/hash-abc.png' } }],
      status: 'sent',
      time: Math.floor(Date.now() / 1000),
    });
    const bySuffix = await roundtrip(h, 'get_image', { image: 'abc.png' }, 'm2-gimg-suffix');
    expect(bySuffix.status).toBe('ok');
    expect((bySuffix.data as Record<string, unknown>).file).toBe(`base64://${PNG_BASE64}`);
    expect(calls.some((c) => c.args.source === 'https://cdn.example.com/hash-abc.png')).toBe(true);
  });

  it('media_cache hash 前缀命中 → 读缓存文件 base64；读取失败链不泄漏错误原文（1200）', async () => {
    await h.driver.execute(
      `INSERT INTO media_cache (hash, path, size, mime, source, fetched_at)
       VALUES ($1, $2, 68, 'image/png', 'http:cdn.example.com', 1)`,
      ['deadbeef1234567890', 'C:/cache/astrlink-media/deadbeef1234567890.png'],
    );
    const resp = await roundtrip(h, 'get_image', { id: 'deadbeef1234' }, 'm2-gimg-cache');
    expect(resp.status).toBe('ok');
    expect((resp.data as Record<string, unknown>).file).toBe(`base64://${PNG_BASE64}`);

    failResolve = '下载失败 https://cdn.example.com/api/file/secret-token-value';
    const failed = await roundtrip(h, 'get_image', { file: 'https://cdn.example.com/pics/fail.png' }, 'm2-gimg-fail');
    expect(failed.status).toBe('failed');
    expect(failed.retcode).toBe(Retcode.DATA_NOT_FOUND);
    expect((failed.msg as string).includes('secret-token-value')).toBe(false);
    failResolve = null;
  });
});

describe('群扇出共用 message_id 与跨实例 get_msg', () => {
  const SELF_ID = '100001';
  const INSTANCE_A = 'inst-m2-fan-a';
  const INSTANCE_B = 'inst-m2-fan-b';
  const GROUP_ID = '99101';
  let services: TauriServices;
  let servers: FakeServer[];
  let botA = '';
  let botB = '';

  beforeAll(async () => {
    servers = [];
    const driver = makeSqliteDriver();
    const wsFactory = (url: string, headers: Record<string, string>) => {
      const server = new FakeServer();
      servers.push(server);
      return server.makeFactory()(url, headers);
    };
    services = createTauriServices({ db: driver, wsFactory });
    await services.contacts.saveVirtualIdentity({ qqNumber: SELF_ID, nickname: '扇出QA' });
    botA = deriveBotSelfId(INSTANCE_A, [SELF_ID, '10000']);
    botB = deriveBotSelfId(INSTANCE_B, [SELF_ID, '10000']);
    for (const [id, name, port] of [
      [INSTANCE_A, '远端实例-1', '6711'],
      [INSTANCE_B, '远端实例-2', '6712'],
    ] as const) {
      await services.instance.save({
        id,
        name,
        wsUrl: `ws://127.0.0.1:${port}/ws`,
        heartbeatIntervalSec: 15,
        enabled: true,
      });
      await services.connection.connect({
        id,
        name,
        wsUrl: `ws://127.0.0.1:${port}/ws`,
        heartbeatIntervalSec: 15,
        enabled: true,
      });
    }
    await services.contacts.upsertGroup(INSTANCE_A, { groupId: GROUP_ID, name: '媒体扇出群' });
    await services.contacts.addGroupMembers(INSTANCE_A, GROUP_ID, [botB]);
  });

  afterAll(() => {
    services.connection.disconnect();
  });

  it('两实例帧 message_id 相同（= 本地消息 id）；B 实例 get_msg 跨实例回查成功', async () => {
    const session = await services.session.ensureSession(INSTANCE_A, 'group', GROUP_ID, '媒体扇出群');
    const msg = {
      localId: `m2-fan-${Date.now()}`,
      instanceId: INSTANCE_A,
      sessionId: session.id,
      direction: 'send' as const,
      sender: { userId: SELF_ID, nickname: '扇出QA' },
      segments: [{ type: 'text' as const, data: { text: '扇出共用ID' } }],
      status: 'pending' as const,
      time: Math.floor(Date.now() / 1000),
    };
    await services.session.appendMessage(msg);
    await until(
      () =>
        parseFrames(servers[0].frames).some((f) => f.post_type === 'message' && (f.raw_message as string) === '扇出共用ID') &&
        parseFrames(servers[1].frames).some((f) => f.post_type === 'message' && (f.raw_message as string) === '扇出共用ID'),
      3000,
      '两实例群帧',
    );
    const frameA = parseFrames(servers[0].frames).find((f) => (f.raw_message as string) === '扇出共用ID')!;
    const frameB = parseFrames(servers[1].frames).find((f) => (f.raw_message as string) === '扇出共用ID')!;
    expect(msg.messageId).toBeTruthy();
    expect(frameA.message_id).toBe(msg.messageId);
    expect(frameB.message_id).toBe(msg.messageId);
    expect(frameA.self_id).toBe(botA);
    expect(frameB.self_id).toBe(botB);

    const before = servers[1].frames.length;
    servers[1].deliver({ action: 'get_msg', params: { message_id: msg.messageId }, echo: 'm2-cross-get' });
    await until(
      () => parseFrames(servers[1].frames.slice(before)).some((f) => f.echo === 'm2-cross-get'),
      3000,
      '跨实例 get_msg 响应',
    );
    const resp = parseFrames(servers[1].frames.slice(before)).find((f) => f.echo === 'm2-cross-get')!;
    expect(resp.status).toBe('ok');
    const data = resp.data as Record<string, unknown>;
    expect(data.message_type).toBe('group');
    expect(data.group_id).toBe(GROUP_ID);
    expect(data.message_id).toBe(msg.messageId);
    expect(data.self_id).toBe(botB);
    expect(data.raw_message).toBe('扇出共用ID');
    expect(data.message).toEqual([{ type: 'text', data: { text: '扇出共用ID' } }]);
  });
});
