/**
 * English dictionary: keys are the Simplified Chinese source copy.
 * Sentence case for UI text; proper nouns (AstrLink / AstrBot / OneBot /
 * WebSocket / WS / AGPL-3.0) stay untranslated. Counted nouns use functions
 * instead of a plural-rule library.
 */
import type { Dictionary } from './types';

export const en: Dictionary = {
  // Main navigation
  消息: 'Messages',
  动态流: 'Feed',
  联系人: 'Contacts',
  实例: 'Instances',
  设置: 'Settings',
  主导航: 'Main navigation',
  '{label}（后续里程碑开放）': '{label} (coming in a later milestone)',
  '{label}（有新版本）': '{label} (update available)',
  个人资料: 'Profile',
  配置虚拟身份: 'Set up virtual identity',

  // Settings shell
  通用: 'General',
  数据: 'Data',
  关于: 'About',
  '外观、语言与消息偏好': 'Appearance, language, and message preferences',
  本地数据清理与重置: 'Local data cleanup and reset',
  更新与版本信息: 'Updates and version information',
  '应用设置：通用、数据与关于': 'App settings: General, Data, and About',
  关闭设置: 'Close settings',
  设置分类: 'Settings categories',

  // General settings
  外观: 'Appearance',
  '深浅色跟随主题 token，切换即时生效': 'Light and dark follow the theme tokens and apply instantly',
  主题模式: 'Theme mode',
  浅色: 'Light',
  深色: 'Dark',
  跟随系统: 'System',
  语言: 'Language',
  界面显示语言: 'Interface display language',
  界面语言: 'Interface language',
  输出模式: 'Output mode',
  '默认 = 消息到达后直接完整显示；流式 = 新到达的接收消息逐字显示':
    'Default = show messages in full as soon as they arrive; Streaming = type out new received messages character by character',
  默认: 'Default',
  流式: 'Streaming',
  通信传输模式: 'Transport mode',
  '与 AstrBot 的消息通道': 'Message channel with AstrBot',
  'OneBot v11 反向 WS；当前唯一传输方式': 'OneBot v11 reverse WS; the only transport currently supported',
  只读: 'Read-only',

  // About
  'AstrLink 是一个为 AstrBot 提供可视化对话界面的桌面客户端，让你在一个窗口里管理多个实例、联系人与群聊。':
    'AstrLink is a desktop client that gives AstrBot a visual conversation interface, letting you manage multiple instances, contacts, and group chats in one window.',
  '本项目基于 AGPL-3.0 协议开源。': 'This project is open source under the AGPL-3.0 license.',
  版本: 'Version',

  // Counted noun example (reused when more UI copy migrates)
  '{count} 名成员': (vars) => `${vars.count} ${Number(vars.count) === 1 ? 'member' : 'members'}`,
};
