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
import { groupSessionIds } from '@/lib/group-conversations';
import { useHiddenSessionsStore } from '@/lib/hidden-sessions';
import { useChatDraftsStore } from '@/lib/chat-drafts';
import type { EventContext } from '@/services/connection';
import type { Message, MessageStatus, OneBotEvent, Segment, Session } from '@/types';
import { isValidOneBotId, newLocalId, nowUnixSec, segmentsToPlainText } from '@/services/utils';
import { useConnectionStore } from './connectionStore';
import { useIdentityStore } from './identityStore';
import { useInstanceStore } from './instanceStore';
import { maybeNotifyBackgroundMessage } from './backgroundNotify';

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
   * 聚合视图映射：视图会话 id（列表点击的那条）→ 同群号的全部实例会话 id（含自身）。
   * 2026-12-14 多 bot 群聊：群消息全量扇出后，各实例 bot 的回复落在各自会话，
   * 聊天窗按群号把它们的消息合并到同一视图（私聊恒映射为 [自身]）。
   */
  relatedSessionIds: Record<string, string[]>;
  /**
   * 加载会话列表：省略 instanceId 时拉取全部实例并聚合；传入时仅合并该实例条目
   * （其余实例的列表项原样保留，防串实例）
   */
  loadSessions: (instanceId?: string) => Promise<void>;
  /** 移除指定实例的会话缓存（实例删除级联后的本地清理；activeSessionId 归属则一并清空） */
  removeInstanceSessions: (instanceId: string) => void;
  /**
   * 按会话 id 精确移除镜像（解散群聊：用服务层返回的已删会话 id 清理——只清真实删除的，
   * 不按群号全实例扫，避免误清其它实例同群号独立群的会话）
   */
  removeSessions: (sessionIds: readonly string[]) => void;
  /**
   * 移除某群号的全部会话镜像（工具/测试用便捷包装：按群号筛出当前列表中的会话后走 removeSessions）
   */
  removeGroupSessions: (groupId: string) => void;
  /** 清空全部会话与消息镜像（删除聊天记录/重置应用后调用） */
  clearAllSessions: () => void;
  /** 打开会话：拉取消息 + 标记已读（若该会话此前被「从当前页面移除显示」隐藏，则自动恢复显示） */
  openSession: (sessionId: string) => Promise<void>;
  /** 关闭当前会话的打开态（仅当 activeSessionId 命中时清空；不删数据；已隐藏会话从列表移除时用） */
  closeSession: (sessionId: string) => void;
  /** 向上翻页加载更早历史（beforeLocalId 游标）；返回是否成功（失败不标记耗尽，可重试） */
  loadMore: (sessionId: string) => Promise<boolean>;
  /** 发送消息（乐观渲染 pending → 消费出站真实投递结果置 sent/failed）；opts.replyToMessageId 可前置 reply 段 */
  sendMessage: (sessionId: string, segments: Segment[], opts?: { replyToMessageId?: string }) => Promise<MessageStatus>;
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
  relatedSessionIds: {},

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
    // 实例删除级联：内存草稿（含附件）与持久化草稿一并清理；
    // 群聊草稿按 group:<群号> 键，仅当该群已无其它实例会话时一并清理
    const stateBefore = get();
    const droppedSessions = stateBefore.sessions.filter((s) => s.instanceId === instanceId);
    const dropped = new Set(droppedSessions.map((s) => s.id));
    const remainingGroupPeers = new Set(
      stateBefore.sessions
        .filter((s) => s.instanceId !== instanceId && s.type === 'group')
        .map((s) => s.peerId),
    );
    const orphanGroupKeys = [
      ...new Set(
        droppedSessions
          .filter((s) => s.type === 'group' && !remainingGroupPeers.has(s.peerId))
          .map((s) => `group:${s.peerId}`),
      ),
    ];
    useChatDraftsStore.getState().removeInstanceDrafts(instanceId);
    useChatDraftsStore.getState().removeDrafts([...dropped, ...orphanGroupKeys]);
    set((state) => {
      const messagesBySession = { ...state.messagesBySession };
      const hydratedSessions = { ...state.hydratedSessions };
      const relatedSessionIds = { ...state.relatedSessionIds };
      for (const id of dropped) {
        delete messagesBySession[id];
        delete hydratedSessions[id];
        delete relatedSessionIds[id];
      }
      // 聚合视图里剔除被删实例的分片；无剩余分片时删键防止残留
      for (const [viewId, ids] of Object.entries(relatedSessionIds)) {
        const kept = ids.filter((sid) => !dropped.has(sid));
        if (kept.length > 0) relatedSessionIds[viewId] = kept;
        else delete relatedSessionIds[viewId];
      }
      return {
        sessions: state.sessions.filter((s) => s.instanceId !== instanceId),
        messagesBySession,
        hydratedSessions,
        relatedSessionIds,
        activeSessionId: state.activeSessionId && dropped.has(state.activeSessionId) ? null : state.activeSessionId,
      };
    });
  },

  clearAllSessions: () => {
    // 清空会话镜像时同步清空全部聊天草稿（删除聊天记录/重置应用）
    useChatDraftsStore.getState().clearAll();
    // 已加载标记保持 true：删除后列表就是空真源，避免 App effect 再次拉取造成闪回
    set({
      sessions: [],
      messagesBySession: {},
      hydratedSessions: {},
      relatedSessionIds: {},
      activeSessionId: null,
      loadingMore: {},
      loaded: true,
    });
  },

  removeSessions: (sessionIds) => {
    const dropped = new Set(sessionIds);
    if (dropped.size === 0) return;
    // 解散群聊等按会话精确移除时，同步清理对应草稿（含聚合群 group:<群号> 草稿键）
    const groupDraftKeys = [
      ...new Set(
        get()
          .sessions.filter((s) => dropped.has(s.id) && s.type === 'group')
          .map((s) => `group:${s.peerId}`),
      ),
    ];
    useChatDraftsStore.getState().removeDrafts([...dropped, ...groupDraftKeys]);
    set((state) => {
      const messagesBySession = { ...state.messagesBySession };
      const hydratedSessions = { ...state.hydratedSessions };
      const loadingMore = { ...state.loadingMore };
      const relatedSessionIds = { ...state.relatedSessionIds };
      for (const id of dropped) {
        delete messagesBySession[id];
        delete hydratedSessions[id];
        delete loadingMore[id];
        delete relatedSessionIds[id];
      }
      // 其他聚合视图（同群仅一条，防御性处理）里剔除被解散会话；无剩余分片时删键防止残留
      for (const [viewId, ids] of Object.entries(relatedSessionIds)) {
        const kept = ids.filter((sid) => !dropped.has(sid));
        if (kept.length > 0) relatedSessionIds[viewId] = kept;
        else delete relatedSessionIds[viewId];
      }
      return {
        sessions: state.sessions.filter((s) => !dropped.has(s.id)),
        messagesBySession,
        hydratedSessions,
        loadingMore,
        relatedSessionIds,
        activeSessionId: state.activeSessionId && dropped.has(state.activeSessionId) ? null : state.activeSessionId,
      };
    });
  },

  removeGroupSessions: (groupId) => {
    // 便捷包装（测试/工具）：按群号筛出当前列表中的会话后走精确清理；
    // contactStore 已改按服务层返回的已删会话 id 清理
    get().removeSessions(
      get().sessions.filter((s) => s.type === 'group' && s.peerId === groupId).map((s) => s.id),
    );
  },

  closeSession: (sessionId) => {
    // 仅清空打开态（activeSessionId 命中时）；会话/消息缓存与数据保留
    set((state) => (state.activeSessionId === sessionId ? { activeSessionId: null } : state));
  },

  openSession: async (sessionId) => {
    // 同群聚合（2026-12-14）：群会话按群号把各实例会话并入同一视图；私聊恒为自身
    const target = get().sessions.find((s) => s.id === sessionId);
    // 从当前页面移除显示只是 UI 隐藏：再次打开（联系人列表/实例管理/机器人私聊入口）即恢复显示
    if (target) useHiddenSessionsStore.getState().unhide(target);
    const related =
      target?.type === 'group' ? groupSessionIds(get().sessions, target.peerId) : [sessionId];
    const viewIds = related.length > 0 ? related : [sessionId];
    set((state) => ({
      activeSessionId: sessionId,
      relatedSessionIds: { ...state.relatedSessionIds, [sessionId]: viewIds },
    }));
    if (!get().hydratedSessions[sessionId]) {
      // 各关联会话各取一页，合并去重排序（单会话时与原行为等价）；全部失败时不标记 hydrated，下次打开可重试
      const pages = await Promise.all(
        viewIds.map(async (sid) => {
          try {
            return { ok: true, items: await getServices().session.getMessages(sid, { limit: PAGE_SIZE }) };
          } catch (err) {
            console.warn(`[session] 聚合视图分片加载失败（sessionId=${sid}）`, err);
            return { ok: false, items: [] as Message[] };
          }
        }),
      );
      const anyOk = pages.some((page) => page.ok);
      const merged = mergeAggregatedMessages(pages.flatMap((page) => page.items));
      set((state) => {
        const existing = state.messagesBySession[sessionId] ?? [];
        // 统一使用 mergeAggregatedMessages：按 localId 与 (sessionId, messageId) 去重并保证同秒顺序确定
        const mergedAll = mergeAggregatedMessages([...merged, ...existing]);
        return {
          messagesBySession: { ...state.messagesBySession, [sessionId]: mergedAll },
          ...(anyOk ? { hydratedSessions: { ...state.hydratedSessions, [sessionId]: true } } : {}),
        };
      });
    }
    // 已读：聚合视图内所有实例会话一并归零 + 服务层同步（多 bot 群聊的未读不分裂）
    set((state) => ({
      sessions: state.sessions.map((s) => (viewIds.includes(s.id) ? { ...s, unread: 0 } : s)),
    }));
    await Promise.all(viewIds.map((sid) => getServices().session.markRead(sid).catch(() => undefined)));
  },

  loadMore: async (sessionId) => {
    if (get().loadingMore[sessionId]) return false;
    const list = get().messagesBySession[sessionId] ?? [];
    if (list.length === 0) return true; // 空会话无更早历史
    const viewIds = get().relatedSessionIds[sessionId] ?? [sessionId];
    set((state) => ({ loadingMore: { ...state.loadingMore, [sessionId]: true } }));
    try {
      if (viewIds.length <= 1) {
        const oldest = list[0];
        const older = await getServices().session.getMessages(sessionId, { beforeLocalId: oldest.localId, limit: PAGE_SIZE });
        if (older.length > 0) {
          // 以 await 之后的最新缓存为底合并：加载期间到达的新消息/乐观发送不得被旧快照覆盖
          set((state) => {
            const latest = state.messagesBySession[sessionId] ?? [];
            const known = new Set(latest.map((m) => m.localId));
            const fresh = older.filter((m) => !known.has(m.localId));
            if (fresh.length === 0) return state;
            return { messagesBySession: { ...state.messagesBySession, [sessionId]: [...fresh, ...latest] } };
          });
        }
        return true;
      }
      // 群聚合视图：每个关联会话按自身已加载最早一条做游标各取一页，合并后整体去重排序
      const oldestBySession = new Map<string, Message>();
      for (const m of list) {
        const prev = oldestBySession.get(m.sessionId);
        if (!prev || m.time < prev.time || (m.time === prev.time && m.localId.localeCompare(prev.localId) < 0)) {
          oldestBySession.set(m.sessionId, m);
        }
      }
      const pages = await Promise.all(
        viewIds.map(async (sid) => {
          const cursor = oldestBySession.get(sid);
          try {
            return {
              ok: true,
              items: await getServices().session.getMessages(
                sid,
                cursor ? { beforeLocalId: cursor.localId, limit: PAGE_SIZE } : { limit: PAGE_SIZE },
              ),
            };
          } catch {
            return { ok: false, items: [] as Message[] };
          }
        }),
      );
      const allOk = pages.every((page) => page.ok);
      set((state) => {
        const latest = state.messagesBySession[sessionId] ?? [];
        const known = new Set(latest.map((m) => m.localId));
        const added = pages.flatMap((page) => page.items).filter((m) => !known.has(m.localId));
        if (added.length === 0) return state;
        return {
          messagesBySession: { ...state.messagesBySession, [sessionId]: mergeAggregatedMessages([...added, ...latest]) },
        };
      });
      return allOk;
    } catch (err) {
      set((state) => ({
        ...(state.loadingMore[sessionId]
          ? { loadingMore: { ...state.loadingMore, [sessionId]: false } }
          : {}),
      }));
      console.warn(`[session] 加载更早历史失败（sessionId=${sessionId}）`, err);
      return false;
    } finally {
      set((state) => ({ loadingMore: { ...state.loadingMore, [sessionId]: false } }));
    }
  },

  sendMessage: async (sessionId, segments, opts) => {
    const session = get().sessions.find((s) => s.id === sessionId);
    if (!session) throw new Error(t('会话不存在：{sessionId}', { sessionId }));
    const identity = useIdentityStore.getState().identity;
    const replyOpt = opts?.replyToMessageId;
    const validReply = replyOpt && isValidOneBotId(replyOpt) ? replyOpt : null;
    const hasReplySeg = segments.some((seg) => seg.type === 'reply');
    const outgoingSegments = validReply && !hasReplySeg ? [{ type: 'reply' as const, data: { id: validReply } }, ...segments] : segments;
    let replyToMessageId: string | undefined;
    if (validReply) {
      replyToMessageId = validReply;
    } else if (hasReplySeg) {
      const replySeg = segments.find((seg) => seg.type === 'reply');
      if (replySeg && replySeg.type === 'reply' && typeof replySeg.data.id === 'string' && isValidOneBotId(replySeg.data.id)) {
        replyToMessageId = replySeg.data.id;
      }
    }
    const msg: Message = {
      localId: newLocalId(),
      instanceId: session.instanceId,
      sessionId,
      direction: 'send',
      sender: { userId: identity?.qqNumber ?? '', nickname: identity?.nickname ?? t('我') },
      segments: outgoingSegments,
      status: 'pending',
      time: nowUnixSec(),
      ...(replyToMessageId ? { replyToMessageId } : {}),
    };
    // 乐观渲染 + 会话预览/排序即时更新
    set((state) => ({
      messagesBySession: { ...state.messagesBySession, [sessionId]: [...(state.messagesBySession[sessionId] ?? []), msg] },
      sessions: resort(state.sessions.map((s) =>
        s.id === sessionId ? { ...s, lastMessagePreview: segmentsToPlainText(outgoingSegments), updatedAt: msg.time } : s,
      )),
    }));
    try {
      // 发送 outbox：实现层等待 WS 真实投递并回填 msg.status/msg.messageId
      await getServices().session.appendMessage(msg);
      let status: MessageStatus = msg.status;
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
      return status;
    } catch {
      await getServices().session.updateMessageStatus(msg.localId, 'failed').catch(() => undefined);
      set((state) => ({
        messagesBySession: {
          ...state.messagesBySession,
          [sessionId]: (state.messagesBySession[sessionId] ?? []).map((m) => (m.localId === msg.localId ? { ...m, status: 'failed' as const } : m)),
        },
      }));
      return 'failed';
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
      let changed = false;
      set((state) => {
        changed = false;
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
        // 聚合视图行（另一 sessionId）的预览也需同步为已撤回
        const viewIds = new Set<string>();
        for (const [viewId, ids] of Object.entries(state.relatedSessionIds)) {
          if (ids.some((sid) => recalledSessionIds.has(sid))) viewIds.add(viewId);
        }
        return {
          messagesBySession: nextMessages,
          sessions:
            recalledSessionIds.size > 0 || viewIds.size > 0
              ? state.sessions.map((s) =>
                  recalledSessionIds.has(s.id) || viewIds.has(s.id)
                    ? { ...s, lastMessagePreview: t('[消息已撤回]') }
                    : s,
                )
              : state.sessions,
        };
      });
      if (!changed) {
        // 未在内存缓存命中（未打开过的会话/另一实例会话）：回查数据库定位所属会话后更新预览
        void (async () => {
          try {
            const msg = await getServices().session.findMessageByMessageId(recalledMessageId);
            if (!msg || msg.instanceId !== ctx.instanceId) return;
            set((state) => {
              const relatedViews: string[] = [];
              for (const [viewId, ids] of Object.entries(state.relatedSessionIds)) {
                if (ids.includes(msg.sessionId)) relatedViews.push(viewId);
              }
              return {
                sessions: state.sessions.map((s) =>
                  s.id === msg.sessionId || relatedViews.includes(s.id)
                    ? { ...s, lastMessagePreview: t('[消息已撤回]') }
                    : s,
                ),
              };
            });
          } catch {
            // 预览更新失败不影响撤回标记本身
          }
        })();
      }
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
      const activeSessionId = get().activeSessionId;
      const relatedMap = get().relatedSessionIds;
      // 同群聚合视图：优先命中已收录映射；若为当前打开群的新增实例会话，则动态并入当前视图
      let viewId =
        (activeSessionId && relatedMap[activeSessionId]?.includes(sessionId) ? activeSessionId : undefined) ??
        Object.entries(relatedMap).find(([, ids]) => ids.includes(sessionId))?.[0];
      let dynamicallyAttached = false;
      if (!viewId && event.messageType === 'group' && activeSessionId) {
        const activeSession = get().sessions.find((s) => s.id === activeSessionId);
        if (activeSession?.type === 'group' && activeSession.peerId === peerId) {
          viewId = activeSessionId;
          dynamicallyAttached = true;
        }
      }
      // 正在查看聚合视图时，次级实例的新消息同样视为活跃已读
      const isActive = activeSessionId === sessionId || (viewId !== undefined && activeSessionId === viewId);
      set((state) => {
        const messagesBySession = { ...state.messagesBySession };
        const relatedSessionIds = dynamicallyAttached && viewId
          ? {
              ...state.relatedSessionIds,
              [viewId]: [...new Set([...(state.relatedSessionIds[viewId] ?? [viewId]), sessionId])],
            }
          : state.relatedSessionIds;
        messagesBySession[sessionId] = [...(state.messagesBySession[sessionId] ?? []), incoming];
        if (viewId && viewId !== sessionId) {
          const view = state.messagesBySession[viewId] ?? [];
          if (!view.some((m) => m.sessionId === sessionId && m.messageId === event.messageId)) {
            messagesBySession[viewId] = mergeAggregatedMessages([...view, incoming]);
          }
        }
        // 列表预览/排序：视图会话（列表行）与消息所属会话同时刷新，避免聚合行滞后
        // 未读只累加到消息实际落库的 sessionId（群聚合行 unread 为各会话求和，重复累加会 +2）
        const previewTargets = new Set([sessionId, ...(viewId ? [viewId] : [])]);
        return {
          messagesBySession,
          relatedSessionIds,
          sessions: resort(
            state.sessions.map((s) =>
              previewTargets.has(s.id)
                ? {
                    ...s,
                    lastMessagePreview: segmentsToPlainText(segments),
                    updatedAt: incoming.time,
                    unread:
                      s.id === sessionId
                        ? isActive
                          ? 0
                          : fromDb
                            ? s.unread
                            : s.unread + 1
                        : s.unread,
                  }
                : s,
            ),
          ),
        };
      });
      if (isActive) await getServices().session.markRead(sessionId);
      // 后台运行开启且应用处于后台时弹系统通知（前台/未开启由判定函数静默跳过）
      maybeNotifyBackgroundMessage(session, incoming);
    })();
  },
}));

/** 跨实例聚合去重键：messageId 仅在单实例会话内唯一，避免不同实例撞号误删消息 */
function scopedMessageKey(m: Pick<Message, 'sessionId' | 'messageId'>): string | null {
  return m.messageId ? `${m.sessionId}:${m.messageId}` : null;
}

/**
 * 群聚合视图消息合并：多实例分片拉取后按 localId 与 (sessionId, messageId) 去重，
 * 时间升序稳定排序（同秒按 localId 兜底，保证渲染顺序确定）。
 */
function mergeAggregatedMessages(messages: Message[]): Message[] {
  const seenLocal = new Set<string>();
  const seenMsgKey = new Set<string>();
  const out: Message[] = [];
  for (const m of messages) {
    if (seenLocal.has(m.localId)) continue;
    const key = scopedMessageKey(m);
    if (key && seenMsgKey.has(key)) continue;
    seenLocal.add(m.localId);
    if (key) seenMsgKey.add(key);
    out.push(m);
  }
  return out.sort((a, b) => a.time - b.time || a.localId.localeCompare(b.localId));
}

/** 按 updatedAt 倒序（列表真序） */
function resort(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
}
