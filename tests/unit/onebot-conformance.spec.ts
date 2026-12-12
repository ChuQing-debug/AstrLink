/**
 * OneBot v11 兼容补齐回归（任务 onebot-4304，适配 AstrBot 4.30.4）：
 * 1. get_msg 私聊/群聊返回完整 OneBot v11 消息对象（message_type/real_id/self_id/user_id/
 *    group_id/sender.role/font 齐全），撤回消息仍可回查；
 * 2. 群消息事件 wire 含 sender.role，私聊不含；
 * 3. heartbeat.status 与 get_status 完全一致；
 * 4. 静默兜底仍为 {status:"ok",retcode:0,data:{}}，ID 仍为字符串；
 * 5. 未知 AstrBot 私有段（button/inline_keyboard）按未知段兜底、不抛异常；
 * 6. Mock 适配器保持同口径。
 *
 * 本文件不改动既有断言的业务语义，仅锚定任务明确变更的协议字段。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMockServices } from '@/services/adapters/mock';
import { MOCK_FRIEND_B, MOCK_GROUP_ID, MOCK_INSTANCE_ID, MOCK_SELF_ID } from '@/services/adapters/mock/world';
import { parseMessageInput, segmentsToWireSegments } from '@/services/onebot';
import { deriveBotSelfId } from '@/services/utils';
import { Retcode, type OneBotEvent } from '@/types';

import { parseFrames, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown, type Harness } from '../helpers/harness';

const INSTANCE_ID = 'inst-ob11';
const SELF_ID = '100001';
const GROUP_ID = '60001';
const GROUP_NAME = 'OneBot 兼容群';
const MEMBER_ID = '20001';

let harness: Harness;

/** 服务端下发 action 请求并等待响应帧（按 echo 匹配） */
async function roundtripWith(
  h: Harness,
  action: string,
  params: Record<string, unknown>,
  echo: string,
): Promise<Record<string, unknown>> {
  const before = h.server.frames.length;
  h.server.deliver({ action, params, echo });
  await until(
    () => parseFrames(h.server.frames.slice(before)).some((f) => f.echo === echo),
    3000,
    `action ${action} 响应`,
  );
  return parseFrames(h.server.frames.slice(before)).find((f) => f.echo === echo) as Record<string, unknown>;
}

/** 群成员角色写入（addGroupMembers 恒建 member 行，角色在此按用例指定） */
async function setMemberRole(userId: string, role: 'owner' | 'admin' | 'member'): Promise<void> {
  await harness.driver.execute(
    'UPDATE group_members SET role = $4 WHERE instance_id = $1 AND group_id = $2 AND user_id = $3',
    [INSTANCE_ID, GROUP_ID, userId, role],
  );
}

beforeAll(async () => {
  harness = await makeConnectedHarness({ instanceId: INSTANCE_ID, selfId: SELF_ID, nickname: '兼容QA用户' });
  await harness.services.contacts.upsertGroup(INSTANCE_ID, { groupId: GROUP_ID, name: GROUP_NAME });
  await harness.services.contacts.addGroupMembers(INSTANCE_ID, GROUP_ID, [MEMBER_ID, SELF_ID]);
  await setMemberRole(MEMBER_ID, 'admin');
  await setMemberRole(SELF_ID, 'owner');
});

afterAll(() => {
  teardown(harness);
});

