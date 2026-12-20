/**
 * 聊天页右键菜单纯逻辑单测：
 * - isMessageQuoteable：仅当消息具备 OneBot message_id 且未撤回时可引用；
 * - 会话隐藏键（lib/context-menu 后续项）：本文件覆盖引用判定锚点。
 */
import { describe, expect, it } from 'vitest';

import { isMessageQuoteable } from '@/lib/chat-context-menu';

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
