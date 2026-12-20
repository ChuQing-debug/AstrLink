/**
 * 聊天页右键菜单纯逻辑（不依赖 DOM / Tauri，单测直测）：
 * - isMessageQuoteable：消息消息是否可经右键菜单「引用」（有 messageId 且未撤回）；
 */
import type { Message } from '@/types';

/** 消息是否可引用：必须有 OneBot message_id（发送确认后回填）且未被撤回 */
export function isMessageQuoteable(message: Pick<Message, 'messageId' | 'recalled'>): boolean {
  return Boolean(message.messageId) && !message.recalled;
}
