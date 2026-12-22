/**
 * i18n 核心单测（node 环境，无 DOM）：
 * - 系统语言映射（navigator.languages 优先 / navigator.language 回落 / 无 navigator 回落 zh-CN）；
 * - store 初始化（缺省 system、localStorage 持久化、脏值回落）与切换（locale / <html lang>）；
 * - t 的 en/zh-TW 命中、缺失回落中文 key、{name} 插值与函数值单复数；
 * - initLocale 的 <html lang> 应用、幂等监听与 system 模式跟随语言变化。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type I18nModule = typeof import('@/lib/i18n');

/** 全局对象的原始描述符（每个用例后还原，避免污染其它测试文件） */
const originalGlobals = {
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
} as const;

function overrideGlobal(key: keyof typeof originalGlobals, value: unknown): void {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

function restoreGlobals(): void {
  for (const key of Object.keys(originalGlobals) as (keyof typeof originalGlobals)[]) {
    const descriptor = originalGlobals[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[key];
  }
}

/** 设置 navigator（undefined 表示运行环境无 navigator） */
function stubNavigator(value: { languages?: string[]; language?: string } | undefined): void {
  overrideGlobal('navigator', value);
}

/** 内存版 Storage（node 环境无 localStorage） */
function stubStorage(initial: Record<string, string> = {}): Map<string, string> {
  const data = new Map<string, string>(Object.entries(initial));
  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => Array.from(data.keys())[index] ?? null,
    removeItem: (key) => {
      data.delete(key);
    },
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
  overrideGlobal('localStorage', storage);
  return data;
}

/** 假 document（仅 documentElement.lang 被 applyLocale 使用） */
function stubDocument(): { lang?: string } {
  const documentElement: { lang?: string } = {};
  overrideGlobal('document', { documentElement });
  return documentElement;
}

/** 每次重新求值 i18n 模块（store 初始化依赖当时的 localStorage/navigator） */
async function loadI18n(): Promise<I18nModule> {
  vi.resetModules();
  return import('@/lib/i18n');
}

afterEach(() => {
  vi.resetModules();
  restoreGlobals();
});

describe('detectSystemLocale', () => {
  it('zh-Hant / zh-TW / zh-HK / zh-MO → zh-TW，其余 zh-* → zh-CN', async () => {
    const { detectSystemLocale } = await loadI18n();
    const cases: [string, string][] = [
      ['zh-TW', 'zh-TW'],
      ['zh-HK', 'zh-TW'],
      ['zh-MO', 'zh-TW'],
      ['zh-Hant', 'zh-TW'],
      ['zh-Hant-TW', 'zh-TW'],
      ['zh-CN', 'zh-CN'],
      ['zh-SG', 'zh-CN'],
      ['zh-Hans', 'zh-CN'],
      ['zh', 'zh-CN'],
    ];
    for (const [tag, expected] of cases) {
      stubNavigator({ languages: [tag] });
      expect(detectSystemLocale(), `语言标签 ${tag}`).toBe(expected);
    }
  });

  it('en* → en，其它语言按国际回落 → en', async () => {
    const { detectSystemLocale } = await loadI18n();
    stubNavigator({ languages: ['en-US'] });
    expect(detectSystemLocale()).toBe('en');
    stubNavigator({ languages: ['en'] });
    expect(detectSystemLocale()).toBe('en');
    stubNavigator({ languages: ['fr-FR'] });
    expect(detectSystemLocale()).toBe('en');
    stubNavigator({ languages: ['ja-JP'] });
    expect(detectSystemLocale()).toBe('en');
  });

  it('navigator.languages 优先于 navigator.language', async () => {
    const { detectSystemLocale } = await loadI18n();
    stubNavigator({ languages: ['en-US', 'zh-TW'], language: 'zh-TW' });
    expect(detectSystemLocale()).toBe('en');
  });

  it('无 navigator.languages 时用 navigator.language；无 navigator 回落 zh-CN', async () => {
    const { detectSystemLocale } = await loadI18n();
    stubNavigator({ language: 'zh-HK' });
    expect(detectSystemLocale()).toBe('zh-TW');
    stubNavigator({ language: 'en-GB' });
    expect(detectSystemLocale()).toBe('en');
    stubNavigator({});
    expect(detectSystemLocale()).toBe('zh-CN');
    stubNavigator(undefined);
    expect(detectSystemLocale()).toBe('zh-CN');
  });
});

describe('useLocaleStore', () => {
  it('无持久化值：mode=system，locale 跟随系统', async () => {
    stubNavigator({ languages: ['zh-TW'] });
    stubStorage();
    const { useLocaleStore } = await loadI18n();
    expect(useLocaleStore.getState().mode).toBe('system');
    expect(useLocaleStore.getState().locale).toBe('zh-TW');
  });

  it('localStorage 持久化：显式语言直接生效', async () => {
    stubNavigator({ languages: ['zh-TW'] });
    stubStorage({ 'astrlink.locale': 'en' });
    const { useLocaleStore } = await loadI18n();
    expect(useLocaleStore.getState().mode).toBe('en');
    expect(useLocaleStore.getState().locale).toBe('en');
  });

  it('脏值回落 system', async () => {
    stubNavigator({ languages: ['zh-CN'] });
    stubStorage({ 'astrlink.locale': 'fr-FR' });
    const { useLocaleStore } = await loadI18n();
    expect(useLocaleStore.getState().mode).toBe('system');
    expect(useLocaleStore.getState().locale).toBe('zh-CN');
  });

  it('setMode 持久化并同步 locale 与 <html lang>', async () => {
    stubNavigator({ languages: ['zh-TW'] });
    const storage = stubStorage();
    const documentElement = stubDocument();
    const { useLocaleStore } = await loadI18n();

    useLocaleStore.getState().setMode('en');
    expect(useLocaleStore.getState().mode).toBe('en');
    expect(useLocaleStore.getState().locale).toBe('en');
    expect(documentElement.lang).toBe('en');
    expect(storage.get('astrlink.locale')).toBe('en');

    // 回到 system：locale 按系统解析，html lang 同步
    useLocaleStore.getState().setMode('system');
    expect(useLocaleStore.getState().mode).toBe('system');
    expect(useLocaleStore.getState().locale).toBe('zh-TW');
    expect(documentElement.lang).toBe('zh-TW');
    expect(storage.get('astrlink.locale')).toBe('system');
  });

  it('resetToSystem 仅复位内存态，不写 localStorage', async () => {
    stubNavigator({ languages: ['en-US'] });
    const storage = stubStorage({ 'astrlink.locale': 'zh-TW' });
    const { useLocaleStore } = await loadI18n();
    expect(useLocaleStore.getState().mode).toBe('zh-TW');

    useLocaleStore.getState().setMode('en');
    expect(storage.get('astrlink.locale')).toBe('en');

    useLocaleStore.getState().resetToSystem();
    expect(useLocaleStore.getState().mode).toBe('system');
    expect(useLocaleStore.getState().locale).toBe('en');
    // 未重写存储：仍保留切换时的值，由重置应用统一 removeItem
    expect(storage.get('astrlink.locale')).toBe('en');
  });
});

describe('t / translate', () => {
  it('en 命中、缺失回落中文 key、{name} 插值与函数值单复数', async () => {
    stubNavigator({ languages: ['en-US'] });
    stubStorage();
    const { t, useLocaleStore } = await loadI18n();
    useLocaleStore.setState({ mode: 'en', locale: 'en' });

    expect(t('消息')).toBe('Messages');
    expect(t('动态')).toBe('Posts');
    expect(t('通讯录')).toBe('Contacts');
    expect(t('联系人')).toBe('Contacts');
    expect(t('实例')).toBe('Instances');
    expect(t('设置分类')).toBe('Settings categories');
    expect(t('{label}（有新版本）', { label: 'Settings' })).toBe('Settings (update available)');
    expect(t('{count} 名成员', { count: 1 })).toBe('1 member');
    expect(t('{count} 名成员', { count: 2 })).toBe('2 members');

    // 未收录文案回落中文原文（占位符仍替换）
    expect(t('未收录的文案')).toBe('未收录的文案');
    expect(t('{name} 未收录', { name: 'AstrLink' })).toBe('AstrLink 未收录');
  });

  it('zh-TW 命中、缺失回落中文 key 与占位符替换', async () => {
    stubNavigator({ languages: ['zh-TW'] });
    stubStorage();
    const { t, useLocaleStore } = await loadI18n();
    useLocaleStore.setState({ mode: 'zh-TW', locale: 'zh-TW' });

    expect(t('消息')).toBe('訊息');
    expect(t('设置')).toBe('設定');
    expect(t('跟随系统')).toBe('跟隨系統');
    expect(t('{label}（后续里程碑开放）', { label: '動態' })).toBe('動態（後續里程碑開放）');
    expect(t('未收录的文案')).toBe('未收录的文案');
  });
});

describe('initLocale', () => {
  it('应用 <html lang>、幂等监听、system 模式跟随 languagechange', async () => {
    stubNavigator({ languages: ['en-US'] });
    stubStorage();
    const documentElement = stubDocument();
    const listeners: (() => void)[] = [];
    overrideGlobal('window', {
      addEventListener: (type: string, handler: () => void) => {
        if (type === 'languagechange') listeners.push(handler);
      },
    });

    const { initLocale, useLocaleStore } = await loadI18n();
    initLocale();
    initLocale();
    expect(documentElement.lang).toBe('en');
    expect(listeners).toHaveLength(1);

    // system 模式：系统语言变化后刷新 store 与 <html lang>
    stubNavigator({ languages: ['zh-TW'] });
    listeners[0]();
    expect(useLocaleStore.getState().locale).toBe('zh-TW');
    expect(documentElement.lang).toBe('zh-TW');

    // 显式模式：忽略系统语言变化
    useLocaleStore.getState().setMode('zh-CN');
    stubNavigator({ languages: ['zh-HK'] });
    listeners[0]();
    expect(useLocaleStore.getState().locale).toBe('zh-CN');
    expect(documentElement.lang).toBe('zh-CN');
  });
});
