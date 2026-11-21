/**
 * 应用偏好设置（UI 层本地 store，localStorage 持久化）。
 * M1 说明：stores/ 目录为 core-logic 契约面（无 appSettings store），故 M1 将纯 UI 偏好
 * 暂存于此；M2 接入流式渲染行为时若契约侧提供 appSettings store，迁移只需替换本文件实现。
 */
import { create } from 'zustand';

/** 流式输出模式：打字机 / 分段聚合（行为 M2 接入，M1 仅保存偏好） */
export type StreamMode = 'typewriter' | 'segment';

/** localStorage 键 */
export const SETTINGS_STORAGE_KEY = 'astrlink.settings';

interface StoredSettings {
  streamMode?: StreamMode;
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

function persist(settings: StoredSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 同 theme.ts：不可用时仅会话内生效
  }
}

interface AppSettingsState {
  /** 流式输出模式偏好（M1 仅展示；行为 M2 接） */
  streamMode: StreamMode;
  setStreamMode: (mode: StreamMode) => void;
}

export const useAppSettingsStore = create<AppSettingsState>()((set) => ({
  streamMode: readStored().streamMode ?? 'typewriter',
  setStreamMode: (mode) => {
    persist({ streamMode: mode });
    set({ streamMode: mode });
  },
}));
