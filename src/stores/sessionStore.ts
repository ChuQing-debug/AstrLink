/**
 * sessionStore：当前实例的会话列表 + 活跃会话消息缓存 + 未读/已读。
 * 只经 services 读写数据（落库真源在服务层，store 仅为 UI 缓存镜像）；接收事件经
 * stores/index.ts 的 initStores 从 IConnectionService.onEvent 接入。
 */
import { create } from 'zustand';
import { getServices } from '@/services';
import type { EventContext } from '@/services/connection';
import type { Message, OneBotEvent, Segment, Session } from '@/types';
import { newLocalId, nowUnixSec, segmentsToPlainText } from '@/services/utils';
import { useConnectionStore } from './connectionStore';
import { useIdentityStore } from './identityStore';

/** 单页历史消息条数 */
const PAGE_SIZE = 50;

/** 会话 store 状态 */
interface SessionStoreState {
  /** 当前实例的会话列表（按最后活跃时间倒序） */
  sessions: Session[];
  /** 会话列表所属实例（防串实例） */
  sessionsInstanceId: string | null;
  /** 会话 id → 消息缓存（时间升序） */
  messagesBySession: Record<string, Message[]>;
  /** 当前打开的会话 id */
  activeSessionId: string | null;
  /** 会话 id → 是否正在加载更早历史 */
  loadingMore: Record<string, boolean>;
  /** 加载实例的会话列表 */
  loadSessions: (instanceId: string) => Promise<void>;
  /** 打开会话：拉取消息 + 标记已读 */
  openSession: (sessionId: string) => Promise<void>;
  /** 向上翻页加载更早历史（beforeLocalId 游标） */
  loadMore: (sessionId: string) => Promise<void>;
  /** 发送消息（乐观渲染 pending → 按连接状态置 sent/failed） */
  sendMessage: (sessionId: string, segments: Segment[]) => Promise<void>;
  /** 发送纯文本便捷方法 */
  sendText: (sessionId: string, text: string) => Promise<void>;
  /** 接入 OneBot 消息事件（服务层已落库，此处仅做 UI 镜像 + 去重） */
  ingestEvent: (event: OneBotEvent, ctx: EventContext) => void;
}

