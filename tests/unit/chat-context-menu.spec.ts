/**
 * 聊天页右键菜单纯逻辑单测：
 * - isMessageQuoteable：仅当消息具备 OneBot message_id 且未撤回时可引用；
 * - isInstanceBotMessage：群聊接收消息发送者是否为本实例机器人（@TA / 拉起私聊入口判定）。
 */
import { describe, expect, it } from 'vitest';

import { isInstanceBotMessage, isMessageQuoteable } from '@/lib/chat-context-menu';
import { instanceFriendId, PERSONA_PEER_ID } from '@/services/contacts';
import type { Message } from '@/types';

describe('isMessageQuoteable（右键菜单「引用」可用性）', () => {
  it('有 messageId 且未撤回 → 可引用', () => {
    expect(isMessageQuoteable({ messageId: '1000001' })).toBe(true);
  });

  it('无 messageId / 空串 → 不可引用', () => {
    expect(isMessageQuoteable({})).toBe(false);
    expect(isMessageQuoteable({ messageId: '' })).toBe(false);
  });

  it('已撤回消息即使有 messageId → 不可引用', () => {
    expect(isMessageQuoteable({ messageId: '1000001', recalled: true })).toBe(false);
    expect(isMessageQuoteable({ recalled: true })).toBe(false);
  });
});

const SELF_QQ = '100001';
const INSTANCE_A = 'inst-bot-a';
const INSTANCE_B = 'inst-bot-b';
const BOT_A = instanceFriendId(INSTANCE_A, SELF_QQ);
const BOT_B = instanceFriendId(INSTANCE_B, SELF_QQ);

function msg(
  direction: Message['direction'],
  instanceId: string,
  userId: string,
): Pick<Message, 'direction' | 'sender' | 'instanceId'> {
  return {
    direction,
    instanceId,
    sender: { userId, nickname: '机器人' },
  };
}

describe('isInstanceBotMessage（群聊机器人头像右键菜单入口）', () => {
  it('接收方向 + 本实例机器人派生 ID → 命中', () => {
    expect(isInstanceBotMessage(msg('receive', INSTANCE_A, BOT_A), SELF_QQ)).toBe(true);
  });

  it('历史兼容：persona 保留值 10000 也视为机器人', () => {
    expect(isInstanceBotMessage(msg('receive', INSTANCE_A, PERSONA_PEER_ID), SELF_QQ)).toBe(true);
  });

  it('发送方向（自己）即使 sender 是机器人 ID 也不命中', () => {
    expect(isInstanceBotMessage(msg('send', INSTANCE_A, BOT_A), SELF_QQ)).toBe(false);
  });

  it('普通群成员 / 用户身份 / 其它实例机器人 / 跨实例消息 → 不命中', () => {
    expect(isInstanceBotMessage(msg('receive', INSTANCE_A, '20001'), SELF_QQ)).toBe(false);
    expect(isInstanceBotMessage(msg('receive', INSTANCE_A, SELF_QQ), SELF_QQ)).toBe(false);
    // B 的机器人消息落在 A 实例的聚合视图里时（sender=BOT_B 但 instanceId=A）不命中 A 的机器人判定
    expect(isInstanceBotMessage(msg('receive', INSTANCE_A, BOT_B), SELF_QQ)).toBe(false);
    // 同一 BOT_A 在 B 实例下也不算 B 的机器人
    expect(isInstanceBotMessage(msg('receive', INSTANCE_B, BOT_A), SELF_QQ)).toBe(false);
    expect(isInstanceBotMessage(msg('receive', INSTANCE_B, BOT_B), SELF_QQ)).toBe(true);
  });

  it('未提供虚拟身份账号时按无排除集派生（与连接层首次未配置身份口径一致）', () => {
    const botNoIdentity = instanceFriendId(INSTANCE_A);
    expect(isInstanceBotMessage(msg('receive', INSTANCE_A, botNoIdentity), undefined)).toBe(true);
    expect(isInstanceBotMessage(msg('receive', INSTANCE_A, '20001'), undefined)).toBe(false);
  });
});
