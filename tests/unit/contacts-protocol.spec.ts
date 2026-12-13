/**
 * M3a 协议档单测（core-logic）：6 个查询 action 真实响应 + send_private_msg 寻址归一 + 出站恒等式。
 * - get_friend_list：persona 好友（10000 恒在置顶）+ 虚拟好友（contacts 表 friend）；
 * - get_group_list / get_group_info / get_group_member_list / get_group_member_info：数据层真实响应，
 *   群不存在 → DATA_NOT_FOUND(1200)，非法 ID → BAD_PARAM(100)（S-1）；
 * - get_stranger_info：好友→nickname/remark；群成员→nickname/card；未知→自动登记 stranger（零报错）；
 * - send_private_msg 寻址归一（决策 #20 流身份恒等式）：user_id∈{selfId,'10000'}→主会话；
 *   好友→好友会话（sender=联系人解析名）；未知→stranger 兜底会话；sender.userId ≡ session.peerId 不变量；
 * - 出站上报恒等式：私聊事件 user_id = session.peerId（主会话 peer=用户虚拟身份 数值恒等，M1 零回归），
 *   sender 保留真实身份。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ASTRBOT_PEER_ID } from '@/services/adapters/tauri/connection';
import { Retcode, type PrivateMessageEvent, type Segment } from '@/types';

import { parseFrames, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown, type Harness } from '../helpers/harness';

let harness: Harness;
const FRIEND_A = '20001';
const FRIEND_B = '20002';
const MEMBER_ONLY = '20003';
const GROUP_ID = '30001';

/** 服务端下发 action 请求并等待响应帧（按 echo 匹配） */
async function roundtrip(action: string, params: Record<string, unknown>, echo: string): Promise<Record<string, unknown>> {
  const before = harness.server.frames.length;
  harness.server.deliver({ action, params, echo });
  await until(
    () => parseFrames(harness.server.frames.slice(before)).some((f) => f.echo === echo),
    3000,
    `action ${action} 响应`,
  );
  return parseFrames(harness.server.frames.slice(before)).find((f) => f.echo === echo) as Record<string, unknown>;
}

/** E-1：按段文本在 onEvent 本地出口查找契约私聊消息事件（接收方向只走本地事件，不再上报 wire） */
function findLocalMessageEvent(text: string) {
  return harness.events.find(
    (e): e is { event: PrivateMessageEvent; ctx: (typeof harness.events)[number]['ctx'] } =>
      e.event.postType === 'message' &&
      Array.isArray(e.event.message) &&
      (e.event.message as Segment[]).some((s) => s.type === 'text' && (s.data as { text?: string }).text === text),
  );
}

/** E-1 反断言：wire 上不存在该 raw_message 的 message 帧（每条消息定点核对，不误伤出站方向帧） */
function expectNoWireMessageFrame(text: string): void {
  const frames = parseFrames(harness.server.frames).filter(
    (f) => f.post_type === 'message' && (f.raw_message as string) === text,
  );
  expect(frames).toHaveLength(0);
}

beforeAll(async () => {
  harness = await makeConnectedHarness({ instanceId: 'inst-proto', selfId: '100001', nickname: '协议QA' });
  // 种子联系人：2 好友（其一有备注）+ 1 群 3 成员（20003 仅群成员非好友）
  await harness.services.contacts.upsertFriend('inst-proto', { userId: FRIEND_A, nickname: '星野', remark: '星野老板' });
  await harness.services.contacts.upsertFriend('inst-proto', { userId: FRIEND_B, nickname: '白露' });
  await harness.services.contacts.upsertGroup('inst-proto', { groupId: GROUP_ID, name: '协议测试群' });
  await harness.services.contacts.addGroupMembers('inst-proto', GROUP_ID, [FRIEND_A, FRIEND_B, MEMBER_ONLY]);
});

afterAll(() => {
  teardown(harness);
});

describe('协议档：get_friend_list / get_group_list', () => {
  it('get_friend_list：内置实例好友置顶 + 虚拟好友字段映射（nickname=name, remark=remark）', async () => {
    const resp = await roundtrip('get_friend_list', {}, 'req-friends');
    expect(resp.status).toBe('ok');
    expect(resp.data).toEqual([
      // V9：内置行 userId = 本实例机器人派生 ID（多实例不再共用 persona 保留值 10000）
      { user_id: harness.botSelfId, nickname: '本地 AstrBot', remark: '' },
      { user_id: FRIEND_A, nickname: '星野', remark: '星野老板' },
      { user_id: FRIEND_B, nickname: '白露', remark: '' },
    ]);
  });

  it('get_group_list：数据层真实响应（member_count 含本人合成，max 缺省 500）', async () => {
    const resp = await roundtrip('get_group_list', {}, 'req-groups');
    expect(resp.status).toBe('ok');
    expect(resp.data).toEqual([{ group_id: GROUP_ID, group_name: '协议测试群', member_count: 4, max_member_count: 500 }]);
  });
});

