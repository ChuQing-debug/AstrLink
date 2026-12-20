/**
 * 聊天页右键菜单纯逻辑（不依赖 DOM / Tauri，单测直测）：
 * - isMessageQuoteable：消息是否可经右键菜单「引用」（有 messageId 且未撤回）；
 * - isInstanceBotMessage：群聊接收消息的发送者是否为本实例机器人（右键头像 @TA / 拉起私聊）。
 */
import { instanceFriendId, PERSONA_PEER_ID } from '@/services/contacts';
import type { Message } from '@/types';

/** 消息是否可引用：必须有 OneBot message_id（发送确认后回填）且未被撤回 */
export function isMessageQuoteable(message: Pick<Message, 'messageId' | 'recalled'>): boolean {
  return Boolean(message.messageId) && !message.recalled;
}

/**
 * 群聊接收消息的发送者是否为本实例机器人：
 * - 仅接收方向（自己发出的消息不算）；
 * - sender.userId 命中本实例机器人派生 ID（instanceFriendId，与连接层 wire self_id 同源）
 *   或历史兼容的 persona 保留值 '10000'；
 * - 判定只看消息所属实例（message.instanceId）：跨实例聚合群聊里每条消息仍归属各自实例，
 *   因此其它实例机器人发送的消息不会被误判为本实例机器人。
 */
export function isInstanceBotMessage(
  message: Pick<Message, 'direction' | 'sender' | 'instanceId'>,
  identityQq?: string | null,
): boolean {
  if (message.direction !== 'receive') return false;
  return (
    message.sender.userId === instanceFriendId(message.instanceId, identityQq) ||
    message.sender.userId === PERSONA_PEER_ID
  );
}
