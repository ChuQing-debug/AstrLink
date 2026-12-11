/**
 * 多实例并存单测（M4 提前拉通；对应用户验收目标"添加多个实例并在对话列表正常显示、发起对话"）：
 * - 双实例同时连接（两个假服务端按 URL 路由），连接状态/lifecycle/心跳互不串扰；
 * - 会话/消息按实例隔离（A 实例的 bot 回包绝不落进 B 实例的会话）；
 * - 删除实例级联清除其会话/消息，另一实例数据保留；
 * - 编辑态拨测 token 回填（'******' 掩码或留空时用库中原值，修复编辑实例 1~3 拨测必失败）。
 *
 * 凭据红线：测试 token 程序化构造（非真实凭据，同 instance-config.spec 约定）。
 */
import { afterEach, describe, expect, it } from 'vitest';

import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import type { SqlDriver } from '@/services/adapters/tauri/db';
import type { InstanceConfig } from '@/types';

import { FakeServer, makeSqliteDriver, parseFrames, until, type LoggedStatement } from '../helpers/fake-server';

const FAKE_TOKEN = ['test', 'token', 'multi'].join('-');

/** 按 URL 关键字路由到对应假服务端（模拟 6199/6200 两个 AstrBot 实例） */
function makeRoutedFactory(servers: Record<string, FakeServer>) {
  const factories = new Map(Object.entries(servers).map(([key, server]) => [key, server.makeFactory()]));
  return (url: string, headers: Record<string, string>) => {
    const key = Object.keys(servers).find((k) => url.includes(k));
    if (!key) return Promise.reject(new Error(`测试路由缺失：${url}`));
    return factories.get(key)!(url, headers);
  };
}