describe('协议档：get_group_info / get_group_member_list / get_group_member_info', () => {
  it('get_group_info：存在→资料；不存在→1200；非法 group_id→100', async () => {
    const hit = await roundtrip('get_group_info', { group_id: GROUP_ID }, 'req-ginfo-hit');
    expect(hit.status).toBe('ok');
    expect(hit.data).toEqual({ group_id: GROUP_ID, group_name: '协议测试群', member_count: 4, max_member_count: 500 });

    const miss = await roundtrip('get_group_info', { group_id: '99999' }, 'req-ginfo-miss');
    expect(miss.status).toBe('failed');
    expect(miss.retcode).toBe(Retcode.DATA_NOT_FOUND);

    const bad = await roundtrip('get_group_info', { group_id: 'bad!!' }, 'req-ginfo-bad');
    expect(bad.status).toBe('failed');
    expect(bad.retcode).toBe(Retcode.BAD_PARAM);
  });

  it('get_group_member_list：全量数组（本人合成条目置顶 + user_id/nickname/card/role/level:0）；群不存在→1200', async () => {
    const hit = await roundtrip('get_group_member_list', { group_id: GROUP_ID }, 'req-gml-hit');
    expect(hit.status).toBe('ok');
    expect(hit.data).toEqual([
      // 用户（虚拟身份）合成条目置顶——AstrBot 解析群消息 sender/at 段需要
      { group_id: GROUP_ID, user_id: '100001', nickname: '协议QA', card: '', role: 'member', level: 0 },
      { group_id: GROUP_ID, user_id: FRIEND_A, nickname: '星野老板', card: '', role: 'member', level: 0 },
      { group_id: GROUP_ID, user_id: FRIEND_B, nickname: '白露', card: '', role: 'member', level: 0 },
      { group_id: GROUP_ID, user_id: MEMBER_ONLY, nickname: '用户20003', card: '', role: 'member', level: 0 },
      // 机器人（实例派生 self_id）合成条目——AstrBot 群聊上下文/at 段回查依赖 bot 在成员列表
      { group_id: GROUP_ID, user_id: harness.botSelfId, nickname: 'AstrBot', card: '', role: 'member', level: 0 },
    ]);

    const miss = await roundtrip('get_group_member_list', { group_id: '99999' }, 'req-gml-miss');
    expect(miss.status).toBe('failed');
    expect(miss.retcode).toBe(Retcode.DATA_NOT_FOUND);
  });

  it('get_group_member_info：单成员命中；本人合成返回；成员不在群/群不存在→1200；非法参数→100', async () => {
    const hit = await roundtrip('get_group_member_info', { group_id: GROUP_ID, user_id: FRIEND_A }, 'req-gmi-hit');
    expect(hit.status).toBe('ok');
    expect(hit.data).toEqual({ group_id: GROUP_ID, user_id: FRIEND_A, nickname: '星野老板', card: '', role: 'member', level: 0 });

    // 用户（虚拟身份）合成返回——AstrBot 解析群消息 sender 资料时回查
    const self = await roundtrip('get_group_member_info', { group_id: GROUP_ID, user_id: '100001' }, 'req-gmi-self');
    expect(self.status).toBe('ok');
    expect(self.data).toEqual({ group_id: GROUP_ID, user_id: '100001', nickname: '协议QA', card: '', role: 'member', level: 0 });

    // 机器人（实例派生 self_id）合成返回——AstrBot 解析 at(bot) 段回查
    const bot = await roundtrip('get_group_member_info', { group_id: GROUP_ID, user_id: harness.botSelfId }, 'req-gmi-bot');
    expect(bot.status).toBe('ok');
    expect(bot.data).toEqual({ group_id: GROUP_ID, user_id: harness.botSelfId, nickname: 'AstrBot', card: '', role: 'member', level: 0 });

    const notIn = await roundtrip('get_group_member_info', { group_id: GROUP_ID, user_id: '99999' }, 'req-gmi-out');
    expect(notIn.status).toBe('failed');
    expect(notIn.retcode).toBe(Retcode.DATA_NOT_FOUND);

    const noGroup = await roundtrip('get_group_member_info', { group_id: '99999', user_id: FRIEND_A }, 'req-gmi-ng');
    expect(noGroup.retcode).toBe(Retcode.DATA_NOT_FOUND);

    const bad = await roundtrip('get_group_member_info', { group_id: GROUP_ID, user_id: 'x' }, 'req-gmi-bad');
    expect(bad.retcode).toBe(Retcode.BAD_PARAM);
  });
});

