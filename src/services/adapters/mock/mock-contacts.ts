/**
 * MockContactService：内存好友/群/群成员与虚拟身份（全部为假数据，重启即空）。
 * M3a 写路径与 Tauri 适配器同契约同语义（校验/分配器为共享纯函数）：
 * - persona 好友不落 world.friends：listFriends 头部合成（恒在、置顶、不可删）；
 * - 好友 upsert → 注入的 MockSessionService 完成会话 ensure 与标题联动（操作 world.sessions）；
 * - 群成员昵称随好友改名联动（群名片 card 为群维度独立资料，不联动）；
 * - 校验失败一律抛 Error（消息含原因），绝不改内存世界。
 */
import type { IContactService, UpsertFriendInput, UpsertGroupInput } from '@/services/contacts';
import { DEFAULT_GROUP_MAX_MEMBERS, PERSONA_NICKNAME, PERSONA_PEER_ID, allocateVirtualContactId, validateVirtualContactId } from '@/services/contacts';
import type { Contact, Group, GroupMember, VirtualIdentity } from '@/types';
import { isValidOneBotId } from '@/services/utils';
import type { MockSessionService } from './mock-session';
import type { MockWorld } from './world';

/** Mock 联系人服务 */
export class MockContactService implements IContactService {
  private world: MockWorld;
  /** 会话服务（依赖注入：好友 upsert 的会话 ensure 与标题联动；不反向依赖连接层） */
  private session: MockSessionService;

  constructor(world: MockWorld, session: MockSessionService) {
    this.world = world;
    this.session = session;
  }

  async listFriends(instanceId: string): Promise<Contact[]> {
    const friends = this.world.friends.filter((f) => f.instanceId === instanceId).map((f) => ({ ...f }));
    // persona 好友不落库：头部合成条目（恒在、置顶、不可删；get_friend_list 与联系人页共用口径）
    const persona: Contact = { instanceId, userId: PERSONA_PEER_ID, nickname: PERSONA_NICKNAME, remark: PERSONA_NICKNAME };
    return [persona, ...friends];
  }

  async listGroups(instanceId: string): Promise<Group[]> {
    return this.world.groups
      .filter((g) => g.instanceId === instanceId)
      .map((g) => ({
        ...g,
        // memberCount 实时计数（与 Tauri 数据层口径一致）；max 协议兼容缺省
        memberCount: this.world.members.filter((m) => m.instanceId === g.instanceId && m.groupId === g.groupId).length,
        maxMemberCount: g.maxMemberCount ?? DEFAULT_GROUP_MAX_MEMBERS,
      }));
  }

  async listGroupMembers(instanceId: string, groupId: string): Promise<GroupMember[]> {
    return this.world.members
      .filter((m) => m.instanceId === instanceId && m.groupId === groupId)
      .map((m) => ({ ...m }));
  }

  async findGroupMember(instanceId: string, userId: string): Promise<GroupMember | null> {
    // 防御（S-1）：非法 ID 直接按不存在处置
    if (!isValidOneBotId(userId)) return null;
    const member = this.world.members.find((m) => m.instanceId === instanceId && m.userId === userId);
    return member ? { ...member } : null;
  }

  async getVirtualIdentity(): Promise<VirtualIdentity | null> {
    return { ...this.world.identity };
  }

  async saveVirtualIdentity(v: VirtualIdentity): Promise<void> {
    this.world.identity = { ...v };
    // 同步群成员列表里本人的资料（mock 世界一致性）
    const self = this.world.members.find((m) => m.userId === v.qqNumber);
    if (self) {
      self.nickname = v.nickname;
      if (!self.card) self.card = v.nickname;
    }
  }

  // ---------------------------------------------------------------------------
  // M3a 写路径（校验失败一律抛 Error，绝不改内存世界）
  // ---------------------------------------------------------------------------

