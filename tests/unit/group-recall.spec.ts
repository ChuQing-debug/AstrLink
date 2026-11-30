/**
 * group_recall 分支补齐测试（M1 已知空白）：
 * - 直测 TauriSessionService.markRecalled 路径（群会话数据 + recalled 标记 + 未命中 null）；
 * - delete_msg 真实档对群会话消息 → group_recall notice（wire 帧 + onEvent + 落库标记联动）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import { Retcode, type Message } from '@/types';

import { FakeServer, makeSqliteDriver, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown, type Harness } from '../helpers/harness';

const INSTANCE_ID = 'inst-gr';
let harness: Harness;

beforeAll(async () => {
  harness = await makeConnectedHarness({ instanceId: INSTANCE_ID, selfId: '100001', nickname: '测试QA用户' });
});

afterAll(() => {
  teardown(harness);
});

/** 造一条群会话内的接收消息（AstrLink ID 空间自声明 message_id） */
async function seedGroupMessage(services: TauriServices, messageId: string, text: string): Promise<string> {
  const session = await services.session.ensureSession(INSTANCE_ID, 'group', '30001', '测试群');
  const msg: Message = {
    localId: `local-${messageId}`,
    instanceId: INSTANCE_ID,
    sessionId: session.id,
    direction: 'receive',
    sender: { userId: '20002', nickname: '成员A' },
    segments: [{ type: 'text', data: { text } }],
    status: 'sent',
    time: Math.floor(Date.now() / 1000),
    messageId,
  };
  await services.session.appendMessage(msg);
  return session.id;
}