describe('get_msg：完整 OneBot v11 消息对象（Tauri）', () => {
  it('私聊：message_type=private、real_id/self_id/user_id/font 齐全，sender 无 role', async () => {
    const sendResp = await roundtripWith(
      harness,
      'send_private_msg',
      { user_id: SELF_ID, message: '私聊回查[CQ:face,id=1]' },
      'conf-send-private',
    );
    expect(sendResp.status).toBe('ok');
    const messageId = (sendResp.data as Record<string, unknown>).message_id as string;
    expect(typeof messageId).toBe('string');

    const got = await roundtripWith(harness, 'get_msg', { message_id: messageId }, 'conf-get-private');
    expect(got.status).toBe('ok');
    expect(got.retcode).toBe(0);
    const data = got.data as Record<string, unknown>;
    expect(data.message_type).toBe('private');
    expect(data.message_id).toBe(messageId);
    expect(data.real_id).toBe(messageId);
    expect(data.self_id).toBe(harness.botSelfId);
    expect(data.user_id).toBe(SELF_ID);
    expect(data.group_id).toBeUndefined();
    expect(data.font).toBe(0);
    expect(data.raw_message).toBe('私聊回查[CQ:face,id=1]');
    expect(data.message).toEqual([
      { type: 'text', data: { text: '私聊回查' } },
      { type: 'face', data: { id: '1' } },
    ]);
    expect(data.sender).toEqual({ user_id: SELF_ID, nickname: 'AstrBot' });
    expect((data.sender as Record<string, unknown>).role).toBeUndefined();
    expect(typeof data.time).toBe('number');
  });

  it('群聊：message_type=group、group_id、sender.role（成员表角色）', async () => {
    const messageId = '880000000000001';
    const session = (
      await harness.services.session.listSessions(INSTANCE_ID)
    ).find((s) => s.type === 'group' && s.peerId === GROUP_ID)!;
    await harness.services.session.appendMessage({
      localId: 'conf-group-msg',
      instanceId: INSTANCE_ID,
      sessionId: session.id,
      direction: 'receive',
      sender: { userId: MEMBER_ID, nickname: '成员甲', card: '甲名片' },
      segments: [{ type: 'text', data: { text: '群消息回查' } }],
      status: 'sent',
      time: Math.floor(Date.now() / 1000),
      messageId,
    });

    const got = await roundtripWith(harness, 'get_msg', { message_id: messageId }, 'conf-get-group');
    expect(got.status).toBe('ok');
    const data = got.data as Record<string, unknown>;
    expect(data.message_type).toBe('group');
    expect(data.message_id).toBe(messageId);
    expect(data.real_id).toBe(messageId);
    expect(data.self_id).toBe(harness.botSelfId);
    expect(data.user_id).toBe(MEMBER_ID);
    expect(data.group_id).toBe(GROUP_ID);
    expect(data.font).toBe(0);
    expect(data.message).toEqual([{ type: 'text', data: { text: '群消息回查' } }]);
    expect(data.raw_message).toBe('群消息回查');
    expect(data.sender).toEqual({
      user_id: MEMBER_ID,
      nickname: '成员甲',
      card: '甲名片',
      role: 'admin',
    });
  });

  it('撤回消息仍可 get_msg 回查（recalled 行保留）', async () => {
    const messageId = '880000000000002';
    const session = (await harness.services.session.listSessions(INSTANCE_ID)).find(
      (s) => s.type === 'private' && s.peerId === SELF_ID,
    )!;
    await harness.services.session.appendMessage({
      localId: 'conf-recall-msg',
      instanceId: INSTANCE_ID,
      sessionId: session.id,
      direction: 'receive',
      sender: { userId: SELF_ID, nickname: 'AstrBot' },
      segments: [{ type: 'text', data: { text: '将被撤回' } }],
      status: 'sent',
      time: Math.floor(Date.now() / 1000),
      messageId,
    });

    const del = await roundtripWith(harness, 'delete_msg', { message_id: messageId }, 'conf-del');
    expect(del.status).toBe('ok');

    const got = await roundtripWith(harness, 'get_msg', { message_id: messageId }, 'conf-get-recalled');
    expect(got.status).toBe('ok');
    const data = got.data as Record<string, unknown>;
    expect(data.message_id).toBe(messageId);
    expect(data.message_type).toBe('private');
    expect(data.raw_message).toBe('将被撤回');
    expect(data.sender).toEqual({ user_id: SELF_ID, nickname: 'AstrBot' });
  });
});

