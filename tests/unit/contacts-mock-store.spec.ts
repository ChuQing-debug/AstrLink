/**
 * M3a Mock 侧同步与 contactStore 单测：
 * - MockContactService 新契约（world 可变）：好友 upsert 的会话 ensure/标题联动、persona 头部合成、
 *   保留值拒绝、删除保留会话、群成员、resolveContactName、stranger 登记（与 Tauri 语义对齐）；
 * - MockConnectionService 查询档与 send_private_msg 寻址归一（从联系人数据层/world 读数）；
 * - contactStore 聚合镜像：loadContacts 按实例合并、persona 置顶、resolveContactDisplay 纯函数、
 *   removeInstanceContacts 清理（走 getServices() 单例 mock 适配器）。
 * - 轻绑定扩展（2026-11-22 拍板，与 Tauri 同语义）：listFriends 纳入 stranger（kind + 分段排序）、
 *   deleteFriend 对 stranger 生效、upsertFriend 拒绝 stranger 升级、群成员跨实例资料解析、
 *   ensureSession 契约可从 ISessionService 直调（返回 Session / 幂等 / S-1 守卫）。
 * MockWorld 种子数据保持不变（星野/白露/测试群）；store 用例用独立实例 id 防单例串扰。
 * INC-2 v0.3.0（bind 模式退役，与 Tauri 适配器同套断言的 Mock 镜像）：avatarPath 三态保留、
 * origin/dirty 库列镜像口径（新增态恒落 manual、形状省略）、编辑态 dirty 规则
 * （computeDirtyOnEdit 端到端；当前无同步消费者，为恢复绑定预留）。实例 profile 同步方法
 * 已随 bind 退役整体删除，相关用例移除。
 * 断言注意形状约定：manual/未 dirty 省略 origin/dirty 键；无头像省略 avatarPath 键。
 * 单实例合并顺序稳定（frontend 联调缺陷回归）：loadContacts(instanceId) 按原首位置整块替换
 * 该实例条目——其余实例条目相对序不变（persona 置头不漂移到数组末尾），friends/groups 同治。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMockServices, type MockServices } from '@/services/adapters/mock';
import { MOCK_GROUP_TINY_ID, MOCK_INSTANCE_B_ID, MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';
import { instanceFriendId } from '@/services/contacts';
import { resolveContactDisplay, useContactStore } from '@/stores/contactStore';
import { isGroupSessionVisible } from '@/lib/session-visibility';
import { useInstanceStore } from '@/stores/instanceStore';
import { useSessionStore } from '@/stores/sessionStore';
import { getServices } from '@/services';
import type { ISessionService } from '@/services/session';
import type { ActionRequest } from '@/types';

// ---------------------------------------------------------------------------
// Mock 联系人服务（createMockServices 独立世界，不与其他文件共享）
// ---------------------------------------------------------------------------

/** 种子实例的内置机器人 ID（V9：instanceFriendId → 与 wire self_id 同源；种子身份 10001） */
const BOT_ID = instanceFriendId(MOCK_INSTANCE_ID, '10001');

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

  it('内置实例好友（V8/V9 落库：userId=实例派生 ID）；可编辑昵称/头像并置 dirty；不可删；保留值/空昵称拒绝', async () => {
    const friends = await mock.contacts.listFriends(MOCK_INSTANCE_ID);
    expect(friends[0]).toEqual({
      instanceId: MOCK_INSTANCE_ID,
      userId: BOT_ID,
      nickname: 'MockBot 本地实例',
      remark: '',
      kind: 'friend',
      origin: 'instance',
    });

    // 内置条目编辑（不按保留值拒绝）——改昵称置 dirty，停跟随实例资料
    const edited = await mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: BOT_ID, nickname: '内置改名' });
    expect(edited.origin).toBe('instance');
    expect(edited.nickname).toBe('内置改名');
    expect(edited.dirty).toBe(true);
    await expect(mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '10001', nickname: 'x' })).rejects.toThrow(/保留值/); // selfId
    await expect(mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { nickname: '' })).rejects.toThrow(/昵称/);
    await expect(mock.contacts.deleteFriend(MOCK_INSTANCE_ID, BOT_ID)).rejects.toThrow(/不可删除/);

    await mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '21001', nickname: '待删好友' });
    expect((await mock.session.listSessions(MOCK_INSTANCE_ID)).some((s) => s.peerId === '21001')).toBe(true);
    await mock.contacts.deleteFriend(MOCK_INSTANCE_ID, '21001');
    expect((await mock.contacts.listFriends(MOCK_INSTANCE_ID)).some((f) => f.userId === '21001')).toBe(false);
    expect((await mock.session.listSessions(MOCK_INSTANCE_ID)).some((s) => s.peerId === '21001')).toBe(true); // 会话保留
  });

  it('群 upsert/成员增删/resolveContactName/stranger 登记（与 Tauri 同语义）', async () => {
    const g = await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '31001', name: 'mock 群' });
    expect(g.memberCount).toBe(1); // 空群 + 虚拟身份本人合成条目
    // 2026-12-03：内置实例好友（V9：实例派生 ID）允许加入群
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '31001', [BOT_ID]);
    await expect(mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '31001', ['bad!!'])).rejects.toThrow(/纯数字/);
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '31001', ['20002', '88888']);
    const members = await mock.contacts.listGroupMembers(MOCK_INSTANCE_ID, '31001');
    const builtinFriend = (await mock.contacts.listFriends(MOCK_INSTANCE_ID)).find((f) => f.userId === BOT_ID)!;
    expect(members.find((m) => m.userId === BOT_ID)!.nickname).toBe(
      builtinFriend.remark || builtinFriend.nickname,
    ); // 内置好友显示名
    expect(members.find((m) => m.userId === '20002')!.nickname).toBe('白露'); // 好友表解析
    expect(members.find((m) => m.userId === '88888')!.nickname).toBe('用户88888'); // 兜底

    expect(await mock.contacts.resolveContactName(MOCK_INSTANCE_ID, '20001')).toBe('星野爸爸');
    expect(await mock.contacts.resolveContactName(MOCK_INSTANCE_ID, '404404')).toBeNull();
    expect(await mock.contacts.upsertStranger(MOCK_INSTANCE_ID, '707', '用户707')).toBe('用户707');
    expect(await mock.contacts.upsertStranger(MOCK_INSTANCE_ID, '707', '改名无效')).toBe('用户707'); // 沿用原名
  });

  it('群成员列表恒含本人（虚拟身份）：空群仅本人；成员数含本人；群删除后为空', async () => {
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '31009', name: '本人合成群' });
    const members = await mock.contacts.listGroupMembers(MOCK_INSTANCE_ID, '31009');
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({
      userId: '10001',
      nickname: 'AstrLink 用户',
      card: '',
      role: 'member',
    });
    expect((await mock.contacts.listGroups(MOCK_INSTANCE_ID)).find((g) => g.groupId === '31009')!.memberCount).toBe(1);

    await mock.contacts.deleteGroup(MOCK_INSTANCE_ID, '31009');
    expect(await mock.contacts.listGroupMembers(MOCK_INSTANCE_ID, '31009')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Mock 轻绑定与跨实例扩展（2026-11-22 拍板，与 Tauri 适配器同语义）
// ---------------------------------------------------------------------------

describe('Mock 扩展：listFriends 纳入 stranger + 撞号拒绝 + 删除', () => {
  const mock: MockServices = createMockServices();

  it('stranger 条目带 kind 字段；friend 段在前、stranger 段在后，各自按 userId 升序', async () => {
    await mock.contacts.upsertStranger(MOCK_INSTANCE_ID, '70002', '陌生乙');
    await mock.contacts.upsertStranger(MOCK_INSTANCE_ID, '70001', '陌生甲');
    const friends = await mock.contacts.listFriends(MOCK_INSTANCE_ID);

    // 内置条目头部（kind='friend'，V9 userId=实例派生 ID）→ 种子好友升序 → stranger 升序
    expect(friends[0]).toMatchObject({ userId: BOT_ID, kind: 'friend' });
    const friendIds = friends.filter((f) => f.kind === 'friend' && f.userId !== BOT_ID).map((f) => f.userId);
    expect(friendIds).toEqual(['20001', '20002']); // 种子好友（星野/白露），行为不变
    const strangerIds = friends.filter((f) => f.kind === 'stranger').map((f) => f.userId);
    expect(strangerIds).toEqual(['70001', '70002']);

    const firstStrangerIdx = friends.findIndex((f) => f.kind === 'stranger');
    const lastFriendIdx = friends.map((f) => f.kind === 'friend').lastIndexOf(true);
    expect(lastFriendIdx).toBeLessThan(firstStrangerIdx);
  });

  it('deleteFriend 对 stranger 生效；upsertFriend 拒绝把 stranger 升级好友', async () => {
    await mock.contacts.upsertStranger(MOCK_INSTANCE_ID, '71001', '待删陌生');
    expect((await mock.contacts.listFriends(MOCK_INSTANCE_ID)).some((f) => f.userId === '71001')).toBe(true);
    await mock.contacts.deleteFriend(MOCK_INSTANCE_ID, '71001');
    expect((await mock.contacts.listFriends(MOCK_INSTANCE_ID)).some((f) => f.userId === '71001')).toBe(false);

    await mock.contacts.upsertStranger(MOCK_INSTANCE_ID, '71002', '已登记陌生');
    await expect(mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '71002', nickname: 'x' })).rejects.toThrow(/陌生人/);
    // 拒绝后零入世界（listFriends 不出现该号的 friend 条目）
    expect((await mock.contacts.listFriends(MOCK_INSTANCE_ID)).some((f) => f.userId === '71002' && f.kind === 'friend')).toBe(false);
  });
});