describe('markRecalled 直测（无需连接）', () => {
  it('群会话消息：返回群会话+发送者，行标记 recalled=1', async () => {
    const driver = makeSqliteDriver();
    const services = createTauriServices({
      db: driver,
      wsFactory: () => Promise.reject(new Error('本用例不应建连')),
    });
    await services.instance.save({
      id: 'inst-mr',
      name: '本地 AstrBot',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const session = await services.session.ensureSession('inst-mr', 'group', '30001', '测试群');
    // message_id 必须为合法形态（S-1：纯数字 1-20 位），否则会被 appendMessage 剥离
    await services.session.appendMessage({
      localId: 'local-mr-1',
      instanceId: 'inst-mr',
      sessionId: session.id,
      direction: 'receive',
      sender: { userId: '20002', nickname: '成员A' },
      segments: [{ type: 'text', data: { text: '要被撤回的消息' } }],
      status: 'sent',
      time: Math.floor(Date.now() / 1000),
      messageId: '770000000000001',
    });

    const recalled = await services.session.markRecalled('inst-mr', '770000000000001');
    expect(recalled).not.toBeNull();
    expect(recalled!.session.type).toBe('group');
    expect(recalled!.session.peerId).toBe('30001');
    expect(recalled!.session.title).toBe('测试群');
    expect(recalled!.senderUserId).toBe('20002');
    expect(recalled!.localId).toBe('local-mr-1');

    const stored = await services.session.getMessages(session.id);
    expect(stored[0].recalled).toBe(true);
    // 未命中（合法形态但不存在的数字 ID）→ null
    expect(await services.session.markRecalled('inst-mr', '999999999999999')).toBeNull();
  });
});

describe('delete_msg 真实档 → group_recall notice（全链路）', () => {
  it('ok 响应 + group_recall notice（group_id/user_id/operator_id/message_id 齐全）+ 落库标记', async () => {
    const groupId = '770000000000002'; // 合法形态（S-1：纯数字），否则 wire 入口即 BAD_PARAM
    const sessionId = await seedGroupMessage(harness.services, groupId, '将被撤回的群消息');
    const before = harness.server.frames.length;

    harness.server.deliver({ action: 'delete_msg', params: { message_id: groupId }, echo: 'req-gr-del' });
    await until(
      () => harness.frames().slice(before).some((f) => f.echo === 'req-gr-del'),
      3000,
      'delete_msg 群消息响应',
    );
    const frames = harness.frames().slice(before);
    const resp = frames.find((f) => f.echo === 'req-gr-del') as Record<string, unknown>;
    expect(resp.status).toBe('ok');
    expect(resp.retcode).toBe(0);

    const notice = frames.find((f) => f.post_type === 'notice') as Record<string, unknown>;
    expect(notice).toBeTruthy();
    expect(notice.notice_type).toBe('group_recall');
    expect(notice.group_id).toBe('30001');
    expect(notice.user_id).toBe('20002');
    expect(notice.operator_id).toBe('20002');
    expect(notice.message_id).toBe(groupId);
    expect(notice.self_id).toBe(harness.botSelfId);

    // onEvent 出口同步收到契约 notice
    const evt = harness.events.find((e) => e.event.postType === 'notice' && e.event.noticeType === 'group_recall');
    expect(evt).toBeTruthy();
    expect(evt!.ctx.instanceId).toBe(INSTANCE_ID);

    // 落库标记
    const stored = (await harness.services.session.getMessages(sessionId))[0];
    expect(stored.recalled).toBe(true);

    // 已撤回行仍可 get_msg 回查（存档语义）
    harness.server.deliver({ action: 'get_msg', params: { message_id: groupId }, echo: 'req-gr-get' });
    await until(() => harness.frames().slice(before).some((f) => f.echo === 'req-gr-get'), 3000, '已撤回回查');
    const got = harness.frames().slice(before).find((f) => f.echo === 'req-gr-get') as Record<string, unknown>;
    expect(got.status).toBe('ok');
    expect((got.data as Record<string, unknown>).message_id).toBe(groupId);
  });

  it('好友会话出站消息 delete_msg → friend_recall：notice.user_id=session.peerId（好友 ID）而非 sender selfId（E-2）', async () => {
    const FRIEND_ID = '21001'; // S-1 合法形态（纯数字 1-20 位）
    const session = await harness.services.session.ensureSession(INSTANCE_ID, 'private', FRIEND_ID, '好友会话');
    const messageId = '770000000000003';
    await harness.services.session.appendMessage({
      localId: `local-fr-${messageId}`,
      instanceId: INSTANCE_ID,
      sessionId: session.id,
      direction: 'send',
      sender: { userId: '100001', nickname: '测试QA用户' },
      segments: [{ type: 'text', data: { text: '将被撤回的好友出站消息' } }],
      status: 'sent',
      time: Math.floor(Date.now() / 1000),
      messageId,
    });
    const before = harness.server.frames.length;
    harness.server.deliver({ action: 'delete_msg', params: { message_id: messageId }, echo: 'req-fr-del' });
    await until(
      () => harness.frames().slice(before).some((f) => f.echo === 'req-fr-del'),
      3000,
      '好友会话撤回响应',
    );
    const frames = harness.frames().slice(before);
    const resp = frames.find((f) => f.echo === 'req-fr-del') as Record<string, unknown>;
    expect(resp.status).toBe('ok');
    expect(resp.retcode).toBe(0);

    const notice = frames.find((f) => f.post_type === 'notice') as Record<string, unknown>;
    expect(notice).toBeTruthy();
    expect(notice.notice_type).toBe('friend_recall');
    // E-2：user_id ≡ session.peerId（好友 ID），而非出站记录的 sender.userId（100001）
    expect(notice.user_id).toBe(FRIEND_ID);
    expect(notice.user_id).not.toBe('100001');
    expect(notice.message_id).toBe(messageId);
    expect(notice.self_id).toBe(harness.botSelfId);

    // onEvent 出口同步收到契约 notice
    const evt = harness.events.find((e) => e.event.postType === 'notice' && e.event.noticeType === 'friend_recall');
    expect(evt).toBeTruthy();
    expect(evt!.ctx.instanceId).toBe(INSTANCE_ID);

    // 落库撤回标记
    const stored = (await harness.services.session.getMessages(session.id))[0];
    expect(stored.recalled).toBe(true);
  });

  it('delete_msg 缺少 message_id 参数 → BAD_PARAM(100)', async () => {
    const before = harness.server.frames.length;
    harness.server.deliver({ action: 'delete_msg', params: {}, echo: 'req-gr-bad' });
    await until(() => harness.frames().slice(before).some((f) => f.echo === 'req-gr-bad'), 3000, '缺参响应');
    const resp = harness.frames().slice(before).find((f) => f.echo === 'req-gr-bad') as Record<string, unknown>;
    expect(resp.status).toBe('failed');
    expect(resp.retcode).toBe(Retcode.BAD_PARAM);
  });
});
