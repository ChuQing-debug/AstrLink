/**
 * Phase 1 高危 Bug 回归测试：
 * 1. WS 发送抛错时不再假成功（DB 与调用方 msg.status 均为 failed）；
 * 2. 群聊已手动 @ 机器人时，wire 层不重复前置 at(selfId)；
 * 3. 断线/主动拆链时，在途 callAction 立即 reject（不等 30s 超时）；
 * 4. 后台未水合会话先收到增量消息再 openSession，完整拉取 DB 历史且无重复；
 * 5. 收到 friend_recall / group_recall 通知事件后，内存消息即时标记 recalled=true；
 * 6. resendMessage 删除原失败行并保留完整段数组（含 @）重新发送。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useLocaleStore } from '@/lib/i18n';
import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import type { WSFactory, WSLike } from '@/services/adapters/tauri/transport';
import { deriveBotSelfId } from '@/services/utils';
import { getServices } from '@/services';
import { useConnectionStore } from '@/stores/connectionStore';
import { useInstanceStore } from '@/stores/instanceStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { Message, OneBotEvent, Segment } from '@/types';
import { makeSqliteDriver, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown } from '../helpers/harness';

// 服务层/会话 store 文案随界面语言本地化：单测固定 zh-CN，避免依赖宿主语言。
beforeEach(() => {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
});

/** 可控发送失败的假 socket */
class FlakySocket implements WSLike {
  readonly sent: string[] = [];
  failNextSend = false;
  private frameCb: ((data: string) => void) | null = null;
  private closeCb: ((err?: Error) => void) | null = null;
  closed = false;

  send = async (data: string): Promise<void> => {
    if (this.closed) throw new Error('closed');
    if (this.failNextSend) {
      this.failNextSend = false;
      throw new Error('simulated ws write error');
    }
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
  frames(): Array<Record<string, unknown>> {
    return this.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
  }
}

const activeServices: TauriServices[] = [];
afterEach(() => {
  for (const s of activeServices.splice(0)) s.connection.disconnect();
});

describe('Phase 1 · 发送一致性与群聊 @bot 去重', () => {
  it('WS 发送抛错时，appendMessage 回填 msg.status=failed 且落库为 failed（不假成功）', async () => {
    const socket = new FlakySocket();
    const wsFactory: WSFactory = async () => socket;
    const services = createTauriServices({ wsFactory, db: makeSqliteDriver() });
    activeServices.push(services);

    await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: '测试用户' });
    const cfg = { id: 'inst-fail', name: '测试实例', wsUrl: 'ws://127.0.0.1:6199/ws', heartbeatIntervalSec: 15, enabled: true };
    await services.instance.save(cfg);
    await services.connection.connect(cfg);

    const session = await services.session.ensureSession(cfg.id, 'private', '100001', 'AstrBot');
    socket.failNextSend = true;

    const msg: Message = {
      localId: 'local-fail-1',
      instanceId: cfg.id,
      sessionId: session.id,
      direction: 'send',
      sender: { userId: '100001', nickname: '测试用户' },
      segments: [{ type: 'text', data: { text: '这条会写入失败' } }],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    };
    await services.session.appendMessage(msg);

    expect(msg.status).toBe('failed');
    const stored = await services.session.getMessages(session.id);
    expect(stored[0]?.status).toBe('failed');
  });

  it('群聊消息已手动包含 @bot 时，wire 层不重复前置 at(selfId)', async () => {
    const socket = new FlakySocket();
    const wsFactory: WSFactory = async () => socket;
    const services = createTauriServices({ wsFactory, db: makeSqliteDriver() });
    activeServices.push(services);

    await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: '测试用户' });
    const cfg = { id: 'inst-dedup', name: '测试实例', wsUrl: 'ws://127.0.0.1:6199/ws', heartbeatIntervalSec: 15, enabled: true };
    await services.instance.save(cfg);
    await services.connection.connect(cfg);

    const botSelfId = deriveBotSelfId(cfg.id, ['100001', '10000']);
    const session = await services.session.ensureSession(cfg.id, 'group', '2000001', '测试群');
    const segments: Segment[] = [
      { type: 'at', data: { qq: botSelfId } },
      { type: 'text', data: { text: ' 你好' } },
    ];
    const msg: Message = {
      localId: 'local-dedup-1',
      instanceId: cfg.id,
      sessionId: session.id,
      direction: 'send',
      sender: { userId: '100001', nickname: '测试用户' },
      segments,
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    };
    await services.session.appendMessage(msg);

    await until(() => socket.frames().some((f) => f.post_type === 'message'), 2000, '群消息上报');
    const frame = socket.frames().find((f) => f.post_type === 'message') as Record<string, unknown>;
    const wireSegs = frame.message as Segment[];
    const botAtCount = wireSegs.filter((s) => s.type === 'at' && s.data.qq === botSelfId).length;
    expect(botAtCount).toBe(1);
  });
});

