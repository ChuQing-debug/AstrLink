/**
 * 连接生命周期单测：指数退避重连（1s→2s→成功→lifecycle 重发）、心跳按配置间隔、
 * callAction 在途表（echo 对应/30s 超时/未连接拒绝）、handleLocalSend 出站上报、手动断开不重连。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLocaleStore } from '@/lib/i18n';
import { createTauriServices } from '@/services/adapters/tauri';
import type { Message } from '@/types';

import { FakeServer, makeSqliteDriver, parseFrames, sleep, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown } from '../helpers/harness';

// 服务层错误文案随界面语言本地化：单测固定 zh-CN，避免依赖宿主语言。
beforeEach(() => {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
});

const CFG = {
  id: 'inst-lc',
  name: '本地 AstrBot',
  wsUrl: 'ws://127.0.0.1:6199/ws',
  heartbeatIntervalSec: 15,
  enabled: true,
};

/** 停止连接（清心跳/重连定时器） */
function stop(services: ReturnType<typeof createTauriServices>): void {
  services.connection.disconnect();
}

/** 装配（含状态记录） */
async function setup() {
  const driver = makeSqliteDriver();
  const server = new FakeServer();
  const services = createTauriServices({ wsFactory: server.makeFactory(), db: driver, appVersion: '0.1.0-test' });
  await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: '测试QA用户' });
  await services.instance.save({ ...CFG });
  const states: string[] = [];
  services.connection.subscribeState((s) => states.push(`${s.status}#${s.attempt ?? 0}`));
  return { driver, server, services, states };
}

describe('断线 → 指数退避重连（1s→2s）→ lifecycle 重发', () => {
  it('首次重连失败进 attempt=2，第二次成功回 connected，lifecycle 共 2 次', async () => {
    const { server, services, states } = await setup();

    await services.connection.connect({ ...CFG });
    expect(states).toContain('connected#0');
    const lifecycleFrames = () => parseFrames(server.frames).filter((f) => f.meta_event_type === 'lifecycle' && f.sub_type === 'connect');
    expect(lifecycleFrames()).toHaveLength(1);

    // 断线
    const tDrop = Date.now();
    server.drop('模拟服务端断开');
    await until(() => states.includes('reconnecting#1'), 3000, 'reconnecting#1');
    expect(states.at(-1)).toBe('reconnecting#1');

    // 第一次重连（约 1s 后）失败 → attempt=2
    server.failNextConnect = true;
    server.reopen();
    await until(() => states.includes('reconnecting#2'), 4000, 'reconnecting#2');
    const elapsedFirstRetry = Date.now() - tDrop;
    expect(elapsedFirstRetry).toBeGreaterThanOrEqual(950); // 退避确实 ≈1s 起步，非立即重试

    // 第二次重连（约 2s 后）成功
    await until(() => states.filter((s) => s === 'connected#0').length === 2, 6000, '重连成功');
    expect(lifecycleFrames()).toHaveLength(2); // 重连成功重新上报 lifecycle.connect
    expect(server.handshakes.length).toBe(3); // 首连 + 1 次失败尝试 + 成功尝试

    stop(services);
  }, 20000);

  it('手动 disconnect 不重连、不再收发', async () => {
    const { server, services, states } = await setup();
    await services.connection.connect({ ...CFG });
    expect(states).toContain('connected#0');

    services.connection.disconnect(CFG.id);
    await until(() => states.at(-1)?.startsWith('disconnected') === true, 2000, 'disconnected');
    const disconnectedCount = states.filter((s) => s.startsWith('disconnected')).length;

    // 观察窗口内无重连动作
    await sleep(400);
    expect(states.filter((s) => s.startsWith('disconnected')).length).toBe(disconnectedCount);
    expect(states).not.toContain('reconnecting#1');

    // 断开后下发 action 不回包
    const before = server.frames.length;
    server.deliver({ action: 'get_status', params: {}, echo: 'req-after-off' });
    await sleep(250);
    const echoed = parseFrames(server.frames.slice(before)).some((f) => f.echo === 'req-after-off');
    expect(echoed).toBe(false);

    stop(services);
  }, 15000);

  it('首连失败不进入重连循环（状态 error）', async () => {
    const { server, services, states } = await setup();
    server.failNextConnect = true;
    await expect(services.connection.connect({ ...CFG })).rejects.toThrow(/连接失败/);
    expect(states.at(-1)?.startsWith('error')).toBe(true);
    await sleep(400);
    expect(states.filter((s) => s.startsWith('reconnecting'))).toHaveLength(0);
  }, 15000);

  it('非法 wsUrl：connect 前置校验拒绝（error 状态 + 异常，不建连）', async () => {
    const { server, services, states } = await setup();
    await expect(services.connection.connect({ ...CFG, wsUrl: 'http://not-ws.example' })).rejects.toThrow(/ws:\/\//);
    expect(states.some((s) => s.startsWith('error'))).toBe(true);
    expect(server.handshakes).toHaveLength(0);
  }, 15000);

  it('未配置虚拟身份：connect 拒绝并给出向导提示', async () => {
    const driver = makeSqliteDriver();
    const server = new FakeServer();
    const services = createTauriServices({ wsFactory: server.makeFactory(), db: driver });
    await expect(services.connection.connect({ ...CFG, id: 'inst-no-id' })).rejects.toThrow(/虚拟身份/);
    expect(server.handshakes).toHaveLength(0);
  });
});

describe('心跳按配置间隔发出', () => {
  it('1s 配置 → 心跳帧 interval=1000 且持续上报，onEvent 同步流出', async () => {
    const h = await makeConnectedHarness({ instanceId: 'inst-hb', heartbeatIntervalSec: 1 });
    try {
      await until(() => h.frames().filter((f) => f.meta_event_type === 'heartbeat').length >= 2, 4000, '≥2 心跳帧');
      const beats = h.frames().filter((f) => f.meta_event_type === 'heartbeat');
      expect(beats[0].interval).toBe(1000);
      expect(beats[0].self_id).toBe(h.botSelfId);
      expect(beats[0].status).toEqual({
        online: true,
        good: true,
        app_initialized: true,
        app_enabled: true,
        plugins_good: true,
      });
      // onEvent 出口同步收到 heartbeat 契约事件
      const hbEvents = h.events.filter((e) => e.event.postType === 'meta_event' && e.event.metaEventType === 'heartbeat');
      expect(hbEvents.length).toBeGreaterThanOrEqual(2);
    } finally {
      teardown(h);
    }
  }, 15000);
});

describe('callAction（出站在途表）', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('echo 对应：响应按 echo 回填到正确调用方', async () => {
    const h = await makeConnectedHarness({ instanceId: 'inst-ca', appVersion: '0.1.0-test' });
    try {
      const pending = h.services.connection.callAction<Record<string, unknown>>('get_version_info', {});
      await until(
        () => h.frames().some((f) => typeof f.echo === 'string' && (f.echo as string).startsWith('astrlink-')),
        2000,
        '出站帧',
      );
      const frame = h.frames().find((f) => typeof f.echo === 'string' && (f.echo as string).startsWith('astrlink-')) as Record<string, unknown>;
      expect(frame.action).toBe('get_version_info');
      expect(frame.params).toEqual({});
      // 服务端回包（模拟 AstrBot 响应，按 echo 对应）
      h.server.deliver({
        status: 'ok',
        retcode: 0,
        data: { app_name: 'AstrLink', app_version: '0.1.0-test', protocol_version: 'v11' },
        echo: frame.echo,
      });
      const resp = await pending;
      expect(resp.status).toBe('ok');
      expect(resp.retcode).toBe(0);
      expect(resp.data).toEqual({ app_name: 'AstrLink', app_version: '0.1.0-test', protocol_version: 'v11' });
    } finally {
      teardown(h);
    }
  }, 15000);

  it('30s 无响应 → 超时拒绝（fake timers 快进）', async () => {
    const h = await makeConnectedHarness({ instanceId: 'inst-ca2' });
    try {
      vi.useFakeTimers();
      let caught: unknown = null;
      const p = h.services.connection
        .callAction('get_status', {})
        .catch((err: unknown) => {
          caught = err;
        });
      await vi.advanceTimersByTimeAsync(30000);
      await p;
      expect(caught).toBeInstanceOf(Error);
      expect(String(caught)).toMatch(/超时（30s）：get_status/);
    } finally {
      vi.useRealTimers();
      teardown(h);
    }
  }, 15000);

  it('未连接实例 → callAction 直接拒绝', async () => {
    const driver = makeSqliteDriver();
    const server = new FakeServer();
    const services = createTauriServices({ wsFactory: server.makeFactory(), db: driver });
    await expect(services.connection.callAction('get_status', {})).rejects.toThrow(/未连接/);
  });
});

