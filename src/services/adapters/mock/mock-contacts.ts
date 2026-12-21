/**
 * MockContactService：内存好友/群/群成员与虚拟身份（全部为假数据，重启即空）。
 * M3a 写路径与 Tauri 适配器同契约同语义（校验/分配器为共享纯函数）：
 * - 内置实例好友（V8/V9）：每个实例在 world.friends 恒有一条 origin='instance' 的内置好友行
 *   （V9 起 userId=该实例机器人派生 ID，多实例互不同号；种子/实例保存时维护），资料默认跟随
 *   实例；用户编辑后 dirty 停跟随；内置条目置顶、不可删除；
 * - 好友 upsert → 注入的 MockSessionService 完成会话 ensure 与标题联动（操作 world.sessions）；
 * - 群成员昵称随好友改名联动（群名片 card 为群维度独立资料，不联动）；
 * - 校验失败一律抛 Error（消息含原因），绝不改内存世界。
 *
 * V8（好友列表绑定实例名单，与 Tauri 适配器语义逐条对齐）：
 * upsertFriend 的 avatarPath 三态（undefined=保留 / null=清除 / string=设置）；内置条目编辑
 * 走 updateInstanceFriend（dirty 经共享 computeDirtyOnEdit + 主会话标题联动）；manual 新增态
 * origin 恒 manual、dirty 恒 false（不落键）。
 *
 * INC-3 v0.4.0（群聊修复，与 Tauri 适配器同契约同语义）：
 * - upsertGroup 后恒 ensure 群会话（type='group'，peer=群号，标题=群名，幂等不覆盖标题）；
 *   编辑态群名变更经 syncSessionTitle 联动刷新；群头像 dataURL 三态同好友先例；
 * - listGroups 返回 avatarPath 与 nonSelfMemberCount（world.members 排除用户虚拟身份 计数，
 *   未配置身份时全员计入）；群会话显示门控（不含本人的成员数 > 1）由 UI 层派生。
 */