describe('群消息事件 sender.role（Tauri）', () => {
  it('群出站 wire 含 sender.role（用户在成员表的角色）', async () => {
    const before = harness.server.frames.length;
    const session = (
      await harness.services.session.listSessions(INSTANCE_ID)
    ).find((s) => s.type === 'group' && s.peerId === GROUP_ID)!;
    await harness.services.session.appendMessage({
      localId: `conf-send-group-${Date.now()}`,
      instanceId: INSTANCE_ID,
      sessionId: session.id,
      direction: 'send',
      sender: { userId: SELF_ID, nickname: '兼容QA用户' },
      segments: [{ type: 'text', data: { text: '群出站角色' } }],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    });

    await until(
      () => parseFrames(harness.server.frames.slice(before)).some((f) => (f.raw_message as string)?.includes('群出站角色')),
      3000,
      '群出站帧',
    );
    const frame = parseFrames(harness.server.frames.slice(before)).find(
      (f) => (f.raw_message as string)?.includes('群出站角色'),
    ) as Record<string, unknown>;
    expect(frame.message_type).toBe('group');
    expect(frame.sender).toEqual({ user_id: SELF_ID, nickname: '兼容QA用户', role: 'owner' });
  });

  it('私聊出站 wire 不含 sender.role', async () => {
    const before = harness.server.frames.length;
    const session = (await harness.services.session.listSessions(INSTANCE_ID)).find(
      (s) => s.type === 'private' && s.peerId === SELF_ID,
    )!;
    await harness.services.session.appendMessage({
      localId: `conf-send-private-${Date.now()}`,
      instanceId: INSTANCE_ID,
      sessionId: session.id,
      direction: 'send',
      sender: { userId: SELF_ID, nickname: '兼容QA用户' },
      segments: [{ type: 'text', data: { text: '私聊出站无角色' } }],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    });

    await until(
      () =>
        parseFrames(harness.server.frames.slice(before)).some((f) =>
          (f.raw_message as string)?.includes('私聊出站无角色'),
        ),
      3000,
      '私聊出站帧',
    );
    const frame = parseFrames(harness.server.frames.slice(before)).find((f) =>
      (f.raw_message as string)?.includes('私聊出站无角色'),
    ) as Record<string, unknown>;
    expect(frame.message_type).toBe('private');
    expect(frame.sender).toEqual({ user_id: SELF_ID, nickname: '兼容QA用户' });
    expect((frame.sender as Record<string, unknown>).role).toBeUndefined();
  });
});

describe('heartbeat.status 与 get_status 同口径（Tauri）', () => {
  it('两者均为 {online/good/app_initialized/app_enabled/plugins_good:true}', async () => {
    const h = await makeConnectedHarness({ instanceId: 'inst-ob11-hb', heartbeatIntervalSec: 1 });
    try {
      await until(
        () => h.frames().filter((f) => f.meta_event_type === 'heartbeat').length >= 1,
        4000,
        'heartbeat 帧',
      );
      const beat = h.frames().find((f) => f.meta_event_type === 'heartbeat') as Record<string, unknown>;
      const status = await roundtripWith(h, 'get_status', {}, 'conf-status');
      expect(beat.status).toEqual(status.data);
      expect(beat.status).toEqual({
        online: true,
        good: true,
        app_initialized: true,
        app_enabled: true,
        plugins_good: true,
      });
      expect(beat.interval).toBe(1000);
    } finally {
      teardown(h);
    }
  });
});

describe('既有策略不变（防本任务误改）', () => {
  it('未知 action 仍静默兜底 {status:ok,retcode:0,data:{}}（含 echo）', async () => {
    const resp = await roundtripWith(harness, 'set_group_ban', { group_id: GROUP_ID, user_id: MEMBER_ID, duration: 60 }, 'conf-fallback');
    expect(resp).toEqual({ status: 'ok', retcode: 0, data: {}, echo: 'conf-fallback' });
    const unknown = await roundtripWith(harness, 'totally_unknown_action', {}, 'conf-fallback-unknown');
    expect(unknown).toEqual({ status: 'ok', retcode: 0, data: {}, echo: 'conf-fallback-unknown' });
    // 错误码未变：get_msg 合法形态未命中仍为 1200
    const miss = await roundtripWith(harness, 'get_msg', { message_id: '999999999999999' }, 'conf-get-miss');
    expect(miss.status).toBe('failed');
    expect(miss.retcode).toBe(Retcode.DATA_NOT_FOUND);
  });

  it('未知 AstrBot 私有段（button/inline_keyboard）按 UnknownSegment 兜底且可回写 wire', () => {
    const parsed = parseMessageInput([
      { type: 'button', data: { id: 'btn-1', label: '按钮' } },
      { type: 'inline_keyboard', data: { rows: [] } },
    ]);
    expect(parsed.warnings).toHaveLength(0);
    expect(parsed.segments.map((s) => s.type)).toEqual(['unknown', 'unknown']);
    expect(segmentsToWireSegments(parsed.segments)).toEqual([
      { type: 'button', data: { id: 'btn-1', label: '按钮' } },
      { type: 'inline_keyboard', data: { rows: [] } },
    ]);
  });
});

