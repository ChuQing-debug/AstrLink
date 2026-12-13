/**
 * 身份拆分专项单测（2026-11-30 用户拍板）：
 * - 虚拟身份 = 用户（主会话 peer / 消息发送者）；实例 = 机器人（wire self_id 由实例 id 派生）。
 * - 覆盖：派生 ID 稳定性/排除保留值；Tauri 握手与 lifecycle、get_login_info、主会话/群聊出站身份、
 *   send_private_msg 寻址、群成员/stranger 双合成；Mock 适配器同构语义。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useLocaleStore } from '@/lib/i18n';
import { createMockServices, type MockServices } from '@/services/adapters/mock';
import { MOCK_GROUP_ID, MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';
import { deriveBotSelfId } from '@/services/utils';
import type { OneBotEvent } from '@/types';

import { makeConnectedHarness, teardown, type Harness } from '../helpers/harness';
import { parseFrames, until } from '../helpers/fake-server';

// 服务层错误文案随界面语言本地化：单测固定 zh-CN，避免依赖宿主语言。
beforeEach(() => {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
});

/** 单轮 action：下发请求 → 等 echo 响应帧 */
async function roundtrip(h: Harness, action: string, params: Record<string, unknown>, echo: string) {
  const before = h.server.frames.length;
  h.server.deliver({ action, params, echo });
  await until(() => parseFrames(h.server.frames.slice(before)).some((f) => f.echo === echo), 3000, `${action} 响应`);
  return parseFrames(h.server.frames.slice(before)).find((f) => f.echo === echo) as Record<string, unknown>;
}

describe('deriveBotSelfId', () => {
  it('9 位数字、同实例稳定、不同实例不同、排除列表生效', () => {
    const a = deriveBotSelfId('inst-a');
    expect(a).toMatch(/^\d{9}$/);
    expect(deriveBotSelfId('inst-a')).toBe(a);
    expect(deriveBotSelfId('inst-b')).not.toBe(a);
    // 排除（虚拟身份/保留 ID）命中时加盐重算
    expect(deriveBotSelfId('inst-a', [a])).not.toBe(a);
    expect(deriveBotSelfId('inst-a', ['10000'])).toBe(a); // 9 位天然不等于 5 位保留值
  });
});

