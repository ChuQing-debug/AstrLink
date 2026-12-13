/**
 * 群「添加成员」候选选择（纯函数，UI 与单测共用）：
 * 数据源 = 联系人页同一份聚合联系人（contactStore.friends / contacts 库）。
 *
 * 2026-12-03 用户拍板口径（第二次修订）：
 * - 保留本群所属实例的内置实例好友（origin='instance'；V9 起 userId 即该实例机器人派生 ID）——
 *   用户要求它出现在可勾选列表并可加入群；其它实例的内置好友不显示（群归属实例唯一）；
 *   该 ID 同时属于「机器人账号」排除集，故必须按 origin 优先放行；
 * - 排除机器人账号（实例内部 id 派生的数字 ID + 旧 botSelfId 配置值）；
 * - 排除用户本人虚拟身份（selfId）与已在群内的成员（memberIds）；
 * - 其余手动好友与 stranger 条目保留（跨实例聚合，调用方展示来源实例徽标）。
 */
import { PERSONA_PEER_ID } from '@/services/contacts';
import { deriveBotSelfId } from '@/services/utils';
import type { Contact, InstanceConfig } from '@/types';

export interface GroupMemberCandidateOptions {
  /** 群所属实例 id（内置实例好友只显示该实例的那一条） */
  groupInstanceId: string;
  /** 用户本人虚拟身份账号 ID（可选；未配置时不做排除） */
  selfId?: string;
  /** 当前群已在群内的成员 userId 集合 */
  memberIds: ReadonlySet<string>;
}

/** 选择可加入群的候选联系人（保持入参顺序；不修改入参） */
export function selectGroupMemberCandidates(
  friends: readonly Contact[],
  instances: readonly InstanceConfig[],
  options: GroupMemberCandidateOptions,
): Contact[] {
  const exclusions = [options.selfId, PERSONA_PEER_ID].filter((x): x is string => Boolean(x));
  // 机器人账号：派生值恒保留；旧 botSelfId 配置值兼容
  const botSelfIds = new Set<string>();
  for (const inst of instances) {
    if (inst.botSelfId) botSelfIds.add(inst.botSelfId);
    botSelfIds.add(deriveBotSelfId(inst.id, exclusions));
  }
  return friends.filter((friend) => {
    if (friend.origin === 'instance') {
      // 内置实例好友：仅本群所属实例的那一条可加入（V9 起 userId 即本实例机器人派生 ID，
      // 因此不受下方「机器人账号」排除影响）
      if (friend.instanceId !== options.groupInstanceId) return false;
      return friend.userId !== options.selfId && !options.memberIds.has(friend.userId);
    }
    if (friend.userId === PERSONA_PEER_ID) {
      // 历史手动 persona 脏行不进入候选
      return false;
    }
    return (
      !botSelfIds.has(friend.userId) &&
      friend.userId !== options.selfId &&
      !options.memberIds.has(friend.userId)
    );
  });
}
