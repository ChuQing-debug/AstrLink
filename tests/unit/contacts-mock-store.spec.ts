/**
 * M3a Mock 侧同步与 contactStore 单测：
 * - MockContactService 新契约（world 可变）：好友 upsert 的会话 ensure/标题联动、persona 头部合成、
 *   保留值拒绝、删除保留会话、群成员、resolveContactName、stranger 登记（与 Tauri 语义对齐）；
 * - MockConnectionService 查询档与 send_private_msg 寻址归一（从联系人数据层/world 读数）；
 * - contactStore 聚合镜像：loadContacts 按实例合并、persona 置顶、resolveContactDisplay 纯函数、
 *   removeInstanceContacts 清理（走 getServices() 单例 mock 适配器）。
 * MockWorld 种子数据保持不变（星野/白露/测试群）；store 用例用独立实例 id 防单例串扰。
 */
import { describe, expect, it } from 'vitest';

import { createMockServices, type MockServices } from '@/services/adapters/mock';
import { MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';
import { resolveContactDisplay, useContactStore } from '@/stores/contactStore';
import { useInstanceStore } from '@/stores/instanceStore';
import { getServices } from '@/services';
import type { ActionRequest } from '@/types';

// ---------------------------------------------------------------------------
// Mock 联系人服务（createMockServices 独立世界，不与其他文件共享）
// ---------------------------------------------------------------------------

describe('Mock 联系人服务：好友 upsert 联动', () => {
  const mock: MockServices = createMockServices();

  it('upsertFriend 自动分配并 ensure 私聊会话进 world.sessions（title=nickname）', async () => {
    const saved = await mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { nickname: '新朋友' });
    expect(saved.userId).toMatch(/^\d{10}$/);
    const sessions = await mock.session.listSessions(MOCK_INSTANCE_ID);
    const session = sessions.find((s) => s.peerId === saved.userId);
    expect(session).toBeDefined();
    expect(session!.title).toBe('新朋友');
  });

  it('改名/备注 → 已有会话标题联动（remark||nickname）；新好友无会话自动 ensure', async () => {
    // 种子好友星野（20001）已有会话（title=星野）
    await mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '20001', nickname: '星野改', remark: '星野爸爸' });
    const sessions = await mock.session.listSessions(MOCK_INSTANCE_ID);
    expect(sessions.find((s) => s.peerId === '20001')!.title).toBe('星野爸爸');
  });

  it('persona 头部合成（不可删）；保留值/空昵称拒绝；删除保留会话', async () => {
    const friends = await mock.contacts.listFriends(MOCK_INSTANCE_ID);
    expect(friends[0]).toEqual({ instanceId: MOCK_INSTANCE_ID, userId: '10000', nickname: 'AstrBot', remark: 'AstrBot' });

    await expect(mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '10000', nickname: 'x' })).rejects.toThrow(/保留值/);
    await expect(mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '10001', nickname: 'x' })).rejects.toThrow(/保留值/); // selfId
    await expect(mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { nickname: '' })).rejects.toThrow(/昵称/);
    await expect(mock.contacts.deleteFriend(MOCK_INSTANCE_ID, '10000')).rejects.toThrow(/不可删除/);

    await mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '21001', nickname: '待删好友' });
    expect((await mock.session.listSessions(MOCK_INSTANCE_ID)).some((s) => s.peerId === '21001')).toBe(true);
    await mock.contacts.deleteFriend(MOCK_INSTANCE_ID, '21001');
    expect((await mock.contacts.listFriends(MOCK_INSTANCE_ID)).some((f) => f.userId === '21001')).toBe(false);
    expect((await mock.session.listSessions(MOCK_INSTANCE_ID)).some((s) => s.peerId === '21001')).toBe(true); // 会话保留
  });

  it('群 upsert/成员增删/resolveContactName/stranger 登记（与 Tauri 同语义）', async () => {
    const g = await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '31001', name: 'mock 群' });
    expect(g.memberCount).toBe(0);
    await expect(mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '31001', ['10000'])).rejects.toThrow(/保留值/);
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '31001', ['20002', '88888']);
    const members = await mock.contacts.listGroupMembers(MOCK_INSTANCE_ID, '31001');
    expect(members.find((m) => m.userId === '20002')!.nickname).toBe('白露'); // 好友表解析
    expect(members.find((m) => m.userId === '88888')!.nickname).toBe('用户88888'); // 兜底

    expect(await mock.contacts.resolveContactName(MOCK_INSTANCE_ID, '20001')).toBe('星野爸爸');
    expect(await mock.contacts.resolveContactName(MOCK_INSTANCE_ID, '404404')).toBeNull();
    expect(await mock.contacts.upsertStranger(MOCK_INSTANCE_ID, '707', '用户707')).toBe('用户707');
    expect(await mock.contacts.upsertStranger(MOCK_INSTANCE_ID, '707', '改名无效')).toBe('用户707'); // 沿用原名
  });
});

// ---------------------------------------------------------------------------
// MockConnectionService：查询档 + 寻址归一（dispatchAction 直驱，无需建连）
// ---------------------------------------------------------------------------

