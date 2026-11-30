/**
 * OneBot ID 边界校验单测（S-1，配合 core-logic 新增 isValidOneBotId/parseOneBotIdParam）：
 * - 纯函数层：ID 形态白名单（纯数字 1-20 位）的边界表；
 * - 调度层：send_private_msg 非法 user_id → BAD_PARAM(100) 且除 E-2 基线外零新增落库；20 位纯数字正常落库；
 *   delete_msg/get_msg 非法 message_id → BAD_PARAM；
 * - 持久化纵深防御：updateMessageStatus 非法回填 → failed 且合法 message_id 不被覆盖；
 *   appendMessage 剥离非法 message_id（send 方向改由 AstrLink ID 空间预留）；ensureSession/
 *   markRecalled/getMessageByMessageId 的守卫分支。
 *
 * E-2 基线口径（2026-11-22 拍板"改测试口径"）：连接成功后调度层自动 ensure AstrBot 私聊会话
 * （peer = 用户虚拟身份），故"零落库"断言以连接后基线为参照——非法 ID 路径绝不新增任何会话行。
 *
 * 注入串仅用于证明"绝不进入查询/更新"，断言以表行数与表仍可查询为准。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import { isValidOneBotId, parseOneBotIdParam } from '@/services/utils';
import { Retcode, type Message, type Session } from '@/types';

import { FakeServer, makeSqliteDriver, parseFrames, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown, type Harness } from '../helpers/harness';

// ---------------------------------------------------------------------------
// 纯函数层
// ---------------------------------------------------------------------------

describe('isValidOneBotId / parseOneBotIdParam（ID 形态白名单）', () => {
  it('合法：1-20 位纯数字字符串；number 形态兼容', () => {
    expect(isValidOneBotId('1')).toBe(true);
    expect(isValidOneBotId('100001')).toBe(true);
    expect(isValidOneBotId('12345678901234567890')).toBe(true); // 20 位
    expect(parseOneBotIdParam(100001)).toBe('100001'); // wire number 形态
    expect(parseOneBotIdParam('0123')).toBe('0123'); // 前导零保留
  });

  it('非法：空串/混杂字符/小数/负数/21 位/注入串/其他类型', () => {
    expect(isValidOneBotId('')).toBe(false);
    expect(isValidOneBotId('abc123!!')).toBe(false);
    expect(isValidOneBotId('12.5')).toBe(false);
    expect(isValidOneBotId('-5')).toBe(false);
    expect(isValidOneBotId('123456789012345678901')).toBe(false); // 21 位
    expect(isValidOneBotId("100001'; DROP TABLE sessions; --")).toBe(false);
    expect(isValidOneBotId('100 001')).toBe(false);
    expect(isValidOneBotId('１００００１')).toBe(false); // 全角数字
    // parseOneBotIdParam：number 边界（小数/负数/非有限）与非标量
    expect(parseOneBotIdParam(1.5)).toBeNull();
    expect(parseOneBotIdParam(-5)).toBeNull();
    expect(parseOneBotIdParam(Number.NaN)).toBeNull();
    expect(parseOneBotIdParam(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseOneBotIdParam(null)).toBeNull();
    expect(parseOneBotIdParam(undefined)).toBeNull();
    expect(parseOneBotIdParam({ id: 1 })).toBeNull();
    // 21 位 number 形态（超 int64）：字符串化后超长同样拒绝
    expect(parseOneBotIdParam(123456789012345678901234)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 调度层（TauriConnectionService，假 WSLike + 内存库）
// ---------------------------------------------------------------------------

const INSTANCE_ID = 'inst-s1';
let harness: Harness;
/** E-2 基线：连接成功后调度层自动 ensure 的 AstrBot 私聊会话（"零新增落库"断言的参照） */
let baselineSessions: Session[] = [];

/** 服务端下发 action 并等待按 echo 匹配的响应帧 */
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

/** 断言会话表仍处于 E-2 基线（非法 user_id 绝不旁路落库：无新增行，基线 AstrBot 会话完好） */
async function expectNoNewSessions(): Promise<void> {
  const rows = await harness.driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM sessions');
  expect(rows[0].n).toBe(baselineSessions.length);
  const current = await harness.services.session.listSessions(INSTANCE_ID);
  expect(current.map((s) => s.peerId).sort()).toEqual(baselineSessions.map((s) => s.peerId).sort());
}

beforeAll(async () => {
  harness = await makeConnectedHarness({ instanceId: INSTANCE_ID, selfId: '100001', nickname: 'S1测试用户' });
  baselineSessions = await harness.services.session.listSessions(INSTANCE_ID);
  // E-2 语义基线：连接成功后恰好 1 条 AstrBot 会话（peer=用户虚拟身份）；E-2 行为变更时此处同步更新
  expect(baselineSessions).toHaveLength(1);
  expect(baselineSessions[0].peerId).toBe('100001');
});

