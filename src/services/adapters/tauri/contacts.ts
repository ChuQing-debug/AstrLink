/**
 * TauriContactService：好友/群/群成员查询、虚拟身份读写与虚拟联系人写路径（IContactService 真实实现）。
 *
 * M3a 语义（契约见 @/services/contacts，双适配器一致）：
 * - contacts 表存 friend/group/stranger 三类；群成员落 group_members 表（V4 迁移，决策 #21）；
 * - listFriends 返回 friend+stranger（轻绑定 2026-11-22 拍板）：陌生人（未知 peer 自动登记）
 *   对联系人页可见；协议层 get_friend_list 自行过滤 friend（ stranger 不上报 wire）；
 * - persona 好友（10000/AstrBot）不落库：listFriends 头部合成（恒在、置顶），deleteFriend 直接拒绝；
 * - 好友 upsert 联动：新好友自动 ensure 私聊会话（title=remark||nickname）；更新时经注入的
 *   TauriSessionService.syncSessionTitle 刷新会话标题（无会话跳过）并同步 group_members.nickname
 *   （card 为群名片，群维度独立资料不联动）；
 * - 群在 M3a 仅存在于联系人页，不建会话（决策 #22）；
 * - 删除联系人仅移除条目，sessions/messages 保留（决策 #22）。
 *
 * 安全铁律：全部 SQL 使用 $N 占位符参数绑定，无任何字符串拼接用户数据；
 * 虚拟联系人 ID 经共享纯函数校验（形态 + 保留值，S-1 红线），非法绝不入库。
 *
 * INC-1 v0.3.0（V5 origin/dirty 列）：好友条目带来源（manual/instance）与手改标记（dirty）；
 * upsertFriend 的 avatarPath 三态（undefined=保留 / null=清除 / string=设置）按枚举在 TS 层
 * 选择固定 SQL 变体（无拼接）；实例 profile 同步见 applyInstanceProfileToFriends。
 */

import type { IContactService, UpsertFriendInput, UpsertGroupInput } from '@/services/contacts';
import { DEFAULT_GROUP_MAX_MEMBERS, PERSONA_NICKNAME, PERSONA_PEER_ID, allocateVirtualContactId, computeDirtyOnEdit, validateVirtualContactId } from '@/services/contacts';
import type { Contact, Group, GroupMember, VirtualIdentity } from '@/types';
import { isValidOneBotId, nowUnixSec } from '@/services/utils';
import type { SqlDriver } from './db';
import type { TauriSessionService } from './session';

/** contacts 表行 */
interface ContactRow {
  instance_id: string;
  remote_id: string;
  kind: string;
  name: string;
  remark: string;
  avatar_file: string | null;
  /** V5 条目来源（NOT NULL DEFAULT 'manual'；白名单映射，'instance' 之外一律按 manual） */
  origin?: string;
  /** V5 手改标记（NOT NULL DEFAULT 0；1=用户手改过，豁免实例 profile 同步） */
  dirty?: number;
}

/** 群列表行（member_count 经 group_members 子查询实时计数） */
interface GroupRow extends ContactRow {
  member_count: number;
}

/** group_members 表行 */
interface MemberRow {
  instance_id: string;
  group_id: string;
  user_id: string;
  nickname: string;
  card: string;
  role: string;
  avatar_file: string | null;
  updated_at: number;
}

/** virtual_identity 表行 */
interface IdentityRow {
  qq_number: string;
  nickname: string;
  avatar_path: string | null;
}

/**
 * 联系人行 → 好友领域模型（kind 按库列映射： stranger 之外一律 friend，查询侧已收敛白名单）。
 * origin/dirty 缺省语义收敛（旧调用方零感知）：仅在与缺省不同（origin='instance' / dirty=1）
 * 时输出字段——manual / 未 dirty 不落键，与 persona 合成条目及 Mock 适配器形状一致。
 */
function rowToFriend(row: ContactRow): Contact {
  return {
    instanceId: row.instance_id,
    userId: row.remote_id,
    nickname: row.name,
    remark: row.remark,
    kind: row.kind === 'stranger' ? 'stranger' : 'friend',
    ...(row.avatar_file ? { avatarPath: row.avatar_file } : {}),
    ...(row.origin === 'instance' ? { origin: 'instance' as const } : {}),
    ...(Number(row.dirty ?? 0) === 1 ? { dirty: true } : {}),
  };
}

