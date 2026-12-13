/**
 * sessionStore：全实例聚合会话列表 + 活跃会话消息缓存 + 未读/已读。
 * 列表为聚合视图：所有实例的会话合并展示（多实例并存，M4 基座），每条会话按 instanceId 归属。
 * 只经 services 读写数据（落库真源在服务层，store 仅为 UI 缓存镜像）；接收事件经
 * stores/index.ts 的 initStores 从 IConnectionService.onEvent 接入。
 * 防串扰铁律：任一实例的会话刷新只替换"该实例"的条目（mergeInstance），绝不整体重建列表。
 */
import { create } from 'zustand';
import { getServices } from '@/services';
import { t } from '@/lib/i18n';
import type { EventContext } from '@/services/connection';
import type { Message, OneBotEvent, Segment, Session } from '@/types';
import { newLocalId, nowUnixSec, segmentsToPlainText } from '@/services/utils';
import { useConnectionStore } from './connectionStore';
import { useIdentityStore } from './identityStore';
import { useInstanceStore } from './instanceStore';

/** 单页历史消息条数 */
const PAGE_SIZE = 50;

/** 会话 store 状态 */
interface SessionStoreState {
  /** 全实例聚合会话列表（按最后活跃时间倒序） */
  sessions: Session[];
  /** 是否已完成首次聚合加载 */
  loaded: boolean;
  /** 会话 id → 消息缓存（时间升序） */
  messagesBySession: Record<string, Message[]>;
  /** 当前打开的会话 id */
  activeSessionId: string | null;
  /** 会话 id → 是否已完成首屏历史水合（防止后台新消息抢占缓存后跳过历史拉取） */
  hydratedSessions: Record<string, boolean>;
  /** 会话 id → 是否正在加载更早历史 */
  loadingMore: Record<string, boolean>;
  /**
   * 加载会话列表：省略 instanceId 时拉取全部实例并聚合；传入时仅合并该实例条目
   * （其余实例的列表项原样保留，防串实例）
   */
  loadSessions: (instanceId?: string) => Promise<void>;
  /** 移除指定实例的会话缓存（实例删除级联后的本地清理；activeSessionId 归属则一并清空） */
  removeInstanceSessions: (instanceId: string) => void;
  /** 清空全部会话与消息镜像（删除聊天记录/重置应用后调用） */
  clearAllSessions: () => void;
  /** 打开会话：拉取消息 + 标记已读 */
  openSession: (sessionId: string) => Promise<void>;
  /** 向上翻页加载更早历史（beforeLocalId 游标） */
  loadMore: (sessionId: string) => Promise<void>;
  /** 发送消息（乐观渲染 pending → 消费出站真实投递结果置 sent/failed） */
  sendMessage: (sessionId: string, segments: Segment[]) => Promise<void>;
  /** 重发失败消息：移除原失败行后按完整 segments 重新发送 */
  resendMessage: (sessionId: string, failedLocalId: string, segments: Segment[]) => Promise<void>;
  /** 发送纯文本便捷方法 */
  sendText: (sessionId: string, text: string) => Promise<void>;
  /** 接入 OneBot 消息事件（服务层已落库，此处仅做 UI 镜像 + 去重） */
  ingestEvent: (event: OneBotEvent, ctx: EventContext) => void;
}

