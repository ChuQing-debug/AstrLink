/**
 * 发送链路完整性 + 僵尸连接防重入账（用户反馈"实例重复收到消息"的回归锚点）：
 * - 发送基帧计数：一次 appendMessage(send) → 服务端恰好收到 1 帧消息事件；
 *   updateMessageStatus / markRead 不产生额外帧；
 * - 并发两次发送 → 恰好 2 帧（逐条上报语义，不合并不丢失）；
 * - 僵尸连接守卫：连接被重连替换后，旧 socket 仍收到服务端下发的同一条 action 时
 *   必须被忽略（防重复入账）——修复前该场景会双倍落库/UI 重复显示。
 */
import { afterEach, describe, expect, it } from 'vitest';

import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import type { WSFactory, WSLike } from '@/services/adapters/tauri/transport';
import { deriveBotSelfId } from '@/services/utils';
import { makeSqliteDriver, parseFrames, until } from '../helpers/fake-server';
import type { Message } from '@/types';

/** 机器人账号 ID（实例派生；身份拆分后 ≠ 用户虚拟身份 100001） */
const BOT_SELF_ID = deriveBotSelfId('inst-send', ['100001', '10000']);

/** 可编程假 socket：独立回调 + 帧记录，支持服务端视角主动下发/触发关闭 */
class FakeSocket implements WSLike {
  readonly sent: string[] = [];
  private frameCb: ((data: string) => void) | null = null;
  private closeCb: ((err?: Error) => void) | null = null;
  closed = false;

  send = async (data: string): Promise<void> => {
    if (this.closed) throw new Error('closed');
    this.sent.push(data);
  };
  onMessage = (cb: (data: string) => void): void => {
    this.frameCb = cb;
  };
  onClose = (cb: (err?: Error) => void): void => {
    this.closeCb = cb;
  };
  close = async (): Promise<void> => {
    this.closed = true;
  };

  /** 服务端 → 客户端下发一帧 */
  deliver(payload: Record<string, unknown>): void {
    this.frameCb?.(JSON.stringify(payload));
  }
  /** 模拟连接异常断开 */
  drop(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closeCb?.(new Error(reason));
  }
  frames(): Array<Record<string, unknown>> {
    return this.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
  }
  messageFrameCount(): number {
    return this.frames().filter((f) => f.post_type === 'message').length;
  }
}

const sockets: FakeSocket[] = [];
const factory: WSFactory = (): Promise<WSLike> => {
  const socket = new FakeSocket();
  sockets.push(socket);
  return Promise.resolve(socket);
};

const stacks: Array<TauriServices> = [];
async function makeConnected(): Promise<{ services: TauriServices; driver: ReturnType<typeof makeSqliteDriver> }> {
  sockets.length = 0;
  const driver = makeSqliteDriver();
  const services = createTauriServices({ wsFactory: factory, db: driver });
  stacks.push(services);
  await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: '发送完整性QA' });
  await services.instance.save({ id: 'inst-send', name: '本机 AstrBot', wsUrl: 'ws://127.0.0.1:6199/ws', heartbeatIntervalSec: 15, enabled: true });
  await services.connection.connect({ id: 'inst-send', name: '本机 AstrBot', wsUrl: 'ws://127.0.0.1:6199/ws', heartbeatIntervalSec: 15, enabled: true });
  return { services, driver };
}
afterEach(() => {
  for (const services of stacks.splice(0)) services.connection.disconnect();
});

/** 构造一条发送方向消息 */
function sendMsg(sessionId: string, content: string | Message['segments']): Message {
  return {
    localId: `local-${Math.random().toString(36).slice(2)}`,
    instanceId: 'inst-send',
    sessionId,
    direction: 'send',
    sender: { userId: '100001', nickname: '发送完整性QA' },
    segments: typeof content === 'string' ? [{ type: 'text', data: { text: content } }] : content,
    status: 'pending',
    time: Math.floor(Date.now() / 1000),
  };
}

