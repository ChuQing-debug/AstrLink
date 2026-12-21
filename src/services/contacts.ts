/**
 * IContactService：好友/群/群成员查询、虚拟身份读写与虚拟联系人写路径（M3a 联系人基座）。
 * 联系人数据由实现层持有（Tauri 适配器落 contacts + group_members 表；Mock 适配器持 MockWorld）。
 *
 * M3a 语义约定（决策 #20/#21/#22）：
 * - 每个已配置实例在好友列表恒有一条内置条目（V8 起落库 origin='instance'，不再由 listFriends
 *   头部合成；V9 起 userId=该实例机器人派生 ID，与 wire self_id 同源，多实例互不同号）：
 *   资料默认跟随实例 displayName/avatarPath，实例保存时同步；用户经好友编辑入口改昵称/头像后
 *   置 dirty，停止跟随；内置条目不可删除；
 * - 虚拟好友/群 ID：自动分配（10 位随机数字 + 全库查重）或自定义；统一校验 1-20 位纯数字且
 *   非保留值（用户虚拟身份、persona '10000'、各实例机器人账号，S-1 红线）——校验与分配器为
 *   本文件共享纯函数，Mock/Tauri 双适配器共用，单测直测；
 * - 校验失败一律抛 Error（消息含原因，面向 UI 文案），绝不上库；
 * - 添加好友成功后自动 ensure 私聊会话（title=remark||nickname），会话列表立即出现；
 *   改名/备注 → 同实例同名会话标题联动刷新（无会话则跳过）；内置条目编辑时联动主会话
 *   （peer=用户虚拟身份）标题；删除联系人仅移除条目，会话与历史保留（决策 #22）；
 * - 群 upsert（INC-3 v0.4.0）：upsert 后幂等 ensure 群会话（type='group'，peer=群号，标题=群名），
 *   会话列表立即出现；编辑态群名变更经 syncSessionTitle 联动刷新；群头像 dataURL 沿
 *   contacts.avatar_file 惯例（UpsertGroupInput.avatarPath 三态，与好友同先例）；
 *   listGroups 提供 avatarPath 与 nonSelfMemberCount（group_members 排除用户虚拟身份 计数）；
 *   群会话显示门控 = 不含本人的成员数 > 1，由 UI 层派生（服务层不裁剪）；
 * - 内置实例好友（V8）：origin='instance' + dirty 列恢复为实际消费路径——实例保存同步默认资料
 *   （dirty=1 豁免），好友编辑入口维护 dirty（computeDirtyOnEdit）。
 */
import { t } from '@/lib/i18n';
import type { Contact, Group, GroupMember, VirtualIdentity } from '@/types';
import { deriveBotSelfId, isValidOneBotId } from './utils';

// ---------------------------------------------------------------------------
// persona 好友常量（get_friend_list / 联系人页 / 连接层共用口径）
// ---------------------------------------------------------------------------

/** persona 保留 id（历史内置条目常量 / 虚拟好友与群 ID 的保留值之一；V9 起内置条目改用实例派生 ID） */
export const PERSONA_PEER_ID = '10000';

/** persona 协议兜底昵称（内置好友未设置昵称/sender 快照为空时使用；展示以好友记录为准） */
export const PERSONA_NICKNAME = 'AstrBot';

/** 虚拟群 max_member_count 的协议兼容缺省值（本地不存该列，查询档按此口径回填；与 Mock 世界同源） */
export const DEFAULT_GROUP_MAX_MEMBERS = 500;

// ---------------------------------------------------------------------------
// 内置实例好友（每实例一条，V8 落库；双适配器 / 显示解析共用口径）
// ---------------------------------------------------------------------------

/** 实例内置好友的默认昵称：实例显示昵称 trim 非空优先，否则实例名称（名称必填） */
export function instanceFriendDefaultName(instance: { name: string; displayName?: string | null }): string {
  return instance.displayName?.trim() || instance.name.trim() || t('未命名实例');
}