describe('Mock 适配器同口径', () => {
  it('get_msg 群聊完整对象 + sender.role；群事件带 role；私聊 get_msg/事件均无 role', async () => {
    const mock = createMockServices();
    const events: OneBotEvent[] = [];
    mock.connection.onEvent((event) => events.push(event));
    const botId = deriveBotSelfId(MOCK_INSTANCE_ID, [MOCK_SELF_ID, '10000']);

    // 群消息（sender_id 指定为群管理员成员；mock 扩展参数）
    const groupSend = await mock.connection.dispatchAction({
      action: 'send_group_msg',
      params: { group_id: MOCK_GROUP_ID, sender_id: MOCK_FRIEND_B, message: 'Mock 群回查' },
      echo: 'mock-g',
    });
    expect(groupSend.status).toBe('ok');
    const groupMessageId = (groupSend.data as Record<string, unknown>).message_id as string;

    const groupGot = await mock.connection.dispatchAction({
      action: 'get_msg',
      params: { message_id: groupMessageId },
      echo: 'mock-g-get',
    });
    expect(groupGot.status).toBe('ok');
    expect(groupGot.data).toMatchObject({
      message_type: 'group',
      message_id: groupMessageId,
      real_id: groupMessageId,
      self_id: botId,
      user_id: MOCK_FRIEND_B,
      group_id: MOCK_GROUP_ID,
      sender: { user_id: MOCK_FRIEND_B, nickname: '白露', role: 'admin' },
      message: [{ type: 'text', data: { text: 'Mock 群回查' } }],
      raw_message: 'Mock 群回查',
      font: 0,
    });

    const groupEvent = events.find((e) => e.postType === 'message' && e.messageType === 'group');
    expect(groupEvent).toBeTruthy();
    if (groupEvent?.postType === 'message') {
      expect(groupEvent.sender).toMatchObject({ userId: MOCK_FRIEND_B, role: 'admin' });
    }

    // 私聊消息：get_msg 无 group_id/role；本地事件 sender 无 role
    const privateSend = await mock.connection.dispatchAction({
      action: 'send_private_msg',
      params: { user_id: MOCK_FRIEND_B, message: 'Mock 私聊回查' },
      echo: 'mock-p',
    });
    expect(privateSend.status).toBe('ok');
    const privateMessageId = (privateSend.data as Record<string, unknown>).message_id as string;
    const privateGot = await mock.connection.dispatchAction({
      action: 'get_msg',
      params: { message_id: privateMessageId },
      echo: 'mock-p-get',
    });
    const privateData = privateGot.data as Record<string, unknown>;
    expect(privateData.message_type).toBe('private');
    expect(privateData.group_id).toBeUndefined();
    expect((privateData.sender as Record<string, unknown>).role).toBeUndefined();

    const privateEvent = events.filter((e) => e.postType === 'message' && e.messageType === 'private').at(-1);
    expect(privateEvent).toBeTruthy();
    if (privateEvent?.postType === 'message') {
      expect(privateEvent.sender.role).toBeUndefined();
    }
  });

  it('heartbeat.status 与 get_status 一致；静默兜底形态不变', async () => {
    const mock = createMockServices();
    const events: OneBotEvent[] = [];
    mock.connection.onEvent((event) => events.push(event));
    const cfg = (await mock.instance.list()).find((c) => c.id === MOCK_INSTANCE_ID)!;
    try {
      await mock.connection.connect({ ...cfg, heartbeatIntervalSec: 1 });
      await until(
        () =>
          events.some((e) => e.postType === 'meta_event' && e.metaEventType === 'heartbeat'),
        4000,
        'mock heartbeat',
      );
      const beat = events.find((e) => e.postType === 'meta_event' && e.metaEventType === 'heartbeat')!;
      const status = await mock.connection.dispatchAction({ action: 'get_status', params: {}, echo: 'mock-status' });
      expect(beat.status).toEqual(status.data);
      expect(beat.status).toEqual({
        online: true,
        good: true,
        app_initialized: true,
        app_enabled: true,
        plugins_good: true,
      });

      const fallback = await mock.connection.dispatchAction({ action: 'set_group_ban', params: {}, echo: 'mock-fb' });
      expect(fallback).toEqual({ status: 'ok', retcode: 0, data: {}, echo: 'mock-fb' });
    } finally {
      mock.connection.disconnect();
    }
  });
});