describe('handleLocalSend：发送方向消息上报 WS', () => {
  it('outbox 接线：appendMessage(send) → 私聊消息事件帧 + 状态回填 sent/messageId', async () => {
    const h = await makeConnectedHarness({ instanceId: 'inst-out' });
    try {
      const session = await h.services.session.ensureSession('inst-out', 'private', '100001', 'AstrBot');
      const msg: Message = {
        localId: 'local-out-1',
        instanceId: 'inst-out',
        sessionId: session.id,
        direction: 'send',
        sender: { userId: '100001', nickname: '测试QA用户' },
        segments: [{ type: 'text', data: { text: '来自 AstrLink 的消息' } }],
        status: 'pending',
        time: Math.floor(Date.now() / 1000),
      };
      await h.services.session.appendMessage(msg);

      await until(
        () => h.frames().some((f) => f.post_type === 'message' && (f.raw_message as string) === '来自 AstrLink 的消息'),
        3000,
        '出站消息事件帧',
      );
      const frame = h.frames().find((f) => f.post_type === 'message') as Record<string, unknown>;
      expect(frame.message_type).toBe('private');
      expect(frame.user_id).toBe('100001'); // 主会话 peer = 用户虚拟身份（身份拆分后仍为 100001）
      expect(frame.self_id).toBe(h.botSelfId); // 机器人账号 = 实例派生 ID（≠ 用户 ID）
      expect(frame.sender).toEqual({ user_id: '100001', nickname: '测试QA用户' });
      expect(frame.message).toEqual([{ type: 'text', data: { text: '来自 AstrLink 的消息' } }]);

      const stored = (await h.services.session.getMessages(session.id))[0];
      expect(stored.status).toBe('sent');
      expect(stored.messageId).toBeTruthy();
      expect(stored.messageId).toBe(frame.message_id);
    } finally {
      teardown(h);
    }
  }, 15000);
});