export const useSessionStore = create<SessionStoreState>()((set, get) => ({
  sessions: [],
  sessionsInstanceId: null,
  messagesBySession: {},
  activeSessionId: null,
  loadingMore: {},

  loadSessions: async (instanceId) => {
    const sessions = await getServices().session.listSessions(instanceId);
    set({ sessions, sessionsInstanceId: instanceId });
  },

  openSession: async (sessionId) => {
    set({ activeSessionId: sessionId });
    const cached = get().messagesBySession[sessionId] ?? [];
    if (cached.length === 0) {
      const messages = await getServices().session.getMessages(sessionId, { limit: PAGE_SIZE });
      set((state) => ({ messagesBySession: { ...state.messagesBySession, [sessionId]: messages } }));
    }
    // 已读：本地归零 + 服务层同步
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === sessionId ? { ...s, unread: 0 } : s)),
    }));
    await getServices().session.markRead(sessionId);
  },

  loadMore: async (sessionId) => {
    if (get().loadingMore[sessionId]) return;
    const list = get().messagesBySession[sessionId] ?? [];
    const oldest = list[0];
    if (!oldest) return; // 空会话无更早历史
    set((state) => ({ loadingMore: { ...state.loadingMore, [sessionId]: true } }));
    try {
      const older = await getServices().session.getMessages(sessionId, { beforeLocalId: oldest.localId, limit: PAGE_SIZE });
      if (older.length > 0) {
        const known = new Set(list.map((m) => m.localId));
        const merged = [...older.filter((m) => !known.has(m.localId)), ...list];
        set((state) => ({ messagesBySession: { ...state.messagesBySession, [sessionId]: merged } }));
      }
    } finally {
      set((state) => ({ loadingMore: { ...state.loadingMore, [sessionId]: false } }));
    }
  },

  sendMessage: async (sessionId, segments) => {
    const session = get().sessions.find((s) => s.id === sessionId);
    if (!session) throw new Error(`会话不存在：${sessionId}`);
    const identity = useIdentityStore.getState().identity;
    const msg: Message = {
      localId: newLocalId(),
      instanceId: session.instanceId,
      sessionId,
      direction: 'send',
      sender: { userId: identity?.qqNumber ?? '', nickname: identity?.nickname ?? '我' },
      segments,
      status: 'pending',
      time: nowUnixSec(),
    };
    // 乐观渲染 + 会话预览/排序即时更新
    set((state) => ({
      messagesBySession: { ...state.messagesBySession, [sessionId]: [...(state.messagesBySession[sessionId] ?? []), msg] },
      sessions: resort(state.sessions.map((s) =>
        s.id === sessionId ? { ...s, lastMessagePreview: segmentsToPlainText(segments), updatedAt: msg.time } : s,
      )),
    }));
    try {
      // 发送 outbox：实现层负责上报（mock 触发 bot 回复；真实适配器走 WS 事件上报）
      await getServices().session.appendMessage(msg);
      // 乐观条目回填（appendMessage 可能已回填 messageId，重建数组触发渲染）
      set((state) => ({
        messagesBySession: { ...state.messagesBySession, [sessionId]: [...(state.messagesBySession[sessionId] ?? [])] },
      }));
      const conn = useConnectionStore.getState().states[session.instanceId];
      const status = conn?.status === 'connected' ? 'sent' : 'failed';
      await getServices().session.updateMessageStatus(msg.localId, status);
      set((state) => ({
        messagesBySession: {
          ...state.messagesBySession,
          [sessionId]: (state.messagesBySession[sessionId] ?? []).map((m) => (m.localId === msg.localId ? { ...m, status } : m)),
        },
      }));
    } catch {
      await getServices().session.updateMessageStatus(msg.localId, 'failed').catch(() => undefined);
      set((state) => ({
        messagesBySession: {
          ...state.messagesBySession,
          [sessionId]: (state.messagesBySession[sessionId] ?? []).map((m) => (m.localId === msg.localId ? { ...m, status: 'failed' as const } : m)),
        },
      }));
    }
  },

  sendText: async (sessionId, text) => {
    await get().sendMessage(sessionId, [{ type: 'text', data: { text } }]);
  },

  ingestEvent: (event, ctx) => {
    if (event.postType !== 'message') return; // lifecycle/heartbeat 由连接指示器另行消费
    void (async () => {
      const peerId = event.messageType === 'group' ? event.groupId : event.userId;
      const findSession = () =>
        get().sessions.find((s) => s.instanceId === ctx.instanceId && s.type === event.messageType && s.peerId === peerId);
      let session = findSession();
      if (!session) {
        // 服务层（调度）已 upsert 会话；本地列表缺失时刷新一次
        await get().loadSessions(ctx.instanceId);
        session = findSession();
      }
      if (!session) return;

      const sessionId = session.id;
      const cached = get().messagesBySession[sessionId] ?? [];
      if (cached.some((m) => m.messageId === event.messageId)) return; // 去重（服务层已落库）

      const segments: Segment[] = Array.isArray(event.message)
        ? event.message
        : [{ type: 'text', data: { text: event.message } }]; // 兼容 CQ 码字符串形态（阶段二解析层保证段数组）
      const incoming: Message = {
        localId: newLocalId(),
        messageId: event.messageId,
        instanceId: ctx.instanceId,
        sessionId,
        direction: 'receive',
        sender: {
          userId: event.sender.userId,
          nickname: event.sender.nickname,
          ...(event.sender.card ? { card: event.sender.card } : {}),
        },
        segments,
        status: 'sent',
        time: event.time,
      };
      const isActive = get().activeSessionId === sessionId;
      set((state) => ({
        messagesBySession: { ...state.messagesBySession, [sessionId]: [...(state.messagesBySession[sessionId] ?? []), incoming] },
        sessions: resort(state.sessions.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                lastMessagePreview: segmentsToPlainText(segments),
                updatedAt: incoming.time,
                unread: isActive ? 0 : s.unread + 1,
              }
            : s,
        )),
      }));
      if (isActive) await getServices().session.markRead(sessionId);
    })();
  },
}));

/** 按 updatedAt 倒序（列表真序） */
function resort(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
}
