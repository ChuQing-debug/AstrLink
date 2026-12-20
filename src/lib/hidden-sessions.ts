/**
 * 会话列表右键「从当前页面移除显示」纯逻辑与本地持久化：
 * - 只隐藏会话列表的显示行，不删除聊天记录、不动联系人库与 sessions 数据；
 * - 隐藏键：私聊按 实例 + 对方账号（同实例不同会话独立），群聊按 群号（列表按群号聚合为一条，
 *   隐藏整行即隐藏该群号全部实例会话的聚合显示）；
 * - 隐藏状态 localStorage 持久化（重启保留）；再次打开该会话（联系人列表 / 实例管理 /
 *   群聊机器人头像「拉起私聊」）由 sessionStore.openSession 自动恢复显示。
 */
import { create } from 'zustand';
import type { Session } from '@/types';

/** localStorage 键（集中定义，避免散落字符串） */
export const HIDDEN_SESSIONS_STORAGE_KEY = 'astrlink.hiddenSessions';

/** 可隐藏的会话最小字段（Session 或列表行片段均可） */
export type HideableSession = Pick<Session, 'type' | 'instanceId' | 'peerId'>;

/** 会话隐藏键：私聊 `private:<instanceId>:<peerId>`；群聊 `group:<groupId>`（跨实例聚合） */
export function sessionHideKey(session: HideableSession): string {
  return session.type === 'group'
    ? `group:${session.peerId}`
    : `private:${session.instanceId}:${session.peerId}`;
}

/** 会话是否被隐藏 */
export function isSessionHidden(hiddenKeys: ReadonlySet<string>, session: HideableSession): boolean {
  return hiddenKeys.has(sessionHideKey(session));
}

/** 解析持久化值：仅接受字符串数组，脏值/非数组回落空表（去重、去空串） */
export function parseHiddenKeys(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
    return out;
  } catch {
    return [];
  }
}

/** 读取持久化隐藏键（localStorage 不可用/脏值时回落空表） */
function readHiddenKeys(): Set<string> {
  try {
    if (typeof localStorage === 'undefined') return new Set();
    return new Set(parseHiddenKeys(localStorage.getItem(HIDDEN_SESSIONS_STORAGE_KEY)));
  } catch {
    return new Set();
  }
}

/** 持久化隐藏键（localStorage 不可用时仅本次会话生效） */
function persistHiddenKeys(keys: ReadonlySet<string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(HIDDEN_SESSIONS_STORAGE_KEY, JSON.stringify([...keys]));
  } catch {
    // 隐私模式等 localStorage 不可用：仅会话内生效
  }
}

interface HiddenSessionsState {
  /** 已隐藏的会话键集合 */
  hiddenKeys: Set<string>;
  /** 隐藏会话（幂等） */
  hide: (session: HideableSession) => void;
  /** 恢复显示（幂等；openSession 再次打开时调用） */
  unhide: (session: HideableSession) => void;
  /** 清空全部隐藏（重置应用时调用） */
  clearAll: () => void;
}

export const useHiddenSessionsStore = create<HiddenSessionsState>()((set) => ({
  hiddenKeys: readHiddenKeys(),

  hide: (session) => {
    set((state) => {
      const key = sessionHideKey(session);
      if (state.hiddenKeys.has(key)) return state;
      const next = new Set(state.hiddenKeys);
      next.add(key);
      persistHiddenKeys(next);
      return { hiddenKeys: next };
    });
  },

  unhide: (session) => {
    set((state) => {
      const key = sessionHideKey(session);
      if (!state.hiddenKeys.has(key)) return state;
      const next = new Set(state.hiddenKeys);
      next.delete(key);
      persistHiddenKeys(next);
      return { hiddenKeys: next };
    });
  },

  clearAll: () => {
    set((state) => {
      if (state.hiddenKeys.size === 0) return state;
      const next = new Set<string>();
      persistHiddenKeys(next);
      return { hiddenKeys: next };
    });
  },
}));
