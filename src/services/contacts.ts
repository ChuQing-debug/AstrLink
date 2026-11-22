/**
 * IContactService：好友/群/群成员查询、虚拟身份读写与虚拟联系人写路径（M3a 联系人基座）。
 * 联系人数据由实现层持有（Tauri 适配器落 contacts + group_members 表；Mock 适配器持 MockWorld）。
 *
 * M3a 语义约定（决策 #20/#21/#22，详见 PROGRESS §6）：
 * - persona 好友（AstrBot 展示条目，user_id=10000）不落库：listFriends 头部合成（恒在、置顶、不可删）；
 * - 虚拟好友/群 ID：自动分配（10 位随机数字 + 全库查重）或自定义；统一校验 1-20 位纯数字且
 *   非保留值（虚拟身份 selfId、persona '10000'，S-1 红线）——校验与分配器为本文件共享纯函数，
 *   Mock/Tauri 双适配器共用，单测直测；
 * - 校验失败一律抛 Error（消息含原因，面向 UI 文案），绝不上库；
 * - 添加好友成功后自动 ensure 私聊会话（title=remark||nickname），会话列表立即出现；
 *   改名/备注 → 同实例同名会话标题联动刷新（无会话则跳过）；删除联系人仅移除条目，
 *   会话与历史保留（决策 #22）；
 * - 群在 M3a 仅存在于联系人页，不建会话（send_group_msg 于 M3b 落地，决策 #22）。
 */
import type { Contact, Group, GroupMember, VirtualIdentity } from '@/types';
import { isValidOneBotId } from './utils';

// ---------------------------------------------------------------------------
// persona 好友常量（get_friend_list / 联系人页 / 连接层共用口径）
// ---------------------------------------------------------------------------

/** persona 好友的固定 peer id（AstrBot 展示条目；虚拟好友/群 ID 的保留值之一） */
export const PERSONA_PEER_ID = '10000';

/** persona 好友展示昵称（会话标题/消息发送者/get_friend_list 统一口径） */
export const PERSONA_NICKNAME = 'AstrBot';

/** 虚拟群 max_member_count 的协议兼容缺省值（本地不存该列，查询档按此口径回填；与 Mock 世界同源） */
export const DEFAULT_GROUP_MAX_MEMBERS = 500;

// ---------------------------------------------------------------------------
// 虚拟联系人 ID 校验与分配（共享纯函数，双适配器 + 单测共用）
// ---------------------------------------------------------------------------

/**
 * 校验用户自定义的虚拟联系人 ID（好友/群通用，S-1 红线）：
 * - 形态：1-20 位纯数字（复用 isValidOneBotId 白名单，切断注入污点链）；
 * - 保留值：persona（'10000'）与虚拟身份 selfId 不可占用（由调用方传入保留清单）。
 * 返回 null 表示合法；否则返回面向 UI 的中文错误说明（不含"QQ"字样，绝不上库）。
 */
export function validateVirtualContactId(id: string, reservedIds: readonly string[] = [PERSONA_PEER_ID]): string | null {
  if (!isValidOneBotId(id)) return `账号 ID 必须为 1-20 位纯数字：${id}`;
  if (reservedIds.includes(id)) return `账号 ID ${id} 为系统保留值，不可用于虚拟联系人`;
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
  throw new Error('账号 ID 自动分配失败：连续随机碰撞（请重试）');
}

// ---------------------------------------------------------------------------
// upsert 输入
// ---------------------------------------------------------------------------

/** 好友 upsert 输入（userId 缺省=自动分配；avatarPath 缺省=保留原值，不清空） */
export interface UpsertFriendInput {
  /** 账号 ID：自定义时统一校验（形态 + 保留值）；缺省自动分配 */
  userId?: string;
  /** 昵称（必填，trim 后非空） */
  nickname: string;
  /** 备注名（可选；未传按空串处置；显示名口径 remark||nickname） */
  remark?: string;
  /** 头像本地路径（可选；未传保留原值） */
  avatarPath?: string;
}

/** 群 upsert 输入（groupId 缺省=自动分配；群名必填） */
export interface UpsertGroupInput {
  /** 群号：自定义时统一校验（形态 + 保留值）；缺省自动分配 */
  groupId?: string;
  /** 群名称（必填，trim 后非空） */
  name: string;
}

// ---------------------------------------------------------------------------
// 服务接口
// ---------------------------------------------------------------------------

/** 联系人服务接口 */
export interface IContactService {
  /**
   * 实例的好友列表（含陌生人，轻绑定口径 2026-11-22 拍板：聊天列表有的对象联系人列表必须有）。
   * - 头部合成 persona 条目 {userId:'10000', nickname:'AstrBot', kind:'friend'}（恒在、置顶、不可删）；
   * - kind 字段标注条目类别（缺省语义 'friend'）；'stranger' 为未知 peer 自动登记条目；
   * - 排序：friend 在前、stranger 在后，各自按 userId 升序。
   */
  listFriends(instanceId: string): Promise<Contact[]>;
  /** 实例的群列表（memberCount 按群成员表实时计数） */
  listGroups(instanceId: string): Promise<Group[]>;
  /** 指定群的成员列表 */
  listGroupMembers(instanceId: string, groupId: string): Promise<GroupMember[]>;
  /** 跨群按 userId 找单个群成员（get_stranger_info / 消息头像解析用；不存在返回 null） */
  findGroupMember(instanceId: string, userId: string): Promise<GroupMember | null>;
  /** 读取虚拟身份（全局唯一；从未配置时返回 null，由向导产出） */
  getVirtualIdentity(): Promise<VirtualIdentity | null>;
  /** 保存虚拟身份（向导提交；覆盖式更新） */
  saveVirtualIdentity(v: VirtualIdentity): Promise<void>;
  /**
   * 好友 upsert：新增后自动 ensure 私聊会话（title=remark||nickname）；
   * 更新时联动同实例同名会话标题刷新（无会话则跳过）与群成员昵称同步（群名片 card 不联动）。
   * 不接受把 stranger 升级好友：userId 与已登记陌生人撞号时抛 Error（M3a 最小化，不做"加为好友"）。
   * 校验失败抛 Error（消息含原因），绝不上库。
   */
  upsertFriend(instanceId: string, input: UpsertFriendInput): Promise<Contact>;
  /** 删除联系人（friend/stranger 均生效；persona '10000' 直接拒绝；仅移除条目，会话与历史保留） */
  deleteFriend(instanceId: string, userId: string): Promise<void>;
  /** 群 upsert（M3a 群不建会话）；校验失败抛 Error */
  upsertGroup(instanceId: string, input: UpsertGroupInput): Promise<Group>;
  /** 删除群（连同群成员表行；会话与历史保留） */
  deleteGroup(instanceId: string, groupId: string): Promise<void>;
  /**
   * 群成员批量增（幂等，已在群内则刷新昵称）：成员资料从好友表解析（remark||nickname），
   * 跨实例聚合（2026-11-22 拍板：候选可来自任意实例）——优先群所在实例的好友表，查不到
   * 再跨实例查询（任一实例命中即用其资料），仍查不到才 `用户{userId}` 兜底。
   * 群成员行仍落群所在实例（PK 语义不变，资料为登记时快照）；群不存在或含非法/保留 ID 抛 Error。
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