describe('Phase 1 · 断连立即取消在途 callAction', () => {
  it('disconnect 与服务端断线均会立即 reject 在途 callAction（不空等 30s）', async () => {
    const h = await makeConnectedHarness({ instanceId: 'inst-cancel' });
    try {
      const t0 = Date.now();
      const pending = h.services.connection.callAction('get_status', {}, { instanceId: 'inst-cancel' });
      h.services.connection.disconnect('inst-cancel');
      await expect(pending).rejects.toThrow(/连接已断开/);
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally {
      teardown(h);
    }

    const h2 = await makeConnectedHarness({ instanceId: 'inst-drop' });
    try {
      const t0 = Date.now();
      const pending = h2.services.connection.callAction('get_status', {}, { instanceId: 'inst-drop' });
      h2.server.drop('对端异常断连');
      await expect(pending).rejects.toThrow(/连接已断开/);
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally {
      teardown(h2);
    }
  });
});

describe('Phase 1 · sessionStore 历史水合、撤回同步与重发', () => {
  it('后台未打开会话先收到增量消息再 openSession，完整拉出历史且不重复', async () => {
    const instId = `inst-hydrate-${Date.now()}`;
    await useInstanceStore.getState().save({
      id: instId,
      name: '水合测试实例',
      wsUrl: 'ws://127.0.0.1:6391/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const session = await getServices().session.ensureSession(instId, 'private', '300001', '历史好友');
    const baseTime = Math.floor(Date.now() / 1000) - 100;
    for (let i = 1; i <= 3; i += 1) {
      await getServices().session.appendMessage({
        localId: `hist-${instId}-${i}`,
        messageId: `${800000 + i}`,
        instanceId: instId,
        sessionId: session.id,
        direction: 'receive',
        sender: { userId: '300001', nickname: '历史好友' },
        segments: [{ type: 'text', data: { text: `历史消息 ${i}` } }],
        status: 'sent',
        time: baseTime + i,
      });
    }

    useSessionStore.setState({
      sessions: [],
      loaded: false,
      messagesBySession: {},
      hydratedSessions: {},
      activeSessionId: null,
      loadingMore: {},
    });
    await useSessionStore.getState().loadSessions(instId);

    // 后台收到第 4 条（先落库再走 ingestEvent，模拟真实连接层行为）
    await getServices().session.appendMessage({
      localId: `hist-${instId}-4`,
      messageId: '800004',
      instanceId: instId,
      sessionId: session.id,
      direction: 'receive',
      sender: { userId: '300001', nickname: '历史好友' },
      segments: [{ type: 'text', data: { text: '后台新消息 4' } }],
      status: 'sent',
      time: baseTime + 4,
    });
    const incomingEvent: OneBotEvent = {
      postType: 'message',
      messageType: 'private',
      subType: 'friend',
      selfId: '10001',
      time: baseTime + 4,
      messageId: '800004',
      userId: '300001',
      message: [{ type: 'text', data: { text: '后台新消息 4' } }],
      sender: { userId: '300001', nickname: '历史好友' },
    };
    useSessionStore.getState().ingestEvent(incomingEvent, { instanceId: instId });
    await new Promise((r) => setTimeout(r, 25));

    // 此时内存仅 1 条且尚未水合
    expect(useSessionStore.getState().messagesBySession[session.id]).toHaveLength(1);
    expect(useSessionStore.getState().hydratedSessions[session.id]).toBeFalsy();

    // 用户打开该会话 → 完整拉出 4 条且按 messageId 去重
    await useSessionStore.getState().openSession(session.id);
    const list = useSessionStore.getState().messagesBySession[session.id];
    expect(list).toHaveLength(4);
    expect(useSessionStore.getState().hydratedSessions[session.id]).toBe(true);

    // 收到撤回 notice → 内存中第 4 条实时标记 recalled 且预览变为 [消息已撤回]
    useSessionStore.getState().ingestEvent(
      {
        postType: 'notice',
        noticeType: 'friend_recall',
        selfId: '10001',
        time: baseTime + 5,
        userId: '300001',
        message_id: '800004',
      },
      { instanceId: instId },
    );
    const afterRecall = useSessionStore.getState().messagesBySession[session.id];
    expect(afterRecall.find((m) => m.messageId === '800004')?.recalled).toBe(true);
    const updatedSession = useSessionStore.getState().sessions.find((s) => s.id === session.id);
    expect(updatedSession?.lastMessagePreview).toBe('[消息已撤回]');
  });

  it('resendMessage 删除旧失败行并保留完整段数组（含 @）重发', async () => {
    const instId = `inst-resend-${Date.now()}`;
    await useInstanceStore.getState().save({
      id: instId,
      name: '重发测试实例',
      wsUrl: 'ws://127.0.0.1:6392/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const session = await getServices().session.ensureSession(instId, 'group', '400001', '重发测试群');
    useConnectionStore.setState({ states: { [instId]: { instanceId: instId, status: 'disconnected' } } });
    await useSessionStore.getState().loadSessions(instId);
    await useSessionStore.getState().openSession(session.id);

    const segments: Segment[] = [
      { type: 'at', data: { qq: '20002' } },
      { type: 'text', data: { text: ' 呼叫测试' } },
    ];
    await useSessionStore.getState().sendMessage(session.id, segments);
    const failedList = useSessionStore.getState().messagesBySession[session.id];
    expect(failedList).toHaveLength(1);
    expect(failedList[0].status).toBe('failed');
    const oldLocalId = failedList[0].localId;

    // 重发：删旧行并保留完整段数组
    await useSessionStore.getState().resendMessage(session.id, oldLocalId, failedList[0].segments);
    const afterResend = useSessionStore.getState().messagesBySession[session.id];
    expect(afterResend).toHaveLength(1);
    expect(afterResend[0].localId).not.toBe(oldLocalId);
    expect(afterResend[0].segments).toEqual(segments);
  });
});