export const useSessionStore = create<SessionStoreState>()((set, get) => ({
  sessions: [],
  loaded: false,
  messagesBySession: {},
  activeSessionId: null,
  hydratedSessions: {},
  loadingMore: {},

  loadSessions: async (instanceId) => {
    if (instanceId === undefined) {
      // 全量聚合：所有实例的会话合并（单实例缺失/失败不拖垮整体，置空兜底）
      const instances = useInstanceStore.getState().instances;
      const lists = await Promise.all(
        instances.map(async (inst) => {
          try {
            return await getServices().session.listSessions(inst.id);
          } catch (err) {
            console.warn(`[session] 实例会话加载失败（instanceId=${inst.id}）`, err);
            return [];
          }
        }),
      );
      set({ sessions: resort(lists.flat()), loaded: true });
      return;
    }
    // 单实例合并：仅替换该实例的条目，其余实例原样保留（防串扰）
    const incoming = await getServices().session.listSessions(instanceId);
    set((state) => ({
      sessions: resort([...state.sessions.filter((s) => s.instanceId !== instanceId), ...incoming]),
      loaded: true,
    }));
  },

  removeInstanceSessions: (instanceId) => {
    set((state) => {
      const dropped = new Set(state.sessions.filter((s) => s.instanceId === instanceId).map((s) => s.id));
      const messagesBySession = { ...state.messagesBySession };
      const hydratedSessions = { ...state.hydratedSessions };
      for (const id of dropped) {
        delete messagesBySession[id];
        delete hydratedSessions[id];
      }
      return {
        sessions: state.sessions.filter((s) => s.instanceId !== instanceId),
        messagesBySession,
        hydratedSessions,
        activeSessionId: state.activeSessionId && dropped.has(state.activeSessionId) ? null : state.activeSessionId,
      };
    });
  },

  clearAllSessions: () => {
    // 已加载标记保持 true：删除后列表就是空真源，避免 App effect 再次拉取造成闪回
    set({ sessions: [], messagesBySession: {}, hydratedSessions: {}, activeSessionId: null, loadingMore: {}, loaded: true });
  },

  openSession: async (sessionId) => {
    set({ activeSessionId: sessionId });
    if (!get().hydratedSessions[sessionId]) {
      const messages = await getServices().session.getMessages(sessionId, { limit: PAGE_SIZE });
      set((state) => {
        const existing = state.messagesBySession[sessionId] ?? [];
        // 合并 DB 首屏历史与期间到达的内存消息，按 localId / messageId 双重去重
        const merged = mergeUniqueMessages(messages, existing);
        return {
          messagesBySession: { ...state.messagesBySession, [sessionId]: merged },
          hydratedSessions: { ...state.hydratedSessions, [sessionId]: true },
        };
      });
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
    if (!session) throw new Error(t('会话不存在：{sessionId}', { sessionId }));
    const identity = useIdentityStore.getState().identity;
    const msg: Message = {
      localId: newLocalId(),
      instanceId: session.instanceId,
      sessionId,
      direction: 'send',
      sender: { userId: identity?.qqNumber ?? '', nickname: identity?.nickname ?? t('我') },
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
      // 发送 outbox：实现层等待 WS 真实投递并回填 msg.status/msg.messageId
      await getServices().session.appendMessage(msg);
      let status = msg.status;
      if (status === 'pending') {
        // 兜底：无 outbox 监听器的纯测试桩仍按连接态落定
        const conn = useConnectionStore.getState().states[session.instanceId];
        status = conn?.status === 'connected' ? 'sent' : 'failed';
        await getServices().session.updateMessageStatus(msg.localId, status);
      }
      set((state) => ({
        messagesBySession: {
          ...state.messagesBySession,
          [sessionId]: (state.messagesBySession[sessionId] ?? []).map((m) =>
            m.localId === msg.localId
              ? { ...m, status, ...(msg.messageId ? { messageId: msg.messageId } : {}) }
              : m,
          ),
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

  resendMessage: async (sessionId, failedLocalId, segments) => {
    if (segments.length === 0) return;
    await getServices().session.deleteMessage(failedLocalId).catch(() => undefined);
    set((state) => ({
      messagesBySession: {
        ...state.messagesBySession,
        [sessionId]: (state.messagesBySession[sessionId] ?? []).filter((m) => m.localId !== failedLocalId),
      },
    }));
    await get().sendMessage(sessionId, segments);
  },

  sendText: async (sessionId, text) => {
    await get().sendMessage(sessionId, [{ type: 'text', data: { text } }]);
  },

  ingestEvent: (event, ctx) => {
    if (event.postType === 'notice') {
      if (event.noticeType !== 'friend_recall' && event.noticeType !== 'group_recall') return;
      const rawMsgId = event.message_id;
      const recalledMessageId =
        typeof rawMsgId === 'string' ? rawMsgId : typeof rawMsgId === 'number' ? String(rawMsgId) : null;
      if (!recalledMessageId) return;
      set((state) => {
        let changed = false;
        const nextMessages = { ...state.messagesBySession };
        const recalledSessionIds = new Set<string>();
        for (const [sid, list] of Object.entries(state.messagesBySession)) {
          let hit = false;
          const updated = list.map((m) => {
            if (m.instanceId === ctx.instanceId && m.messageId === recalledMessageId && !m.recalled) {
              hit = true;
              return { ...m, recalled: true };
            }
            return m;
          });
          if (hit) {
            changed = true;
            nextMessages[sid] = updated;
            if (updated[updated.length - 1]?.messageId === recalledMessageId) {
              recalledSessionIds.add(sid);
            }
          }
        }
        if (!changed) return state;
        return {
          messagesBySession: nextMessages,
          sessions:
            recalledSessionIds.size > 0
              ? state.sessions.map((s) => (recalledSessionIds.has(s.id) ? { ...s, lastMessagePreview: t('[消息已撤回]') } : s))
              : state.sessions,
        };
      });
      return;
    }
    if (event.postType !== 'message') return; // lifecycle/heartbeat 由连接指示器另行消费
    void (async () => {
      const peerId = event.messageType === 'group' ? event.groupId : event.userId;
      const findSession = () =>
        get().sessions.find((s) => s.instanceId === ctx.instanceId && s.type === event.messageType && s.peerId === peerId);
      let session = findSession();
      // 会话是否刚从服务层重拉（DB 行已含本条消息的未读/预览，镜像阶段不得重复累加）
      let fromDb = false;
      if (!session) {
        // 服务层（调度）已 upsert 会话；本地列表缺失时按实例合并刷新（不触碰其他实例条目）
        await get().loadSessions(ctx.instanceId);
        session = findSession();
        fromDb = true;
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
        // UI-only：流式输出只对本次运行中新到达的接收消息逐字呈现（不落库）
        live: true,
        liveAt: Date.now(),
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
                unread: isActive ? 0 : fromDb ? s.unread : s.unread + 1,
              }
            : s,
        )),
      }));
      if (isActive) await getServices().session.markRead(sessionId);
    })();
  },
}));

/** 合并 DB 首屏历史与内存增量消息（按 localId / messageId 去重，保留原有相对顺序） */
function mergeUniqueMessages(fromDb: Message[], inMemory: Message[]): Message[] {
  if (inMemory.length === 0) return fromDb;
  const seenLocal = new Set(fromDb.map((m) => m.localId));
  const seenMsgId = new Set(fromDb.map((m) => m.messageId).filter((id): id is string => Boolean(id)));
  const extras = inMemory.filter(
    (m) => !seenLocal.has(m.localId) && (!m.messageId || !seenMsgId.has(m.messageId)),
  );
  if (extras.length === 0) return fromDb;
  return [...fromDb, ...extras].sort((a, b) => a.time - b.time);
}

/** 按 updatedAt 倒序（列表真序） */
function resort(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
}
