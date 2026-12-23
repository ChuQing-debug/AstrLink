/**
 * TauriContactService：好友/群/群成员查询、虚拟身份读写与虚拟联系人写路径（IContactService 真实实现）。
 *
 * M3a 语义（契约见 @/services/contacts，双适配器一致）：
 * - contacts 表存 friend/group/stranger 三类；群成员落 group_members 表（V4 迁移，决策 #21）；
 * - listFriends 返回内置实例好友 + friend + stranger（轻绑定 2026-11-22 拍板）：每实例一条
 *   origin='instance' 的内置条目（V8 落库、置顶、不可删；V9 起 remote_id 为该实例机器人派生
 *   ID，多实例互不同号），资料默认跟随实例 displayName/avatarPath，用户编辑后 dirty=1 停跟随；
 *   陌生人（未知 peer 自动登记）对联系人页可见；协议层 get_friend_list 自行过滤 friend
 *   （stranger 不上报 wire）；
 * - 内置实例好友编辑（V8/V9）：upsertFriend 命中库中 origin='instance' 的行时走编辑路径
 *   （不校验保留值），昵称/头像变更置 dirty，并联动主会话（peer=用户虚拟身份）标题；
 * - 好友 upsert 联动：新好友自动 ensure 私聊会话（title=remark||nickname）；更新时经注入的
 *   TauriSessionService.syncSessionTitle 刷新会话标题（无会话跳过）并同步 group_members.nickname
 *   （card 为群名片，群维度独立资料不联动）；
 * - 群 upsert 联动（INC-3 v0.4.0）：upsert 后恒 ensure 群会话（type='group'，peer=群号，
 *   标题=群名）；编辑态群名变更经 syncSessionTitle 刷新（ensureSession 幂等不覆盖标题）；
 *   listGroups 附 nonSelfMemberCount（group_members 排除用户虚拟身份 的计数子查询）与
 *   avatarPath（contacts.avatar_file 沿袭）；
 * - 删除好友仅移除条目，sessions/messages 保留（决策 #22）；
 * - 解散群聊（2026-12-14 用户拍板；2026-12-20 收紧范围）：仅目标实例与该群号镜像群
 *   （origin='mirror'）的联系人/成员/会话与聊天记录一并销毁，其它实例的同群号独立群不动；
 *   返回受影响实例与已删会话 id（消息列表按服务层返回值精确清镜像）。
 *
 * 安全铁律：全部 SQL 使用 $N 占位符参数绑定，无任何字符串拼接用户数据；
 * 虚拟联系人 ID 经共享纯函数校验（形态 + 保留值，S-1 红线），非法绝不入库。
 *
 * V8（好友列表绑定实例名单）：内置实例好友为真实库行（origin='instance'），实例保存时由
 * TauriInstanceService 同步默认资料（dirty=1 豁免）；本服务负责编辑态 dirty 维护与主会话
 * 标题联动。upsertFriend 的 avatarPath 三态（undefined=保留 / null=清除 / string=设置）按枚举
 * 在 TS 层选择固定 SQL 变体（无拼接）。
 */

import { t } from '@/lib/i18n';
import type { DeleteGroupResult, IContactService, UpsertFriendInput, UpsertGroupInput } from '@/services/contacts';
import { DEFAULT_GROUP_MAX_MEMBERS, PERSONA_PEER_ID, allocateVirtualContactId, computeDirtyOnEdit, validateVirtualContactId } from '@/services/contacts';
import type { Contact, Group, GroupMember, VirtualIdentity } from '@/types';
import { isValidOneBotId, nowUnixSec, deriveBotSelfId } from '@/services/utils';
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

