/**
 * 群「添加成员」候选选择（纯函数，UI 与单测共用）：
 * 数据源 = 联系人页同一份聚合联系人（contactStore.friends / contacts 库）。
 *
 * 2026-12-03 用户拍板口径（第二次修订）；2026-12-14 V9 放宽：
 * - 保留内置实例好友（origin='instance'，机器人自己）——用户要求它出现在可勾选列表并可加入群；
 *   V9 起每个实例的内置好友 userId 是该实例机器人派生 ID（互不同号），不再有「10000 同号无法
 *   区分来源实例」的歧义，故**各实例的内置好友均可作为候选**（行上带来源实例徽标）；
 *   旧口径「仅本群所属实例那一条」会让用户只能加本实例机器人，群很难凑出成员；
 * - 该 ID 同时属于「机器人账号」排除集，故内置条目必须按 origin 优先放行；
 * - 排除机器人账号作为普通好友出现（实例内部 id 派生的数字 ID + 旧 botSelfId 配置值）；
 * - 排除用户本人虚拟身份（selfId）与已在群内的成员（memberIds）；
 * - 其余手动好友与 stranger 条目保留（跨实例聚合，调用方展示来源实例徽标）。
 */
import { PERSONA_PEER_ID } from '@/services/contacts';
import { deriveBotSelfId } from '@/services/utils';
import type { Contact, InstanceConfig } from '@/types';

export interface GroupMemberCandidateOptions {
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
      // 内置实例好友（机器人自己）：V9 起 userId 即该实例机器人派生 ID，各实例可区分 →
      // 全部实例均可作为候选；不受下方「机器人账号」排除影响，仅按本人/已在群过滤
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