/**
 * 实例内置机器人联系人的账号 ID（V9 按实例轮换）：
 * 与连接层 wire self_id 同源（deriveBotSelfId(instanceId)），保证「一个实例一个机器人身份」——
 * 多实例下联系人/群成员不再共用 persona 保留值 '10000'，可互相区分。
 * 排除用户虚拟身份与 persona 保留值（命中则加盐重算，结果稳定可复现）。
 */
export function instanceFriendId(instanceId: string, identityQq?: string | null): string {
  const exclude = [identityQq ?? '', PERSONA_PEER_ID].filter((x): x is string => Boolean(x));
  return deriveBotSelfId(instanceId, exclude);
}

/** 是否实例绑定内置好友条目（V9：origin='instance' 为唯一权威标记；userId 已按实例派生） */
export function isInstanceFriend(friend: Pick<Contact, 'origin'>): boolean {
  return friend.origin === 'instance';
}

/**
 * 内置实例好友的展示名（统一口径）：备注 > 昵称 > 实例名称；仍为空时兜底 AstrBot 协议昵称。
 * fallbackInstanceName 由调用方传入实例配置 name（实例缺失时可省略）。
 */
export function instanceFriendDisplayName(
  friend: Pick<Contact, 'nickname' | 'remark'>,
  fallbackInstanceName?: string | null,
): string {
  return (
    friend.remark.trim() ||
    friend.nickname.trim() ||
    fallbackInstanceName?.trim() ||
    PERSONA_NICKNAME
  );
}

// ---------------------------------------------------------------------------
// 虚拟联系人 ID 校验与分配（共享纯函数，双适配器 + 单测共用）
// ---------------------------------------------------------------------------

/**
 * 校验用户自定义的虚拟联系人 ID（好友/群通用，S-1 红线）：
 * - 形态：1-20 位纯数字（复用 isValidOneBotId 白名单，切断注入污点链）；
 * - 保留值：persona（'10000'）与用户虚拟身份 不可占用（由调用方传入保留清单）。
 * 返回 null 表示合法；否则返回面向 UI 的中文错误说明（不含"QQ"字样，绝不上库）。
 */
export function validateVirtualContactId(id: string, reservedIds: readonly string[] = [PERSONA_PEER_ID]): string | null {
  if (!isValidOneBotId(id)) return t('账号 ID 必须为 1-20 位纯数字：{id}', { id });
  if (reservedIds.includes(id)) return t('账号 ID {id} 为系统保留值，不可用于虚拟联系人', { id });
  return null;
}

/** 自动分配的最大尝试次数（10 位空间约 9e9，连续碰撞概率可忽略；超限按异常处置防死循环） */
const VIRTUAL_ID_MAX_ATTEMPTS = 32;

/**
 * 自动分配虚拟联系人 ID：10 位随机数字、避开保留值与 isTaken 命中的已占用 ID。
 * isTaken 由实现层注入（Tauri 查库 / Mock 查内存世界），保持本函数为纯同步逻辑。
 */
export function allocateVirtualContactId(
  isTaken: (id: string) => boolean,
  reservedIds: readonly string[] = [PERSONA_PEER_ID],
): string {
  for (let attempt = 0; attempt < VIRTUAL_ID_MAX_ATTEMPTS; attempt += 1) {
    // [1e9, 1e10) 均匀取整 → 恒为 10 位且无前导零
    const id = String(Math.floor(1e9 + Math.random() * 9e9));
    if (!reservedIds.includes(id) && !isTaken(id)) return id;
  }
  throw new Error(t('账号 ID 自动分配失败：连续随机碰撞（请重试）'));
}

// ---------------------------------------------------------------------------
// 编辑态 dirty 计算（共享纯函数，双适配器 + 单测共用；当前无同步消费者，为恢复绑定预留）
// ---------------------------------------------------------------------------

/**
 * 好友编辑态 dirty 计算（服务层单点，双适配器共用同一规则，Tauri/Mock 不得各自实现）：
 * dirty_next = 既有 dirty OR (trim 后新昵称 ≠ 库中旧 name) OR (avatarPath 输入非 undefined)。
 * 即改昵称、设头像（string）、清头像（null）任一命中即置真；仅改备注不变；已 dirty 恒保持
 * （只置真不回退——用户手改过的内置实例好友此后不再跟随实例 displayName/avatarPath 变更）。
 * 仅实例内置好友消费本规则；manual 好友仍照常计算（列镜像口径，无同步消费者）。
 */