  async upsertFriend(instanceId: string, input: UpsertFriendInput): Promise<Contact> {
    const nickname = (input.nickname ?? '').trim();
    if (!nickname) throw new Error('昵称不能为空');
    const remark = (input.remark ?? '').trim();

    // ID 解析：自定义 → 统一校验（形态 + 保留值，S-1）；缺省 → 自动分配（好友/群全库查重）
    const reserved = this.reservedIds();
    let userId: string;
    if (input.userId !== undefined) {
      const custom = input.userId.trim();
      const invalid = validateVirtualContactId(custom, reserved);
      if (invalid) throw new Error(invalid);
      userId = custom;
    } else {
      userId = allocateVirtualContactId((id) => this.occupiedIds(instanceId).has(id), reserved);
    }

    const existing = this.world.friends.find((f) => f.instanceId === instanceId && f.userId === userId);
    if (existing) {
      existing.nickname = nickname;
      existing.remark = remark;
      // avatarPath 未传时保留原值（改名/备注更新不应清掉已设置的头像）
      if (input.avatarPath !== undefined) existing.avatarPath = input.avatarPath;
    } else {
      this.world.friends.push({
        instanceId,
        userId,
        nickname,
        remark,
        ...(input.avatarPath !== undefined ? { avatarPath: input.avatarPath } : {}),
      });
    }

    // 群成员昵称联动（card 为群名片，群维度独立资料不随好友资料变化）
    for (const member of this.world.members) {
      if (member.instanceId === instanceId && member.userId === userId) member.nickname = nickname;
    }

    // 会话联动：已有私聊会话 → 标题刷新；新好友无会话 → 自动 ensure（列表立即出现）
    const displayName = remark || nickname;
    const synced = this.session.syncSessionTitle(instanceId, 'private', userId, displayName);
    if (!synced && !existing) {
      this.session.ensureSession(instanceId, 'private', userId, displayName);
    }
    const saved = this.world.friends.find((f) => f.instanceId === instanceId && f.userId === userId)!;
    return { ...saved };
  }

  async deleteFriend(instanceId: string, userId: string): Promise<void> {
    // persona 好友是 AstrBot 展示条目（连接层 get_friend_list 恒在），不可删除
    if (userId === PERSONA_PEER_ID) throw new Error('AstrBot 为内置联系人，不可删除');
    if (!isValidOneBotId(userId)) throw new Error(`账号 ID 必须为 1-20 位纯数字：${userId}`);
    const idx = this.world.friends.findIndex((f) => f.instanceId === instanceId && f.userId === userId);
    if (idx >= 0) this.world.friends.splice(idx, 1);
    // 决策 #22：仅移除联系人条目，会话与历史保留（不动 world.sessions/messages）
  }

  async upsertGroup(instanceId: string, input: UpsertGroupInput): Promise<Group> {
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('群名称不能为空');

    const reserved = this.reservedIds();
    let groupId: string;
    if (input.groupId !== undefined) {
      const custom = input.groupId.trim();
      const invalid = validateVirtualContactId(custom, reserved);
      if (invalid) throw new Error(invalid);
      groupId = custom;
    } else {
      groupId = allocateVirtualContactId((id) => this.occupiedIds(instanceId).has(id), reserved);
    }

    const existing = this.world.groups.find((g) => g.instanceId === instanceId && g.groupId === groupId);
    if (existing) {
      existing.name = name;
    } else {
      this.world.groups.push({ instanceId, groupId, name });
    }
    // M3a 群不建会话（决策 #22）；memberCount 实时计数回填展示
    const memberCount = this.world.members.filter((m) => m.instanceId === instanceId && m.groupId === groupId).length;
    return { instanceId, groupId, name, memberCount, maxMemberCount: DEFAULT_GROUP_MAX_MEMBERS };
  }

  async deleteGroup(instanceId: string, groupId: string): Promise<void> {
    if (!isValidOneBotId(groupId)) throw new Error(`群号必须为 1-20 位纯数字：${groupId}`);
    const gIdx = this.world.groups.findIndex((g) => g.instanceId === instanceId && g.groupId === groupId);
    if (gIdx >= 0) this.world.groups.splice(gIdx, 1);
    // 成员关系随群删除（会话与历史保留，决策 #22）
    this.world.members = this.world.members.filter((m) => !(m.instanceId === instanceId && m.groupId === groupId));
  }

