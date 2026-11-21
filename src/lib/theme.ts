/**
 * 主题模式（浅色/深色/跟随系统）：UI 层本地状态，localStorage 持久化。
 * Tailwind dark class 策略（index.css `@custom-variant dark`），system 模式监听 prefers-color-scheme。
 */
import { create } from 'zustand';

/** 主题模式 */
export type ThemeMode = 'light' | 'dark' | 'system';

/** localStorage 键（集中定义，避免散落字符串） */
export const THEME_STORAGE_KEY = 'astrlink.theme';

/** 深色 class 挂载目标 */
const ROOT = typeof document !== 'undefined' ? document.documentElement : null;

/** prefers-color-scheme 媒体查询（惰性创建） */
let mediaQuery: MediaQueryList | null = null;
function getMediaQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  if (!mediaQuery) mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  return mediaQuery;
}

/** 从 localStorage 读取持久化模式（缺省跟随系统） */
function readStoredMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
  } catch {
    return 'system';
  }
}

/** 解析模式为实际明暗 */
export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode !== 'system') return mode;
  return getMediaQuery()?.matches ? 'dark' : 'light';
}

/** 应用主题到 documentElement（dark class） */
export function applyTheme(mode: ThemeMode): void {
  if (!ROOT) return;
  ROOT.classList.toggle('dark', resolveTheme(mode) === 'dark');
}

/** 主题 store（仅 UI 偏好；业务设置如流式模式见 settings.ts） */
interface ThemeStoreState {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
}

export const useThemeStore = create<ThemeStoreState>()((set) => ({
  mode: readStoredMode(),
  setMode: (mode) => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // 隐私模式等 localStorage 不可用：仅本次会话生效
    }
    applyTheme(mode);
    set({ mode });
  },
}));

/** 应用启动时初始化主题（幂等）：应用持久化模式 + 监听系统明暗变化 */
export function initTheme(): void {
  applyTheme(useThemeStore.getState().mode);
  const mq = getMediaQuery();
  if (!mq) return;
  mq.addEventListener('change', () => {
    if (useThemeStore.getState().mode === 'system') applyTheme('system');
  });
}