export function computeDirtyOnEdit(prevDirty: boolean, prevName: string, nextNickname: string, avatarTouched: boolean): boolean {
  return prevDirty || nextNickname !== prevName || avatarTouched;
}

// ---------------------------------------------------------------------------
// upsert 输入
// ---------------------------------------------------------------------------

/**
 * 好友 upsert 输入（userId 缺省=自动分配）。
 * avatarPath 三态语义（本契约关键约定，双适配器一致）：
 * - undefined（缺省）→ 保留库中原值（改名/改备注不应清掉已设置的头像）；
 * - null → 清除头像（置空）；
 * - string → 设置为该路径。
 */
export interface UpsertFriendInput {
  /** 账号 ID：自定义时统一校验（形态 + 保留值）；缺省自动分配 */
  userId?: string;
  /** 昵称（必填，trim 后非空） */
  nickname: string;
  /** 备注名（可选；未传按空串处置；显示名口径 remark||nickname） */
  remark?: string;
  /** 头像本地路径（三态：undefined=保留原值 / null=清除 / string=设置；见接口注释） */
  avatarPath?: string | null;
}

/**
 * 群 upsert 输入（groupId 缺省=自动分配；群名必填）。
 * avatarPath 三态语义（沿好友 UpsertGroupInput 同名先例，双适配器一致，本契约关键约定）：
 * - undefined（缺省）→ 保留库中原值（改群名不应清掉已设置的群头像）；
 * - null → 清除群头像（置空）；
 * - string → 设置为该 dataURL（2MB 上限由调用方 readImageAsDataUrl 保证）。
 */
export interface UpsertGroupInput {
  /** 群号：自定义时统一校验（形态 + 保留值）；缺省自动分配 */
  groupId?: string;
  /** 群名称（必填，trim 后非空） */
  name: string;
  /** 群头像 dataURL（三态：undefined=保留原值 / null=清除 / string=设置；见接口注释） */
  avatarPath?: string | null;
}

// ---------------------------------------------------------------------------
// 服务接口
// ---------------------------------------------------------------------------

/** 解散群聊结果：实际受影响的实例（目标 + 该群号镜像群）与已删会话 id（供 sessionStore 精确清缓存） */
export interface DeleteGroupResult {
  instanceIds: string[];
  sessionIds: string[];
}

