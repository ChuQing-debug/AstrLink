/**
 * 三档调度单测（内部规格 §4.1 铁律）：注入假 WSLike + node:sqlite 内存库驱动 TauriConnectionService。
 * 覆盖：send_private_msg（echo 回填/message_id/落库/onEvent）、可模拟档 4 action、
 * 真实档查询与 1200 失败、静默兜底 + 留痕、delete_msg 撤回联动、onAction 覆盖契约。
 * 无任何真实凭据（本机实例不配 token）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTauriServices } from '@/services/adapters/tauri';
import { ASTRBOT_PEER_ID } from '@/services/adapters/tauri/connection';
import { Retcode } from '@/types';

import { FakeServer, makeSqliteDriver, parseFrames, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown, type Harness } from '../helpers/harness';

const SEND_TEXT = '你好[CQ:face,id=1]';
let harness: Harness;
let capturedMessageId = '';

beforeAll(async () => {
  harness = await makeConnectedHarness({ instanceId: 'inst-1', selfId: '100001', nickname: '测试QA用户' });
});

afterAll(() => {
  teardown(harness);
});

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

describe('连接握手与 lifecycle', () => {
  it('握手携带 X-Self-ID/X-Client-Role，无 token 不带 Authorization', () => {
    expect(harness.server.handshakes).toHaveLength(1);
    const hs = harness.server.handshakes[0];
    expect(hs.url).toBe('ws://127.0.0.1:6199/ws');
    expect(hs.headers['X-Self-ID']).toBe(harness.botSelfId);
    expect(hs.headers['X-Client-Role']).toBe('Universal');
    expect(hs.headers.Authorization).toBeUndefined();
  });

  it('连接成功立即上报 lifecycle.connect（self_id 正确）', () => {
    const lifecycle = harness.frames().find((f) => f.post_type === 'meta_event' && f.meta_event_type === 'lifecycle');
    expect(lifecycle).toBeTruthy();
    expect(lifecycle?.sub_type).toBe('connect');
    expect(lifecycle?.self_id).toBe(harness.botSelfId);
  });
});

describe('真实档：send_private_msg 全链路', () => {
  it('echo 回填 + retcode 0 + message_id 响应（wire 无 message 帧反断言，E-1）', async () => {
    const before = harness.server.frames.length;
    harness.server.deliver({
      action: 'send_private_msg',
      params: { user_id: '100001', message: SEND_TEXT },
      echo: 'req-send-1',
    });
    await until(() => parseFrames(harness.server.frames.slice(before)).some((f) => f.echo === 'req-send-1'), 3000, 'send 响应');

    const after = parseFrames(harness.server.frames.slice(before));
    const resp = after.find((f) => f.echo === 'req-send-1') as Record<string, unknown>;
    expect(resp.status).toBe('ok');
    expect(resp.retcode).toBe(0);
    const messageId = (resp.data as Record<string, unknown>).message_id as string;
    expect(typeof messageId).toBe('string');
    expect(messageId.length).toBeGreaterThan(0);
    capturedMessageId = messageId;

    // E-1 反断言：接收方向（send_private_msg action 入账）绝不上报 wire message 帧——
    // echo 响应帧已到达，本切片中不存在任何 post_type==='message' 的帧（回声循环根因已消除）
    const wireMessageFrames = after.filter((f) => f.post_type === 'message');
    expect(wireMessageFrames).toHaveLength(0);
    expect(wireMessageFrames.some((f) => (f.raw_message as string) === SEND_TEXT)).toBe(false);
  });

  it('onEvent 收到契约私聊消息事件（messageId 对应）', () => {
    const evt = harness.events.find((e) => e.event.postType === 'message');
    expect(evt).toBeTruthy();
    expect(evt!.ctx.instanceId).toBe('inst-1');
    expect(evt!.event.postType).toBe('message');
    if (evt!.event.postType === 'message') {
      expect(evt!.event.messageId).toBe(capturedMessageId);
      expect(evt!.event.selfId).toBe(harness.botSelfId);
      expect(evt!.event.messageType).toBe('private');
    }
  });

  it('落库：会话 upsert（peer=100001/title=AstrBot/unread=1）+ 消息持久化（receive/sent）', async () => {
    const sessions = await harness.services.session.listSessions('inst-1');
    expect(sessions).toHaveLength(1);
    expect(sessions[0].peerId).toBe('100001');
    expect(sessions[0].title).toBe('AstrBot');
    expect(sessions[0].unread).toBe(1);
    expect(sessions[0].lastMessagePreview).toBe('你好[表情]');

    const stored = await harness.services.session.getMessages(sessions[0].id);
    expect(stored).toHaveLength(1);
    expect(stored[0].direction).toBe('receive');
    expect(stored[0].status).toBe('sent');
    expect(stored[0].sender.nickname).toBe('AstrBot');
    expect(stored[0].messageId).toBe(capturedMessageId);
    expect(stored[0].recalled).toBeFalsy();
  });

  it('缺少 user_id 参数 → BAD_PARAM(100)，不落库', async () => {
    const sessionsBefore = (await harness.services.session.listSessions('inst-1')).length;
    const resp = await roundtrip('send_private_msg', { message: 'x' }, 'req-badparam');
    expect(resp.status).toBe('failed');
    expect(resp.retcode).toBe(Retcode.BAD_PARAM);
    expect((await harness.services.session.listSessions('inst-1')).length).toBe(sessionsBefore);
  });
});

describe('回声循环回归锚点（E-1：wire 无 message 帧）', () => {
  // 独立 harness：补种好友供好友会话寻址，不污染共享栈的 get_friend_list 断言
  let anchor: Harness;
  beforeAll(async () => {
    anchor = await makeConnectedHarness({ instanceId: 'inst-anchor', selfId: '100001', nickname: '测试QA用户' });
    await anchor.services.contacts.upsertFriend('inst-anchor', { userId: '20001', nickname: '星野', remark: '星野老板' });
  });
  afterAll(() => {
    teardown(anchor);
  });

  it('主会话+好友会话各一条 send_private_msg → echo 响应后出站 wire message 帧计数 0、onEvent 2 条、落库 2 行', async () => {
    const msgCountBefore = (
      await anchor.driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM messages')
    )[0].n;
    const msgEventsBefore = anchor.events.filter((e) => e.event.postType === 'message').length;
    const before = anchor.server.frames.length;

    // 下发主会话（selfId 寻址）与好友会话（好友 ID 寻址）各一条
    anchor.server.deliver({
      action: 'send_private_msg',
      params: { user_id: '100001', message: '锚点-主会话' },
      echo: 'req-anchor-main',
    });
    anchor.server.deliver({
      action: 'send_private_msg',
      params: { user_id: '20001', message: '锚点-好友会话' },
      echo: 'req-anchor-friend',
    });
    await until(() => parseFrames(anchor.server.frames.slice(before)).some((f) => f.echo === 'req-anchor-main'), 3000, '主会话锚点响应');
    await until(() => parseFrames(anchor.server.frames.slice(before)).some((f) => f.echo === 'req-anchor-friend'), 3000, '好友会话锚点响应');

    // 两条 echo 响应帧均已到达：本切片出站 wire 中 post_type==='message' 帧计数必须为 0（反断言）
    const slice = parseFrames(anchor.server.frames.slice(before));
    const wireMessageFrames = slice.filter((f) => f.post_type === 'message');
    expect(wireMessageFrames).toHaveLength(0);
    expect(wireMessageFrames.some((f) => (f.raw_message as string) === '锚点-主会话')).toBe(false);
    expect(wireMessageFrames.some((f) => (f.raw_message as string) === '锚点-好友会话')).toBe(false);

    // onEvent 本地出口收到 2 条 message 契约事件（主会话 + 好友会话）
    await until(
      () => anchor.events.filter((e) => e.event.postType === 'message').length - msgEventsBefore >= 2,
      3000,
      '2 条本地 message 事件',
    );
    const newMsgEvents = anchor.events.filter((e) => e.event.postType === 'message').slice(msgEventsBefore);
    expect(newMsgEvents).toHaveLength(2);
    expect(newMsgEvents.map((e) => (e.event as { userId: string }).userId).sort()).toEqual(['100001', '20001']);

    // messages 表落库恰好新增 2 行（两会话各 1 行）
    const msgCountAfter = (
      await anchor.driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM messages')
    )[0].n;
    expect(msgCountAfter - msgCountBefore).toBe(2);
  });
});

describe('真实档：get_msg / get_forward_msg / send_group_msg', () => {
  it('get_msg 命中：按 AstrLink ID 空间回查本地存档（完整 OneBot v11 消息对象）', async () => {
    const resp = await roundtrip('get_msg', { message_id: capturedMessageId }, 'req-getmsg-hit');
    expect(resp.status).toBe('ok');
    const data = resp.data as Record<string, unknown>;
    expect(data.message_type).toBe('private');
    expect(data.message_id).toBe(capturedMessageId);
    expect(data.real_id).toBe(capturedMessageId);
    expect(data.self_id).toBe(harness.botSelfId);
    expect(data.user_id).toBe('100001');
    expect(data.group_id).toBeUndefined();
    expect(data.font).toBe(0);
    expect(data.raw_message).toBe(SEND_TEXT);
    expect(data.message).toEqual([
      { type: 'text', data: { text: '你好' } },
      { type: 'face', data: { id: '1' } },
    ]);
    expect(data.sender).toEqual({ user_id: '100001', nickname: 'AstrBot' }); // 私聊不输出 role
    expect(typeof data.time).toBe('number');
  });

  it('get_msg 未命中 → failed retcode 1200', async () => {
    const resp = await roundtrip('get_msg', { message_id: '999999999' }, 'req-getmsg-miss');
    expect(resp.status).toBe('failed');
    expect(resp.retcode).toBe(Retcode.DATA_NOT_FOUND);
    expect(typeof resp.msg).toBe('string');
    expect((resp.msg as string).length).toBeGreaterThan(0);
  });

  it('get_forward_msg → failed retcode 1200（M2 实现存档）', async () => {
    const resp = await roundtrip('get_forward_msg', { id: 'fwd-x' }, 'req-fwd');
    expect(resp.status).toBe('failed');
    expect(resp.retcode).toBe(Retcode.DATA_NOT_FOUND);
  });

  it('send_group_msg → failed retcode 1200（群聊 M3，非静默兜底）', async () => {
    const resp = await roundtrip('send_group_msg', { group_id: '30001', message: 'x' }, 'req-grp');
    expect(resp.status).toBe('failed');
    expect(resp.retcode).toBe(Retcode.DATA_NOT_FOUND);
    expect((resp.msg as string).length).toBeGreaterThan(0);
  });

  it('get_stranger_info 未知用户 → 自动登记 stranger 并返回兜底昵称（零报错铁律）；群查询不存在 → 1200', async () => {
    // M3a 语义：未知 user_id 自动登记 stranger 条目后返回 `用户{id}`（不再报 DATA_NOT_FOUND）
    const stranger = await roundtrip('get_stranger_info', { user_id: '999' }, 'req-stranger');
    expect(stranger.status).toBe('ok');
    expect(stranger.data).toEqual({ user_id: '999', nickname: '用户999' });
    // 重复查询沿用已登记名（幂等）
    const again = await roundtrip('get_stranger_info', { user_id: '999' }, 'req-stranger-2');
    expect(again.status).toBe('ok');
    expect(again.data).toEqual({ user_id: '999', nickname: '用户999' });
    // 群类查询对象不存在仍是标准失败码 1200
    for (const [action, params, echo] of [
      ['get_group_info', { group_id: '30001' }, 'req-ginfo'],
      ['get_group_member_list', { group_id: '30001' }, 'req-gmembers'],
    ] as const) {
      const resp = await roundtrip(action, params, echo);
      expect(resp.status).toBe('failed');
      expect(resp.retcode).toBe(Retcode.DATA_NOT_FOUND);
    }
  });
});

describe('可模拟档', () => {
  it('get_version_info：AstrLink/注入版本/v11', async () => {
    const resp = await roundtrip('get_version_info', {}, 'req-ver');
    expect(resp.status).toBe('ok');
    expect(resp.data).toEqual({ app_name: 'AstrLink', app_version: '0.1.0-test', protocol_version: 'v11' });
  });

  it('get_status：online/good/app_initialized/app_enabled/plugins_good 全 true', async () => {
    const resp = await roundtrip('get_status', {}, 'req-status');
    expect(resp.status).toBe('ok');
    expect(resp.data).toEqual({
      online: true,
      good: true,
      app_initialized: true,
      app_enabled: true,
      plugins_good: true,
    });
  });

  it('can_send_image / can_send_record：{yes:true}', async () => {
    const resp1 = await roundtrip('can_send_image', {}, 'req-img');
    expect(resp1.data).toEqual({ yes: true });
    const resp2 = await roundtrip('can_send_record', {}, 'req-rec');
    expect(resp2.data).toEqual({ yes: true });
  });
});

describe('真实档：身份与清单', () => {
  it('get_login_info 返回机器人账号（实例派生 self_id + 实例/默认机器人昵称）', async () => {
    const resp = await roundtrip('get_login_info', {}, 'req-login');
    // 身份拆分（2026-11-30）：登录信息 = 机器人（conn.selfId + displayName||AstrBot），不再是用户虚拟身份
    expect(resp.data).toEqual({ user_id: harness.botSelfId, nickname: 'AstrBot' });
  });

  it('get_friend_list：内置实例好友（V9：userId=实例派生机器人 ID，与 wire self_id 同源）', async () => {
    const resp = await roundtrip('get_friend_list', {}, 'req-friends');
    expect(resp.data).toEqual([{ user_id: harness.botSelfId, nickname: '本地 AstrBot', remark: '' }]);
  });

  it('get_group_list：空数组（M1 无群）', async () => {
    const resp = await roundtrip('get_group_list', {}, 'req-groups');
    expect(resp.status).toBe('ok');
    expect(resp.data).toEqual([]);
  });

  it('get_image：base64 候选直返 ok；未知文件名仍 1200（新语义）', async () => {
    const b64 = 'base64://iVBORw0KGgoAAAAAckJHRggAAAANIUJBRwAAAAAA/AAA//8AAAAA';
    const resp = await roundtrip('get_image', { file: b64 }, 'req-gimg');
    expect(resp.status).toBe('ok');
    expect((resp.data as Record<string, unknown>).file).toBe(b64);
    const miss = await roundtrip('get_image', { file: 'a.png' }, 'req-gimg-miss');
    expect(miss.status).toBe('failed');
    expect(miss.retcode).toBe(Retcode.DATA_NOT_FOUND);
  });
});

describe('静默兜底（未实现 action）', () => {
  it('set_group_ban → {status:ok,retcode:0,data:{}} 立即回包 + getSilentFallbackLog 留痕', async () => {
    const before = harness.services.connection.getSilentFallbackLog().length;
    const resp = await roundtrip('set_group_ban', { group_id: '30001', user_id: '20002', duration: 60 }, 'req-ban');
    expect(resp).toEqual({ status: 'ok', retcode: 0, data: {}, echo: 'req-ban' });

    const log = harness.services.connection.getSilentFallbackLog();
    expect(log.length).toBe(before + 1);
    expect(log.at(-1)?.action).toBe('set_group_ban');
    expect(log.at(-1)?.echo).toBe('req-ban');
  });

  it('其他未实现 action（set_group_whole_ban / 不存在名字）同样兜底并留痕', async () => {
    const before = harness.services.connection.getSilentFallbackLog().length;
    const resp1 = await roundtrip('set_group_whole_ban', { group_id: '30001' }, 'req-wban');
    expect(resp1).toEqual({ status: 'ok', retcode: 0, data: {}, echo: 'req-wban' });
    const resp2 = await roundtrip('totally_unknown_action', {}, 'req-unk');
    expect(resp2).toEqual({ status: 'ok', retcode: 0, data: {}, echo: 'req-unk' });
    expect(harness.services.connection.getSilentFallbackLog().length).toBe(before + 2);
  });
});

describe('真实档：delete_msg 撤回联动（私聊 → friend_recall）', () => {
  it('ok 响应 + friend_recall notice 帧 + 本地 recalled 标记', async () => {
    const before = harness.server.frames.length;
    harness.server.deliver({ action: 'delete_msg', params: { message_id: capturedMessageId }, echo: 'req-del' });
    await until(() => parseFrames(harness.server.frames.slice(before)).some((f) => f.echo === 'req-del'), 3000, 'delete 响应');
    const delFrames = parseFrames(harness.server.frames.slice(before));
    const resp = delFrames.find((f) => f.echo === 'req-del') as Record<string, unknown>;
    expect(resp.status).toBe('ok');

    const notice = delFrames.find((f) => f.post_type === 'notice') as Record<string, unknown>;
    expect(notice).toBeTruthy();
    expect(notice.notice_type).toBe('friend_recall');
    expect(notice.user_id).toBe('100001');
    expect(notice.message_id).toBe(capturedMessageId);
    expect(notice.self_id).toBe(harness.botSelfId);

    const sessions = await harness.services.session.listSessions('inst-1');
    const stored = await harness.services.session.getMessages(sessions[0].id);
    expect(stored[0].recalled).toBe(true);
  });

  it('delete_msg 合法但未命中 message_id → 1200；非法形态 → 100（S-1 守卫）', async () => {
    // 非法形态（非纯数字）在 wire 入口即被 BAD_PARAM 拦截（S-1 新语义）
    const bad = await roundtrip('delete_msg', { message_id: 'nope' }, 'req-del-bad');
    expect(bad.status).toBe('failed');
    expect(bad.retcode).toBe(Retcode.BAD_PARAM);
    // 合法形态但消息不存在 → 标准失败码 1200
    const resp = await roundtrip('delete_msg', { message_id: '999999999' }, 'req-del-miss');
    expect(resp.status).toBe('failed');
    expect(resp.retcode).toBe(Retcode.DATA_NOT_FOUND);
  });
});

describe('dispatchAction 公开挂载点直驱', () => {
  it('无已连接实例时抛错（不静默）', async () => {
    const driver = makeSqliteDriver();
    const server = new FakeServer();
    const services = createTauriServices({ wsFactory: server.makeFactory(), db: driver });
    await expect(services.connection.dispatchAction({ action: 'get_status', params: {} })).rejects.toThrow(/未连接/);
  });

  it('onAction 处理器返回非 void 时覆盖默认三档结果', async () => {
    const unsub = harness.services.connection.onAction((req) => {
      if (req.action === 'get_status') {
        return { status: 'ok', retcode: 0, data: { online: false, custom: true }, echo: req.echo };
      }
      return undefined;
    });
    const resp = await harness.services.connection.dispatchAction({ action: 'get_status', params: {}, echo: 'echo-override' });
    expect(resp.data).toEqual({ online: false, custom: true });
    expect(resp.echo).toBe('echo-override');
    unsub();
    // 退订后恢复默认分发
    const after = await harness.services.connection.dispatchAction({ action: 'get_status', params: {} });
    expect(after.data).toEqual({ online: true, good: true, app_initialized: true, app_enabled: true, plugins_good: true });
  });

  it('onAction 返回 void 仅观察，不改变默认分发', async () => {
    const seen: string[] = [];
    const unsub = harness.services.connection.onAction((req) => {
      seen.push(req.action);
    });
    const before = harness.services.connection.getSilentFallbackLog().length;
    const resp = await harness.services.connection.dispatchAction({ action: 'set_group_kick', params: {}, echo: 'e-obs' });
    expect(seen).toContain('set_group_kick');
    expect(resp).toEqual({ status: 'ok', retcode: 0, data: {}, echo: 'e-obs' });
    expect(harness.services.connection.getSilentFallbackLog().length).toBe(before + 1);
    unsub();
  });
});

describe('echo 透传形态（E-3：dict/数字/字符串任意透传）', () => {
  /** 响应帧判定：含 status（action 响应）且 echo 与期望深等（dict 形态按 JSON 规范化比较） */
  function isRespWithEcho(f: Record<string, unknown>, expected: unknown): boolean {
    return f.status !== undefined && JSON.stringify(f.echo) === JSON.stringify(expected);
  }

  it('dict echo {seq:42} → 响应帧 echo 深等于原对象（aiocqhttp 1.4.4 真实形态），status/retcode/data 正常；wire 无 message 帧反断言', async () => {
    const before = harness.server.frames.length;
    harness.server.deliver({
      action: 'send_private_msg',
      params: { user_id: '100001', message: 'echo dict 形态' },
      echo: { seq: 42 },
    });
    await until(
      () => parseFrames(harness.server.frames.slice(before)).some((f) => isRespWithEcho(f, { seq: 42 })),
      3000,
      'dict echo 响应',
    );

    const slice = parseFrames(harness.server.frames.slice(before));
    const resp = slice.find((f) => isRespWithEcho(f, { seq: 42 })) as Record<string, unknown>;
    expect(resp.echo).toEqual({ seq: 42 }); // E-3 深等于：dict 原样透传，不串型不改写
    expect(resp.status).toBe('ok');
    expect(resp.retcode).toBe(0);
    const messageId = (resp.data as Record<string, unknown>).message_id as string;
    expect(typeof messageId).toBe('string');
    expect(messageId.length).toBeGreaterThan(0);

    // E-1 反断言：接收方向 action 入账绝不上报 wire message 帧
    expect(slice.filter((f) => f.post_type === 'message')).toHaveLength(0);
  });

  it('数字 echo 100 → 响应帧 echo 严格等于 100；与既有字符串 echo 用例形成三形态覆盖；wire 无 message 帧反断言', async () => {
    const before = harness.server.frames.length;
    harness.server.deliver({
      action: 'send_private_msg',
      params: { user_id: '100001', message: 'echo 数字形态' },
      echo: 100,
    });
    await until(
      () => parseFrames(harness.server.frames.slice(before)).some((f) => f.echo === 100 && f.status !== undefined),
      3000,
      '数字 echo 响应',
    );

    const slice = parseFrames(harness.server.frames.slice(before));
    const resp = slice.find((f) => f.echo === 100) as Record<string, unknown>;
    expect(resp.echo).toBe(100); // 数字形态严格透传（不转字符串）
    expect(resp.status).toBe('ok');
    expect(resp.retcode).toBe(0);
    expect((resp.data as Record<string, unknown>).message_id).toBeTruthy();

    // E-1 反断言：接收方向 action 入账绝不上报 wire message 帧
    expect(slice.filter((f) => f.post_type === 'message')).toHaveLength(0);
  });
});