describe('协议档：get_stranger_info（好友/群成员/陌生人三档语义）', () => {
  it('好友 → nickname/remark；群成员 → nickname/card', async () => {
    const friend = await roundtrip('get_stranger_info', { user_id: FRIEND_A }, 'req-si-friend');
    expect(friend.status).toBe('ok');
    expect(friend.data).toEqual({ user_id: FRIEND_A, nickname: '星野', remark: '星野老板' });

    const member = await roundtrip('get_stranger_info', { user_id: MEMBER_ONLY }, 'req-si-member');
    expect(member.status).toBe('ok');
    expect(member.data).toEqual({ user_id: MEMBER_ONLY, nickname: '用户20003' });
  });

  it('persona 10000 → 内置实例好友昵称；未知用户 → 自动登记 stranger 后返回兜底昵称（幂等）', async () => {
    const persona = await roundtrip('get_stranger_info', { user_id: '10000' }, 'req-si-persona');
    expect(persona.data).toEqual({ user_id: '10000', nickname: '本地 AstrBot' });

    const first = await roundtrip('get_stranger_info', { user_id: '555' }, 'req-si-first');
    expect(first.status).toBe('ok');
    expect(first.data).toEqual({ user_id: '555', nickname: '用户555' });
    // 第二次查询沿用已登记名（幂等，不重复登记）
    const again = await roundtrip('get_stranger_info', { user_id: '555' }, 'req-si-again');
    expect(again.data).toEqual({ user_id: '555', nickname: '用户555' });
    // stranger 条目已落 contacts 表
    const rows = await harness.driver.select<{ remote_id: string; kind: string }>(
      "SELECT remote_id, kind FROM contacts WHERE kind = 'stranger'",
    );
    expect(rows.some((r) => r.remote_id === '555')).toBe(true);

    const bad = await roundtrip('get_stranger_info', { user_id: 'nope' }, 'req-si-bad');
    expect(bad.retcode).toBe(Retcode.BAD_PARAM);
  });
});

describe('协议档：send_private_msg 寻址归一（决策 #20 流身份恒等式）', () => {
  it('user_id=selfId → 主会话（peer=用户虚拟身份，M1 现状）；user_id=10000 同样归一主会话', async () => {
    const resp = await roundtrip('send_private_msg', { user_id: '100001', message: '主会话回复' }, 'req-sp-main');
    expect(resp.status).toBe('ok');
    // E-1：断言迁移到 onEvent 本地事件出口（wire 不再上报接收方向 message 帧）
    const evt = findLocalMessageEvent('主会话回复');
    expect(evt).toBeTruthy();
    expect(evt!.event.userId).toBe('100001'); // ≡ session.peerId ≡ selfId（数值恒等，M1 零回归）
    expect(evt!.event.sender).toEqual({ userId: '100001', nickname: 'AstrBot' });
    expectNoWireMessageFrame('主会话回复');

    // persona 寻址 10000 → 仍落主会话，不新增会话
    const countBefore = (await harness.services.session.listSessions('inst-proto')).length;
    await roundtrip('send_private_msg', { user_id: '10000', message: 'persona 寻址' }, 'req-sp-persona');
    const sessionsAfter = await harness.services.session.listSessions('inst-proto');
    expect(sessionsAfter.length).toBe(countBefore);
    expect(sessionsAfter.find((s) => s.peerId === '100001')).toBeDefined();
    expectNoWireMessageFrame('persona 寻址');
  });

  it('好友 ID → 好友会话（title=remark||nickname）；事件 user_id=好友ID；sender.userId≡peerId 且昵称=解析名', async () => {
    const resp = await roundtrip('send_private_msg', { user_id: FRIEND_A, message: '好友会话回复' }, 'req-sp-friend');
    expect(resp.status).toBe('ok');

    // E-1：断言迁移到 onEvent 本地事件出口（wire 不再上报接收方向 message 帧）
    const evt = findLocalMessageEvent('好友会话回复');
    expect(evt).toBeTruthy();
    expect(evt!.event.messageType).toBe('private');
    expect(evt!.event.userId).toBe(FRIEND_A); // 流身份恒等式：事件 user_id ≡ session.peerId
    expect(evt!.event.sender).toEqual({ userId: FRIEND_A, nickname: '星野老板' }); // 真实说话人=联系人解析名
    expect(evt!.event.selfId).toBe(harness.botSelfId);
    expectNoWireMessageFrame('好友会话回复');

    const session = (await harness.services.session.listSessions('inst-proto')).find((s) => s.peerId === FRIEND_A);
    expect(session).toBeDefined();
    expect(session!.title).toBe('星野老板');
  });

  it('未知 peer → 自动登记 stranger + 兜底会话（零报错）；非法 user_id → BAD_PARAM 零落库', async () => {
    const resp = await roundtrip('send_private_msg', { user_id: '777', message: '陌生人消息' }, 'req-sp-stranger');
    expect(resp.status).toBe('ok');
    // E-1：断言迁移到 onEvent 本地事件出口（wire 不再上报接收方向 message 帧）
    const evt = findLocalMessageEvent('陌生人消息');
    expect(evt).toBeTruthy();
    expect(evt!.event.userId).toBe('777');
    expect(evt!.event.sender).toEqual({ userId: '777', nickname: '用户777' });
    expectNoWireMessageFrame('陌生人消息');

    const session = (await harness.services.session.listSessions('inst-proto')).find((s) => s.peerId === '777');
    expect(session).toBeDefined();
    expect(session!.title).toBe('用户777');

    const bad = await roundtrip('send_private_msg', { user_id: 'x!!', message: 'x' }, 'req-sp-bad');
    expect(bad.status).toBe('failed');
    expect(bad.retcode).toBe(Retcode.BAD_PARAM);
    expect((await harness.services.session.listSessions('inst-proto')).some((s) => s.peerId === 'x!!')).toBe(false);
  });
});