describe('Mock 协议档：查询与寻址', () => {
  const mock: MockServices = createMockServices();

  async function dispatch(action: string, params: Record<string, unknown>, echo: string) {
    const req: ActionRequest = { action, params, echo };
    return mock.connection.dispatchAction(req);
  }

  it('get_friend_list：persona 置顶 + 种子好友（星野/白露）', async () => {
    const resp = await dispatch('get_friend_list', {}, 'm-friends');
    expect(resp.status).toBe('ok');
    expect(resp.data).toEqual([
      { user_id: '10000', nickname: 'AstrBot', remark: 'AstrBot' },
      { user_id: '20001', nickname: '星野', remark: '' },
      { user_id: '20002', nickname: '白露', remark: '' },
    ]);
  });

  it('get_group_info：种子群命中；不存在 → 1200', async () => {
    const hit = await dispatch('get_group_info', { group_id: '30001' }, 'm-ginfo-hit');
    expect(hit.status).toBe('ok');
    expect(hit.data).toMatchObject({ group_id: '30001', group_name: 'AstrLink 测试群', member_count: 3 });

    const miss = await dispatch('get_group_info', { group_id: '99999' }, 'm-ginfo-miss');
    expect(miss.status).toBe('failed');
    expect(miss.retcode).toBe(1200);
  });

  it('get_stranger_info：好友/成员/未知三档（未知自动登记）', async () => {
    const friend = await dispatch('get_stranger_info', { user_id: '20001' }, 'm-si-f');
    expect(friend.data).toEqual({ user_id: '20001', nickname: '星野' }); // remark 空 → 省略键
    const member = await dispatch('get_stranger_info', { user_id: '20002' }, 'm-si-m');
    expect(member.data).toEqual({ user_id: '20002', nickname: '白露' });
    const stranger = await dispatch('get_stranger_info', { user_id: '909' }, 'm-si-s');
    expect(stranger.data).toEqual({ user_id: '909', nickname: '用户909' });
  });

  it('send_private_msg 寻址归一：10000 → 主会话；未知 → stranger 兜底会话；sender.userId≡peerId', async () => {
    await dispatch('send_private_msg', { user_id: '10000', message: '寻址主会话' }, 'm-sp-persona');
    let sessions = await mock.session.listSessions(MOCK_INSTANCE_ID);
    expect(sessions.find((s) => s.peerId === '10001')).toBeDefined(); // 主会话 peer=selfId

    await dispatch('send_private_msg', { user_id: '909', message: '寻址陌生人' }, 'm-sp-stranger');
    sessions = await mock.session.listSessions(MOCK_INSTANCE_ID);
    const strangerSession = sessions.find((s) => s.peerId === '909');
    expect(strangerSession).toBeDefined();
    expect(strangerSession!.title).toBe('用户909');

    // 事件帧口径：user_id = sender.userId = session.peerId（经 emitEvent 消费核对）
    const events: Array<{ userId?: string; sender?: { userId: string; nickname: string } }> = [];
    const unsub = mock.connection.onEvent((event) => {
      if (event.postType === 'message') events.push({ userId: event.userId, sender: event.sender });
    });
    await dispatch('send_private_msg', { user_id: '20002', message: '寻址好友' }, 'm-sp-friend');
    unsub();
    const last = events.at(-1)!;
    expect(last.userId).toBe('20002'); // 流身份恒等式
    expect(last.sender!.userId).toBe('20002'); // sender.userId ≡ session.peerId
    expect(last.sender!.nickname).toBe('白露'); // 联系人解析名
  });
});

// ---------------------------------------------------------------------------
// contactStore：聚合镜像（getServices() 单例 mock 适配器；独立实例 id 防串扰）
// ---------------------------------------------------------------------------

describe('contactStore 聚合镜像与显示解析', () => {
  it('loadContacts(instanceId) 按实例合并；persona 置顶；resolveContactDisplay 解析 remark||nickname', async () => {
    const uniq = `inst-store-${Date.now()}`;
    await useInstanceStore.getState().save({
      id: uniq,
      name: 'store 镜像实例',
      // 独立端口：MockWorld 为进程级单例，种子实例占 6199/6200，避免"同地址+端口判重"拒绝
      wsUrl: 'ws://127.0.0.1:6399/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const svc = getServices().contacts;
    await svc.upsertFriend(uniq, { userId: '31001', nickname: '店长', remark: '星野爸爸' });
    await svc.upsertGroup(uniq, { groupId: '31002', name: 'store 群' });
    await useContactStore.getState().loadContacts(uniq);

    const state = useContactStore.getState();
    const friends = state.friends.filter((f) => f.instanceId === uniq);
    expect(friends[0].userId).toBe('10000'); // persona 头部
    expect(state.groups.some((g) => g.instanceId === uniq && g.groupId === '31002')).toBe(true);

    // 显示解析：remark 优先、persona 可解析、未知返回 null
    expect(resolveContactDisplay({ instanceId: uniq, userId: '31001' }, state.friends)).toEqual({ name: '星野爸爸' });
    expect(resolveContactDisplay({ instanceId: uniq, userId: '10000' }, state.friends)).toEqual({ name: 'AstrBot' });
    expect(resolveContactDisplay({ instanceId: uniq, userId: '404' }, state.friends)).toBeNull();

    // 实例删除编排的本地清理
    useContactStore.getState().removeInstanceContacts(uniq);
    expect(useContactStore.getState().friends.some((f) => f.instanceId === uniq)).toBe(false);
    expect(useContactStore.getState().groups.some((g) => g.instanceId === uniq)).toBe(false);
    await useInstanceStore.getState().remove(uniq); // 还原实例列表
  });
});