/** 群成员行 → 领域模型（role 白名单外回落 member，协议取值 owner/admin/member） */
function rowToMember(row: MemberRow): GroupMember {
  const role = row.role === 'owner' || row.role === 'admin' ? row.role : 'member';
  return {
    instanceId: row.instance_id,
    groupId: row.group_id,
    userId: row.user_id,
    nickname: row.nickname,
    card: row.card,
    role,
  };
}

// ---------------------------------------------------------------------------
// upsertFriend 固定 SQL 变体（avatarPath 三态分支在 TS 层按枚举选择，值全走参数绑定，无拼接）
// - KEEP（input.avatarPath === undefined）：更新走 avatar_file = contacts.avatar_file（保留原值）；
// - SET（input.avatarPath 为 string 或 null）：更新走 avatar_file = excluded.avatar_file（设置或清除）。
// 两变体的 INSERT VALUES 行均落原值（undefined 已在参数层归一为 null）；新增态 origin 落
// input.origin 缺省 'manual'、dirty 落 input.dirty 缺省 false；编辑态 dirty 由服务层计算后
// 经 excluded.dirty 覆盖，origin 不在 DO UPDATE SET 内（创建后不可变）。
// ---------------------------------------------------------------------------
const UPSERT_FRIEND_KEEP_AVATAR_SQL = `
  INSERT INTO contacts (instance_id, remote_id, kind, name, remark, avatar_file, updated_at, origin, dirty)
  VALUES ($1, $2, 'friend', $3, $4, $5, $6, $7, $8)
  ON CONFLICT(instance_id, kind, remote_id) DO UPDATE SET
    name = excluded.name, remark = excluded.remark,
    avatar_file = contacts.avatar_file,
    dirty = excluded.dirty,
    updated_at = excluded.updated_at`;

const UPSERT_FRIEND_SET_AVATAR_SQL = `
  INSERT INTO contacts (instance_id, remote_id, kind, name, remark, avatar_file, updated_at, origin, dirty)
  VALUES ($1, $2, 'friend', $3, $4, $5, $6, $7, $8)
  ON CONFLICT(instance_id, kind, remote_id) DO UPDATE SET
    name = excluded.name, remark = excluded.remark,
    avatar_file = excluded.avatar_file,
    dirty = excluded.dirty,
    updated_at = excluded.updated_at`;

export class TauriContactService implements IContactService {
  private readonly db: Promise<SqlDriver>;
  /** 会话服务（依赖注入：好友 upsert 的会话 ensure 与标题联动；不反向依赖连接层） */
  private readonly session: TauriSessionService;

  constructor(db: Promise<SqlDriver>, session: TauriSessionService) {
    this.db = db;
    this.session = session;
  }

  async listFriends(instanceId: string): Promise<Contact[]> {
    const db = await this.db;
    // 轻绑定（2026-11-22 拍板）：friend + stranger 一并返回（聊天列表有的对象联系人列表必须有）；
    // 排序 friend 在前、stranger 在后，各自按 remote_id 升序
    const rows = await db.select<ContactRow>(
      `SELECT * FROM contacts WHERE instance_id = $1 AND kind IN ('friend', 'stranger')
       ORDER BY CASE kind WHEN 'friend' THEN 0 ELSE 1 END, remote_id ASC`,
      [instanceId],
    );
    // persona 好友不落库：头部合成条目（恒在、置顶、不可删；get_friend_list 与联系人页共用口径）
    const persona: Contact = {
      instanceId,
      userId: PERSONA_PEER_ID,
      nickname: PERSONA_NICKNAME,
      remark: PERSONA_NICKNAME,
      kind: 'friend',
    };
    return [persona, ...rows.map(rowToFriend)];
  }

  async listGroups(instanceId: string): Promise<Group[]> {
    const db = await this.db;
    const rows = await db.select<GroupRow>(
      `SELECT c.*, (SELECT COUNT(*) FROM group_members m
                    WHERE m.instance_id = c.instance_id AND m.group_id = c.remote_id) AS member_count
       FROM contacts c WHERE c.instance_id = $1 AND c.kind = 'group' ORDER BY c.remote_id ASC`,
      [instanceId],
    );
    return rows.map((row) => ({
      instanceId: row.instance_id,
      groupId: row.remote_id,
      name: row.name,
      memberCount: Number(row.member_count ?? 0),
      // max_member_count 本地不存列，查询档按协议兼容缺省值回填（与 Mock 世界同源口径）
      maxMemberCount: DEFAULT_GROUP_MAX_MEMBERS,
    }));
  }

