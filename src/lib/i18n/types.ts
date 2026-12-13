/**
 * i18n 公共类型（零依赖）：中文原文作 key（gettext 风格），
 * zh-CN 直接回落到 key，zh-TW / en 查字典。
 */

/** 受支持的界面语言（BCP-47 子集） */
export type Locale = 'zh-CN' | 'zh-TW' | 'en';

/** 语言设置模式：跟随系统或显式指定 */
export type LocaleMode = 'system' | Locale;

/** 文案插值变量（{name} 占位符） */
export type TranslateVars = Record<string, string | number>;

/** 单条翻译：静态字符串，或以变量计算（英文单复数等） */
export type TranslationValue = string | ((vars: TranslateVars) => string);

/** 翻译字典：中文原文作 key */
export type Dictionary = Record<string, TranslationValue>;