import type { DeleteGroupResult, IContactService, UpsertFriendInput, UpsertGroupInput } from '@/services/contacts';
import { DEFAULT_GROUP_MAX_MEMBERS, PERSONA_PEER_ID, allocateVirtualContactId, computeDirtyOnEdit, validateVirtualContactId } from '@/services/contacts';
import type { Contact, Group, GroupMember, VirtualIdentity } from '@/types';
import { deriveBotSelfId, isValidOneBotId } from '@/services/utils';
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
    // 轻绑定（2026-11-22 拍板）：内置实例好友 + friend + stranger 一并返回；排序内置在前、
    // friend 次之、stranger 最后，各自按 userId 升序（与 Tauri 适配器 SQL 排序同口径）
    const byId = (a: Contact, b: Contact) => (a.userId > b.userId ? 1 : a.userId < b.userId ? -1 : 0);
    const builtin = this.world.friends
      .filter((f) => f.instanceId === instanceId && f.origin === 'instance')
      .sort(byId)
      .map((f) => ({ ...f, kind: 'friend' as const }));
    const friends = this.world.friends
      .filter((f) => f.instanceId === instanceId && f.origin !== 'instance')
      .sort(byId)
      .map((f) => ({ ...f, kind: 'friend' as const }));
    const strangers = this.world.strangers
      .filter((s) => s.instanceId === instanceId)
      .sort(byId)
      .map((s) => ({ ...s, kind: 'stranger' as const }));
    // V8：内置实例好友为真实世界条目（每实例一条），不再头部合成
    return [...builtin, ...friends, ...strangers];
  }

  async listGroups(instanceId: string): Promise<Group[]> {    // selfId 取虚拟身份（与 reservedIds 同一惯例）；未配置时按空串——成员 userId 恒非空，
    // `!== ''` 不排除任何行 → 全员计入非本人（与 Tauri listGroups 绑定口径一致）
    const selfId = this.world.identity?.qqNumber ?? '';
    return this.world.groups
      .filter((g) => g.instanceId === instanceId)
      .map((g) => {
        // 镜像群成员视图/计数读源群（与 Tauri 适配器同口径）；无源群回退镜像自身行
        const source = g.mirror ? this.findMirrorSource(g.groupId) : null;
        const memberInstanceId = source ? source.instanceId : g.instanceId;
        const rows = this.world.members.filter((m) => m.instanceId === memberInstanceId && m.groupId === g.groupId);
        const hasSelf = Boolean(selfId) && rows.some((m) => m.userId === selfId);
        return {
          ...g,
          // 2026-12-03：成员数含本人（本人不在 group_members 行时合成 +1；列表/群行/详情同口径）
          memberCount: rows.length + (selfId && !hasSelf ? 1 : 0),
          nonSelfMemberCount: rows.filter((m) => m.userId !== selfId).length,
          maxMemberCount: g.maxMemberCount ?? DEFAULT_GROUP_MAX_MEMBERS,
        };
      });
  }

  /** 群是否存在（含镜像群）；扇出判定用 */
  async hasGroup(instanceId: string, groupId: string): Promise<boolean> {
    return this.world.groups.some((g) => g.instanceId === instanceId && g.groupId === groupId);
  }

  async listGroupMembers(instanceId: string, groupId: string): Promise<GroupMember[]> {
    // 群不存在时恒返回空（删除群后不因虚拟身份合成出幽灵本人行）
    const group = this.world.groups.find((g) => g.instanceId === instanceId && g.groupId === groupId);
    if (!group) return [];
    // 镜像群：成员实体在源群（与 Tauri 适配器同口径）；无源群回退镜像自身行
    const source = group.mirror ? this.findMirrorSource(groupId) : null;
    const memberInstanceId = source ? source.instanceId : instanceId;
    const members = this.world.members
      .filter((m) => m.instanceId === memberInstanceId && m.groupId === groupId)
      .map((m) => ({ ...m }));
    // 2026-12-03：成员列表恒显示用户自己本人（虚拟身份）——不在群成员行时合成置顶条目
    const identity = this.world.identity;
    if (identity?.qqNumber && !members.some((m) => m.userId === identity.qqNumber)) {
      members.unshift({
        instanceId,
        groupId,
        userId: identity.qqNumber,
        nickname: identity.nickname,
        card: '',
        role: 'member',
      });
    }
    return members;
  }

  async findGroupMember(instanceId: string, userId: string): Promise<GroupMember | null> {
    // 防御（S-1）：非法 ID 直接按不存在处置
    if (!isValidOneBotId(userId)) return null;
    const member = this.world.members.find((m) => m.instanceId === instanceId && m.userId === userId);
    if (member) return { ...member };
    // 镜像群：成员实体在源群（与 Tauri 适配器同口径）
    const mirrors = this.world.groups
      .filter((g) => g.instanceId === instanceId && g.mirror)
      .sort((a, b) => (a.groupId > b.groupId ? 1 : a.groupId < b.groupId ? -1 : 0));
    for (const mirror of mirrors) {
      const source = this.findMirrorSource(mirror.groupId);
      if (!source) continue;
      const hit = this.world.members.find(
        (m) => m.instanceId === source.instanceId && m.groupId === mirror.groupId && m.userId === userId,
      );
      if (hit) return { ...hit };
    }
    return null;
  }

  async getVirtualIdentity(): Promise<VirtualIdentity | null> {
    return this.world.identity ? { ...this.world.identity } : null;
  }

  async saveVirtualIdentity(v: VirtualIdentity): Promise<void> {
    // 账号 ID 只允许首次设置：已有非空 ID 时禁止改号（昵称/头像更新不受影响）。
    // 守卫先于任何内存变更，未通过时 world 保持原状。
    const existingId = this.world.identity?.qqNumber?.trim() ?? '';
    if (existingId && v.qqNumber !== existingId) {
      throw new Error('账号 ID 已配置，不可修改');
    }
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

    // V9：内置实例好友编辑（每实例一条 origin='instance'，userId=本实例机器人派生 ID）——
    // 命中既有内置条目即走编辑路径；不走保留值校验，也不新建 manual 条目（与 Tauri 适配器同语义）
    if (input.userId?.trim()) {
      const builtin = this.world.friends.find(
        (f) => f.instanceId === instanceId && f.userId === input.userId!.trim() && f.origin === 'instance',
      );
      if (builtin) {
        return this.updateInstanceFriend(instanceId, nickname, remark, input.avatarPath);
      }
    }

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
      // 编辑态 dirty 计算（服务层单点 computeDirtyOnEdit，双适配器同规则）：改昵称、设头像、
      // 清头像任一命中即置真，仅改备注不变，已 dirty 恒保持。形状口径与新增态一致：
      // false 不落键（delete），true 落键——与 Tauri rowToFriend 收敛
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
      // 新增态：origin 恒 manual、dirty 恒 false（缺省语义不落键，与 Tauri rowToFriend 收敛）
      this.world.friends.push({
        instanceId,
        userId,
        nickname,
        remark,
        ...(input.avatarPath === undefined || input.avatarPath === null ? {} : { avatarPath: input.avatarPath }),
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
    // 用户显式重建/编辑好友：清除该好友删除墓碑
    this.world.tombstones.delete(`friend:${instanceId}:${userId}`);
    return { ...saved };
  }

  /**
   * 内置实例好友编辑（V8，与 Tauri updateInstanceFriend 同语义）：
   * 仅已存在的 origin='instance' 行可编辑；dirty 经共享 computeDirtyOnEdit；主会话
   * （peer=用户虚拟身份）标题联动，无会话/未配置身份则跳过。
   */
  private async updateInstanceFriend(
    instanceId: string,
    nickname: string,
    remark: string,
    avatarInput: string | null | undefined,
  ): Promise<Contact> {
    const existing = this.world.friends.find((f) => f.instanceId === instanceId && f.origin === 'instance');
    if (!existing) {
      throw new Error('内置实例好友不存在，请重新保存实例后再编辑');
    }
    const prevNickname = existing.nickname;
    existing.nickname = nickname;
    existing.remark = remark;
    if (avatarInput !== undefined) {
      if (avatarInput === null) delete existing.avatarPath;
      else existing.avatarPath = avatarInput;
    }
    const dirtyNext = computeDirtyOnEdit(existing.dirty === true, prevNickname, nickname, avatarInput !== undefined);
    if (dirtyNext) existing.dirty = true;
    else delete existing.dirty;
    // 主会话标题联动（persona 会话 peer=用户虚拟身份；无会话/未配置身份则跳过）
    const selfId = this.world.identity?.qqNumber;
    if (selfId) this.session.syncSessionTitle(instanceId, 'private', selfId, remark || nickname);
    return { ...existing };
  }

  async deleteFriend(instanceId: string, userId: string): Promise<void> {
    // 内置实例好友（每实例一条，绑定实例名单）不可删除；删除实例即随级联移除
    const target = this.world.friends.find((f) => f.instanceId === instanceId && f.userId === userId);
    if (target?.origin === 'instance' || userId === PERSONA_PEER_ID) {
      throw new Error('AstrBot 为内置联系人，不可删除');
    }
    if (!isValidOneBotId(userId)) throw new Error(`账号 ID 必须为 1-20 位纯数字：${userId}`);
    const idx = this.world.friends.findIndex((f) => f.instanceId === instanceId && f.userId === userId);
    if (idx >= 0) this.world.friends.splice(idx, 1);
    // friend/stranger 均可删（轻绑定：陌生人条目同样对联系人页可见、可移除）
    const hadStranger = this.world.strangers.some((s) => s.instanceId === instanceId && s.userId === userId);
    this.world.strangers = this.world.strangers.filter(
      (s) => !(s.instanceId === instanceId && s.userId === userId),
    );
    // 操作持久化：记录好友墓碑（自动登记 upsertStranger 跳过；显式重建 upsertFriend 清除）
    if (idx >= 0 || hadStranger) this.world.tombstones.add(`friend:${instanceId}:${userId}`);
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

    // 编辑态快照（先于落库捕获）：群名是否变更 → syncSessionTitle 联动条件
    const existing = this.world.groups.find((g) => g.instanceId === instanceId && g.groupId === groupId);
    const renamed = existing !== undefined && existing.name !== name;
    if (existing) {
      existing.name = name;
      // avatarPath 三态：undefined=保留原值（不清群头像）；string=设置；null=清除（键省略口径）
      if (input.avatarPath !== undefined) {
        if (input.avatarPath === null) delete existing.avatarPath;
        else existing.avatarPath = input.avatarPath;
      }
    } else {
      this.world.groups.push({
        instanceId,
        groupId,
        name,
        ...(input.avatarPath === undefined || input.avatarPath === null ? {} : { avatarPath: input.avatarPath }),
      });
    }

    // 会话联动（INC-3 v0.4.0）：upsert 后恒 ensure 群会话（幂等，peer=群号，标题=群名；
    // 已存在不覆盖标题）——会话列表立即出现该群；编辑态群名变更经 syncSessionTitle 刷新
    await this.session.ensureSession(instanceId, 'group', groupId, name);
    // 用户显式新建/重建同名群（本实例）：清除本实例该群号解散墓碑（其它实例不受影响）
    this.world.tombstones.delete(`group:${instanceId}:${groupId}`);
    if (renamed) this.session.syncSessionTitle(instanceId, 'group', groupId, name);

    // memberCount 实时计数回填展示（含本人：不在成员行时合成 +1，与 listGroups 同口径）；
    // avatarPath 取落库后快照（三态生效结果）
    const rows = this.world.members.filter((m) => m.instanceId === instanceId && m.groupId === groupId);
    const selfId = this.world.identity?.qqNumber ?? '';
    const memberCount = rows.length + (selfId && !rows.some((m) => m.userId === selfId) ? 1 : 0);
    const saved = this.world.groups.find((g) => g.instanceId === instanceId && g.groupId === groupId)!;
    return {
      instanceId,
      groupId,
      name,
      ...(saved.avatarPath ? { avatarPath: saved.avatarPath } : {}),
      memberCount,
      maxMemberCount: DEFAULT_GROUP_MAX_MEMBERS,
    };
  }

  async deleteGroup(instanceId: string, groupId: string): Promise<DeleteGroupResult> {
    if (!isValidOneBotId(groupId)) throw new Error(`群号必须为 1-20 位纯数字：${groupId}`);
    // 解散语义（2026-12-20 收紧，与 Tauri 同口径）：仅目标实例与该群号镜像群（mirror）
    // 的群行/成员/会话与聊天记录；其它实例的同群号独立群不动。
    const mirrorInstances = this.world.groups
      .filter((g) => g.groupId === groupId && g.mirror)
      .map((g) => g.instanceId);
    const affectedInstances = [...new Set([instanceId, ...mirrorInstances])];
    const sessionIds = [...this.world.sessions.values()]
      .filter((s) => s.type === 'group' && s.peerId === groupId && affectedInstances.includes(s.instanceId))
      .map((s) => s.id);
    for (const id of sessionIds) await this.session.deleteSession(id);
    // 群行：目标实例行 + 该群号全部镜像行（镜像群随源群删除）
    this.world.groups = this.world.groups.filter(
      (g) => !(g.groupId === groupId && (g.instanceId === instanceId || g.mirror)),
    );
    // 成员关系随群行删除
    this.world.members = this.world.members.filter(
      (m) => !(m.groupId === groupId && affectedInstances.includes(m.instanceId)),
    );
    // 操作持久化：受影响实例记录群聊解散墓碑（镜像重建跳过；显式 upsertGroup 清除）
    for (const instId of affectedInstances) this.world.tombstones.add(`group:${instId}:${groupId}`);
    return { instanceIds: affectedInstances, sessionIds };
  }

  async addGroupMembers(instanceId: string, groupId: string, userIds: string[]): Promise<void> {
    if (!isValidOneBotId(groupId)) throw new Error(`群号必须为 1-20 位纯数字：${groupId}`);
    // 群必须已存在（联系人页 CRUD 语义：不隐式建群）
    const group = this.world.groups.find((g) => g.instanceId === instanceId && g.groupId === groupId);
    if (!group) throw new Error(`群不存在：${groupId}`);
    // 去重 + 逐个校验（非法 ID 绝不进世界；selfId 与内置实例好友 10000 均允许）
    const unique = [...new Set(userIds.map((u) => (u ?? '').trim()).filter((u) => u.length > 0))];
    for (const userId of unique) {
      if (!isValidOneBotId(userId)) throw new Error(`成员账号 ID 必须为 1-20 位纯数字：${userId}`);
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
    // 会话联动（INC-3 D1）：成员写成功后恒 ensure 群会话（幂等，peer=群号，标题=群名；
    // 已存在不覆盖标题）——与 upsertGroup「建群即 ensure」同口径；显示由 UI 按
    // nonSelfMemberCount 门控派生，不在此判断阈值。
    await this.session.ensureSession(instanceId, 'group', groupId, group.name);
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
    // 零报错兜底语义：非法 ID 静默跳过不进世界（调用方已先行 parseOneBotIdParam 校验）；
    // 内置实例好友保留值不登记为陌生人
    if (!isValidOneBotId(userId) || userId === PERSONA_PEER_ID) return nickname;
    // 操作持久化：已删除好友不因自动登记复活（仍返回昵称，不落 stranger 行）
    if (this.world.tombstones.has(`friend:${instanceId}:${userId}`)) return nickname;
    const existing = this.world.strangers.find((s) => s.instanceId === instanceId && s.userId === userId);
    // 已登记沿用原名（不覆盖）；否则登记后返回传入昵称
    if (existing && existing.nickname) return existing.nickname;
    if (!existing) this.world.strangers.push({ instanceId, userId, nickname, remark: '' });
    return nickname;
  }

  // ---------------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------------

  /** 镜像群的源群（同群号非镜像群行；多个取 instanceId 升序首个，与 Tauri 适配器确定性一致；无则 null） */
  private findMirrorSource(groupId: string): Group | null {
    const sources = this.world.groups
      .filter((g) => g.groupId === groupId && !g.mirror)
      .sort((a, b) => (a.instanceId > b.instanceId ? 1 : a.instanceId < b.instanceId ? -1 : 0));
    return sources.length > 0 ? sources[0] : null;
  }

  /** 保留 ID 清单：persona（恒在）+ 用户虚拟身份 + 各实例机器人账号 ID（派生值 + 旧配置值兼容） */
  private reservedIds(): string[] {
    const reserved = new Set<string>([PERSONA_PEER_ID]);
    const self = this.world.identity?.qqNumber;
    if (self) reserved.add(self);
    // 2026-12-03：botSelfId 配置已停用，机器人身份恒为实例内部 id 派生值；旧值一并保留
    const exclusions = [self, PERSONA_PEER_ID].filter((x): x is string => Boolean(x));
    for (const inst of this.world.instances) {
      if (inst.botSelfId) reserved.add(inst.botSelfId);
      reserved.add(deriveBotSelfId(inst.id, exclusions));
    }
    return [...reserved];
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