/** 群列表行（member_count/non_self_count 经 group_members 子查询实时计数） */
interface GroupRow extends ContactRow {
  member_count: number;
  /** 排除用户虚拟身份 的成员计数（未配置身份时绑定空串 → 全员计入） */
  non_self_count: number;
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
 * origin/dirty 为库列镜像：仅在与缺省不同（origin='instance' / dirty=1）时输出字段——
 * manual / 未 dirty 不落键，与 Mock 适配器形状一致。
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
// 两变体的 INSERT VALUES 行均落原值（undefined 已在参数层归一为 null）；新增态 origin 恒落
// 'manual'（bind 退役后无 'instance' 写路径，V6 已清理存量）、dirty 落 false；编辑态 dirty
// 由服务层计算后经 excluded.dirty 覆盖，origin 不在 DO UPDATE SET 内（创建后不可变）。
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

// ---------------------------------------------------------------------------
// upsertGroup 固定 SQL 变体（avatarPath 三态分支与好友 upsert 同先例：TS 层按枚举选择，
// 值全走参数绑定，无拼接）
// - KEEP（input.avatarPath === undefined）：更新走 avatar_file = contacts.avatar_file（保留原值）；
// - SET（input.avatarPath 为 string 或 null）：更新走 avatar_file = excluded.avatar_file（设置或清除）。
// 两变体的 INSERT VALUES 行均落原值（undefined 已在参数层归一为 null——新增态落空）；
// remark 恒空串（群无备注语义）；origin/dirty 走列缺省（'manual'/0，群无编辑态 dirty 消费者，
// 预留状态位路径不触碰）。
// ---------------------------------------------------------------------------
const UPSERT_GROUP_KEEP_AVATAR_SQL = `
  INSERT INTO contacts (instance_id, remote_id, kind, name, remark, avatar_file, updated_at)
  VALUES ($1, $2, 'group', $3, '', $4, $5)
  ON CONFLICT(instance_id, kind, remote_id) DO UPDATE SET
    name = excluded.name,
    avatar_file = contacts.avatar_file,
    updated_at = excluded.updated_at`;

const UPSERT_GROUP_SET_AVATAR_SQL = `
  INSERT INTO contacts (instance_id, remote_id, kind, name, remark, avatar_file, updated_at)
  VALUES ($1, $2, 'group', $3, '', $4, $5)
  ON CONFLICT(instance_id, kind, remote_id) DO UPDATE SET
    name = excluded.name,
    avatar_file = excluded.avatar_file,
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
    // 轻绑定（2026-11-22 拍板）：内置实例好友 + friend + stranger 一并返回；
    // 排序：内置条目（origin='instance'）置顶 → friend → stranger，各自按 remote_id 升序
    const rows = await db.select<ContactRow>(
      `SELECT * FROM contacts WHERE instance_id = $1 AND kind IN ('friend', 'stranger')
       ORDER BY CASE WHEN origin = 'instance' THEN 0 WHEN kind = 'friend' THEN 1 ELSE 2 END, remote_id ASC`,
      [instanceId],
    );
    // V8：内置实例好友为真实库行（每实例一条，实例保存时保证存在），不再头部合成
    return rows.map(rowToFriend);
  }

  async listGroups(instanceId: string): Promise<Group[]> {    const db = await this.db;
    // selfId 取虚拟身份（与 reservedIds 同一惯例：读失败按未配置处置）；未配置时绑定空串——
    // memberCount 的本人合成 +1 以 $2 <> '' 为前置条件
    const identity = await this.getVirtualIdentity().catch(() => null);
    const selfId = identity?.qqNumber ?? '';
    const rows = await db.select<GroupRow>(
      `SELECT c.*,
              (SELECT COUNT(*) FROM group_members m
               WHERE m.instance_id = c.instance_id AND m.group_id = c.remote_id)
              + CASE WHEN $2 <> '' AND NOT EXISTS (
                  SELECT 1 FROM group_members s
                  WHERE s.instance_id = c.instance_id AND s.group_id = c.remote_id AND s.user_id = $2
                ) THEN 1 ELSE 0 END AS member_count,
              (SELECT COUNT(*) FROM group_members gm
               WHERE gm.instance_id = c.instance_id AND gm.group_id = c.remote_id AND gm.user_id <> $2) AS non_self_count
       FROM contacts c WHERE c.instance_id = $1 AND c.kind = 'group' ORDER BY c.remote_id ASC`,
      [instanceId, selfId],
    );
    const groups: Group[] = [];
    for (const row of rows) {
      // 镜像群成员视图/计数读源群（源群成员增删改实时反映）；无源群回退镜像自身薄行
      let memberCount = Number(row.member_count ?? 0);
      let nonSelfMemberCount = Number(row.non_self_count ?? 0);
      if (row.origin === 'mirror') {
        const sourceInstanceId = await this.findMirrorSourceInstance(row.remote_id);
        if (sourceInstanceId) {
          const counts = await this.countGroupMembers(sourceInstanceId, row.remote_id, selfId);
          memberCount = counts.memberCount;
          nonSelfMemberCount = counts.nonSelfMemberCount;
        }
      }
      groups.push({
        instanceId: row.instance_id,
        groupId: row.remote_id,
        name: row.name,
        // 2026-12-03：成员数含本人（本人不在 group_members 时合成 +1；列表/群行/详情同口径）
        memberCount,
        // max_member_count 本地不存列，查询档按协议兼容缺省值回填（与 Mock 世界同源口径）
        maxMemberCount: DEFAULT_GROUP_MAX_MEMBERS,
        ...(row.avatar_file ? { avatarPath: row.avatar_file } : {}),
        nonSelfMemberCount,
        // 镜像群（跨实例机器人入群时自动建立）标记：UI 不在联系人页当真实群展示
        ...(row.origin === 'mirror' ? { mirror: true } : {}),
      });
    }
    return groups;
  }

  /** 群成员计数（含本人合成 +1 与排除本人；listGroups 镜像源群读口径） */
  private async countGroupMembers(
    instanceId: string,
    groupId: string,
    selfId: string,
  ): Promise<{ memberCount: number; nonSelfMemberCount: number }> {
    const db = await this.db;
    const rows = await db.select<{ n: number; self_n: number }>(
      `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN user_id = $3 THEN 1 ELSE 0 END), 0) AS self_n
       FROM group_members WHERE instance_id = $1 AND group_id = $2`,
      [instanceId, groupId, selfId],
    );
    const dbCount = Number(rows[0]?.n ?? 0);
    const hasSelf = Boolean(selfId) && Number(rows[0]?.self_n ?? 0) > 0;
    return {
      memberCount: dbCount + (selfId && !hasSelf ? 1 : 0),
      nonSelfMemberCount: dbCount - (hasSelf ? 1 : 0),
    };
  }

  /** 群是否存在（含镜像群）；扇出判定用，只查一行不拉成员计数 */
  async hasGroup(instanceId: string, groupId: string): Promise<boolean> {
    const db = await this.db;
    const rows = await db.select<{ n: number }>(
      "SELECT COUNT(*) AS n FROM contacts WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2",
      [instanceId, groupId],
    );
    return Number(rows[0]?.n ?? 0) > 0;
  }

  async listGroupMembers(instanceId: string, groupId: string): Promise<GroupMember[]> {
    const db = await this.db;
    // 群不存在时恒返回空（删除群后不因虚拟身份合成出幽灵本人行）
    const group = await this.findContact(instanceId, 'group', groupId);
    if (!group) return [];
    // 镜像群：成员实体在源群实例；成员视图/协议查询转读源群（无源群时回退镜像自身薄行）
    const memberInstanceId =
      group.origin === 'mirror' ? (await this.findMirrorSourceInstance(groupId)) ?? instanceId : instanceId;
    const rows = await db.select<MemberRow>(
      'SELECT * FROM group_members WHERE instance_id = $1 AND group_id = $2 ORDER BY user_id ASC',
      [memberInstanceId, groupId],
    );
    const members = rows.map(rowToMember);
    // 2026-12-03：成员列表恒显示用户自己本人（虚拟身份）——不在 group_members 时合成置顶条目；
    // 行存在时沿用库中资料/角色（群主/管理员等），不重复。
    const identity = await this.getVirtualIdentity().catch(() => null);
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
    // 防御（S-1）：非法 ID 直接按不存在处置，绝不进入查询
    if (!isValidOneBotId(userId)) return null;
    const db = await this.db;
    const rows = await db.select<MemberRow>(
      'SELECT * FROM group_members WHERE instance_id = $1 AND user_id = $2 ORDER BY group_id ASC LIMIT 1',
      [instanceId, userId],
    );
    if (rows.length > 0) return rowToMember(rows[0]);
    // 镜像群：成员实体在源群实例；按本实例镜像群号逐个查源群成员（get_stranger_info 兜底链用）
    const mirrorGroups = await db.select<{ remote_id: string }>(
      "SELECT remote_id FROM contacts WHERE instance_id = $1 AND kind = 'group' AND origin = 'mirror' ORDER BY remote_id ASC",
      [instanceId],
    );
    for (const mirror of mirrorGroups) {
      const sourceInstanceId = await this.findMirrorSourceInstance(mirror.remote_id);
      if (!sourceInstanceId) continue;
      const sourceRows = await db.select<MemberRow>(
        'SELECT * FROM group_members WHERE instance_id = $1 AND group_id = $2 AND user_id = $3 LIMIT 1',
        [sourceInstanceId, mirror.remote_id, userId],
      );
      if (sourceRows.length > 0) return rowToMember(sourceRows[0]);
    }
    return null;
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
    // 账号 ID 只允许首次设置：已有非空 ID 时禁止改号（昵称/头像更新不受影响）。
    // 先读旧值再比较，未通过守卫绝不上库。
    const qqNumber = (identity.qqNumber ?? '').trim();
    const nickname = (identity.nickname ?? '').trim();
    if (!/^\d{5,11}$/.test(qqNumber)) {
      throw new Error(t('账号 ID 需为 5-11 位数字（模拟身份仅保存在本地）'));
    }
    if (!nickname || nickname.length > 20) {
      throw new Error(t('昵称最长 20 个字符'));
    }
    const existingRows = await db.select<{ qq_number: string }>('SELECT qq_number FROM virtual_identity WHERE id = 1');
    const existingId = existingRows[0]?.qq_number?.trim() ?? '';
    if (existingId && qqNumber !== existingId) {
      throw new Error(t('账号 ID 已配置，不可修改'));
    }
    // 保留 ID 校验（persona 10000 / 各实例机器人派生 ID）：服务层兜底，防止绕过向导写入冲突身份
    if (!existingId) {
      const reserved = await this.reservedIds();
      if (reserved.includes(qqNumber)) {
        throw new Error(t('账号 ID 不能使用系统保留值 {id}', { id: qqNumber }));
      }
    }
    await db.execute(
      `INSERT INTO virtual_identity (id, qq_number, nickname, avatar_path, updated_at)
       VALUES (1, $1, $2, $3, $4)
       ON CONFLICT(id) DO UPDATE SET qq_number = excluded.qq_number, nickname = excluded.nickname,
         avatar_path = excluded.avatar_path, updated_at = excluded.updated_at`,
      [qqNumber, nickname, identity.avatarPath ?? null, nowUnixSec()],
    );
  }

  // ---------------------------------------------------------------------------
  // M3a 写路径（校验失败一律抛 Error，绝不上库）
  // ---------------------------------------------------------------------------

  async upsertFriend(instanceId: string, input: UpsertFriendInput): Promise<Contact> {
    const nickname = (input.nickname ?? '').trim();
    if (!nickname) throw new Error(t('昵称不能为空'));
    const remark = (input.remark ?? '').trim();

    // V9：内置实例好友编辑（每实例一条 origin='instance'，userId=本实例机器人派生 ID）——
    // 命中既有内置条目即走编辑路径（ID 为实例身份，不走保留值校验，也不得新建/改写为 manual）
    if (input.userId?.trim()) {
      const builtinRow = await this.findContact(instanceId, 'friend', input.userId.trim());
      if (builtinRow?.origin === 'instance') {
        return this.updateInstanceFriend(instanceId, nickname, remark, input.avatarPath);
      }
    }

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
    if (strangerRow) throw new Error(t('账号 ID {id} 已登记为陌生人，暂不支持转为好友', { id: userId }));

    const existed = await this.findContact(instanceId, 'friend', userId);
    const db = await this.db;
    const now = nowUnixSec();
    // avatarPath 三态：undefined=保留原值（改名/备注更新不清头像）→ KEEP 变体；string/null=设置/清除 → SET 变体。
    // INSERT VALUES 落原值（undefined 归一为 null——新增态落空）
    const avatarValue = input.avatarPath ?? null;
    const sql = input.avatarPath === undefined ? UPSERT_FRIEND_KEEP_AVATAR_SQL : UPSERT_FRIEND_SET_AVATAR_SQL;
    // dirty（服务层单点 computeDirtyOnEdit，双适配器同规则）：新增态恒落 false；编辑态由库中
    // 快照计算（改昵称/设头像/清头像任一命中即置真，仅改备注不变，已 dirty 恒保持）。manual
    // 条目无同步消费者，列镜像口径与内置条目一致。origin 新增态恒落 'manual'，编辑态在 SQL
    // 中不更新（不可变）。
    const dirtyNext = existed
      ? computeDirtyOnEdit(Number(existed.dirty ?? 0) === 1, existed.name, nickname, input.avatarPath !== undefined)
      : false;
    await db.execute(sql, [instanceId, userId, nickname, remark, avatarValue, now, 'manual', dirtyNext ? 1 : 0]);

    // 群成员昵称联动（card 为群名片，群维度独立资料不随好友资料变化）
    const displayName = remark || nickname;
    await db.execute(
      'UPDATE group_members SET nickname = $3, updated_at = $4 WHERE instance_id = $1 AND user_id = $2',
      [instanceId, userId, nickname, now],
    );

    // 会话联动：已有私聊会话 → 标题刷新（remark||nickname）；新好友无会话 → 自动 ensure
    // （会话列表立即出现该好友；更新型 upsert 无会话则跳过，不凭空建会话）
    const synced = await this.session.syncSessionTitle(instanceId, 'private', userId, displayName);
    if (!synced && !existed) {
      await this.session.ensureSession(instanceId, 'private', userId, displayName);
    }
    const saved = await this.findContact(instanceId, 'friend', userId);
    if (!saved) throw new Error(t('好友保存失败（账号 ID={id}）', { id: userId }));
    // 用户显式重建/编辑好友：清除该好友删除墓碑
    await this.clearFriendTombstone(instanceId, userId);
    return rowToFriend(saved);
  }

  /**
   * 内置实例好友编辑（V8）：昵称/备注/头像三态 + dirty 停跟随 + 主会话标题联动。
   * - 仅已存在的 origin='instance' 行可编辑（缺失/非内置直接抛错，防把保留 ID 写成 manual）；
   * - dirty 经共享 computeDirtyOnEdit：改昵称/设头像/清头像置真，仅改备注不置；
   * - V9：内置行按 origin='instance' 定位（remote_id 为实例机器人派生 ID，不再恒为 '10000'）；
   * - 会话联动对象是主会话（peer=用户虚拟身份），不是内置条目自身的 remote_id 会话——
   *   主会话不存在时跳过（ensureSession 由连接层/入口负责，编辑不乱建会话）。
   */
  private async updateInstanceFriend(
    instanceId: string,
    nickname: string,
    remark: string,
    avatarInput: string | null | undefined,
  ): Promise<Contact> {
    const existed = await this.findInstanceFriendRow(instanceId);
    if (!existed) {
      throw new Error(t('内置实例好友不存在，请重新保存实例后再编辑'));
    }
    const builtinId = existed.remote_id;
    const db = await this.db;
    const now = nowUnixSec();
    const avatarValue = avatarInput ?? null;
    const sql = avatarInput === undefined ? UPSERT_FRIEND_KEEP_AVATAR_SQL : UPSERT_FRIEND_SET_AVATAR_SQL;
    const dirtyNext = computeDirtyOnEdit(
      Number(existed.dirty ?? 0) === 1,
      existed.name,
      nickname,
      avatarInput !== undefined,
    );
    await db.execute(sql, [instanceId, builtinId, nickname, remark, avatarValue, now, 'instance', dirtyNext ? 1 : 0]);

    // 主会话标题联动（persona 会话 peer=用户虚拟身份；无会话/未配置身份则跳过）
    const identity = await this.getVirtualIdentity().catch(() => null);
    if (identity?.qqNumber) {
      await this.session.syncSessionTitle(instanceId, 'private', identity.qqNumber, remark || nickname);
    }
    const saved = await this.findContact(instanceId, 'friend', builtinId);
    if (!saved) throw new Error(t('内置实例好友保存失败'));
    return rowToFriend(saved);
  }

  async deleteFriend(instanceId: string, userId: string): Promise<void> {
    // 内置实例好友（每实例一条，绑定实例名单）不可删除；删除实例即随级联移除
    const target = await this.findContact(instanceId, 'friend', userId);
    if (target?.origin === 'instance' || userId === PERSONA_PEER_ID) {
      throw new Error(t('AstrBot 为内置联系人，不可删除'));
    }
    if (!isValidOneBotId(userId)) throw new Error(t('账号 ID 必须为 1-20 位纯数字：{id}', { id: userId }));
    const db = await this.db;
    // 删除前确认条目存在（删除不存在的 ID 幂等无害，不写墓碑）
    const strangerRow = await this.findContact(instanceId, 'stranger', userId);
    const existed = Boolean(target || strangerRow);
    // 决策 #22：仅移除联系人条目，会话与历史保留（不改 sessions/messages）；
    // friend/stranger 均可删（轻绑定：陌生人条目同样对联系人页可见、可移除）
    await db.execute("DELETE FROM contacts WHERE instance_id = $1 AND kind IN ('friend', 'stranger') AND remote_id = $2", [
      instanceId,
      userId,
    ]);
    if (existed) {
      // 操作持久化：记录好友墓碑，阻止 bot 回复/资料回查时的自动登记（upsertStranger）复活；
      // 重启后墓碑仍生效，用户显式重建同名好友（upsertFriend）时清除
      await this.recordTombstone(instanceId, 'friend', userId);
    }
  }

  async upsertGroup(instanceId: string, input: UpsertGroupInput): Promise<Group> {
    const name = (input.name ?? '').trim();
    if (!name) throw new Error(t('群名称不能为空'));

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

    // 编辑态快照（先于落库捕获）：群名是否变更 → syncSessionTitle 联动条件
    const existed = await this.findContact(instanceId, 'group', groupId);

    const db = await this.db;
    const now = nowUnixSec();
    // avatarPath 三态：undefined=保留原值（改群名更新不清群头像）→ KEEP 变体；string/null=设置/清除 → SET 变体。
    // INSERT VALUES 落原值（undefined 归一为 null——新增态落空）；remark 恒空串（群无备注语义）
    const avatarValue = input.avatarPath ?? null;
    const sql = input.avatarPath === undefined ? UPSERT_GROUP_KEEP_AVATAR_SQL : UPSERT_GROUP_SET_AVATAR_SQL;
    await db.execute(sql, [instanceId, groupId, name, avatarValue, now]);

    // 群名变更同步镜像群（跨实例机器人入群时建立；只动 origin='mirror' 行）
    if (existed && existed.name !== name) {
      await db.execute(
        "UPDATE contacts SET name = $2, updated_at = $3 WHERE kind = 'group' AND remote_id = $1 AND origin = 'mirror'",
        [groupId, name, now],
      );
    }
    // 用户显式新建/重建同名群（本实例）：清除本实例该群号解散墓碑（显式重建覆盖解散操作；
    // 其它实例的墓碑不受影响——合法清理不跨实例误清）
    await db.execute(
      "DELETE FROM contact_tombstones WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2",
      [instanceId, groupId],
    );

    // 会话联动（INC-3 v0.4.0）：upsert 后恒 ensure 群会话（幂等，peer=群号，标题=群名；
    // 已存在不覆盖标题）——会话列表立即出现该群；编辑态群名变更经 syncSessionTitle 刷新
    await this.session.ensureSession(instanceId, 'group', groupId, name);
    if (existed && existed.name !== name) {
      await this.session.syncSessionTitle(instanceId, 'group', groupId, name);
    }

    // memberCount 实时计数回填展示（含本人：不在成员行时合成 +1，与 listGroups 同口径）；
    // avatarPath 取落库后快照（三态生效结果）
    const identity = await this.getVirtualIdentity().catch(() => null);
    const selfId = identity?.qqNumber ?? '';
    const memberRows = await db.select<{ n: number; self_n: number }>(
      `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN user_id = $3 THEN 1 ELSE 0 END), 0) AS self_n
       FROM group_members WHERE instance_id = $1 AND group_id = $2`,
      [instanceId, groupId, selfId],
    );
    const dbMemberCount = Number(memberRows[0]?.n ?? 0);
    const hasSelf = Number(memberRows[0]?.self_n ?? 0) > 0;
    const memberCount = dbMemberCount + (selfId && !hasSelf ? 1 : 0);
    const saved = await this.findContact(instanceId, 'group', groupId);
    return {
      instanceId,
      groupId,
      name,
      ...(saved?.avatar_file ? { avatarPath: saved.avatar_file } : {}),
      memberCount,
      maxMemberCount: DEFAULT_GROUP_MAX_MEMBERS,
    };
  }

  async deleteGroup(instanceId: string, groupId: string): Promise<DeleteGroupResult> {
    if (!isValidOneBotId(groupId)) throw new Error(t('群号必须为 1-20 位纯数字：{id}', { id: groupId }));
    const db = await this.db;
    // 仅销毁目标实例与镜像群（origin='mirror'）的联系人、成员、会话与聊天记录；
    // 若其他实例存在同群号的非镜像独立群，不得连带误删。
    // plugin-sql 连接池跨 execute 不保证同连接（见 data.ts 头注释），此处不使用事务：
    // 先删会话与聊天记录、最后删联系人/成员，使半途失败重放时仍能由镜像群行重新圈定会话范围。
    const mirrorRows = await db.select<{ instance_id: string }>(
      "SELECT instance_id FROM contacts WHERE kind = 'group' AND remote_id = $1 AND origin = 'mirror'",
      [groupId],
    );
    const affectedInstances = [...new Set([instanceId, ...mirrorRows.map((r) => r.instance_id)])];
    const sessionIds: string[] = [];
    for (const instId of affectedInstances) {
      const rows = await db.select<{ id: string }>(
        "SELECT id FROM sessions WHERE instance_id = $1 AND type = 'group' AND peer_id = $2",
        [instId, groupId],
      );
      for (const r of rows) sessionIds.push(r.id);
    }

    for (const sid of sessionIds) {
      await db.execute(
        'DELETE FROM message_id_map WHERE local_message_id IN (SELECT id FROM messages WHERE session_id = $1)',
        [sid],
      );
      await db.execute('DELETE FROM messages WHERE session_id = $1', [sid]);
      await db.execute('DELETE FROM sessions WHERE id = $1', [sid]);
    }

    await db.execute("DELETE FROM contacts WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2", [
      instanceId,
      groupId,
    ]);
    await db.execute('DELETE FROM group_members WHERE instance_id = $1 AND group_id = $2', [instanceId, groupId]);
    // 镜像群随源群删除（origin='mirror' 仅此用途）
    await db.execute("DELETE FROM contacts WHERE kind = 'group' AND remote_id = $1 AND origin = 'mirror'", [groupId]);
    await db.execute(
      `DELETE FROM group_members
       WHERE group_id = $1
         AND instance_id NOT IN (SELECT instance_id FROM contacts WHERE kind = 'group' AND remote_id = $1)`,
      [groupId],
    );
    // 操作持久化：为受影响实例记录群聊解散墓碑——跨实例机器人入群重建镜像群时跳过该群号，
    // 重启后仍保持已解散；用户显式重建同名群（upsertGroup）时清除墓碑
    for (const instId of affectedInstances) {
      await this.recordTombstone(instId, 'group', groupId);
    }
    return { instanceIds: affectedInstances, sessionIds };
  }

  async addGroupMembers(instanceId: string, groupId: string, userIds: string[]): Promise<void> {
    if (!isValidOneBotId(groupId)) throw new Error(t('群号必须为 1-20 位纯数字：{id}', { id: groupId }));
    const db = await this.db;
    // 群必须已存在（联系人页 CRUD 语义：不隐式建群）
    const group = await this.findContact(instanceId, 'group', groupId);
    if (!group) throw new Error(t('群不存在：{id}', { id: groupId }));

    // 去重 + 逐个校验（非法 ID 绝不上库；selfId 与内置实例好友 10000 均允许——本人/机器人可在群内）
    const unique = [...new Set(userIds.map((u) => (u ?? '').trim()).filter((u) => u.length > 0))];
    for (const userId of unique) {
      if (!isValidOneBotId(userId)) throw new Error(t('成员账号 ID 必须为 1-20 位纯数字：{id}', { id: userId }));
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
    // 会话联动（INC-3 D1）：成员写成功后恒 ensure 群会话（幂等，peer=群号，标题=群名；
    // 已存在不覆盖标题）——与 upsertGroup「建群即 ensure」同口径；显示由 UI 按
    // nonSelfMemberCount 门控派生，不在此判断阈值。
    await this.session.ensureSession(instanceId, 'group', groupId, group.name);

    // 跨实例机器人入群 → 为它所属实例建立「镜像群」（2026-12-14 多 bot 群聊）：
    // 只有该实例的 contacts 里存在同号群，群消息扇出与它的 send_group_msg 回复才能闭环。
    const botOwner = await this.instanceBotIdMap();
    for (const userId of unique) {
      const owner = botOwner.get(userId);
      if (!owner || owner === instanceId) continue;
      await this.ensureMirrorGroup(owner, groupId, group.name, userId, now);
    }
  }

  async removeGroupMember(instanceId: string, groupId: string, userId: string): Promise<void> {
    if (!isValidOneBotId(groupId)) throw new Error(t('群号必须为 1-20 位纯数字：{id}', { id: groupId }));
    if (!isValidOneBotId(userId)) throw new Error(t('成员账号 ID 必须为 1-20 位纯数字：{id}', { id: userId }));
    const db = await this.db;
    const group = await this.findContact(instanceId, 'group', groupId);
    if (!group) throw new Error(t('群不存在：{id}', { id: groupId }));
    // 成员不在群内为幂等无操作（0 行删除），便于重复点击/重试语义
    await db.execute('DELETE FROM group_members WHERE instance_id = $1 AND group_id = $2 AND user_id = $3', [
      instanceId,
      groupId,
      userId,
    ]);
    // 移出的若是其它实例的机器人：它的镜像群随之失效（否则该实例会继续收到本群扇出）
    const owner = (await this.instanceBotIdMap()).get(userId);
    if (owner && owner !== instanceId) await this.dropMirrorGroup(owner, groupId);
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
    // 零报错兜底语义：非法 ID 静默跳过不落库（调用方已先行 parseOneBotIdParam 校验）；
    // 机器人自身 ID（V9：本实例派生值；兼容旧 persona 保留值 10000）不登记为陌生人
    if (!isValidOneBotId(userId)) return nickname;
    if (await this.isInstanceBotId(instanceId, userId)) return nickname;
    // 操作持久化：已删除好友不因自动登记复活（bot 回复/资料回查仍返回昵称，但不落 stranger 行）
    if (await this.isTombstoned(instanceId, 'friend', userId)) return nickname;
    const db = await this.db;
    const existing = await db.select<Pick<ContactRow, 'name'>>(
      "SELECT name FROM contacts WHERE instance_id = $1 AND kind = 'stranger' AND remote_id = $2 LIMIT 1",
      [instanceId, userId],
    );
    // 已登记沿用原名（不覆盖）；否则登记后返回传入昵称（并发冲突由 ON CONFLICT DO NOTHING 吸收）
    if (existing.length > 0 && existing[0].name) return existing[0].name;
    // 防异常对端无限刷爆陌生人表：单实例最多保留 2000 条陌生人记录，超限仅内存返回不落库
    const countRows = await db.select<{ count: number }>(
      "SELECT COUNT(*) AS count FROM contacts WHERE instance_id = $1 AND kind = 'stranger'",
      [instanceId],
    );
    if (Number(countRows[0]?.count ?? 0) >= 2000) return nickname;
    await db.execute(
      `INSERT INTO contacts (instance_id, remote_id, kind, name, remark, updated_at)
       VALUES ($1, $2, 'stranger', $3, '', $4)
       ON CONFLICT(instance_id, kind, remote_id) DO NOTHING`,
      [instanceId, userId, nickname, nowUnixSec()],
    );
    return nickname;
  }

  // ---------------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------------

  /** 记删除/解散墓碑（操作持久化：自动登记/镜像重建跳过被删对象；用户显式重建时清除） */
  private async recordTombstone(instanceId: string, kind: 'friend' | 'group', remoteId: string): Promise<void> {
    const db = await this.db;
    await db.execute(
      `INSERT INTO contact_tombstones (instance_id, kind, remote_id, deleted_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT(instance_id, kind, remote_id) DO UPDATE SET deleted_at = excluded.deleted_at`,
      [instanceId, kind, remoteId, nowUnixSec()],
    );
  }

  /** 是否处于删除/解散墓碑状态 */
  private async isTombstoned(instanceId: string, kind: 'friend' | 'group', remoteId: string): Promise<boolean> {
    const db = await this.db;
    const rows = await db.select<{ n: number }>(
      'SELECT COUNT(*) AS n FROM contact_tombstones WHERE instance_id = $1 AND kind = $2 AND remote_id = $3',
      [instanceId, kind, remoteId],
    );
    return Number(rows[0]?.n ?? 0) > 0;
  }

  /** 清除好友墓碑（用户显式 upsertFriend 重建/编辑时调用） */
  private async clearFriendTombstone(instanceId: string, userId: string): Promise<void> {
    const db = await this.db;
    await db.execute("DELETE FROM contact_tombstones WHERE instance_id = $1 AND kind = 'friend' AND remote_id = $2", [
      instanceId,
      userId,
    ]);
  }

  /** 按 (instance, kind, remote_id) 精确取联系人行 */
  private async findContact(instanceId: string, kind: 'friend' | 'group' | 'stranger', remoteId: string): Promise<ContactRow | null> {
    const db = await this.db;
    const rows = await db.select<ContactRow>(
      'SELECT * FROM contacts WHERE instance_id = $1 AND kind = $2 AND remote_id = $3 LIMIT 1',
      [instanceId, kind, remoteId],
    );
    return rows.length > 0 ? rows[0] : null;
  }

  /** 镜像群的源群实例（同群号非镜像群行的归属实例；多源时取最近更新者，无源群返回 null） */
  private async findMirrorSourceInstance(groupId: string): Promise<string | null> {
    const db = await this.db;
    const rows = await db.select<{ instance_id: string }>(
      "SELECT instance_id FROM contacts WHERE kind = 'group' AND remote_id = $1 AND COALESCE(origin, 'manual') <> 'mirror' ORDER BY updated_at DESC, instance_id ASC LIMIT 1",
      [groupId],
    );
    return rows.length > 0 ? rows[0].instance_id : null;
  }

  /** 定位实例内置好友行（V9：origin='instance' 为唯一权威标记，remote_id 为实例派生机器人 ID） */
  private async findInstanceFriendRow(instanceId: string): Promise<ContactRow | null> {
    const db = await this.db;
    const rows = await db.select<ContactRow>(
      "SELECT * FROM contacts WHERE instance_id = $1 AND kind = 'friend' AND origin = 'instance' LIMIT 1",
      [instanceId],
    );
    return rows.length > 0 ? rows[0] : null;
  }

  /** 是否本实例机器人自身账号（V9：内置行 remote_id；兼容旧 persona 保留值 10000） */
  private async isInstanceBotId(instanceId: string, userId: string): Promise<boolean> {
    if (userId === PERSONA_PEER_ID) return true;
    const builtin = await this.findInstanceFriendRow(instanceId);
    return builtin?.remote_id === userId;
  }

  /**
   * 机器人账号 → 所属实例 id（V9 派生值；兼容旧 bot_self_id 列值）。
   * 多 bot 群聊（2026-12-14）用它判定「这个成员是哪个实例的机器人」，从而建/删镜像群。
   */
  private async instanceBotIdMap(): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    try {
      const db = await this.db;
      const identity = await this.getVirtualIdentity().catch(() => null);
      const selfId = identity?.qqNumber ?? '';
      const exclusion = [selfId, PERSONA_PEER_ID].filter((x): x is string => Boolean(x));
      const rows = await db.select<{ id: string; bot_self_id: string | null }>(
        'SELECT id, bot_self_id FROM instances',
      );
      for (const row of rows) {
        map.set(deriveBotSelfId(row.id, exclusion), row.id);
        if (row.bot_self_id) map.set(row.bot_self_id, row.id);
      }
    } catch (err) {
      console.warn('[contacts] 读取实例机器人账号表失败（镜像群判定跳过）', err);
    }
    return map;
  }

  /**
   * 建立/刷新镜像群（跨实例机器人入群时）：目标实例的 contacts 里补一条同号群行
   * （origin='mirror'，不覆盖该实例已有的真实群名）并把机器人登记为成员。
   * 幂等：重复入群只刷新昵称/时间。
   */
  private async ensureMirrorGroup(
    targetInstanceId: string,
    groupId: string,
    groupName: string,
    botId: string,
    now: number,
  ): Promise<void> {
    // 操作持久化：该实例已解散过该群号 → 不再自动重建镜像群（重启后仍生效）
    if (await this.isTombstoned(targetInstanceId, 'group', groupId)) return;
    const db = await this.db;
    const existing = await this.findContact(targetInstanceId, 'group', groupId);
    if (!existing) {
      await db.execute(
        `INSERT INTO contacts (instance_id, remote_id, kind, name, remark, avatar_file, updated_at, origin, dirty)
         VALUES ($1, $2, 'group', $3, '', NULL, $4, 'mirror', 0)
         ON CONFLICT(instance_id, kind, remote_id) DO NOTHING`,
        [targetInstanceId, groupId, groupName, now],
      );
    } else if (existing.origin === 'mirror') {
      await db.execute(
        "UPDATE contacts SET name = $3, updated_at = $4 WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2",
        [targetInstanceId, groupId, groupName, now],
      );
    }
    const friend = await this.findFriendAcrossInstances(targetInstanceId, botId);
    await db.execute(
      `INSERT INTO group_members (instance_id, group_id, user_id, nickname, card, role, avatar_file, updated_at)
       VALUES ($1, $2, $3, $4, '', 'member', $5, $6)
       ON CONFLICT(instance_id, group_id, user_id) DO UPDATE SET
         nickname = excluded.nickname,
         avatar_file = COALESCE(excluded.avatar_file, group_members.avatar_file),
         updated_at = excluded.updated_at`,
      [targetInstanceId, groupId, botId, friend?.remark || friend?.name || `用户${botId}`, friend?.avatar_file ?? null, now],
    );
  }

  /** 删除镜像群及其成员行（只删 origin='mirror' 的群行，真实群不动） */
  private async dropMirrorGroup(targetInstanceId: string, groupId: string): Promise<void> {
    const db = await this.db;
    const row = await this.findContact(targetInstanceId, 'group', groupId);
    if (!row || row.origin !== 'mirror') return;
    await db.execute("DELETE FROM contacts WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2", [
      targetInstanceId,
      groupId,
    ]);
    await db.execute('DELETE FROM group_members WHERE instance_id = $1 AND group_id = $2', [
      targetInstanceId,
      groupId,
    ]);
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

  /** 保留 ID 清单：persona（恒在）+ 用户虚拟身份 + 各实例机器人账号 ID（派生值 + 旧配置值兼容） */
  private async reservedIds(): Promise<string[]> {
    const identity = await this.getVirtualIdentity().catch(() => null);
    const selfId = identity?.qqNumber ?? '';
    const reserved = new Set<string>([PERSONA_PEER_ID]);
    if (selfId) reserved.add(selfId);
    try {
      const db = await this.db;
      // 2026-12-03：botSelfId 配置已停用，机器人身份恒为实例内部 id 派生值；
      // 旧 bot_self_id 列值一并保留（存量数据避免撞号）。
      const instances = await db.select<{ id: string; bot_self_id: string | null }>(
        'SELECT id, bot_self_id FROM instances',
      );
      const exclusions = [selfId, PERSONA_PEER_ID].filter((x): x is string => Boolean(x));
      for (const row of instances) {
        if (row.bot_self_id) reserved.add(row.bot_self_id);
        reserved.add(deriveBotSelfId(row.id, exclusions));
      }
    } catch (err) {
      // 读取失败不阻断联系人操作；连接层仍会以派生 bot ID 区分身份
      console.warn('[contacts] 读取机器人账号保留 ID 失败', err);
    }
    return [...reserved];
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
