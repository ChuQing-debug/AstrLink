/**
 * 聊天输入草稿（按会话隔离 + localStorage 持久化）：
 * - 页面切换（消息页 ↔ 联系人/实例页）会卸载 ChatWindow/Composer，草稿不再随组件卸载丢失；
 *   文本、已插入的 @ 提及映射与引用目标快照写入 localStorage（重启保留）。
 * - 待发附件（图片/音频预览与 base64 数据）只保存在内存态：页面切换/会话切换保留，
 *   但不写入 localStorage（避免 base64 撑爆配额与敏感数据落盘）。
 * - 发送时由 Composer 清空文本/@提及/附件，发送完成后由 ChatWindow 清引用；发送失败保留草稿可继续编辑。
 * - 会话删除（解散群聊/移除实例/清空聊天记录/重置应用）时同步清理对应草稿。
 */
import { create } from 'zustand';
import type { PendingAttachment } from '@/lib/chat-attachments';
import type { Message } from '@/types';

/** localStorage 键（集中定义，避免散落字符串） */
export const CHAT_DRAFTS_STORAGE_KEY = 'astrlink.chatDrafts';

/** 草稿中的 @ 提及映射（文本里 `@name` 仍存在时发送可还原为 at 段） */
export interface DraftMention {
  name: string;
  userId: string;
}

/** 引用目标快照（不存整条 Message，避免落盘大量段数据与 base64） */
export interface DraftQuote {
  /** 被引消息 OneBot message_id（发送时作为 reply 段 id） */
  messageId: string;
  /** 发送者展示名（引用条展示） */
  name: string;
  /** 被引消息纯文本预览（截断 40 字） */
  prevew: string;
}

/** 单会话草稿（持久化部分） */
export interface ChatDraft {
  text: string;
  mentions: DraftMention[];
  quoted: DraftQuote | null;
}

/** 单会话草稿的运行时视图（持久化部分 + 内存附件） */
export interface SessionDraft extends ChatDraft {
  attachments: PendingAttachment[];
}

/** 解析持久化值：仅接受对象映射，脏值/坏条目逐项丢弃（不因单条坏数据丢整表） */
export function parseChatDrafts(raw: string | null): Record<string, ChatDraft> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, ChatDraft> = {};
    for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!sessionId || typeof value !== 'object' || value === null || Array.isArray(value)) continue;
      const item = value as Record<string, unknown>;
      const text = typeof item.text === 'string' ? item.text : '';
      const mentions: DraftMention[] = [];
      if (Array.isArray(item.mentions)) {
        for (const rawMention of item.mentions) {
          if (typeof rawMention !== 'object' || rawMention === null) continue;
          const m = rawMention as Record<string, unknown>;
          if (typeof m.name !== 'string' || typeof m.userId !== 'string') continue;
          if (!m.name || !m.userId) continue;
          mentions.push({ name: m.name, userId: m.userId });
        }
      }
      let quoted: DraftQuote | null = null;
      if (typeof item.quoted === 'object' && item.quoted !== null && !Array.isArray(item.quoted)) {
        const q = item.quoted as Record<string, unknown>;
        if (typeof q.messageId === 'string' && q.messageId) {
          quoted = {
            messageId: q.messageId,
            name: typeof q.name === 'string' ? q.name : '',
            prevew: typeof q.prevew === 'string' ? q.prevew : '',
          };
        }
      }
      if (text || mentions.length > 0 || quoted) {
        out[sessionId] = { text, mentions, quoted };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** 读取持久化草稿（localStorage 不可用/脏值时回落空表） */
function readDrafts(): Record<string, ChatDraft> {
  try {
    if (typeof localStorage === 'undefined') return {};
    return parseChatDrafts(localStorage.getItem(CHAT_DRAFTS_STORAGE_KEY));
  } catch {
    return {};
  }
}

/** 持久化草稿（localStorage 不可用时仅本次会话生效） */
function persistDrafts(drafts: Record<string, ChatDraft>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (Object.keys(drafts).length === 0) {
      localStorage.removeItem(CHAT_DRAFTS_STORAGE_KEY);
      return;
    }
    localStorage.setItem(CHAT_DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
  } catch {
    // 隐私模式/配额不足等 localStorage 不可用：仅会话内生效
  }
}

/** 规范化草稿：空文本时提及映射无意义（一并清空）；全空视为无草稿（返回 null） */
function normalizeDraft(text: string, mentions: DraftMention[], quoted: DraftQuote | null): ChatDraft | null {
  const trimmedMentions = text ? mentions.filter((m) => m.name.length > 0 && m.userId.length > 0) : [];
  if (!text && trimmedMentions.length === 0 && !quoted) return null;
  return { text, mentions: trimmedMentions, quoted };
}

/** 从草稿解析发送目标 message_id（非法值由 sessionStore 再校验并忽略） */
export function draftReplyTarget(draft: Pick<ChatDraft, 'quoted'> | null | undefined): string | null {
  return draft?.quoted?.messageId ?? null;
}

/**
 * 从持久化 Message 构造引用快照（引用条展示所需最小字段）。
 * 展示名/预览由调用方解析传入，避免本模块依赖 store/展示逻辑。
 */
export function draftQuoteFromMessage(
  message: Pick<Message, 'messageId'>,
  name: string,
  prevew: string,
): DraftQuote | null {
  if (!message.messageId) return null;
  return { messageId: message.messageId, name, prevew };
}

/**
 * 草稿文本 → 输入区状态（供 Composer 恢复）：原样还原文本与提及映射
 * （与页面内编辑口径一致：提及是否仍有效由 buildSegments 按文本包含判定，不在此裁剪）。
 */
export function restoreDraftInput(draft: ChatDraft | null | undefined): {
  text: string;
  mentions: DraftMention[];
} {
  if (!draft) return { text: '', mentions: [] };
  return { text: draft.text, mentions: [...draft.mentions] };
}

/** 比较两个提及映射是否一致 */
function sameMentions(a: readonly DraftMention[], b: readonly DraftMention[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].name !== b[i].name || a[i].userId !== b[i].userId) return false;
  }
  return true;
}