afterAll(() => {
  teardown(harness);
});

describe('S-1：send_private_msg 非法 user_id → BAD_PARAM 且零落库', () => {
  const badCases: Array<[string, unknown]> = [
    ['混杂字符', 'abc123!!'],
    ['小数 number', 1.5],
    ['负数 number', -100001],
    ['21 位数字', '123456789012345678901'],
    ['SQL 注入串', "100001'; DROP TABLE sessions; --"],
    ['空串', ''],
    ['含空格', '100 001'],
    ['缺失', undefined],
  ];

  for (const [label, value] of badCases) {
    it(`拒绝 ${label}（retcode 100，E-2 基线外零新增落库）`, async () => {
      const resp = await roundtrip('send_private_msg', { user_id: value, message: 'hi' }, `req-s1-${label}`);
      expect(resp.status).toBe('failed');
      expect(resp.retcode).toBe(Retcode.BAD_PARAM);
      expect(resp.msg).toMatch(/user_id/);
      await expectNoNewSessions();
    });
  }

  it('20 位纯数字 user_id 正常落库（会话 upsert + 消息持久化 + message_id 返回）', async () => {
    const userId20 = '12345678901234567890';
    const resp = await roundtrip('send_private_msg', { user_id: userId20, message: '边界 ID 正常路径' }, 'req-s1-ok');
    expect(resp.status).toBe('ok');
    expect(resp.retcode).toBe(0);
    const messageId = (resp.data as Record<string, unknown>).message_id as string;
    expect(messageId).toMatch(/^\d{1,20}$/);

    const sessions = await harness.services.session.listSessions(INSTANCE_ID);
    expect(sessions).toHaveLength(baselineSessions.length + 1);
    const created = sessions.find((s) => s.peerId === userId20);
    expect(created).toBeDefined();
    const stored = await harness.services.session.getMessages(created!.id);
    expect(stored).toHaveLength(1);
    expect(stored[0].messageId).toBe(messageId);
    expect(stored[0].sender.userId).toBe(userId20);
  });

  it('注入串处理后 sessions 表结构完好（仍可正常建会话）', async () => {
    // 表未被破坏：合法 user_id 仍可正常建会话（注入串从未进入 SQL 文本）
    const resp = await roundtrip('send_private_msg', { user_id: '20002', message: '表完好验证' }, 'req-s1-after');
    expect(resp.status).toBe('ok');
    const sessions = await harness.services.session.listSessions(INSTANCE_ID);
    expect(sessions.map((s) => s.peerId).sort()).toEqual(
      [...baselineSessions.map((s) => s.peerId), '12345678901234567890', '20002'].sort(),
    );
  });
});

describe('S-1：delete_msg / get_msg 非法 message_id → BAD_PARAM', () => {
  const badIds: Array<[string, unknown]> = [
    ['混杂字符', 'abc123!!'],
    ['21 位数字', '999999999999999999999'],
    ['SQL 注入串', "1700000000001'; DELETE FROM messages; --"],
    ['空串', ''],
    ['缺失', undefined],
  ];

  for (const [action, path] of [
    ['delete_msg', 'del'],
    ['get_msg', 'get'],
  ] as const) {
    for (const [label, value] of badIds) {
      it(`${action} 拒绝 ${label}`, async () => {
        const resp = await roundtrip(action, { message_id: value }, `req-${path}-${label}`);
        expect(resp.status).toBe('failed');
        expect(resp.retcode).toBe(Retcode.BAD_PARAM);
        expect(resp.msg).toMatch(/message_id/);
      });
    }
  }
});

// ---------------------------------------------------------------------------
// 持久化纵深防御（TauriSessionService 五处守卫）
// ---------------------------------------------------------------------------

function makeOfflineServices(): { driver: ReturnType<typeof makeSqliteDriver>; services: TauriServices } {
  const driver = makeSqliteDriver();
  const services = createTauriServices({
    db: driver,
    wsFactory: () => Promise.reject(new Error('本组用例不应建连')),
  });
  return { driver, services };
}

async function seedSessionWithMessage(
  services: TauriServices,
  instanceId: string,
  messageId: string,
): Promise<{ sessionId: string; localId: string }> {
  const session = await services.session.ensureSession(instanceId, 'private', '100001', 'AstrBot');
  const msg: Message = {
    localId: `local-${messageId}`,
    instanceId,
    sessionId: session.id,
    direction: 'receive',
    sender: { userId: '100001', nickname: 'AstrBot' },
    segments: [{ type: 'text', data: { text: '守卫用例消息' } }],
    status: 'sent',
    time: Math.floor(Date.now() / 1000),
    messageId,
  };
  await services.session.appendMessage(msg);
  return { sessionId: session.id, localId: msg.localId };
}

