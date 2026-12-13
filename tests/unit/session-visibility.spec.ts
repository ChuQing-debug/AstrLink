/**
 * 群会话在消息列表的可见性单测（2026-12-14 修订：原 nonSelfMemberCount > 1 放宽）。
 * 缺陷背景：用户建群后只加了本实例机器人（旧候选口径只能加本实例机器人）→ 不含本人的成员数=1，
 * 原阈值把整组隐藏，消息页看不到群、进不去群聊。
 * 现规则：当前选中 / 有聊天历史 / 不含本人成员数 ≥ 1 任一成立即显示；空群（0 成员且无历史）不占位。
 */
import { describe, expect, it } from 'vitest';

import { isGroupSessionVisible } from '@/lib/session-visibility';

describe('isGroupSessionVisible', () => {
  it('本人 + 1 个机器人/好友（nonSelf=1）→ 可见（原 >1 阈值下被隐藏的回归锚点）', () => {
    expect(isGroupSessionVisible({ nonSelfMemberCount: 1 }, { hasHistory: false, active: false })).toBe(true);
  });

  it('多成员群（nonSelf≥2）→ 可见', () => {
    expect(isGroupSessionVisible({ nonSelfMemberCount: 2 }, { hasHistory: false, active: false })).toBe(true);
  });

  it('空群（nonSelf=0，无历史、非选中）→ 不占位', () => {
    expect(isGroupSessionVisible({ nonSelfMemberCount: 0 }, { hasHistory: false, active: false })).toBe(false);
  });

  it('群条目缺失（成员表未加载/联系人被清）但有历史 → 可见（历史保留语义）', () => {
    expect(isGroupSessionVisible(undefined, { hasHistory: true, active: false })).toBe(true);
    expect(isGroupSessionVisible(null, { hasHistory: false, active: false })).toBe(false);
  });

  it('空群但当前选中 → 可见（避免点进来又消失）', () => {
    expect(isGroupSessionVisible({ nonSelfMemberCount: 0 }, { hasHistory: false, active: true })).toBe(true);
  });
});