describe('发送基帧计数', () => {
  it('一次 appendMessage(send) → 当前连接恰好收到 1 帧消息事件', async () => {
    const { services } = await makeConnected();
    const socketA = sockets[0];
    await until(() => socketA.frames().some((f) => f.meta_event_type === 'lifecycle'), 3000, 'lifecycle');

    const session = await services.session.ensureSession('inst-send', 'private', '100001', 'AstrBot');
    await services.session.appendMessage(sendMsg(session.id, '你好'));
    // 上报走异步 outbox，用轮询等帧落定
    await until(() => socketA.messageFrameCount() === 1, 3000, '消息帧上报');

    // 状态回填与已读不产生额外帧
    const localId = (await services.session.getMessages(session.id))[0].localId;
    await services.session.updateMessageStatus(localId, 'sent');
    await services.session.markRead(session.id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(socketA.messageFrameCount()).toBe(1);
  });

  it('并发两次发送 → 恰好 2 帧（逐条上报语义）', async () => {
    const { services } = await makeConnected();
    const socketA = sockets[0];
    const session = await services.session.ensureSession('inst-send', 'private', '100001', 'AstrBot');
    await Promise.all([
      services.session.appendMessage(sendMsg(session.id, '第一条')),
      services.session.appendMessage(sendMsg(session.id, '第二条')),
    ]);
    await until(() => socketA.messageFrameCount() === 2, 3000, '两条消息帧上报');
    const texts = socketA
      .frames()
      .filter((f) => f.post_type === 'message')
      .map((f) => (f.raw_message as string));
    expect(texts.sort()).toEqual(['第一条', '第二条']);
  });
});

describe('群消息 wire 唤醒口径（2026-12-14 用户拍板：不自动 @，由用户手动 @ 决定）', () => {
  /**
   * 背景变更：真机实证曾要求「wake_prefix 为空时自动 @ bot 才唤醒」，但该策略导致群所属实例
   * 每条群消息都看到「@ 自己」而无条件抢答（且与用户手动 @ 的目标无关）。2026-12-14 用户拍板
   * 取消自动 @：wire 段数组零改写，唤醒完全由用户手动 @ 决定。
   */
  it('群发送：wire 段数组 = 用户原文（无 at 注入），raw_message 不带 CQ at', async () => {
    const { services } = await makeConnected();
    const socketA = sockets[0];
    await until(() => socketA.frames().some((f) => f.meta_event_type === 'lifecycle'), 3000, 'lifecycle');

    const session = await services.session.ensureSession('inst-send', 'group', '2000001', '测试群');
    await services.session.appendMessage(sendMsg(session.id, '群里见'));
    await until(() => socketA.messageFrameCount() === 1, 3000, '群消息帧上报');

    const frame = socketA.frames().find((f) => f.post_type === 'message') as Record<string, unknown>;
    expect(frame.message_type).toBe('group');
    expect(frame.group_id).toBe('2000001');
    // 不再自动前缀 at：wire 段数组与用户输入一致（气泡/落库/上报三处同源，零改写）
    expect(frame.message).toEqual([{ type: 'text', data: { text: '群里见' } }]);
    expect(frame.raw_message).toBe('群里见');

    // 本地落库同口径
    const stored = (await services.session.getMessages(session.id))[0];
    expect(stored.segments).toEqual([{ type: 'text', data: { text: '群里见' } }]);
  });

  it('群发送：用户手动 @ 时 at 段原样上报（不重复、不改写）', async () => {
    const { services } = await makeConnected();
    const socketA = sockets[0];
    await until(() => socketA.frames().some((f) => f.meta_event_type === 'lifecycle'), 3000, 'lifecycle');

    const session = await services.session.ensureSession('inst-send', 'group', '2000001', '测试群');
    await services.session.appendMessage(
      sendMsg(session.id, [
        { type: 'at', data: { qq: BOT_SELF_ID } },
        { type: 'text', data: { text: '在吗' } },
      ]),
    );
    await until(() => socketA.messageFrameCount() === 1, 3000, '群消息帧上报');

    const frame = socketA.frames().find((f) => f.post_type === 'message') as Record<string, unknown>;
    expect(frame.message).toEqual([
      { type: 'at', data: { qq: BOT_SELF_ID } },
      { type: 'text', data: { text: '在吗' } },
    ]);
    expect(frame.raw_message).toBe(`[CQ:at,qq=${BOT_SELF_ID}]在吗`);
  });

  it('私聊回归：wire 段数组不受 @ 注入影响', async () => {
    const { services } = await makeConnected();
    const socketA = sockets[0];
    await until(() => socketA.frames().some((f) => f.meta_event_type === 'lifecycle'), 3000, 'lifecycle');

    const session = await services.session.ensureSession('inst-send', 'private', '100001', 'AstrBot');
    await services.session.appendMessage(sendMsg(session.id, '私聊不带 at'));
    await until(() => socketA.messageFrameCount() === 1, 3000, '私聊消息帧上报');

    const frame = socketA.frames().find((f) => f.post_type === 'message') as Record<string, unknown>;
    expect(frame.message_type).toBe('private');
    expect(frame.message).toEqual([{ type: 'text', data: { text: '私聊不带 at' } }]);
    expect(frame.raw_message).toBe('私聊不带 at');
  });
});

describe('僵尸连接防重入账（重复消息回归）', () => {
  it('重连替换旧 socket 后：旧 socket 收到的 action 被忽略，新 socket 正常入账', async () => {
    const { services, driver } = await makeConnected();
    const socketA = sockets[0];
    await until(() => socketA.frames().some((f) => f.meta_event_type === 'lifecycle'), 3000, 'lifecycle');

    const countMessages = async (): Promise<number> => {
      const rows = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM messages');
      return rows[0].n;
    };

    // 1) 正常路径：A 连接收到 bot 回包 → 入账 1 条
    socketA.deliver({
      action: 'send_private_msg',
      params: { user_id: '100001', message: [{ type: 'text', data: { text: '回复一' } }] },
      echo: 'e1',
    });
    await until(async () => (await countMessages()) === 1, 3000, '第一条回复入账');

    // 2) 连接断开 → 自动重连建立 B
    socketA.drop('模拟断开');
    await until(() => sockets.length >= 2, 5000, '重连建立新 socket');
    const socketB = sockets[1];
    await until(() => socketB.frames().some((f) => f.meta_event_type === 'lifecycle'), 5000, 'B 连接 lifecycle');

    // 3) 僵尸场景：A（已被替换）仍收到同一条 action → 必须被忽略，不重复入账
    socketA.deliver({
      action: 'send_private_msg',
      params: { user_id: '100001', message: [{ type: 'text', data: { text: '回复一' } }] },
      echo: 'e1-dup',
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await countMessages()).toBe(1);

    // 4) B 连接收到新回复 → 正常入账
    socketB.deliver({
      action: 'send_private_msg',
      params: { user_id: '100001', message: [{ type: 'text', data: { text: '回复二' } }] },
      echo: 'e2',
    });
    await until(async () => (await countMessages()) === 2, 3000, '第二条回复入账');

    // 响应帧只从当前连接发出（A 不回包）
    await until(() => socketB.frames().some((f) => f.echo === 'e2'), 3000, 'e2 响应帧');
    expect(socketA.frames().some((f) => f.echo === 'e2')).toBe(false);
    expect(socketB.frames().some((f) => f.echo === 'e2')).toBe(true);
  });
});