describe('S-1：updateMessageStatus 非法回填守卫', () => {
  it('非法 messageId → 状态 failed，且原有合法 message_id 不被覆盖', async () => {
    const { services } = makeOfflineServices();
    await services.instance.save({
      id: 'inst-g1',
      name: '本地 AstrBot',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const legalId = '999999999999999'; // 15 位合法
    const { sessionId, localId } = await seedSessionWithMessage(services, 'inst-g1', legalId);

    await services.session.updateMessageStatus(localId, 'sent', 'abc123!!');
    const stored = (await services.session.getMessages(sessionId))[0];
    expect(stored.status).toBe('failed');
    expect(stored.messageId).toBe(legalId); // 合法 ID 不被覆盖
  });

  it('合法 messageId 回填路径不受守卫影响', async () => {
    const { services } = makeOfflineServices();
    await services.instance.save({
      id: 'inst-g2',
      name: '本地 AstrBot',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const { sessionId, localId } = await seedSessionWithMessage(services, 'inst-g2', '888888888888888');
    const newLegalId = '88888888888888888888'; // 20 位合法
    await services.session.updateMessageStatus(localId, 'sent', newLegalId);
    const stored = (await services.session.getMessages(sessionId))[0];
    expect(stored.status).toBe('sent');
    expect(stored.messageId).toBe(newLegalId);
  });
});

describe('S-1：appendMessage 剥离非法 message_id', () => {
  it('receive 方向：非法 message_id 被剥离（列 NULL），不落库不抛错', async () => {
    const { driver, services } = makeOfflineServices();
    await services.instance.save({
      id: 'inst-g3',
      name: '本地 AstrBot',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const { sessionId } = await seedSessionWithMessage(services, 'inst-g3', "1'; DROP TABLE messages; --");
    const stored = (await services.session.getMessages(sessionId))[0];
    expect(stored.messageId).toBeUndefined();
    // 库列确认 NULL
    const rows = await driver.select<{ message_id: string | null }>('SELECT message_id FROM messages');
    expect(rows).toHaveLength(1);
    expect(rows[0].message_id).toBeNull();
  });

  it('send 方向：非法 message_id 剥离后由 AstrLink ID 空间自动预留合法值', async () => {
    const { driver, services } = makeOfflineServices();
    await services.instance.save({
      id: 'inst-g4',
      name: '本地 AstrBot',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const session = await services.session.ensureSession('inst-g4', 'private', '100001', 'AstrBot');
    const msg: Message = {
      localId: 'local-send-illegal',
      instanceId: 'inst-g4',
      sessionId: session.id,
      direction: 'send',
      sender: { userId: '100001', nickname: 'S1测试用户' },
      segments: [{ type: 'text', data: { text: '发送方向剥离验证' } }],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
      messageId: 'not-legal-id!!',
    };
    await services.session.appendMessage(msg);
    expect(msg.messageId).toMatch(/^\d{1,20}$/); // 调用方对象获得合法预留 ID
    const rows = await driver.select<{ message_id: string | null }>(
      'SELECT message_id FROM messages WHERE id = $1',
      ['local-send-illegal'],
    );
    expect(rows[0].message_id).toBe(msg.messageId);
  });
});

describe('S-1：ensureSession / markRecalled / getMessageByMessageId 守卫分支', () => {
  it('ensureSession 非法 peerId 抛错且零落库', async () => {
    const { driver, services } = makeOfflineServices();
    await services.instance.save({
      id: 'inst-g5',
      name: '本地 AstrBot',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    await expect(services.session.ensureSession('inst-g5', 'group', 'abc!!', '群')).rejects.toThrow(/非法/);
    const rows = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM sessions');
    expect(rows[0].n).toBe(0);
  });

  it('markRecalled / getMessageByMessageId 非法 message_id → null（不进入查询）', async () => {
    const { services } = makeOfflineServices();
    await services.instance.save({
      id: 'inst-g6',
      name: '本地 AstrBot',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    await seedSessionWithMessage(services, 'inst-g6', '777777777777777');
    expect(await services.session.markRecalled('inst-g6', 'drop table; --')).toBeNull();
    expect(await services.session.getMessageByMessageId('inst-g6', 'abc!!')).toBeNull();
    // 合法 ID 路径不受影响
    expect(await services.session.getMessageByMessageId('inst-g6', '777777777777777')).not.toBeNull();
  });
});