describe('Mock 扩展：addGroupMembers 跨实例资料解析 + ensureSession 契约面', () => {
  const mock: MockServices = createMockServices();

  it('B 实例好友加入 A 实例群 → 昵称取 B 好友资料；成员行仍落群所在实例；同实例命中优先', async () => {
    await mock.contacts.upsertFriend(MOCK_INSTANCE_B_ID, { userId: '26001', nickname: 'B实例名', remark: 'B实例备注' });
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '31003', name: 'mock 跨实例群' });
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '31003', ['26001']);

    let members = await mock.contacts.listGroupMembers(MOCK_INSTANCE_ID, '31003');
    expect(members.find((m) => m.userId === '26001')!.nickname).toBe('B实例备注'); // 跨实例取 B 好友资料
    expect(members.every((m) => m.instanceId === MOCK_INSTANCE_ID)).toBe(true); // PK 语义不变

    // 同实例命中优先：A 实例也登记同号好友后重加 → 昵称切到 A 资料
    await mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '26001', nickname: 'A实例名', remark: 'A实例备注' });
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '31003', ['26001']);
    members = await mock.contacts.listGroupMembers(MOCK_INSTANCE_ID, '31003');
    expect(members.find((m) => m.userId === '26001')!.nickname).toBe('A实例备注');
  });

  it('ensureSession 契约可从 ISessionService 直调：返回 Session 模型、幂等不覆盖标题、S-1 守卫', async () => {
    const svc: ISessionService = mock.session; // 契约面编译期证明（返回 Session 而非 string）
    const first = await svc.ensureSession(MOCK_INSTANCE_ID, 'private', '72001', '初始标题');
    expect(first).toMatchObject({ instanceId: MOCK_INSTANCE_ID, type: 'private', peerId: '72001', title: '初始标题' });
    expect(first.id).toBe(`sess-${MOCK_INSTANCE_ID}-private-72001`);

    const again = await svc.ensureSession(MOCK_INSTANCE_ID, 'private', '72001', '不应覆盖的新标题');
    expect(again.id).toBe(first.id);
    expect(again.title).toBe('初始标题');

    await expect(svc.ensureSession(MOCK_INSTANCE_ID, 'group', 'abc!!', '群')).rejects.toThrow(/非法/);
    // 守卫拒绝零入世界
    expect((await svc.listSessions(MOCK_INSTANCE_ID)).some((s) => s.peerId === 'abc!!')).toBe(false);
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

  it('get_friend_list：内置实例好友置顶 + 种子好友（星野/白露）', async () => {
    const resp = await dispatch('get_friend_list', {}, 'm-friends');
    expect(resp.status).toBe('ok');
    expect(resp.data).toEqual([
      { user_id: BOT_ID, nickname: 'MockBot 本地实例', remark: '' },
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

  it('send_private_msg 寻址归一：10000/实例派生 ID → 主会话；未知 → stranger 兜底会话；sender.userId≡peerId', async () => {
    await dispatch('send_private_msg', { user_id: '10000', message: '寻址主会话' }, 'm-sp-persona');
    let sessions = await mock.session.listSessions(MOCK_INSTANCE_ID);
    expect(sessions.find((s) => s.peerId === '10001')).toBeDefined(); // 主会话 peer=用户虚拟身份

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
    const uniqBotId = instanceFriendId(uniq, '10001');
    expect(friends[0].userId).toBe(uniqBotId); // V9 内置实例好友置顶（userId=实例派生 ID）
    expect(friends[0].origin).toBe('instance');
    expect(state.groups.some((g) => g.instanceId === uniq && g.groupId === '31002')).toBe(true);

    // 显示解析：remark 优先、内置条目可解析、未知返回 null
    expect(resolveContactDisplay({ instanceId: uniq, userId: '31001' }, state.friends)).toEqual({ name: '星野爸爸' });
    expect(resolveContactDisplay({ instanceId: uniq, userId: uniqBotId }, state.friends)).toEqual({
      name: 'store 镜像实例',
    });
    expect(resolveContactDisplay({ instanceId: uniq, userId: '404' }, state.friends)).toBeNull();

    // 实例删除编排的本地清理
    useContactStore.getState().removeInstanceContacts(uniq);
    expect(useContactStore.getState().friends.some((f) => f.instanceId === uniq)).toBe(false);
    expect(useContactStore.getState().groups.some((g) => g.instanceId === uniq)).toBe(false);
    await useInstanceStore.getState().remove(uniq); // 还原实例列表
  });
});

// ---------------------------------------------------------------------------
// INC-2 v0.3.0（bind 模式退役，Mock 镜像，与 contacts-crud.spec.ts 的 Tauri 断言同套语义）
// MockWorld 无库表可查：avatar 清除/origin/dirty 经返回体与 listFriends 形状断言（键省略口径同源）。
// 实例 profile 同步方法已随 bind 退役删除，相关用例移除。
// ---------------------------------------------------------------------------

describe('INC-2（Mock 镜像）：avatarPath 三态 + 编辑态 dirty 规则', () => {
  const mock: MockServices = createMockServices();
  const MID = 'inst-bind-mock';

  beforeAll(async () => {
    await mock.instance.save({
      id: MID,
      name: '绑定同步实例',
      wsUrl: 'ws://127.0.0.1:6411/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
  });

  it('avatarPath 三态：string=设置、undefined=保留、null=清除（键省略）', async () => {
    const created = await mock.contacts.upsertFriend(MID, { userId: '25001', nickname: '三态甲', avatarPath: '/tmp/m-a.png' });
    expect(created.avatarPath).toBe('/tmp/m-a.png');

    const kept = await mock.contacts.upsertFriend(MID, { userId: '25001', nickname: '三态甲新' }); // undefined 保留
    expect(kept.avatarPath).toBe('/tmp/m-a.png');

    const cleared = await mock.contacts.upsertFriend(MID, { userId: '25001', nickname: '三态甲新', avatarPath: null });
    expect('avatarPath' in cleared).toBe(false);
    const friends = await mock.contacts.listFriends(MID);
    expect('avatarPath' in friends.find((f) => f.userId === '25001')!).toBe(false);
  });

  it('编辑态 dirty 规则：改昵称置；仅改备注不置；设头像置；清头像置；已 dirty 粘滞', async () => {
    await mock.contacts.upsertFriend(MID, { userId: '25004', nickname: '昵称甲' });
    expect((await mock.contacts.upsertFriend(MID, { userId: '25004', nickname: '昵称甲新' })).dirty).toBe(true);

    await mock.contacts.upsertFriend(MID, { userId: '25005', nickname: '昵称乙' });
    const remarkOnly = await mock.contacts.upsertFriend(MID, { userId: '25005', nickname: '昵称乙', remark: '备注乙' });
    // 语义断言（?? false）：仅改备注不置 dirty，返回体按形状约定省略 dirty 键
    // （manual/false 省略口径，与 Tauri rowToFriend 收敛；两适配器 dirty 语义一致——未置真）。
    expect(remarkOnly.dirty ?? false).toBe(false);

    await mock.contacts.upsertFriend(MID, { userId: '25006', nickname: '昵称丙' });
    const avatarSet = await mock.contacts.upsertFriend(MID, { userId: '25006', nickname: '昵称丙', avatarPath: '/tmp/m-c.png' });
    expect(avatarSet.dirty).toBe(true);
    expect(avatarSet.avatarPath).toBe('/tmp/m-c.png');

    await mock.contacts.upsertFriend(MID, { userId: '25007', nickname: '昵称丁', avatarPath: '/tmp/m-d.png' });
    const avatarCleared = await mock.contacts.upsertFriend(MID, { userId: '25007', nickname: '昵称丁', avatarPath: null });
    expect(avatarCleared.dirty).toBe(true);
    expect('avatarPath' in avatarCleared).toBe(false);

    const sticky = await mock.contacts.upsertFriend(MID, { userId: '25004', nickname: '昵称甲', remark: '备注甲' });
    expect(sticky.dirty).toBe(true); // 改回原昵称/仅备注均不回退
  });
});

// ---------------------------------------------------------------------------
// 单实例合并顺序稳定（frontend 联调缺陷回归：loadContacts(instanceId) 按原首位置整块替换）
// 旧实现 filter+append 会把该实例条目（含 persona 置头条目）漂移到数组末尾，两实例场景下
// 本地/远端 persona 顺序互换。种子走 getServices() 单例世界（store 读数同源，惯例同聚合镜像用例）。
// ---------------------------------------------------------------------------

describe('contactStore 单实例合并顺序稳定（防串扰）', () => {
  const A = `inst-ord-a-${Date.now()}`;
  const B = `inst-ord-b-${Date.now()}`;

  beforeAll(async () => {
    await useInstanceStore.getState().save({
      id: A,
      name: '顺序实例A',
      wsUrl: 'ws://127.0.0.1:6431/ws', // 独立端口：单例世界种子占 6199/6200，避免同地址判重拒绝
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    await useInstanceStore.getState().save({
      id: B,
      name: '顺序实例B',
      wsUrl: 'ws://127.0.0.1:6432/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const svc = getServices().contacts;
    await svc.upsertFriend(A, { userId: '21001', nickname: 'A好友一' });
    await svc.upsertGroup(A, { groupId: '41001', name: 'A群一' });
    await svc.upsertGroup(B, { groupId: '42001', name: 'B群一' });
    await useContactStore.getState().loadContacts(); // 全量聚合（instances 顺序：A → B）
  });

  afterAll(async () => {
    // 还原共享 store（实例级清理 + 实例列表回撤，防后续用例串扰）
    useContactStore.getState().removeInstanceContacts(A);
    useContactStore.getState().removeInstanceContacts(B);
    await useInstanceStore.getState().remove(A);
    await useInstanceStore.getState().remove(B);
  });

  it('friends：对 A upsertFriend 后其余实例条目相对序不变；A persona 仍在新好友之前；集合逐项一致', async () => {
    const pre = useContactStore.getState().friends;
    const key = (f: { instanceId: string; userId: string }) => `${f.instanceId}/${f.userId}`;
    const A_BOT = instanceFriendId(A, '10001');
    const B_BOT = instanceFriendId(B, '10001');
    const preA = pre.findIndex((f) => f.instanceId === A && f.userId === A_BOT);
    const preB = pre.findIndex((f) => f.instanceId === B && f.userId === B_BOT);
    expect(preA).toBeGreaterThanOrEqual(0);
    expect(preB).toBeGreaterThan(preA); // 全量聚合口径：A 块在前，B 内置条目在 A 内置条目之后

    await useContactStore.getState().upsertFriend(A, { userId: '21002', nickname: 'A好友二' });

    const post = useContactStore.getState().friends;
    // 防串扰：条目集合与合并前逐项一致（仅多出新好友，其余实例条目一个不少）
    expect(post.map(key).sort()).toEqual([...pre.map(key), key({ instanceId: A, userId: '21002' })].sort());
    const postA = post.findIndex((f) => f.instanceId === A && f.userId === A_BOT);
    const postB = post.findIndex((f) => f.instanceId === B && f.userId === B_BOT);
    const postNew = post.findIndex((f) => f.instanceId === A && f.userId === '21002');
    expect(postA).toBe(preA); // 顺序锚定：A 内置条目原首位置不变（回归症状曾是漂移到末尾）
    expect(postA).toBeLessThan(postNew); // A 内置条目仍在新好友之前（A 块内置头）
    expect(postA).toBeLessThan(postB); // 两实例内置条目相对序不变（B 未反超到 A 之前）
  });

  it('groups：同口径锚定原首位置，其余实例群相对序不变且集合逐项一致', async () => {
    const pre = useContactStore.getState().groups;
    const key = (g: { instanceId: string; groupId: string }) => `${g.instanceId}/${g.groupId}`;
    const preA = pre.findIndex((g) => g.instanceId === A && g.groupId === '41001');
    const preB = pre.findIndex((g) => g.instanceId === B && g.groupId === '42001');
    expect(preB).toBeGreaterThan(preA);

    await useContactStore.getState().upsertGroup(A, { groupId: '41002', name: 'A群二' });

    const post = useContactStore.getState().groups;
    expect(post.map(key).sort()).toEqual([...pre.map(key), key({ instanceId: A, groupId: '41002' })].sort());
    const postA1 = post.findIndex((g) => g.instanceId === A && g.groupId === '41001');
    expect(postA1).toBe(preA); // 锚定原首位置
    expect(postA1).toBeLessThan(post.findIndex((g) => g.instanceId === A && g.groupId === '41002'));
    expect(postA1).toBeLessThan(post.findIndex((g) => g.instanceId === B && g.groupId === '42001'));
  });
});

// ---------------------------------------------------------------------------
// 解散群聊（2026-12-14 用户拍板；2026-12-20 收紧范围）：仅目标实例与该群号镜像群的
// 群/成员/会话/聊天记录被销毁，其它实例的同群号独立群保留。Mock 与 Tauri 同语义。
// ---------------------------------------------------------------------------

describe('解散群聊：服务层级联 + sessionStore 镜像联动', () => {
  const mock: MockServices = createMockServices();
  const GROUP_ID = '35001';

  beforeAll(async () => {
    for (const instanceId of [MOCK_INSTANCE_ID, MOCK_INSTANCE_B_ID]) {
      await mock.contacts.upsertGroup(instanceId, { groupId: GROUP_ID, name: '解散联动群' });
    }
  });

  it('deleteGroup 仅清目标实例；他实例同群号独立群保留；返回受影响范围', async () => {
    const [a, b] = await Promise.all([
      mock.session.ensureSession(MOCK_INSTANCE_ID, 'group', GROUP_ID, '解散联动群'),
      mock.session.ensureSession(MOCK_INSTANCE_B_ID, 'group', GROUP_ID, '解散联动群'),
    ]);
    await mock.session.appendMessage({
      localId: 'disband-a',
      instanceId: MOCK_INSTANCE_ID,
      sessionId: a.id,
      direction: 'receive',
      sender: { userId: '20001', nickname: '星野' },
      segments: [{ type: 'text', data: { text: '实例A消息' } }],
      status: 'sent',
      time: 1000,
    });
    await mock.session.appendMessage({
      localId: 'disband-b',
      instanceId: MOCK_INSTANCE_B_ID,
      sessionId: b.id,
      direction: 'receive',
      sender: { userId: '20002', nickname: '白露' },
      segments: [{ type: 'text', data: { text: '实例B消息' } }],
      status: 'sent',
      time: 1001,
    });
    expect(await mock.session.listSessions(MOCK_INSTANCE_ID)).toEqual(
      expect.arrayContaining([expect.objectContaining({ peerId: GROUP_ID })]),
    );

    // 两实例都是非镜像独立群：解散 A 只清 A（不再跨实例连坐）
    const result = await mock.contacts.deleteGroup(MOCK_INSTANCE_ID, GROUP_ID);
    expect(result.instanceIds).toEqual([MOCK_INSTANCE_ID]);
    expect(result.sessionIds).toEqual([a.id]);

    expect(
      (await mock.session.listSessions(MOCK_INSTANCE_ID)).some((s) => s.type === 'group' && s.peerId === GROUP_ID),
    ).toBe(false);
    expect((await mock.contacts.listGroups(MOCK_INSTANCE_ID)).some((g) => g.groupId === GROUP_ID)).toBe(false);
    // 消息随会话销毁（getMessages 对已删会话返回空）
    expect(await mock.session.getMessages(a.id)).toEqual([]);

    // 实例 B 的同群号独立群与会话/消息保留（不得连带误删）
    expect(
      (await mock.session.listSessions(MOCK_INSTANCE_B_ID)).some((s) => s.type === 'group' && s.peerId === GROUP_ID),
    ).toBe(true);
    expect((await mock.contacts.listGroups(MOCK_INSTANCE_B_ID)).some((g) => g.groupId === GROUP_ID)).toBe(true);
    expect(await mock.session.getMessages(b.id)).toHaveLength(1);
  });

  it('contactStore.deleteGroup 联动 sessionStore：会话条消失、消息缓存与聚合视图清理', async () => {
    const session = await mock.session.ensureSession(MOCK_INSTANCE_ID, 'group', GROUP_ID, '解散联动群');
    // 直接构造 store 镜像（不依赖单例适配器）：列表一条群会话 + 消息缓存 + 聚合视图
    useSessionStore.setState({
      sessions: [
        {
          id: session.id,
          instanceId: MOCK_INSTANCE_ID,
          type: 'group',
          peerId: GROUP_ID,
          title: '解散联动群',
          unread: 0,
          lastMessagePreview: '',
          updatedAt: 1,
        },
      ],
      messagesBySession: { [session.id]: [] },
      hydratedSessions: { [session.id]: true },
      relatedSessionIds: { [session.id]: [session.id] },
      activeSessionId: session.id,
    });

    useSessionStore.getState().removeGroupSessions(GROUP_ID);

    const state = useSessionStore.getState();
    expect(state.sessions).toHaveLength(0);
    expect(state.messagesBySession).toEqual({});
    expect(state.hydratedSessions).toEqual({});
    expect(state.relatedSessionIds).toEqual({});
    expect(state.activeSessionId).toBeNull();
  });

  it('removeGroupSessions 只清群会话，同号私聊与其他会话保留', async () => {
    useSessionStore.setState({
      sessions: [
        { id: 'g1', instanceId: 'x', type: 'group', peerId: '35002', title: '群', unread: 0, lastMessagePreview: '', updatedAt: 2 },
        { id: 'p1', instanceId: 'x', type: 'private', peerId: '35002', title: '私聊', unread: 0, lastMessagePreview: '', updatedAt: 1 },
      ],
    });
    useSessionStore.getState().removeGroupSessions('35002');
    const state = useSessionStore.getState();
    // 私聊 peer 同号但 type 不同，不受影响
    expect(state.sessions.map((s) => s.id)).toEqual(['p1']);
  });
});

// ---------------------------------------------------------------------------
// INC-3 v0.4.0（群聊修复，Mock 镜像，与 contacts-crud.spec.ts 的 Tauri 断言同套语义）：
// listGroups 双字段映射（avatarPath/nonSelfMemberCount）、upsertGroup avatarPath 三态、
// 幂等 ensure 群会话 + 编辑态改群名 syncSessionTitle 联动、显示门控数据口径。
// MockWorld 无库表可查：avatar 清除经返回体与 listGroups 形状断言（键省略口径同源）。
// ---------------------------------------------------------------------------

describe('INC-3（Mock 镜像）：listGroups 双字段映射', () => {
  const mock: MockServices = createMockServices();

  it('种子群计数口径：30001 含本人（self 10001）nonSelf=2；30002 单人小群 nonSelf=1', async () => {
    const groups = await mock.contacts.listGroups(MOCK_INSTANCE_ID);
    const main = groups.find((g) => g.groupId === '30001')!;
    expect(main.name).toBe('AstrLink 测试群');
    expect(main.memberCount).toBe(3); // self(10001) + 星野 + 白露
    expect(main.nonSelfMemberCount).toBe(2); // 排除本人
    const tiny = groups.find((g) => g.groupId === '30002')!;
    expect(tiny.memberCount).toBe(2); // 星野 + 本人合成
    expect(tiny.nonSelfMemberCount).toBe(1); // 1 名其他成员（2026-12-14 起此类群在消息列表可见）
  });

  it('avatarPath 映射与键省略；无本人的群全员计入；移出成员实时回落', async () => {
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33001', name: 'mock 头像群', avatarPath: '/tmp/m-g3-a.png' });
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33002', name: 'mock 无头像群' });
    let groups = await mock.contacts.listGroups(MOCK_INSTANCE_ID);
    expect(groups.find((g) => g.groupId === '33001')!.avatarPath).toBe('/tmp/m-g3-a.png');
    expect('avatarPath' in groups.find((g) => g.groupId === '33002')!).toBe(false);

    // 无本人成员行 → memberCount = 行数 + 本人合成（2 + 1 = 3）；nonSelf 全员计入
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '33001', ['20001', '20002']);
    groups = await mock.contacts.listGroups(MOCK_INSTANCE_ID);
    const noSelf = groups.find((g) => g.groupId === '33001')!;
    expect(noSelf.memberCount).toBe(3);
    expect(noSelf.nonSelfMemberCount).toBe(2);

    // 含本人 → 排除后计数；移出成员跌破阈值实时回落
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '33002', ['10001', '20001', '20002']);
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33003', name: 'mock 实时计数群' });
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '33003', ['20001', '20002']);
    groups = await mock.contacts.listGroups(MOCK_INSTANCE_ID);
    expect(groups.find((g) => g.groupId === '33002')!.nonSelfMemberCount).toBe(2);
    expect(groups.find((g) => g.groupId === '33003')!.nonSelfMemberCount).toBe(2);
    await mock.contacts.removeGroupMember(MOCK_INSTANCE_ID, '33003', '20002');
    expect((await mock.contacts.listGroups(MOCK_INSTANCE_ID)).find((g) => g.groupId === '33003')!.nonSelfMemberCount).toBe(1);
  });
});

describe('INC-3（Mock 镜像）：upsertGroup avatarPath 三态 + 幂等 ensure 群会话', () => {
  const mock: MockServices = createMockServices();
  it('string=设置；undefined=保留原值；null=清除（键省略）', async () => {
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33005', name: 'mock 三态群', avatarPath: '/tmp/m-g3-c.png' });
    const kept = await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33005', name: 'mock 三态群改名' });
    expect(kept.avatarPath).toBe('/tmp/m-g3-c.png');
    expect((await mock.contacts.listGroups(MOCK_INSTANCE_ID)).find((g) => g.groupId === '33005')!.avatarPath).toBe('/tmp/m-g3-c.png');

    const cleared = await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33005', name: 'mock 三态群改名', avatarPath: null });
    expect('avatarPath' in cleared).toBe(false);
    expect('avatarPath' in (await mock.contacts.listGroups(MOCK_INSTANCE_ID)).find((g) => g.groupId === '33005')!).toBe(false);
  });

  it('首次 upsert 自动 ensure 群会话（type=group，peer=群号，title=群名）；重复不重复建；改名标题联动', async () => {
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33006', name: 'mock 会话联动群' });
    const sessions = await mock.session.listSessions(MOCK_INSTANCE_ID);
    const ensured = sessions.filter((s) => s.peerId === '33006');
    expect(ensured).toHaveLength(1);
    expect(ensured[0]).toMatchObject({ instanceId: MOCK_INSTANCE_ID, type: 'group', title: 'mock 会话联动群' });

    // 重复 upsert（同名）：幂等不重复建
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33006', name: 'mock 会话联动群' });
    expect((await mock.session.listSessions(MOCK_INSTANCE_ID)).filter((s) => s.peerId === '33006')).toHaveLength(1);

    // 编辑态改群名 → syncSessionTitle 联动（群无 remark）
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33006', name: 'mock 联动后名' });
    expect(
      (await mock.session.listSessions(MOCK_INSTANCE_ID)).find((s) => s.peerId === '33006')!.title,
    ).toBe('mock 联动后名');
  });
});

// ---------------------------------------------------------------------------
// INC-3 v0.4.0（D）：群会话显示门控数据口径。session-list 的过滤委托 lib/session-visibility
// 的 isGroupSessionVisible（不含本人成员数 ≥ 1 / 有历史 / 当前选中；2026-12-14 由 >1 放宽），
// 本文件对账 mock store 数据组合的判定依据；门控 UI 行为（列表显隐/历史保留）留 GUI 黑盒验收。
// ---------------------------------------------------------------------------

describe('INC-3（D）：群会话显示门控数据口径（nonSelfMemberCount 判定依据）', () => {
  const mock: MockServices = createMockServices();

  it('种子数据三档：1 名其他成员可见 / 2 名可见 / 空群与缺条目隐藏（无历史时）', async () => {
    const groups = await mock.contacts.listGroups(MOCK_INSTANCE_ID);
    const visible = (groupId: string): boolean => {
      const group = groups.find((g) => g.groupId === groupId);
      return isGroupSessionVisible(group, { hasHistory: false, active: false });
    };
    expect(visible('30001')).toBe(true); // 2 名其他成员 → 可见
    expect(visible('30002')).toBe(true); // 1 名其他成员（单人小群）→ 2026-12-14 起可见
    // 空群（仅 ensure 会话、无成员）：0 → 隐藏
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33009', name: 'mock 空群' });
    expect(visible('33009')).toBe(false);
    expect(visible('99999')).toBe(false); // 会话存在但群条目缺失 → 无成员且无历史 → 隐藏
    // 有历史则可见（历史保留语义：群条目缺失/成员清空后仍可回看）
    expect(isGroupSessionVisible(undefined, { hasHistory: true, active: false })).toBe(true);
  });

  it('成员变动：0（隐藏）→ 加 1 名（可见）→ 移出至 0（再次隐藏）', async () => {
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33010', name: 'mock 阈值群' });
    const visibility = async (): Promise<boolean> =>
      isGroupSessionVisible(
        (await mock.contacts.listGroups(MOCK_INSTANCE_ID)).find((g) => g.groupId === '33010'),
        { hasHistory: false, active: false },
      );
    expect(await visibility()).toBe(false);
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '33010', ['20001']);
    expect(await visibility()).toBe(true); // 1 名其他成员即显示（原 >1 阈值下会被隐藏）
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '33010', ['20002']);
    expect(await visibility()).toBe(true);
    await mock.contacts.removeGroupMember(MOCK_INSTANCE_ID, '33010', '20002');
    expect(await visibility()).toBe(true); // 1 名仍可见
    await mock.contacts.removeGroupMember(MOCK_INSTANCE_ID, '33010', '20001');
    expect(await visibility()).toBe(false); // 成员清空 → 不占位
  });
});

// ---------------------------------------------------------------------------
// INC-3 D1（黑盒验收缺陷回归，Mock 镜像）：addGroupMembers 写成功后恒 ensure 群会话。
// 种子 30002 为"群条目存在、无会话"的存量形态（修复前 addGroupMembers 只写成员不补会话，
// 达标后群聊不出现）；removeGroupMember 不做会话操作（跌破隐藏由 UI 门控承担，会话保留）。
// 本段属 D1 修复的直接相关用例（豁免范围内新增）。
// ---------------------------------------------------------------------------

describe('INC-3 D1（Mock 镜像）：addGroupMembers 恒 ensure 群会话', () => {
  const mock: MockServices = createMockServices();

  it('存量群无会话时加成员 → 群会话出现（type=group，peer=群号，title=群名）；重复加成员不重复建', async () => {
    const before = await mock.session.listSessions(MOCK_INSTANCE_ID);
    expect(before.some((s) => s.type === 'group' && s.peerId === MOCK_GROUP_TINY_ID)).toBe(false);

    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, MOCK_GROUP_TINY_ID, ['20002']);

    const ensured = (await mock.session.listSessions(MOCK_INSTANCE_ID)).filter(
      (s) => s.type === 'group' && s.peerId === MOCK_GROUP_TINY_ID,
    );
    expect(ensured).toHaveLength(1);
    expect(ensured[0]).toMatchObject({ instanceId: MOCK_INSTANCE_ID, type: 'group', title: 'AstrLink 单人小群' });

    // 幂等：再次加成员（含重复成员）仍恰好 1 个会话
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, MOCK_GROUP_TINY_ID, ['20002', '20001']);
    expect(
      (await mock.session.listSessions(MOCK_INSTANCE_ID)).filter(
        (s) => s.type === 'group' && s.peerId === MOCK_GROUP_TINY_ID,
      ),
    ).toHaveLength(1);
  });

  it('removeGroupMember 不删除/不重建会话（跌破隐藏由 UI 门控承担）', async () => {
    // 独立群（upsertGroup 建会话），验证移出成员不触碰会话
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '33011', name: 'D1 移出保留群' });
    await mock.contacts.addGroupMembers(MOCK_INSTANCE_ID, '33011', ['20001', '20002']);
    const sessionBefore = (await mock.session.listSessions(MOCK_INSTANCE_ID)).find(
      (s) => s.type === 'group' && s.peerId === '33011',
    )!;

    await mock.contacts.removeGroupMember(MOCK_INSTANCE_ID, '33011', '20002');
    const sessionAfter = (await mock.session.listSessions(MOCK_INSTANCE_ID)).filter(
      (s) => s.type === 'group' && s.peerId === '33011',
    );
    expect(sessionAfter).toHaveLength(1);
    expect(sessionAfter[0].id).toBe(sessionBefore.id);
  });
});

// ---------------------------------------------------------------------------
// INC-3 D1（store 编排，Mock 单例）：contactStore.addGroupMembers 成功后按实例合并刷新
// 会话镜像（群会话即时进聚合列表）；其余实例条目引用不变（防串扰）。
// 本段属 D1 修复的直接相关用例（豁免范围内新增）。
// ---------------------------------------------------------------------------

describe('INC-3 D1：contactStore.addGroupMembers 刷新会话镜像', () => {
  const uniq = `inst-d1-${Date.now()}`;
  const GROUP_ID = '31077';

  beforeAll(async () => {
    await useInstanceStore.getState().save({
      id: uniq,
      name: 'D1 会话镜像实例',
      wsUrl: 'ws://127.0.0.1:6451/ws', // 独立端口：单例世界种子占 6199/6200
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    // 服务层 upsertGroup 已 ensure 会话；先全量聚合，再清掉该实例镜像模拟"未刷新"状态
    await getServices().contacts.upsertGroup(uniq, { groupId: GROUP_ID, name: 'D1 镜像群' });
    await useSessionStore.getState().loadSessions();
    useSessionStore.getState().removeInstanceSessions(uniq);
  });

  afterAll(async () => {
    useSessionStore.getState().removeInstanceSessions(uniq);
    useContactStore.getState().removeInstanceContacts(uniq);
    await useInstanceStore.getState().remove(uniq);
    await useSessionStore.getState().loadSessions();
  });

  it('加成员成功后群会话按实例合并进镜像（标题=群名），其他实例条目引用不变', async () => {
    const before = useSessionStore.getState().sessions;
    const seeds = before.filter((s) => s.instanceId === MOCK_INSTANCE_ID);
    expect(seeds.length).toBeGreaterThan(0);
    expect(before.some((s) => s.instanceId === uniq)).toBe(false);

    await useContactStore.getState().addGroupMembers(uniq, GROUP_ID, ['20001', '20002']);

    const after = useSessionStore.getState().sessions;
    const mine = after.filter((s) => s.instanceId === uniq);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ type: 'group', peerId: GROUP_ID, title: 'D1 镜像群' });
    // 防串扰：种子实例的会话条目对象引用不变（loadSessions(instanceId) 只替换本实例块）
    for (const prev of seeds) expect(after.find((s) => s.id === prev.id)).toBe(prev);
  });
});