  async listGroupMembers(instanceId: string, groupId: string): Promise<GroupMember[]> {
    const db = await this.db;
    const rows = await db.select<MemberRow>(
      'SELECT * FROM group_members WHERE instance_id = $1 AND group_id = $2 ORDER BY user_id ASC',
      [instanceId, groupId],
    );
    return rows.map(rowToMember);
  }

  async findGroupMember(instanceId: string, userId: string): Promise<GroupMember | null> {
    // 防御（S-1）：非法 ID 直接按不存在处置，绝不进入查询
    if (!isValidOneBotId(userId)) return null;
    const db = await this.db;
    const rows = await db.select<MemberRow>(
      'SELECT * FROM group_members WHERE instance_id = $1 AND user_id = $2 ORDER BY group_id ASC LIMIT 1',
      [instanceId, userId],
    );
    return rows.length > 0 ? rowToMember(rows[0]) : null;
  }

  async getVirtualIdentity(): Promise<VirtualIdentity | null> {
    const db = await this.db;
    const rows = await db.select<IdentityRow>('SELECT qq_number, nickname, avatar_path FROM virtual_identity WHERE id = 1');
    const row = rows[0];
    if (!row) return null;
    return {
      qqNumber: row.qq_number,
      nickname: row.nickname,
      ...(row.avatar_path ? { avatarPath: row.avatar_path } : {}),
    };
  }

  async saveVirtualIdentity(identity: VirtualIdentity): Promise<void> {
    const db = await this.db;
    await db.execute(
      `INSERT INTO virtual_identity (id, qq_number, nickname, avatar_path, updated_at)
       VALUES (1, $1, $2, $3, $4)
       ON CONFLICT(id) DO UPDATE SET qq_number = excluded.qq_number, nickname = excluded.nickname,
         avatar_path = excluded.avatar_path, updated_at = excluded.updated_at`,
      [identity.qqNumber, identity.nickname, identity.avatarPath ?? null, nowUnixSec()],
    );
  }

  // ---------------------------------------------------------------------------
  // M3a 写路径（校验失败一律抛 Error，绝不上库）
  // ---------------------------------------------------------------------------

  async upsertFriend(instanceId: string, input: UpsertFriendInput): Promise<Contact> {
    const nickname = (input.nickname ?? '').trim();
    if (!nickname) throw new Error('昵称不能为空');
    const remark = (input.remark ?? '').trim();

    // ID 解析：自定义 → 统一校验（形态 + 保留值，S-1）；缺省 → 自动分配（好友/群全库查重）
    const reserved = await this.reservedIds();
    let userId: string;
    if (input.userId !== undefined) {
      const custom = input.userId.trim();
      const invalid = validateVirtualContactId(custom, reserved);
      if (invalid) throw new Error(invalid);
      userId = custom;
    } else {
      const occupied = await this.loadOccupiedIds(instanceId);
      userId = allocateVirtualContactId((id) => occupied.has(id), reserved);
    }

    // 不接受把 stranger 升级好友（M3a 最小化，不做"加为好友"）：与已登记陌生人撞号即拒绝，
    // 避免 friend/stranger 双行并存在联系人页重复展示同一账号
    const strangerRow = await this.findContact(instanceId, 'stranger', userId);
    if (strangerRow) throw new Error(`账号 ID ${userId} 已登记为陌生人，暂不支持转为好友`);

    const existed = await this.findContact(instanceId, 'friend', userId);
    const db = await this.db;
    const now = nowUnixSec();
    // avatarPath 三态：undefined=保留原值（改名/备注更新不清头像）→ KEEP 变体；string/null=设置/清除 → SET 变体。
    // INSERT VALUES 落原值（undefined 归一为 null——新增态落空）
    const avatarValue = input.avatarPath ?? null;
    const sql = input.avatarPath === undefined ? UPSERT_FRIEND_KEEP_AVATAR_SQL : UPSERT_FRIEND_SET_AVATAR_SQL;
    // dirty（服务层单点 computeDirtyOnEdit，双适配器同规则）：新增态落 input.dirty 缺省 false；
    // 编辑态由库中快照计算（改昵称/设头像/清头像任一命中即置真，仅改备注不变，已 dirty 恒保持），
    // 输入值忽略。origin 新增态落 input.origin 缺省 'manual'，编辑态在 SQL 中不更新（不可变）。
    const dirtyNext = existed
      ? computeDirtyOnEdit(Number(existed.dirty ?? 0) === 1, existed.name, nickname, input.avatarPath !== undefined)
      : input.dirty === true;
    await db.execute(sql, [instanceId, userId, nickname, remark, avatarValue, now, input.origin ?? 'manual', dirtyNext ? 1 : 0]);

    // 群成员昵称联动（card 为群名片，群维度独立资料不随好友资料变化）
    await db.execute(
      'UPDATE group_members SET nickname = $3, updated_at = $4 WHERE instance_id = $1 AND user_id = $2',
      [instanceId, userId, nickname, now],
    );

    // 会话联动：已有私聊会话 → 标题刷新（remark||nickname）；新好友无会话 → 自动 ensure
    // （会话列表立即出现该好友；更新型 upsert 无会话则跳过，不凭空建会话）
    const displayName = remark || nickname;
    const synced = await this.session.syncSessionTitle(instanceId, 'private', userId, displayName);
    if (!synced && !existed) {
      await this.session.ensureSession(instanceId, 'private', userId, displayName);
    }
    const saved = await this.findContact(instanceId, 'friend', userId);
    if (!saved) throw new Error(`好友保存失败（账号 ID=${userId}）`);
    return rowToFriend(saved);
  }

