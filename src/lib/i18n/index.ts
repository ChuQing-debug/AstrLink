/**
 * 轻量 i18n（零第三方依赖）：中文原文作 key（gettext 风格）。
 * - zh-CN 无字典，直接回落到 key；zh-TW / en 查字典；
 * - 字典值支持函数，用于英文单复数等需要计算的文案；
 * - 组件内用 useT()（订阅语言变化），服务/非组件代码用 t()。
 *
 * 语言来源：system 模式按 navigator.languages 优先解析（zh-Hant/zh-TW/zh-HK/zh-MO
 * → zh-TW，其余 zh-* → zh-CN，其它 → en），显式模式原样返回。
 */
import { useMemo } from 'react';
import { create } from 'zustand';

import { en } from './en';
import type { Dictionary, Locale, LocaleMode, TranslateVars, TranslationValue } from './types';
import { zhTW } from './zh-TW';

export type { Dictionary, Locale, LocaleMode, TranslateVars, TranslationValue } from './types';

/** localStorage 键（集中定义，避免散落字符串） */
export const LOCALE_STORAGE_KEY = 'astrlink.locale';

/** 受支持语言（显式顺序供设置页使用） */
export const LOCALES: readonly Locale[] = ['zh-CN', 'zh-TW', 'en'];

/** 全部字典（zh-CN 无翻译表：中文原文即 key） */
const DICTIONARIES: Record<Locale, Dictionary> = {
  'zh-CN': {},
  'zh-TW': zhTW,
  en,
};

/** 语言标签 → 受支持语言（zh-Hant/zh-TW/zh-HK/zh-MO → zh-TW，其余 zh-* → zh-CN，其它 → en） */
function localeFromLanguageTag(tag: string): Locale {
  const normalized = tag.trim().toLowerCase();
  if (normalized.startsWith('zh')) {
    return /^zh-(hant|tw|hk|mo)(-|$)/.test(normalized) ? 'zh-TW' : 'zh-CN';
  }
  return 'en';
}

/** 解析系统语言：navigator.languages 优先，其次 navigator.language；不可用回落 zh-CN */
export function detectSystemLocale(): Locale {
  if (typeof navigator === 'undefined') return 'zh-CN';
  const candidates =
    Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return localeFromLanguageTag(candidate);
    }
  }
  return 'zh-CN';
}

/** 设置模式 → 实际语言（system 走系统解析，其余原样返回） */
export function resolveLocale(mode: LocaleMode): Locale {
  return mode === 'system' ? detectSystemLocale() : mode;
}

/** 把语言写到 <html lang>（无 document 的测试环境静默） */
export function applyLocale(locale: Locale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
}

/** 读取持久化模式：无值/脏值一律回落 system */
function readStoredMode(): LocaleMode {
  try {
    const raw = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === 'system' || raw === 'zh-CN' || raw === 'zh-TW' || raw === 'en') return raw;
    return 'system';
  } catch {
    return 'system';
  }
}

/** 语言 store（仅 UI 偏好） */
interface LocaleStoreState {
  mode: LocaleMode;
  locale: Locale;
  setMode: (mode: LocaleMode) => void;
  /** 仅复位内存态（不写 localStorage，供重置应用使用） */
  resetToSystem: () => void;
}

const storedMode = readStoredMode();

export const useLocaleStore = create<LocaleStoreState>()((set) => ({
  mode: storedMode,
  locale: resolveLocale(storedMode),
  setMode: (mode) => {
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, mode);
    } catch {
      // 隐私模式等 localStorage 不可用：仅本次会话生效
    }
    const locale = resolveLocale(mode);
    applyLocale(locale);
    set({ mode, locale });
  },
  resetToSystem: () => {
    set({ mode: 'system', locale: resolveLocale('system') });
  },
}));

/** 替换 {name} 占位符（未提供的变量保持原样） */
function interpolate(template: string, vars?: TranslateVars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

/** 按指定语言翻译（缺失 key 回落中文原文） */
export function translate(locale: Locale, key: string, vars?: TranslateVars): string {
  const entry: TranslationValue | undefined = DICTIONARIES[locale][key];
  if (typeof entry === 'function') return entry(vars ?? {});
  return interpolate(entry ?? key, vars);
}

/** 非组件代码用：读取当前 locale */
export function getLocale(): Locale {
  return useLocaleStore.getState().locale;
}

/** 非组件代码用：读取当前 locale 翻译 */
export function t(key: string, vars?: TranslateVars): string {
  return translate(getLocale(), key, vars);
}

/** 组件内用：订阅语言变化，返回绑定当前 locale 的 t */
export function useT(): (key: string, vars?: TranslateVars) => string {
  const locale = useLocaleStore((state) => state.locale);
  return useMemo(() => (key: string, vars?: TranslateVars) => translate(locale, key, vars), [locale]);
}

/** 是否已挂载系统语言监听（幂等） */
let localeListenersBound = false;

/**
 * 应用启动时初始化语言（幂等）：应用当前 locale 到 <html lang>，
 * 并在 system 模式下跟随系统语言变化（languagechange）刷新 store。
 */
export function initLocale(): void {
  applyLocale(useLocaleStore.getState().locale);
  if (
    localeListenersBound ||
    typeof window === 'undefined' ||
    typeof window.addEventListener !== 'function'
  ) {
    return;
  }
  localeListenersBound = true;
  window.addEventListener('languagechange', () => {
    if (useLocaleStore.getState().mode !== 'system') return;
    const locale = detectSystemLocale();
    useLocaleStore.setState({ locale });
    applyLocale(locale);
  });
}