/** 异步条件轮询等待（until 仅支持同步条件，这里补异步形态） */
async function untilAsync(cond: () => Promise<boolean>, timeoutMs = 3000, label = '条件'): Promise<void> {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}（${timeoutMs}ms）`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

interface Stack {
  services: TauriServices;
  driver: SqlDriver;
  sqlLog: LoggedStatement[];
  serverA: FakeServer;
  serverB: FakeServer;
  framesA: () => Array<Record<string, unknown>>;
  framesB: () => Array<Record<string, unknown>>;
}

async function makeStack(): Promise<Stack> {
  const driver = makeSqliteDriver();
  const serverA = new FakeServer();
  const serverB = new FakeServer();
  const services = createTauriServices({ wsFactory: makeRoutedFactory({ '6199': serverA, '6200': serverB }), db: driver });

  await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: '多实例QA' });
  const base = { heartbeatIntervalSec: 15, enabled: true };
  await services.instance.save({ id: 'inst-a', name: '实例一', wsUrl: 'ws://127.0.0.1:6199/ws', ...base });
  await services.instance.save({ id: 'inst-b', name: '实例二', wsUrl: 'ws://127.0.0.1:6200/ws', ...base });
  return {
    services,
    driver,
    sqlLog: driver.sqlLog,
    serverA,
    serverB,
    framesA: () => parseFrames(serverA.frames),
    framesB: () => parseFrames(serverB.frames),
  };
}

/** 连接后等待该实例的 lifecycle 上报落帧 */
async function connectAndWait(stack: Stack, id: string, port: string): Promise<void> {
  const frames = port === '6199' ? stack.framesA : stack.framesB;
  await stack.services.connection.connect({
    id,
    name: id,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    heartbeatIntervalSec: 15,
    enabled: true,
  } satisfies InstanceConfig);
  await until(() => frames().some((f) => f.meta_event_type === 'lifecycle'), 3000, `lifecycle（${id}）`);
}

const stacks: Stack[] = [];
async function tracked(): Promise<Stack> {
  const stack = await makeStack();
  stacks.push(stack);
  return stack;
}
afterEach(() => {
  for (const stack of stacks.splice(0)) stack.services.connection.disconnect();
});

describe('多实例并存：双连接互不串扰', () => {
  it('两个实例同时连接，各自 lifecycle 上报到对应服务端', async () => {
    const stack = await tracked();
    await connectAndWait(stack, 'inst-a', '6199');
    await connectAndWait(stack, 'inst-b', '6200');

    expect(stack.framesA().some((f) => f.meta_event_type === 'lifecycle')).toBe(true);
    expect(stack.framesB().some((f) => f.meta_event_type === 'lifecycle')).toBe(true);
    // 两实例的会话各自独立落库（E-2 自动建立 AstrBot 私聊会话）
    const sessionsA = await stack.services.session.listSessions('inst-a');
    const sessionsB = await stack.services.session.listSessions('inst-b');
    expect(sessionsA).toHaveLength(1);
    expect(sessionsA[0].instanceId).toBe('inst-a');
    expect(sessionsB).toHaveLength(1);
    expect(sessionsB[0].instanceId).toBe('inst-b');
  });

  it('bot 回包按连接归属落库：A 实例的 send_private_msg 绝不进 B 的会话', async () => {
    const stack = await tracked();
    await connectAndWait(stack, 'inst-a', '6199');
    await connectAndWait(stack, 'inst-b', '6200');

    // A 服务端下发 bot 回包（寻址 user_id=虚拟身份账号，即 AstrBot 私聊会话）
    stack.serverA.deliver({
      action: 'send_private_msg',
      params: { user_id: '100001', message: [{ type: 'text', data: { text: '来自实例一的回复' } }] },
      echo: 'echo-a1',
    });
    await untilAsync(
      async () => (await stack.services.session.listSessions('inst-a'))[0]?.lastMessagePreview === '来自实例一的回复',
      3000,
      'A 实例消息落库',
    );

    const sessionsA = await stack.services.session.listSessions('inst-a');
    const sessionsB = await stack.services.session.listSessions('inst-b');
    expect(sessionsA[0].lastMessagePreview).toBe('来自实例一的回复');
    expect(sessionsB[0].lastMessagePreview).toBe(''); // B 实例零串扰

    // A 回包响应帧发给 A 服务端，且不发给 B
    const echoFramesA = stack.framesA().filter((f) => f.echo === 'echo-a1');
    expect(echoFramesA).toHaveLength(1);
    expect(echoFramesA[0].status).toBe('ok');
    expect(stack.framesB().some((f) => f.echo === 'echo-a1')).toBe(false);
  });

  it('手动断开指定实例不影响另一实例连接', async () => {
    const stack = await tracked();
    await connectAndWait(stack, 'inst-a', '6199');
    await connectAndWait(stack, 'inst-b', '6200');

    stack.services.connection.disconnect('inst-a');
    // B 实例仍能正常响应（连接管线未受影响）
    stack.serverB.deliver({ action: 'get_version_info', echo: 'echo-b1' });
    await until(() => stack.framesB().some((f) => f.echo === 'echo-b1'), 3000, 'B 实例仍在响应');
  });

  it('删除实例级联清除其会话/消息，另一实例数据保留', async () => {
    const stack = await tracked();
    await connectAndWait(stack, 'inst-a', '6199');
    await connectAndWait(stack, 'inst-b', '6200');
    stack.serverA.deliver({
      action: 'send_private_msg',
      params: { user_id: '100001', message: [{ type: 'text', data: { text: 'A 的消息' } }] },
      echo: 'echo-a2',
    });
    await untilAsync(
      async () => (await stack.services.session.listSessions('inst-a'))[0]?.lastMessagePreview === 'A 的消息',
      3000,
      'A 实例消息落库',
    );

    await stack.services.instance.remove('inst-b');
    expect(await stack.services.session.listSessions('inst-b')).toHaveLength(0);
    const sessionsA = await stack.services.session.listSessions('inst-a');
    expect(sessionsA).toHaveLength(1);
    expect(sessionsA[0].lastMessagePreview).toBe('A 的消息');
    // 消息行同样级联清除（B 无会话即无消息；A 的消息保留）
    const msgRows = await stack.driver.select<{ instance_id: string }>('SELECT instance_id FROM messages');
    expect(msgRows.every((row) => row.instance_id === 'inst-a')).toBe(true);
  });
});

describe('编辑态拨测 token 回填（Bug D）', () => {
  it("accessToken 掩码 '******' + 已有实例 id：拨测用库中原值作为 Bearer", async () => {
    const driver = makeSqliteDriver();
    const server = new FakeServer();
    const services = createTauriServices({ wsFactory: server.makeFactory(), db: driver });
    await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: '拨测QA' });
    await services.instance.save({
      id: 'inst-remote',
      name: '远端 AstrBot',
      wsUrl: 'wss://example.com:6199/ws',
      accessToken: FAKE_TOKEN,
      heartbeatIntervalSec: 15,
      enabled: true,
    });

    // UI 编辑态回传掩码（不回显明文）；拨测应回填库中真实 token
    const result = await services.instance.testConnection({
      id: 'inst-remote',
      name: '远端 AstrBot',
      wsUrl: 'wss://example.com:6199/ws',
      accessToken: '******',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    expect(result.ok).toBe(true);
    expect(server.handshakes).toHaveLength(1);
    expect(server.handshakes[0].headers.Authorization).toBe(`Bearer ${FAKE_TOKEN}`);
    // 表单编辑态实际传空 token（非掩码）也必须回填，不得误报"未配置 token"
    const emptyTokenResult = await services.instance.testConnection({
      id: 'inst-remote',
      name: '远端 AstrBot',
      wsUrl: 'wss://example.com:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    expect(emptyTokenResult.ok).toBe(true);
    expect(server.handshakes).toHaveLength(2);
    expect(server.handshakes[1].headers.Authorization).toBe(`Bearer ${FAKE_TOKEN}`);
    // SQL 留痕不含凭据字面量（安全铁律抽查）
    for (const { sql } of driver.sqlLog) {
      expect(sql.includes(FAKE_TOKEN)).toBe(false);
    }
  });

  it('新建实例（无 id）不带 token：拨测不携带 Authorization 头', async () => {
    const driver = makeSqliteDriver();
    const server = new FakeServer();
    const services = createTauriServices({ wsFactory: server.makeFactory(), db: driver });
    await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: '拨测QA' });

    const result = await services.instance.testConnection({
      id: '',
      name: '本机 AstrBot',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    expect(result.ok).toBe(true);
    expect(server.handshakes[0].headers.Authorization).toBeUndefined();
  });
});