  async deleteFriend(instanceId: string, userId: string): Promise<void> {
    // persona 好友是 AstrBot 展示条目（连接层 get_friend_list 恒在），不可删除
    if (userId === PERSONA_PEER_ID) throw new Error('AstrBot 为内置联系人，不可删除');
    if (!isValidOneBotId(userId)) throw new Error(`账号 ID 必须为 1-20 位纯数字：${userId}`);
    const db = await this.db;
    // 决策 #22：仅移除联系人条目，会话与历史保留（不改 sessions/messages）；
    // friend/stranger 均可删（轻绑定：陌生人条目同样对联系人页可见、可移除）
    await db.execute("DELETE FROM contacts WHERE instance_id = $1 AND kind IN ('friend', 'stranger') AND remote_id = $2", [
      instanceId,
      userId,
    ]);
  }

  async upsertGroup(instanceId: string, input: UpsertGroupInput): Promise<Group> {
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('群名称不能为空');

    const reserved = await this.reservedIds();
    let groupId: string;
    if (input.groupId !== undefined) {
      const custom = input.groupId.trim();
      const invalid = validateVirtualContactId(custom, reserved);
      if (invalid) throw new Error(invalid);
      groupId = custom;
    } else {
      const occupied = await this.loadOccupiedIds(instanceId);
      groupId = allocateVirtualContactId((id) => occupied.has(id), reserved);
    }

    const db = await this.db;
    await db.execute(
      `INSERT INTO contacts (instance_id, remote_id, kind, name, remark, updated_at)
       VALUES ($1, $2, 'group', $3, '', $4)
       ON CONFLICT(instance_id, kind, remote_id) DO UPDATE SET
         name = excluded.name, updated_at = excluded.updated_at`,
      [instanceId, groupId, name, nowUnixSec()],
    );
    // M3a 群不建会话（决策 #22）；memberCount 实时计数回填展示
    const memberRows = await db.select<{ n: number }>(
      'SELECT COUNT(*) AS n FROM group_members WHERE instance_id = $1 AND group_id = $2',
      [instanceId, groupId],
    );
    return {
      instanceId,
      groupId,
      name,
      memberCount: Number(memberRows[0]?.n ?? 0),
      maxMemberCount: DEFAULT_GROUP_MAX_MEMBERS,
    };
  }

  async deleteGroup(instanceId: string, groupId: string): Promise<void> {
    if (!isValidOneBotId(groupId)) throw new Error(`群号必须为 1-20 位纯数字：${groupId}`);
    const db = await this.db;
    await db.execute("DELETE FROM contacts WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2", [
      instanceId,
      groupId,
    ]);
    // 成员关系随群删除（群成员表以群为维度；会话与历史保留，决策 #22）
    await db.execute('DELETE FROM group_members WHERE instance_id = $1 AND group_id = $2', [instanceId, groupId]);
  }

