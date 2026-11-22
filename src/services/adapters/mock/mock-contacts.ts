/**
 * MockContactService：内存好友/群/群成员与虚拟身份（全部为假数据，重启即空）。
 * M3a 写路径与 Tauri 适配器同契约同语义（校验/分配器为共享纯函数）：
 * - persona 好友不落 world.friends：listFriends 头部合成（恒在、置顶、不可删）；
 * - 好友 upsert → 注入的 MockSessionService 完成会话 ensure 与标题联动（操作 world.sessions）；
 * - 群成员昵称随好友改名联动（群名片 card 为群维度独立资料，不联动）；
 * - 校验失败一律抛 Error（消息含原因），绝不改内存世界。
 *
 * INC-1 v0.3.0（与 Tauri 适配器 V5 origin/dirty 语义逐条对齐）：upsertFriend 的 avatarPath
 * 三态（undefined=保留 / null=清除 / string=设置）；新增态落 origin 缺省 manual、dirty 缺省
 * false；编辑态 dirty 经共享 computeDirtyOnEdit 计算（输入值忽略）；实例 profile 同步见
 * applyInstanceProfileToFriends（世界种子数据不带 origin/dirty 键，默认 manual 不参与同步）。
 */
import type { IContactService, UpsertFriendInput, UpsertGroupInput } from '@/services/contacts';
import { DEFAULT_GROUP_MAX_MEMBERS, PERSONA_NICKNAME, PERSONA_PEER_ID, allocateVirtualContactId, computeDirtyOnEdit, validateVirtualContactId } from '@/services/contacts';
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
    // 轻绑定（2026-11-22 拍板）：friend + stranger 一并返回；排序 friend 前 stranger 后，
    // 各自按 userId 升序（与 Tauri 适配器 SQL 排序同口径）
    const byId = (a: Contact, b: Contact) => (a.userId > b.userId ? 1 : a.userId < b.userId ? -1 : 0);
    const friends = this.world.friends
      .filter((f) => f.instanceId === instanceId)
      .sort(byId)
      .map((f) => ({ ...f, kind: 'friend' as const }));
    const strangers = this.world.strangers
      .filter((s) => s.instanceId === instanceId)
      .sort(byId)
      .map((s) => ({ ...s, kind: 'stranger' as const }));
    // persona 好友不落库：头部合成条目（恒在、置顶、不可删；get_friend_list 与联系人页共用口径）
    const persona: Contact = {
      instanceId,
      userId: PERSONA_PEER_ID,
      nickname: PERSONA_NICKNAME,
      remark: PERSONA_NICKNAME,
      kind: 'friend',
    };
    return [persona, ...friends, ...strangers];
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

    // 不接受把 stranger 升级好友（M3a 最小化，不做"加为好友"）：与已登记陌生人撞号即拒绝，
    // 避免 friend/stranger 双条目并存在联系人页重复展示同一账号
    if (this.world.strangers.some((s) => s.instanceId === instanceId && s.userId === userId)) {
      throw new Error(`账号 ID ${userId} 已登记为陌生人，暂不支持转为好友`);
    }

    const existing = this.world.friends.find((f) => f.instanceId === instanceId && f.userId === userId);
    if (existing) {
      // 编辑态：先取库中旧昵称供 dirty 计算（对象直改会覆盖原值，必须先捕获）
      const prevNickname = existing.nickname;
      existing.nickname = nickname;
      existing.remark = remark;
      // avatarPath 三态：undefined=保留原值（不清头像）；string=设置；null=清除（置空）
      if (input.avatarPath !== undefined) {
        if (input.avatarPath === null) delete existing.avatarPath;
        else existing.avatarPath = input.avatarPath;
      }
      // 编辑态 dirty 计算（服务层单点 computeDirtyOnEdit，双适配器同规则；输入值忽略）：
      // 改昵称、设头像、清头像任一命中即置真，仅改备注不变，已 dirty 恒保持。
      // 形状口径与新增态一致：false 不落键（delete），true 落键——与 Tauri rowToFriend 收敛
      const dirtyNext = computeDirtyOnEdit(
        existing.dirty === true,
        prevNickname,
        nickname,
        input.avatarPath !== undefined,
      );
      if (dirtyNext) existing.dirty = true;
      else delete existing.dirty;
      // origin 创建后不可变（编辑态不触碰）
    } else {
      // 新增态：origin 落 input.origin 缺省 manual、dirty 落 input.dirty 缺省 false；
      // 缺省语义不落键（与 Tauri rowToFriend 收敛口径一致，旧调用方零感知）
      this.world.friends.push({
        instanceId,
        userId,
        nickname,
        remark,
        ...(input.avatarPath === undefined || input.avatarPath === null ? {} : { avatarPath: input.avatarPath }),
        ...(input.origin === 'instance' ? { origin: 'instance' as const } : {}),
        ...(input.dirty === true ? { dirty: true } : {}),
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
      await this.session.ensureSession(instanceId, 'private', userId, displayName);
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
    // friend/stranger 均可删（轻绑定：陌生人条目同样对联系人页可见、可移除）
    this.world.strangers = this.world.strangers.filter(
      (s) => !(s.instanceId === instanceId && s.userId === userId),
    );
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
      // 成员资料解析（跨实例聚合，2026-11-22 拍板）：优先群所在实例的好友表，查不到再跨实例
      // 查询（任一实例命中即用其资料）；仍查不到用 `用户{userId}` 兜底
      const friend =
        this.world.friends.find((f) => f.instanceId === instanceId && f.userId === userId) ??
        this.world.friends.find((f) => f.userId === userId);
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

  /**
   * 实例 profile 同步（契约见 @/services/contacts；与 Tauri 适配器逐条对齐）：仅覆盖本实例
   * origin='instance' 且 dirty!==true 的好友（世界种子数据不带 origin 键，默认 manual 永不参与；
   * persona 为合成条目不在 world.friends，结构上不可达）。name/avatar_file 全量覆盖
   * （avatarPath=null 即清空头像）；dirty/origin 不动，保持幂等；逐好友联动群成员昵称
   * 与 syncSessionTitle（remark||新昵称，无会话跳过）。
   */
  async applyInstanceProfileToFriends(instanceId: string, profile: { nickname: string; avatarPath: string | null }): Promise<void> {
    const targets = this.world.friends.filter(
      (f) => f.instanceId === instanceId && f.origin === 'instance' && f.dirty !== true,
    );
    for (const friend of targets) {
      friend.nickname = profile.nickname;
      if (profile.avatarPath === null) delete friend.avatarPath;
      else friend.avatarPath = profile.avatarPath;
      // 群成员昵称联动（card 为群名片，群维度独立资料不联动）
      for (const member of this.world.members) {
        if (member.instanceId === instanceId && member.userId === friend.userId) member.nickname = profile.nickname;
      }
      // 会话标题联动（remark||新昵称）；无会话返回 false 即跳过
      this.session.syncSessionTitle(instanceId, 'private', friend.userId, friend.remark || profile.nickname);
    }
  }

  // ---------------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------------

  /** 保留 ID 清单：persona（恒在）+ 虚拟身份 selfId（mock 世界身份恒已配置） */
  private reservedIds(): string[] {
    const self = this.world.identity?.qqNumber;
    return self ? [PERSONA_PEER_ID, self] : [PERSONA_PEER_ID];
  }

  /**
   * 已占用 ID 集合（好友 + 陌生人 + 群，全库查重口径）。陌生人一并计入：好友与陌生人同属
   * "人"的展示命名空间，upsertFriend 拒绝与 stranger 撞号，自动分配必须避开（2026-11-22）。
   */
  private occupiedIds(instanceId: string): Set<string> {
    const ids = new Set<string>();
    for (const f of this.world.friends) if (f.instanceId === instanceId) ids.add(f.userId);
    for (const s of this.world.strangers) if (s.instanceId === instanceId) ids.add(s.userId);
    for (const g of this.world.groups) if (g.instanceId === instanceId) ids.add(g.groupId);
    return ids;
  }
}
