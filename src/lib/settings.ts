/**
 * 应用偏好设置（UI 层本地 store，localStorage 持久化）。
 * 输出模式（default/streaming）由聊天消息渲染层消费；更新相关偏好（渠道 / 上次检查时间 /
 * 待安装包）也在此持久化：跨重启保留「稍后安装」入口。
 */
import { create } from 'zustand';
import type { UpdateChannel } from '@/services/update';

/**
 * 输出模式：default=消息到达后直接完整显示；streaming=新到达的接收消息逐条打字机呈现。
 * 历史版本曾存过 'typewriter' / 'segment'（从未实装），读取时一律回落 default。
 */
export type StreamMode = 'default' | 'streaming';

/** 读取持久化值时归一化：仅 'streaming' 生效，其余（含旧值/脏值）回落 'default' */
export function normalizeStreamMode(value: unknown): StreamMode {
  return value === 'streaming' ? 'streaming' : 'default';
}

/** localStorage 键 */
export const SETTINGS_STORAGE_KEY = 'astrlink.settings';

/** 启动后延迟检查更新（避免与首屏加载/自动连接争抢） */
export const STARTUP_CHECK_DELAY_MS = 5000;

/** 静默检查节流：6 小时内不重复请求 GitHub API（未认证限流 60 次/小时） */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** 待安装更新（下载完成且 SHA-256 已校验；重启后凭此恢复） */
export interface PendingUpdate {
  version: string;
  fileName: string;
  size: number;
  sha256: string;
}

interface StoredSettings {
  streamMode?: StreamMode;
  updateChannel?: UpdateChannel;
  lastCheckedAt?: number;
  pendingUpdate?: PendingUpdate | null;
}

function isPendingUpdate(value: unknown): value is PendingUpdate {
  if (typeof value !== 'object' || value === null) return false;
  const pending = value as Record<string, unknown>;
  return (
    typeof pending.version === 'string' &&
    pending.version.length > 0 &&
    typeof pending.fileName === 'string' &&
    pending.fileName.length > 0 &&
    typeof pending.size === 'number' &&
    Number.isFinite(pending.size) &&
    pending.size >= 0 &&
    typeof pending.sha256 === 'string' &&
    /^[0-9a-f]{64}$/i.test(pending.sha256)
  );
}

function readStored(): StoredSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredSettings;
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

type PersistedSettings = Pick<AppSettingsState, 'streamMode' | 'updateChannel' | 'lastCheckedAt' | 'pendingUpdate'>;

function persist(settings: PersistedSettings): void {
  try {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        streamMode: settings.streamMode,
        updateChannel: settings.updateChannel,
        lastCheckedAt: settings.lastCheckedAt,
        pendingUpdate: settings.pendingUpdate,
      }),
    );
  } catch {
    // 同 theme.ts：不可用时仅会话内生效
  }
}

/** 是否应在启动时静默检查更新（时间回拨时允许检查一次） */
export function shouldCheckForUpdates(lastCheckedAt: number, now = Date.now()): boolean {
  if (!Number.isFinite(lastCheckedAt) || lastCheckedAt <= 0) return true;
  if (lastCheckedAt > now) return true;
  return now - lastCheckedAt >= UPDATE_CHECK_INTERVAL_MS;
}

interface AppSettingsState {
  /** 输出模式偏好（default 直接显示 / streaming 新接收消息逐条打字机） */
  streamMode: StreamMode;
  /** 更新渠道：stable（默认）/ beta */
  updateChannel: UpdateChannel;
  /** 上次成功检查更新的时间戳（0 = 从未检查） */
  lastCheckedAt: number;
  /** 已下载待安装的更新（无则 null） */
  pendingUpdate: PendingUpdate | null;
  setStreamMode: (mode: StreamMode) => void;
  setUpdateChannel: (channel: UpdateChannel) => void;
  markUpdateChecked: (at?: number) => void;
  setPendingUpdate: (pending: PendingUpdate | null) => void;
}

const stored = readStored();

export const useAppSettingsStore = create<AppSettingsState>()((set) => ({
  streamMode: normalizeStreamMode(stored.streamMode),
  updateChannel: stored.updateChannel === 'beta' ? 'beta' : 'stable',
  lastCheckedAt:
    typeof stored.lastCheckedAt === 'number' && Number.isFinite(stored.lastCheckedAt)
      ? stored.lastCheckedAt
      : 0,
  pendingUpdate: isPendingUpdate(stored.pendingUpdate) ? stored.pendingUpdate : null,

  setStreamMode: (mode) => {
    set((state) => {
      const next = { ...state, streamMode: mode };
      persist(next);
      return { streamMode: mode };
    });
  },

  setUpdateChannel: (channel) => {
    set((state) => {
      const next = { ...state, updateChannel: channel };
      persist(next);
      return { updateChannel: channel };
    });
  },

  markUpdateChecked: (at = Date.now()) => {
    set((state) => {
      const next = { ...state, lastCheckedAt: at };
      persist(next);
      return { lastCheckedAt: at };
    });
  },

  setPendingUpdate: (pending) => {
    set((state) => {
      const next = { ...state, pendingUpdate: pending };
      persist(next);
      return { pendingUpdate: pending };
    });
  },
}));
