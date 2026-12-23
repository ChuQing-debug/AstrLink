/**
 * contactStore：全实例聚合联系人（好友/群）镜像。
 * 对齐 sessionStore 的聚合模型（M4 基准）：列表为全部实例联系人合并视图，每条按 instanceId 归属；
 * 只经 services 读写数据（落库真源在服务层，store 仅为 UI 缓存镜像）。
 * 防串扰铁律：任一实例的联系人刷新只替换"该实例"的条目（loadContacts(instanceId) 合并），
 * 绝不整体重建其他实例条目——其余实例条目的内容与相对顺序均不变；该实例条目锚定原首位置
 * 整块替换（filter+append 会把它漂移到数组末尾，两实例下本地/远端 persona 顺序互换）。
 *
 * 好友列表含每实例一条内置实例好友（origin='instance'，V8 落库：默认跟随实例资料，
 * 用户可自定义昵称/头像并置 dirty 停跟随；联系人页可编辑、不可删除）。
 * 群成员列表不进全局 store（数据量与刷新面大，UI 按需 listGroupMembers 拉取）。
 * 解散群聊（2026-12-14；2026-12-20 收紧）：服务层销毁目标实例与该群号镜像群的联系人、
 * 成员、会话与聊天记录并返回受影响范围；本层按返回值精确清 sessionStore 镜像与重拉。
 */
import { create } from 'zustand';
import { getServices } from '@/services';
import type { DeleteGroupResult, UpsertFriendInput, UpsertGroupInput } from '@/services/contacts';
import type { Contact, Group } from '@/types';
import { useInstanceStore } from './instanceStore';
import { useSessionStore } from './sessionStore';

/** 联系人 store 状态 */
interface ContactStoreState {
  /** 全实例聚合好友列表（含各实例 persona 置头条目） */
  friends: Contact[];
  /** 全实例聚合群列表 */
  groups: Group[];
  /** 是否已完成首次聚合加载 */
  loaded: boolean;
  /**
   * 加载联系人：省略 instanceId 时拉取全部实例并聚合；传入时仅合并该实例条目
   * （fresh 锚定该实例原首位置整块替换，其余实例的列表项内容与相对顺序均不变，
   * 防串实例——与 sessionStore.loadSessions 同语义；顺序锚定见 mergeInstanceEntries）
   */
  loadContacts: (instanceId?: string) => Promise<void>;
  /** 移除指定实例的联系人缓存（实例删除级联后的本地清理，stores/index.ts 组合编排调用） */
  removeInstanceContacts: (instanceId: string) => void;
  /** 清空全部联系人镜像（删除联系人数据/重置应用后调用） */
  clearAllContacts: () => void;
  /** 好友 upsert（校验失败抛中文 Error；服务层联动会话 ensure/标题/群成员昵称） */
  upsertFriend: (instanceId: string, input: UpsertFriendInput) => Promise<Contact>;
  /** 删除好友（内置条目 persona/实例机器人 服务层拒绝） */
  deleteFriend: (instanceId: string, userId: string) => Promise<void>;
  /** 群 upsert（M3a 群不建会话） */
  upsertGroup: (instanceId: string, input: UpsertGroupInput) => Promise<Group>;
  /** 解散群（目标实例 + 该群号镜像群；返回受影响的实例与已删会话 id） */
  deleteGroup: (instanceId: string, groupId: string) => Promise<DeleteGroupResult>;
  /** 群成员批量增（服务层从好友表解析资料；群成员列表不进全局 store） */
  addGroupMembers: (instanceId: string, groupId: string, userIds: string[]) => Promise<void>;
  /** 移除群成员 */
  removeGroupMember: (instanceId: string, groupId: string, userId: string) => Promise<void>;
}