/** 写入草稿映射并持久化（空草稿自动移除条目） */
function writeDraft(
  state: ChatDraftsState,
  sessionId: string,
  text: string,
  mentions: readonly DraftMention[],
  quoted: DraftQuote | null,
): Partial<ChatDraftsState> {
  const prev = state.drafts[sessionId];
  const prevText = prev?.text ?? '';
  const prevMentions = prev?.mentions ?? [];
  const prevQuoted = prev?.quoted ?? null;
  const quotedUnchanged =
    prevQuoted === quoted ||
    (prevQuoted !== null &&
      quoted !== null &&
      prevQuoted.messageId === quoted.messageId &&
      prevQuoted.name === quoted.name &&
      prevQuoted.prevew === quoted.prevew);
  if (prevText === text && sameMentions(prevMentions, mentions) && quotedUnchanged) return state;
  const normalized = normalizeDraft(text, [...mentions], quoted);
  const nextDrafts = { ...state.drafts };
  if (normalized) nextDrafts[sessionId] = normalized;
  else delete nextDrafts[sessionId];
  persistDrafts(nextDrafts);
  return { drafts: nextDrafts };
}

interface ChatDraftsState {
  /** 会话 id → 已持久化草稿（文本/提及/引用） */
  drafts: Record<string, ChatDraft>;
  /** 会话 id → 内存附件（不落盘；页面切换保留，重启丢失） */
  attachmentsBySession: Record<string, PendingAttachment[]>;
  /** 读取某会话草稿（无则返回空草稿） */
  getDraft: (sessionId: string) => SessionDraft;
  /** 更新草稿文本与提及映射（空值自动移除持久化条目） */
  setTextAndMentions: (sessionId: string, text: string, mentions: readonly DraftMention[]) => void;
  /** 设置/取消引用目标 */
  setQuoted: (sessionId: string, quoted: DraftQuote | null) => void;
  /** 更新待发附件（仅内存态） */
  setAttachments: (sessionId: string, attachments: readonly PendingAttachment[]) => void;
  /** 清空某会话草稿（发送成功后调用） */
  clearDraft: (sessionId: string) => void;
  /** 批量清空（删除聊天记录/重置应用） */
  clearAll: () => void;
  /** 移除指定会话草稿（解散群聊/移除实例等） */
  removeDrafts: (sessionIds: readonly string[]) => void;
  /** 移除某实例的全部会话草稿（移除实例） */
  removeInstanceDrafts: (instanceId: string) => void;
}