  async addGroupMembers(instanceId: string, groupId: string, userIds: string[]): Promise<void> {
    if (!isValidOneBotId(groupId)) throw new Error(`群号必须为 1-20 位纯数字：${groupId}`);
    const db = await this.db;
    // 群必须已存在（联系人页 CRUD 语义：不隐式建群）
    const group = await this.findContact(instanceId, 'group', groupId);
    if (!group) throw new Error(`群不存在：${groupId}`);

    // 去重 + 逐个校验（非法/保留 ID 绝不上库；persona 非群成员，selfId 允许——本人可在群内）
    const unique = [...new Set(userIds.map((u) => (u ?? '').trim()).filter((u) => u.length > 0))];
    for (const userId of unique) {
      if (!isValidOneBotId(userId)) throw new Error(`成员账号 ID 必须为 1-20 位纯数字：${userId}`);
      if (userId === PERSONA_PEER_ID) throw new Error(`账号 ID ${PERSONA_PEER_ID} 为系统保留值，不可加入群`);
    }

    const now = nowUnixSec();
    for (const userId of unique) {
      // 成员资料解析（跨实例聚合，2026-11-22 拍板）：优先群所在实例的好友表，查不到再跨实例
      // 查询（任一实例命中即用其资料）；仍查不到用 `用户{userId}` 兜底
      const friend = await this.findFriendAcrossInstances(instanceId, userId);
      const nickname = friend ? friend.remark || friend.name : `用户${userId}`;
      // 登记时资料快照（含头像）：成员行仍落群所在实例（PK 语义不变）；刷新时头像无新值则保留原值
      await db.execute(
        `INSERT INTO group_members (instance_id, group_id, user_id, nickname, card, role, avatar_file, updated_at)
         VALUES ($1, $2, $3, $4, '', 'member', $5, $6)
         ON CONFLICT(instance_id, group_id, user_id) DO UPDATE SET
           nickname = excluded.nickname,
           avatar_file = COALESCE(excluded.avatar_file, group_members.avatar_file),
           updated_at = excluded.updated_at`,
        [instanceId, groupId, userId, nickname, friend?.avatar_file ?? null, now],
      );
    }
  }

  async removeGroupMember(instanceId: string, groupId: string, userId: string): Promise<void> {
    if (!isValidOneBotId(groupId)) throw new Error(`群号必须为 1-20 位纯数字：${groupId}`);
    if (!isValidOneBotId(userId)) throw new Error(`成员账号 ID 必须为 1-20 位纯数字：${userId}`);
    const db = await this.db;
    const group = await this.findContact(instanceId, 'group', groupId);
    if (!group) throw new Error(`群不存在：${groupId}`);
    // 成员不在群内为幂等无操作（0 行删除），便于重复点击/重试语义
    await db.execute('DELETE FROM group_members WHERE instance_id = $1 AND group_id = $2 AND user_id = $3', [
      instanceId,
      groupId,
      userId,
    ]);
  }

  async resolveContactName(instanceId: string, userId: string): Promise<string | null> {
    // 非法/未知 ID 返回 null（连接层与 UI 显示共用；调用方回落默认展示）
    if (!isValidOneBotId(userId)) return null;
    const db = await this.db;
    const rows = await db.select<Pick<ContactRow, 'name' | 'remark'>>(
      "SELECT name, remark FROM contacts WHERE instance_id = $1 AND kind = 'friend' AND remote_id = $2 LIMIT 1",
      [instanceId, userId],
    );
    const row = rows[0];
    if (!row) return null;
    return row.remark || row.name || null;
  }

  async upsertStranger(instanceId: string, userId: string, nickname: string): Promise<string> {
    // 零报错兜底语义：非法 ID 静默跳过不落库（调用方已先行 parseOneBotIdParam 校验）
    if (!isValidOneBotId(userId)) return nickname;
    const db = await this.db;
    const existing = await db.select<Pick<ContactRow, 'name'>>(
      "SELECT name FROM contacts WHERE instance_id = $1 AND kind = 'stranger' AND remote_id = $2 LIMIT 1",
      [instanceId, userId],
    );
    // 已登记沿用原名（不覆盖）；否则登记后返回传入昵称（并发冲突由 ON CONFLICT DO NOTHING 吸收）
    if (existing.length > 0 && existing[0].name) return existing[0].name;
    await db.execute(
      `INSERT INTO contacts (instance_id, remote_id, kind, name, remark, updated_at)
       VALUES ($1, $2, 'stranger', $3, '', $4)
       ON CONFLICT(instance_id, kind, remote_id) DO NOTHING`,
      [instanceId, userId, nickname, nowUnixSec()],
    );
    return nickname;
  }

