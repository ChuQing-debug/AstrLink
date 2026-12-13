/**
 * 群会话在消息列表的可见性（UI 层派生，服务层/store 不裁剪——轻绑定铁律沿用）。
 *
 * 2026-12-14 修订（原规则：nonSelfMemberCount > 1）：
 * 群成员全部来自本应用联系人库，本应用的群本身是虚拟群（M3a 基座），「本人 + 1 个机器人/好友」
 * 就是可正常对话的群；原阈值把这类群整组隐藏，用户建完群在消息页看不到、进不去群聊。
 * 现规则（满足任一即显示）：
 * - 当前选中（打开态必须可见，避免点进来又消失）；
 * - 已有聊天历史（updatedAt > 0，会话保留语义与决策 #22 一致）；
 * - 不含本人的成员数 ≥ 1（空群——只有本人或成员表尚未加载——不占位，避免建群即出现空壳）。
 */
import type { Group } from '@/types';

/** 群会话可见性判定（纯函数，session-list 消费 + 单测直测） */
export function isGroupSessionVisible(
  group: Pick<Group, 'nonSelfMemberCount'> | null | undefined,
  options: { hasHistory: boolean; active: boolean },
): boolean {
  if (options.active) return true;
  if (options.hasHistory) return true;
  return (group?.nonSelfMemberCount ?? 0) >= 1;
}
