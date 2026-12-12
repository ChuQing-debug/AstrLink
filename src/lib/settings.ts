/**
 * 应用偏好设置（UI 层本地 store，localStorage 持久化）。
 * M1 说明：stores/ 目录为 core-logic 契约面（无 appSettings store），故 M1 将纯 UI 偏好
 * 暂存于此；M2 接入流式渲染行为时若契约侧提供 appSettings store，迁移只需替换本文件实现。
 *
 * 更新相关偏好（渠道 / 上次检查时间 / 待安装包）也在此持久化：跨重启保留「稍后安装」入口。
 */
import { create } from 'zustand';
import type { UpdateChannel } from '@/services/update';

/** 流式输出模式：打字机 / 分段聚合（行为 M2 接入，M1 仅保存偏好） */
export type StreamMode = 'typewriter' | 'segment';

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
  /** 流式输出模式偏好（M1 仅展示；行为 M2 接） */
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
  streamMode: stored.streamMode ?? 'typewriter',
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