describe('Tauri 身份拆分', () => {
  let h: Harness;

  afterEach(() => {
    if (h) teardown(h);
  });

  it('握手/lifecycle/login 用机器人身份；主会话出站 self_id=bot、user_id=用户', async () => {
    h = await makeConnectedHarness({
      instanceId: 'inst-split',
      selfId: '300001',
      nickname: '用户甲',
      displayName: '机器人甲',
    });
    expect(h.botSelfId).not.toBe('300001');

    // 握手与 lifecycle：self_id = 机器人派生 ID（不再等于虚拟身份）
    expect(h.server.handshakes[0].headers['X-Self-ID']).toBe(h.botSelfId);
    const lifecycle = h.frames().find((f) => f.meta_event_type === 'lifecycle') as Record<string, unknown>;
    expect(lifecycle.self_id).toBe(h.botSelfId);

    // get_login_info：机器人账号 + 实例显示昵称
    const login = await roundtrip(h, 'get_login_info', {}, 'e-login');
    expect(login.data).toEqual({ user_id: h.botSelfId, nickname: '机器人甲' });

    // 主会话出站：user_id=用户虚拟身份，self_id=机器人；sender=用户
    const session = (await h.services.session.listSessions('inst-split')).find((s) => s.peerId === '300001')!;
    const before = h.server.frames.length;
    await h.services.session.appendMessage({
      localId: `split-main-${Date.now()}`,
      instanceId: 'inst-split',
      sessionId: session.id,
      direction: 'send',
      sender: { userId: '300001', nickname: '用户甲' },
      segments: [{ type: 'text', data: { text: '身份拆分主会话' } }],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    });
    await until(
      () => parseFrames(h.server.frames.slice(before)).some((f) => (f.raw_message as string) === '身份拆分主会话'),
      3000,
      '主会话出站帧',
    );
    const frame = parseFrames(h.server.frames.slice(before)).find(
      (f) => (f.raw_message as string) === '身份拆分主会话',
    ) as Record<string, unknown>;
    expect(frame.user_id).toBe('300001');
    expect(frame.self_id).toBe(h.botSelfId);
    expect(frame.sender).toEqual({ user_id: '300001', nickname: '用户甲' });
  });

  it('send_private_msg 寻址：用户 ID 与机器人 ID 都归一主会话', async () => {
    h = await makeConnectedHarness({ instanceId: 'inst-split', selfId: '300001', nickname: '用户甲' });
    for (const target of ['300001', h.botSelfId]) {
      const before = h.events.length;
      const resp = await roundtrip(h, 'send_private_msg', { user_id: target, message: `寻址${target}` }, `e-${target}`);
      expect(resp.status).toBe('ok');
      await until(() => h.events.length > before, 3000, '本地事件');
      const evt = h.events[h.events.length - 1].event as OneBotEvent & { messageType: string };
      expect(evt.selfId).toBe(h.botSelfId); // 机器人账号
      if (evt.postType === 'message' && evt.messageType === 'private') {
        expect(evt.userId).toBe('300001'); // 主会话 peer = 用户虚拟身份
        expect(evt.sender).toEqual({ userId: '300001', nickname: 'AstrBot' });
      }
    }
  });

  it('群成员/stranger 双合成：机器人（实例昵称）与用户（虚拟身份）分别可解析', async () => {
    h = await makeConnectedHarness({
      instanceId: 'inst-split',
      selfId: '300001',
      nickname: '用户甲',
      displayName: '机器人甲',
    });
    await h.services.contacts.upsertGroup('inst-split', { groupId: '80001', name: '身份测试群' });
    await h.services.contacts.addGroupMembers('inst-split', '80001', ['20001']);

    const list = await roundtrip(h, 'get_group_member_list', { group_id: '80001' }, 'e-gml');
    const members = list.data as Array<{ user_id: string; nickname: string }>;
    expect(members.some((m) => m.user_id === '300001' && m.nickname === '用户甲')).toBe(true);
    expect(members.some((m) => m.user_id === h.botSelfId && m.nickname === '机器人甲')).toBe(true);

    const botInfo = await roundtrip(
      h,
      'get_group_member_info',
      { group_id: '80001', user_id: h.botSelfId },
      'e-gmi-bot',
    );
    expect(botInfo.data).toEqual({
      group_id: '80001',
      user_id: h.botSelfId,
      nickname: '机器人甲',
      card: '',
      role: 'member',
      level: 0,
    });

    const botStranger = await roundtrip(h, 'get_stranger_info', { user_id: h.botSelfId }, 'e-si-bot');
    expect(botStranger.data).toEqual({ user_id: h.botSelfId, nickname: '机器人甲' });
    const userStranger = await roundtrip(h, 'get_stranger_info', { user_id: '300001' }, 'e-si-user');
    expect(userStranger.data).toEqual({ user_id: '300001', nickname: '用户甲' });
  });

  it('群聊出站：at 段 @机器人派生 ID，sender/user_id 仍为用户', async () => {    h = await makeConnectedHarness({ instanceId: 'inst-split', selfId: '300001', nickname: '用户甲', displayName: '机器人甲' });
    await h.services.contacts.upsertGroup('inst-split', { groupId: '80002', name: '身份测试群2' });
    const session = await h.services.session.ensureSession('inst-split', 'group', '80002', '身份测试群2');
    const before = h.server.frames.length;
    await h.services.session.appendMessage({
      localId: `split-group-${Date.now()}`,
      instanceId: 'inst-split',
      sessionId: session.id,
      direction: 'send',
      sender: { userId: '300001', nickname: '用户甲' },
      segments: [{ type: 'text', data: { text: '群身份拆分' } }],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    });
    await until(
      () => parseFrames(h.server.frames.slice(before)).some((f) => (f.raw_message as string).includes('群身份拆分')),
      3000,
      '群出站帧',
    );
    const frame = parseFrames(h.server.frames.slice(before)).find(
      (f) => (f.raw_message as string).includes('群身份拆分'),
    ) as Record<string, unknown>;
    expect(frame.self_id).toBe(h.botSelfId);
    expect(frame.user_id).toBe('300001');
    // 群消息事件带 sender.role（用户在群成员表不存在时默认 member，任务 onebot-4304）
    expect(frame.sender).toEqual({ user_id: '300001', nickname: '用户甲', role: 'member' });
    expect((frame.message as Array<{ type: string; data: { qq?: string } }>)[0]).toEqual({
      type: 'at',
      data: { qq: h.botSelfId },
    });
  });
});

describe('Tauri 机器人账号配置（V7）', () => {
  let h: Harness;

  afterEach(() => {
    if (h) teardown(h);
  });

  it('旧配置 botSelfId 被忽略：wire self_id 恒用实例内部 id 派生；昵称/主会话仍取实例显示资料', async () => {
    h = await makeConnectedHarness({
      instanceId: 'inst-cfg',
      selfId: '300001',
      nickname: '用户乙',
      // 2026-12-03 已停用配置：传入旧值应被连接层忽略
      botSelfId: '5566778899',
      displayName: '22',
    });
    expect(h.botSelfId).not.toBe('5566778899');
    expect(h.server.handshakes[0].headers['X-Self-ID']).toBe(h.botSelfId);
    const lifecycle = h.frames().find((f) => f.meta_event_type === 'lifecycle') as Record<string, unknown>;
    expect(lifecycle.self_id).toBe(h.botSelfId);
    const login = await roundtrip(h, 'get_login_info', {}, 'e-cfg-login');
    expect(login.data).toEqual({ user_id: h.botSelfId, nickname: '22' });
    const main = (await h.services.session.listSessions('inst-cfg')).find((s) => s.peerId === '300001');
    expect(main?.title).toBe('22');
  });

  it('botSelfId 不可等于虚拟身份/不可重复；配置后清理同 ID 好友', async () => {
    h = await makeConnectedHarness({ instanceId: 'inst-v7', selfId: '300001', nickname: '用户乙' });
    await h.services.contacts.upsertFriend('inst-v7', { userId: '5566778899', nickname: '22' });
    expect((await h.services.contacts.listFriends('inst-v7')).some((f) => f.userId === '5566778899')).toBe(true);

    const base = {
      id: 'inst-v7',
      name: 'V7 实例',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    };
    await expect(h.services.instance.save({ ...base, botSelfId: '300001' })).rejects.toThrow(/虚拟身份/);
    await h.services.instance.save({ ...base, botSelfId: '5566778899' });
    expect((await h.services.contacts.listFriends('inst-v7')).some((f) => f.userId === '5566778899')).toBe(false);

    await expect(
      h.services.instance.save({
        id: 'inst-v7b',
        name: 'V7 实例B',
        wsUrl: 'ws://127.0.0.1:6200/ws',
        heartbeatIntervalSec: 15,
        enabled: true,
        botSelfId: '5566778899',
      }),
    ).rejects.toThrow(/已被实例/);
  });
});