  async addGroupMembers(instanceId: string, groupId: string, userIds: string[]): Promise<void> {
    if (!isValidOneBotId(groupId)) throw new Error(`群号必须为 1-20 位纯数字：${groupId}`);
    // 群必须已存在（联系人页 CRUD 语义：不隐式建群）
    if (!this.world.groups.some((g) => g.instanceId === instanceId && g.groupId === groupId)) {
      throw new Error(`群不存在：${groupId}`);
    }
    // 去重 + 逐个校验（非法/保留 ID 绝不进世界；persona 非群成员，selfId 允许——本人可在群内）
    const unique = [...new Set(userIds.map((u) => (u ?? '').trim()).filter((u) => u.length > 0))];
    for (const userId of unique) {
      if (!isValidOneBotId(userId)) throw new Error(`成员账号 ID 必须为 1-20 位纯数字：${userId}`);
      if (userId === PERSONA_PEER_ID) throw new Error(`账号 ID ${PERSONA_PEER_ID} 为系统保留值，不可加入群`);
    }
    for (const userId of unique) {
      // 成员资料从好友表解析（remark||nickname 显示口径）；查不到的用 `用户{userId}` 兜底
      const friend = this.world.friends.find((f) => f.instanceId === instanceId && f.userId === userId);
      const nickname = friend ? friend.remark || friend.nickname : `用户${userId}`;
      const existing = this.world.members.find((m) => m.instanceId === instanceId && m.groupId === groupId && m.userId === userId);
      if (existing) {
        existing.nickname = nickname;
      } else {
        this.world.members.push({ instanceId, groupId, userId, nickname, card: '', role: 'member' });
      }
    }
  }

  async removeGroupMember(instanceId: string, groupId: string, userId: string): Promise<void> {
    if (!isValidOneBotId(groupId)) throw new Error(`群号必须为 1-20 位纯数字：${groupId}`);
    if (!isValidOneBotId(userId)) throw new Error(`成员账号 ID 必须为 1-20 位纯数字：${userId}`);
    if (!this.world.groups.some((g) => g.instanceId === instanceId && g.groupId === groupId)) {
      throw new Error(`群不存在：${groupId}`);
    }
    // 成员不在群内为幂等无操作
    this.world.members = this.world.members.filter(
      (m) => !(m.instanceId === instanceId && m.groupId === groupId && m.userId === userId),
    );
  }

  async resolveContactName(instanceId: string, userId: string): Promise<string | null> {
    // 非法/未知 ID 返回 null（连接层与 UI 显示共用；调用方回落默认展示）
    if (!isValidOneBotId(userId)) return null;
    const friend = this.world.friends.find((f) => f.instanceId === instanceId && f.userId === userId);
    if (!friend) return null;
    return friend.remark || friend.nickname || null;
  }

  async upsertStranger(instanceId: string, userId: string, nickname: string): Promise<string> {
    // 零报错兜底语义：非法 ID 静默跳过不进世界（调用方已先行 parseOneBotIdParam 校验）
    if (!isValidOneBotId(userId)) return nickname;
    const existing = this.world.strangers.find((s) => s.instanceId === instanceId && s.userId === userId);
    // 已登记沿用原名（不覆盖）；否则登记后返回传入昵称
    if (existing && existing.nickname) return existing.nickname;
    if (!existing) this.world.strangers.push({ instanceId, userId, nickname, remark: '' });
    return nickname;
  }

  // ---------------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------------

  /** 保留 ID 清单：persona（恒在）+ 虚拟身份 selfId（mock 世界身份恒已配置） */
  private reservedIds(): string[] {
    const self = this.world.identity?.qqNumber;
    return self ? [PERSONA_PEER_ID, self] : [PERSONA_PEER_ID];
  }

  /** 已占用 ID 集合（好友 + 群，全库查重口径；跨 kind 不冲突——按 kind 分命名空间） */
  private occupiedIds(instanceId: string): Set<string> {
    const ids = new Set<string>();
    for (const f of this.world.friends) if (f.instanceId === instanceId) ids.add(f.userId);
    for (const g of this.world.groups) if (g.instanceId === instanceId) ids.add(g.groupId);
    return ids;
  }
}