/** 联系人服务接口 */
export interface IContactService {
  /**
   * 实例的好友列表（含内置实例好友与陌生人，轻绑定口径 2026-11-22 拍板：聊天列表有的对象
   * 联系人列表必须有）。
   * - 每个已配置实例恒有一条内置条目 {userId:'10000', origin:'instance'}（V8 落库、置顶、不可删；
   *   资料默认跟随实例 displayName/avatarPath，用户可自定义昵称/头像并置 dirty 停跟随）；
   * - kind 字段标注条目类别（缺省语义 'friend'）；'stranger' 为未知 peer 自动登记条目；
   * - 排序：内置条目在前，其次 friend，最后 stranger，各自按 userId 升序。
   */
  listFriends(instanceId: string): Promise<Contact[]>;
  /**
   * 实例的群列表：memberCount 含用户本人（本人不在群成员表时合成 +1），nonSelfMemberCount
   * 排除虚拟身份 selfId（未配置身份时全员计入），avatarPath 沿 contacts.avatar_file 映射（无则省略键）。
   */
  listGroups(instanceId: string): Promise<Group[]>;
  /**
   * 群是否存在（instances 侧的轻量判定，供群消息扇出使用）：
   * 存在即代表该实例的机器人「在这个群」——镜像群（origin='mirror'，跨实例机器人加入群时自动建立）
   * 同样计入。实现层保证单次查询级代价（不拉成员计数/头像）。
   */
  hasGroup(instanceId: string, groupId: string): Promise<boolean>;
  /**
   * 指定群的成员列表：恒包含用户本人（虚拟身份；不在 group_members 时合成置顶，role='member'），
   * 群不存在时返回空数组。UI 群详情/@ 候选与协议档共用此口径。
   */
  listGroupMembers(instanceId: string, groupId: string): Promise<GroupMember[]>;
  /** 跨群按 userId 找单个群成员（get_stranger_info / 消息头像解析用；不存在返回 null） */
  findGroupMember(instanceId: string, userId: string): Promise<GroupMember | null>;
  /** 读取虚拟身份（全局唯一；从未配置时返回 null，由向导产出） */
  getVirtualIdentity(): Promise<VirtualIdentity | null>;
  /**
   * 保存虚拟身份：账号 ID 只允许首次设置（已有非空 ID 时传入不同 ID 抛 Error，不得写库/改内存）；
   * 昵称与头像可随时更新。
   */
  saveVirtualIdentity(v: VirtualIdentity): Promise<void>;
  /**
   * 好友 upsert：新增后自动 ensure 私聊会话（title=remark||nickname）；
   * 更新时联动同实例同名会话标题刷新（无会话则跳过）与群成员昵称同步（群名片 card 不联动）。
   * 内置实例好友（userId='10000'）允许编辑：仅限已存在的 origin='instance' 行（校验失败抛错），
   * 昵称/头像变更置 dirty（停止跟随实例资料），并联动主会话（peer=用户虚拟身份）标题。
   * 不接受把 stranger 升级好友：userId 与已登记陌生人撞号时抛 Error（M3a 最小化，不做"加为好友"）。
   * 校验失败抛 Error（消息含原因），绝不上库。
   */
  upsertFriend(instanceId: string, input: UpsertFriendInput): Promise<Contact>;
  /** 删除联系人（friend/stranger 均生效；内置实例好友 '10000' 直接拒绝；仅移除条目，会话与历史保留） */
  deleteFriend(instanceId: string, userId: string): Promise<void>;
  /**
   * 群 upsert（INC-3 v0.4.0）：upsert 后幂等 ensure 群会话（type='group'，peer=群号，标题=群名）；
   * 编辑态群名变更经 syncSessionTitle 联动刷新。avatarPath 三态见 UpsertGroupInput 注释。
   * 校验失败抛 Error。
   */
  upsertGroup(instanceId: string, input: UpsertGroupInput): Promise<Group>;
  /**
   * 解散群聊：删除目标实例与该群号镜像群（origin='mirror'）的群行/成员行，以及受影响实例中
   * 该群号的会话与聊天记录（message_id_map → messages → sessions）；其它实例的同群号独立群
   * 不受影响。返回实际受影响的实例与已删会话 id，供 store 精确清缓存。
   */
  deleteGroup(instanceId: string, groupId: string): Promise<DeleteGroupResult>;
  /**
   * 群成员批量增（幂等，已在群内则刷新昵称）：成员资料从好友表解析（remark||nickname），
   * 跨实例聚合（2026-11-22 拍板：候选可来自任意实例）——优先群所在实例的好友表，查不到
   * 再跨实例查询（任一实例命中即用其资料），仍查不到才 `用户{userId}` 兜底。
   * 2026-12-03：允许把内置实例好友（userId='10000'）与用户本人（selfId）加入群；
   * 群成员行仍落群所在实例（PK 语义不变，资料为登记时快照）；群不存在或含非法 ID 抛 Error。
   */
  addGroupMembers(instanceId: string, groupId: string, userIds: string[]): Promise<void>;
  /** 移除群成员（成员不在群内为幂等无操作；群不存在抛 Error） */
  removeGroupMember(instanceId: string, groupId: string, userId: string): Promise<void>;
  /** 按 userId 解析好友显示名（remark||nickname；未知/非法 ID 返回 null——连接层与 UI 显示共用） */
  resolveContactName(instanceId: string, userId: string): Promise<string | null>;
  /**
   * 自动登记陌生人（get_stranger_info / 未知 peer 寻址的零报错兜底；幂等，已存在沿用原名不覆盖）。
   * 返回登记后生效的显示名；非法 ID 静默跳过返回传入昵称（零报错语义，调用方已先行校验）。
   */
  upsertStranger(instanceId: string, userId: string, nickname: string): Promise<string>;
}