export const useContactStore = create<ContactStoreState>()((set, get) => ({
  friends: [],
  groups: [],
  loaded: false,

  loadContacts: async (instanceId) => {
    if (instanceId === undefined) {
      // 全量聚合：所有实例的联系人合并（单实例缺失/失败不拖垮整体，置空兜底）
      const instances = useInstanceStore.getState().instances;
      const lists = await Promise.all(
        instances.map(async (inst) => {
          try {
            const svc = getServices().contacts;
            return { friends: await svc.listFriends(inst.id), groups: await svc.listGroups(inst.id) };
          } catch (err) {
            console.warn(`[contact] 实例联系人加载失败（instanceId=${inst.id}）`, err);
            return { friends: [] as Contact[], groups: [] as Group[] };
          }
        }),
      );
      set({ friends: lists.flatMap((l) => l.friends), groups: lists.flatMap((l) => l.groups), loaded: true });
      return;
    }
    // 单实例合并：fresh 锚定该实例原首位置整块替换，其余实例条目内容与相对顺序均不变
    // （防串扰；friends/groups 两分支同治，顺序锚定实现见 mergeInstanceEntries）
    const svc = getServices().contacts;
    const [friends, groups] = await Promise.all([svc.listFriends(instanceId), svc.listGroups(instanceId)]);
    set((state) => ({
      friends: mergeInstanceEntries(state.friends, friends, instanceId),
      groups: mergeInstanceEntries(state.groups, groups, instanceId),
      loaded: true,
    }));
  },

  removeInstanceContacts: (instanceId) => {
    set((state) => ({
      friends: state.friends.filter((f) => f.instanceId !== instanceId),
      groups: state.groups.filter((g) => g.instanceId !== instanceId),
    }));
  },

  clearAllContacts: () => {
    set({ friends: [], groups: [], loaded: true });
  },

  upsertFriend: async (instanceId, input) => {
    const saved = await getServices().contacts.upsertFriend(instanceId, input);
    // 镜像同步：按实例重拉合并（persona 头部条目/排序由服务层口径保证）
    await get().loadContacts(instanceId);
    return saved;
  },

  deleteFriend: async (instanceId, userId) => {
    await getServices().contacts.deleteFriend(instanceId, userId);
    await get().loadContacts(instanceId);
  },

  upsertGroup: async (instanceId, input) => {
    const saved = await getServices().contacts.upsertGroup(instanceId, input);
    await get().loadContacts(instanceId);
    // 服务层 upsertGroup 已 ensure 群会话：同步刷新该实例会话镜像，新建/改名群在消息页即时可见
    await useSessionStore.getState().loadSessions(instanceId);
    return saved;
  },

  deleteGroup: async (instanceId, groupId) => {
    // 服务层为唯一真源：返回实际受影响的实例（目标 + 该群号镜像群）与已删会话 id，
    // 按返回值精确清镜像——不得按群号全实例扫（会误清其它实例同群号独立群的缓存）
    const result = await getServices().contacts.deleteGroup(instanceId, groupId);
    await Promise.all(result.instanceIds.map((id) => get().loadContacts(id).catch(() => undefined)));
    useSessionStore.getState().removeSessions(result.sessionIds);
    // 先清镜像再按受影响实例重拉：重拉保证其他位置的聚合顺序仍以真源为准
    await Promise.all(
      result.instanceIds.map((id) => useSessionStore.getState().loadSessions(id).catch(() => undefined)),
    );
    return result;
  },

  addGroupMembers: async (instanceId, groupId, userIds) => {
    await getServices().contacts.addGroupMembers(instanceId, groupId, userIds);
    // 群成员数随增删变化（群列表 memberCount 实时口径），同步聚合镜像
    await get().loadContacts(instanceId);
    // INC-3 D1：服务层已 ensure 群会话，按实例合并刷新会话镜像（其余实例条目原样保留）。
    // 依赖方向 contactStore → sessionStore 无环（sessionStore 不依赖 contactStore；先例
    // sessionStore → connectionStore），故无需上提 stores/index.ts 编排。
    await useSessionStore.getState().loadSessions(instanceId);
  },

  removeGroupMember: async (instanceId, groupId, userId) => {
    await getServices().contacts.removeGroupMember(instanceId, groupId, userId);
    await get().loadContacts(instanceId);
  },
}));

// ---------------------------------------------------------------------------
// 单实例合并（纯函数，loadContacts(instanceId) 的 friends/groups 两分支共用）
// ---------------------------------------------------------------------------

/**
 * 单实例合并（防串扰铁律）：fresh（服务层新列表）整块替换该实例的全部原条目，插入位置锚定
 * 原条目的首个索引——其余实例条目的内容与相对顺序均不变；原无该实例条目时追加尾部。
 * 修复背景（frontend 联调实测缺陷）：旧实现 filter+append 把该实例条目（含 persona 置头条目）
 * 整体漂移到数组末尾，两实例场景下本地/远端 persona 顺序互换。
 */
function mergeInstanceEntries<T extends { instanceId: string }>(current: readonly T[], fresh: readonly T[], instanceId: string): T[] {
  const firstIdx = current.findIndex((item) => item.instanceId === instanceId);
  if (firstIdx < 0) return [...current, ...fresh];
  // firstIdx 为该实例首个出现处 → 其前条目全部属于其他实例且过滤后相对顺序不变，
  // 故过滤后数组中的插入下标仍为 firstIdx（等价于原首位置）
  const next = current.filter((item) => item.instanceId !== instanceId);
  next.splice(firstIdx, 0, ...fresh);
  return next;
}

// ---------------------------------------------------------------------------
// 显示名解析（纯函数，签名风格对齐 lib/session-display.ts 的 resolveSenderDisplay）
// ---------------------------------------------------------------------------

/** 联系人显示解析结果 */
export interface ContactDisplay {
  /** 显示名（remark||nickname） */
  name: string;
  /** 头像本地路径（未设置时缺省，UI 回落首字母占位） */
  avatarSrc?: string;
}

/**
 * 按 (instanceId, userId) 解析联系人显示（给联系人页与消息头像解析器共用）：
 * - 在聚合好友列表（含 persona 条目）中命中 → remark||nickname + 头像；
 * - 未命中返回 null（调用方回落默认展示，如 `用户{userId}`）。
 * 传入列表快照、渲染时解析（不落快照）：改备注/头像后历史展示即时跟随。
 */
export function resolveContactDisplay(ref: { instanceId: string; userId: string }, friends: Contact[]): ContactDisplay | null {
  const friend = friends.find((f) => f.instanceId === ref.instanceId && f.userId === ref.userId);
  if (!friend) return null;
  const name = friend.remark || friend.nickname;
  if (!name) return null;
  return { name, ...(friend.avatarPath ? { avatarSrc: friend.avatarPath } : {}) };
}