describe('Mock 身份拆分同构', () => {
  let mock: MockServices;

  afterEach(() => {
    mock?.connection.disconnect();
  });

  it('login/lifecycle/主会话/群成员/stranger 与 Tauri 同口径', async () => {
    mock = createMockServices();
    const cfg = {
      id: MOCK_INSTANCE_ID,
      name: 'MockBot 本地实例',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
      displayName: 'Mock 机器人',
    };
    const expectedBotId = deriveBotSelfId(MOCK_INSTANCE_ID, ['10001', '10000']);
    const events: OneBotEvent[] = [];
    mock.connection.onEvent((event) => events.push(event));
    await mock.connection.connect(cfg);
    await until(() => events.some((e) => e.postType === 'meta_event' && e.metaEventType === 'lifecycle'), 3000, 'mock lifecycle');

    const lifecycle = events.find((e) => e.postType === 'meta_event' && e.metaEventType === 'lifecycle');
    expect(lifecycle?.selfId).toBe(expectedBotId);

    const login = await mock.connection.dispatchAction({ action: 'get_login_info', params: {}, echo: 'm-login' });
    expect(login.data).toEqual({ user_id: expectedBotId, nickname: 'Mock 机器人' });

    // 主会话：用户 ID（seed 身份 10001）寻址 → 本地事件 sender=用户、self=机器人
    const resp = await mock.connection.dispatchAction({
      action: 'send_private_msg',
      params: { user_id: '10001', message: 'mock 身份' },
      echo: 'm-send',
    });
    expect(resp.status).toBe('ok');
    await until(() => events.some((e) => e.postType === 'message'), 3000, 'mock 主会话事件');
    const evt = events.find((e) => e.postType === 'message');
    if (evt && evt.postType === 'message') {
      expect(evt.selfId).toBe(expectedBotId);
      expect(evt.userId).toBe('10001');
      expect(evt.sender).toEqual({ userId: '10001', nickname: 'AstrBot' });
    }

    // 群成员双合成 + stranger 机器人/用户
    const list = await mock.connection.dispatchAction({
      action: 'get_group_member_list',
      params: { group_id: MOCK_GROUP_ID },
      echo: 'm-gml',
    });
    const members = list.data as Array<{ user_id: string; nickname: string }>;
    expect(members.some((m) => m.user_id === '10001')).toBe(true);
    expect(members.some((m) => m.user_id === expectedBotId && m.nickname === 'Mock 机器人')).toBe(true);

    const botStranger = await mock.connection.dispatchAction({
      action: 'get_stranger_info',
      params: { user_id: expectedBotId },
      echo: 'm-si-bot',
    });
    // V9：机器人自身 ID 即内置好友行 userId → 资料取内置条目（种子昵称），与 Tauri 同口径
    expect(botStranger.data).toEqual({ user_id: expectedBotId, nickname: 'MockBot 本地实例' });
    const userStranger = await mock.connection.dispatchAction({
      action: 'get_stranger_info',
      params: { user_id: '10001' },
      echo: 'm-si-user',
    });
    expect(userStranger.data).toEqual({ user_id: '10001', nickname: 'AstrLink 用户' });
  });

  it('Mock：配置 botSelfId 后清理同 ID 好友，且不可等于虚拟身份', async () => {
    mock = createMockServices();
    await mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '5566778899', nickname: '22' });
    expect((await mock.contacts.listFriends(MOCK_INSTANCE_ID)).some((f) => f.userId === '5566778899')).toBe(true);

    const base = {
      id: MOCK_INSTANCE_ID,
      name: 'MockBot 本地实例',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    };
    await expect(mock.instance.save({ ...base, botSelfId: '10001' })).rejects.toThrow(/虚拟身份/);
    await mock.instance.save({ ...base, botSelfId: '5566778899' });
    expect((await mock.contacts.listFriends(MOCK_INSTANCE_ID)).some((f) => f.userId === '5566778899')).toBe(false);
  });
});