  /**
   * 实例 profile 同步（契约见 @/services/contacts）：仅覆盖本实例 kind='friend' 且
   * origin='instance' 且 dirty=0 的行（name 与 avatar_file 全量覆盖，avatarPath=null 即清空
   * 头像；dirty/origin 不动，保持幂等）。contacts UPDATE 恒带 instance_id 等值条件（防串扰）；
   * 逐好友联动同实例 group_members.nickname 与 syncSessionTitle（remark||新昵称，无会话跳过）。
   */
  async applyInstanceProfileToFriends(instanceId: string, profile: { nickname: string; avatarPath: string | null }): Promise<void> {
    const db = await this.db;
    // 先取命中行（persona 不落库天然不可达；stranger/group 被 kind 过滤；dirty=1 豁免）
    const targets = await db.select<Pick<ContactRow, 'remote_id' | 'remark'>>(
      "SELECT remote_id, remark FROM contacts WHERE instance_id = $1 AND kind = 'friend' AND origin = 'instance' AND dirty = 0",
      [instanceId],
    );
    if (targets.length === 0) return;
    const now = nowUnixSec();
    // contacts 全量覆盖（无命中行则零行更新，同样安全）；avatarPath=null 为「清除」语义
    await db.execute(
      `UPDATE contacts SET name = $2, avatar_file = $3, updated_at = $4
       WHERE instance_id = $1 AND kind = 'friend' AND origin = 'instance' AND dirty = 0`,
      [instanceId, profile.nickname, profile.avatarPath, now],
    );
    for (const target of targets) {
      // 群成员昵称联动（card 为群名片，群维度独立资料不联动）
      await db.execute(
        'UPDATE group_members SET nickname = $3, updated_at = $4 WHERE instance_id = $1 AND user_id = $2',
        [instanceId, target.remote_id, profile.nickname, now],
      );
      // 会话标题联动（remark||新昵称）；无会话零行更新即跳过
      await this.session.syncSessionTitle(instanceId, 'private', target.remote_id, target.remark || profile.nickname);
    }
  }

  // ---------------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------------

  /** 按 (instance, kind, remote_id) 精确取联系人行 */
  private async findContact(instanceId: string, kind: 'friend' | 'group' | 'stranger', remoteId: string): Promise<ContactRow | null> {
    const db = await this.db;
    const rows = await db.select<ContactRow>(
      'SELECT * FROM contacts WHERE instance_id = $1 AND kind = $2 AND remote_id = $3 LIMIT 1',
      [instanceId, kind, remoteId],
    );
    return rows.length > 0 ? rows[0] : null;
  }

  /**
   * 跨实例解析好友（好友资料读取用，addGroupMembers 2026-11-22 拍板口径）：
   * 优先 instanceId 本实例的 friend 行；查不到再查任一实例（同号多实例时取最近更新者）。
   */
  private async findFriendAcrossInstances(instanceId: string, remoteId: string): Promise<ContactRow | null> {
    const db = await this.db;
    const rows = await db.select<ContactRow>(
      `SELECT * FROM contacts WHERE kind = 'friend' AND remote_id = $1
       ORDER BY CASE WHEN instance_id = $2 THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`,
      [remoteId, instanceId],
    );
    return rows.length > 0 ? rows[0] : null;
  }

  /** 保留 ID 清单：persona（恒在）+ 虚拟身份 selfId（未配置身份时仅 persona；身份为全局单行） */
  private async reservedIds(): Promise<string[]> {
    const identity = await this.getVirtualIdentity().catch(() => null);
    return identity?.qqNumber ? [PERSONA_PEER_ID, identity.qqNumber] : [PERSONA_PEER_ID];
  }

  /**
   * 已占用 ID 集合（好友 + 陌生人 + 群，全库查重口径）。陌生人一并计入：好友与陌生人同属
   * "人"的展示命名空间，upsertFriend 拒绝与 stranger 撞号，自动分配必须避开（2026-11-22）。
   */
  private async loadOccupiedIds(instanceId: string): Promise<Set<string>> {
    const db = await this.db;
    const rows = await db.select<{ remote_id: string }>(
      "SELECT remote_id FROM contacts WHERE instance_id = $1 AND kind IN ('friend', 'group', 'stranger')",
      [instanceId],
    );
    return new Set(rows.map((r) => r.remote_id));
  }
}