export const useChatDraftsStore = create<ChatDraftsState>()((set, get) => ({
  drafts: readDrafts(),
  attachmentsBySession: {},

  getDraft: (sessionId) => {
    const draft = get().drafts[sessionId];
    return {
      text: draft?.text ?? '',
      mentions: draft?.mentions ?? [],
      quoted: draft?.quoted ?? null,
      attachments: get().attachmentsBySession[sessionId] ?? [],
    };
  },

  setTextAndMentions: (sessionId, text, mentions) => {
    set((state) => {
      const quoted = state.drafts[sessionId]?.quoted ?? null;
      return writeDraft(state, sessionId, text, mentions, quoted);
    });
  },

  setQuoted: (sessionId, quoted) => {
    set((state) => {
      const prev = state.drafts[sessionId];
      return writeDraft(state, sessionId, prev?.text ?? '', prev?.mentions ?? [], quoted);
    });
  },

  setAttachments: (sessionId, attachments) => {
    set((state) => {
      const nextAttachments = { ...state.attachmentsBySession };
      if (attachments.length === 0) delete nextAttachments[sessionId];
      else nextAttachments[sessionId] = [...attachments];
      return { attachmentsBySession: nextAttachments };
    });
  },

  clearDraft: (sessionId) => {
    set((state) => {
      const nextDrafts = { ...state.drafts };
      const removedPersisted = sessionId in nextDrafts;
      delete nextDrafts[sessionId];
      if (removedPersisted) persistDrafts(nextDrafts);
      const nextAttachments = { ...state.attachmentsBySession };
      const removedAttachments = sessionId in nextAttachments;
      delete nextAttachments[sessionId];
      if (!removedPersisted && !removedAttachments) return state;
      return {
        ...(removedPersisted ? { drafts: nextDrafts } : {}),
        ...(removedAttachments ? { attachmentsBySession: nextAttachments } : {}),
      };
    });
  },

  clearAll: () => {
    set((state) => {
      if (
        Object.keys(state.drafts).length === 0 &&
        Object.keys(state.attachmentsBySession).length === 0
      ) {
        return state;
      }
      persistDrafts({});
      return { drafts: {}, attachmentsBySession: {} };
    });
  },

  removeDrafts: (sessionIds) => {
    if (sessionIds.length === 0) return;
    set((state) => {
      const dropped = new Set(sessionIds);
      let changed = false;
      const nextDrafts = { ...state.drafts };
      for (const id of dropped) {
        if (id in nextDrafts) {
          delete nextDrafts[id];
          changed = true;
        }
      }
      const nextAttachments = { ...state.attachmentsBySession };
      for (const id of dropped) {
        if (id in nextAttachments) {
          delete nextAttachments[id];
          changed = true;
        }
      }
      if (!changed) return state;
      persistDrafts(nextDrafts);
      return { drafts: nextDrafts, attachmentsBySession: nextAttachments };
    });
  },

  removeInstanceDrafts: (instanceId) => {
    set((state) => {
      // 会话 id 含实例段：`sess-${instanceId}-${type}-${peerId}`；
      // 带 `sess-` 前缀与结尾 `-` 精确隔离，避免 inst-1 误伤 inst-10 的会话
      const prefix = `sess-${instanceId}-`;
      const nextDrafts: Record<string, ChatDraft> = {};
      let changed = false;
      for (const [id, draft] of Object.entries(state.drafts)) {
        if (id.startsWith(prefix)) changed = true;
        else nextDrafts[id] = draft;
      }
      const nextAttachments: Record<string, PendingAttachment[]> = {};
      for (const [id, list] of Object.entries(state.attachmentsBySession)) {
        if (id.startsWith(prefix)) changed = true;
        else nextAttachments[id] = list;
      }
      if (!changed) return state;
      persistDrafts(nextDrafts);
      return { drafts: nextDrafts, attachmentsBySession: nextAttachments };
    });
  },
}));