describe('出站恒等式：handleLocalSend 私聊事件 user_id = session.peerId', () => {
  it('主会话：user_id=用户虚拟身份 + self_id=机器人派生 ID + sender 保留真实身份', async () => {
    const session = (await harness.services.session.listSessions('inst-proto')).find((s) => s.peerId === '100001')!;
    const before = harness.server.frames.length;
    await harness.services.session.appendMessage({
      localId: `local-out-main-${Date.now()}`,
      instanceId: 'inst-proto',
      sessionId: session.id,
      direction: 'send',
      sender: { userId: '100001', nickname: '协议QA' },
      segments: [{ type: 'text', data: { text: '主会话出站' } }],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    });
    await until(() => parseFrames(harness.server.frames.slice(before)).some((f) => (f.raw_message as string) === '主会话出站'), 3000, '主会话出站帧');
    const frame = parseFrames(harness.server.frames.slice(before)).find((f) => (f.raw_message as string) === '主会话出站') as Record<string, unknown>;
    expect(frame.message_type).toBe('private');
    expect(frame.user_id).toBe('100001'); // 主会话 peer = 用户虚拟身份（身份拆分后仍为 100001）
    expect(frame.sender).toEqual({ user_id: '100001', nickname: '协议QA' }); // sender 真实身份
    expect(frame.self_id).toBe(harness.botSelfId); // 机器人账号 = 实例派生 ID（≠ 用户 ID）
  });

  it('好友会话：user_id=好友ID（peerId 恒等式），AstrBot 插件回发可路由回好友会话', async () => {
    const session = (await harness.services.session.listSessions('inst-proto')).find((s) => s.peerId === FRIEND_A)!;
    const before = harness.server.frames.length;
    await harness.services.session.appendMessage({
      localId: `local-out-friend-${Date.now()}`,
      instanceId: 'inst-proto',
      sessionId: session.id,
      direction: 'send',
      sender: { userId: '100001', nickname: '协议QA' },
      segments: [{ type: 'text', data: { text: '好友会话出站' } }],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    });
    await until(() => parseFrames(harness.server.frames.slice(before)).some((f) => (f.raw_message as string) === '好友会话出站'), 3000, '好友会话出站帧');
    const frame = parseFrames(harness.server.frames.slice(before)).find((f) => (f.raw_message as string) === '好友会话出站') as Record<string, unknown>;
    // 出站恒等式（决策 #20）：事件 user_id = session.peerId（≠ selfId 的好友会话路径）
    expect(frame.user_id).toBe(FRIEND_A);
    expect(frame.sender).toEqual({ user_id: FRIEND_A, nickname: '星野老板' }); // wire sender=persona（#20 修订）
    // 回复路由闭环：插件回 send_private_msg(user_id=好友ID) 落回同一会话
    const reply = await roundtrip('send_private_msg', { user_id: FRIEND_A, message: '插件回发' }, 'req-sp-route');
    expect(reply.status).toBe('ok');
    const routeSession = (await harness.services.session.listSessions('inst-proto')).find((s) => s.peerId === FRIEND_A);
    expect(routeSession!.id).toBe(session.id);
  });
});
