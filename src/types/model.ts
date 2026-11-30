/**
 * AstrLink 领域模型（契约唯一源之一）。
 * 全部 camelCase；与 OneBot wire 类型的转换由解析/序列化层（阶段二）完成。
 * 约定：message_id 等所有 OneBot ID 一律 string（int64 → string，ARCH §5.1）；内容统一为段数组。
 */
import type { GroupRole, Segment } from './onebot';

/** 消息方向：send=用户发出；receive=对端（bot persona）发来 */
export type MessageDirection = 'send' | 'receive';

/** 消息发送状态：pending=待上报；sent=已上报；failed=上报失败（可重试） */
export type MessageStatus = 'pending' | 'sent' | 'failed';

/** 会话类型 */
export type SessionType = 'private' | 'group';

/** 群成员角色（与 OneBot wire 取值一致） */
export type GroupMemberRole = GroupRole;

/** 消息发送者（UI 展示用三元组） */
export interface MessageSender {
  /** 发送者 账号 ID */
  userId: string;
  /** 发送者昵称 */
  nickname: string;
  /** 群名片（群消息有值；私聊为空） */
  card?: string;
}

/** 消息（领域模型；持久化与渲染共用同一模型，ARCH §5.1） */
export interface Message {
  /** 本地主键（uuid，与 OneBot message_id 无关） */
  localId: string;
  /** OneBot message_id（AstrLink 声明的 ID 空间，int64 → string）；发送确认后回填，pending 期为空 */
  messageId?: string;
  /** 所属实例 */
  instanceId: string;
  /** 所属会话 */
  sessionId: string;
  /** 方向 */
  direction: MessageDirection;
  /** 发送者 */
  sender: MessageSender;
  /** 内容段数组（CQ 码在解析层已归一化） */
  segments: Segment[];
  /** 发送状态 */
  status: MessageStatus;
  /** 消息时间（Unix 秒） */
  time: number;
  /** 引用回复目标消息的 message_id */
  replyToMessageId?: string;
  /** 已撤回标记（delete_msg 联动落库标记；M1 由调度层写入，UI 渲染撤回占位为后续事项） */
  recalled?: boolean;
}

/** 会话（列表项；私聊 peer 为对方 账号 ID，群聊 peer 为群号） */
export interface Session {
  /** 本地会话主键 */
  id: string;
  /** 所属实例 */
  instanceId: string;
  /** 会话类型 */
  type: SessionType;
  /** 对端 ID：private=对方 user_id；group=group_id */
  peerId: string;
  /** 会话标题（私聊=对方昵称；群聊=群名） */
  title: string;
  /** 未读数 */
  unread: number;
  /** 最后一条消息预览文本（由服务层从段数组提取） */
  lastMessagePreview: string;
  /** 最后活跃时间（Unix 秒，列表按此倒序） */
  updatedAt: number;
}

/** 联系人条目类别：friend=好友；stranger=陌生人（轻绑定语义，2026-11-22 拍板） */
export type ContactKind = 'friend' | 'stranger';

/**
 * 联系人条目来源（预留状态位，contacts 库列镜像）：当前恒 'manual'——bind 模式已退役
 * （INC-2 方案 A），'instance' 取值仅为恢复绑定的 schema 钩子保留（V6 迁移已清理存量行）。
 */
export type ContactOrigin = 'manual' | 'instance';

/** 联系人（好友/陌生人；聊天列表已有的对象联系人列表必须有——轻绑定） */
export interface Contact {
  /** 所属实例 */
  instanceId: string;
  /** 好友 账号 ID */
  userId: string;
  /** 昵称 */
  nickname: string;
  /** 备注名 */
  remark: string;
  /** 头像本地路径（媒体解析层产出，M2） */
  avatarPath?: string;
  /**
   * 条目类别（可选，缺省 'friend' 向后兼容）：'stranger' 为 send_private_msg 等未知 peer
   * 自动登记的陌生人（get_stranger_info / 零报错兜底路径），随 listFriends 一并对联系人页可见；
   * 轻绑定语义——陌生人仅是联系人页条目，不做"升级好友"（M3a 最小化）。
   */
  kind?: ContactKind;
  /**
   * 条目来源（可选，缺省 'manual' 向后兼容；contacts 库列镜像）：预留状态位——bind 模式已退役
   * （INC-2 方案 A），新增态恒落 'manual' 且无任何写路径置 'instance'（V6 迁移已清理存量
   * 'instance' 行），取值仅为恢复绑定的 schema 钩子保留。persona 合成条目不落库、不带本字段。
   */
  origin?: ContactOrigin;
  /**
   * 用户手改标记（可选，缺省 false 向后兼容；contacts 库列镜像）：由服务层 computeDirtyOnEdit
   * 维护（改昵称/设头像/清头像任一命中即置真、只置真不回退，仅改备注不置）——当前无同步消费者
   * （bind 模式已退役），作为恢复绑定的 schema 钩子保留。
   */
  dirty?: boolean;
}

/** 群 */
export interface Group {
  /** 所属实例 */
  instanceId: string;
  /** 群号 */
  groupId: string;
  /** 群名称 */
  name: string;
  /** 当前成员数 */
  memberCount?: number;
  /** 最大成员数 */
  maxMemberCount?: number;
  /** 群头像 dataURL（contacts.avatar_file 沿袭；listGroups/upsertGroup 提供，INC-3 v0.4.0） */
  avatarPath?: string;
  /**
   * 非本人成员数（group_members 实时计数排除用户虚拟身份 的行；INC-3 v0.4.0）。
   * listGroups 提供；群会话显示门控（不含本人的成员数 > 1）由 UI 层派生消费，
   * 服务层与 store 不裁剪。未配置虚拟身份时视为无本人，全员计入。
   */
  nonSelfMemberCount?: number;
}

/** 群成员 */
export interface GroupMember {
  /** 所属实例 */
  instanceId: string;
  /** 群号 */
  groupId: string;
  /** 成员 账号 ID */
  userId: string;
  /** 昵称 */
  nickname: string;
  /** 群名片（未设置时与昵称一致） */
  card: string;
  /** 群角色 */
  role: GroupMemberRole;
  /** 群等级（协议兼容字段，恒为 0） */
  level?: number;
}

/** 实例配置（一条反向 WS 连接，SPEC §3.1） */
export interface InstanceConfig {
  /** 本地主键（uuid） */
  id: string;
  /** 实例名称 */
  name: string;
  /** WS 地址 ws://<host>:<port>/<path>（路径可省略，保存/连接时自动补 /ws） */
  wsUrl: string;
  /** 访问令牌：远端实例强制（保存时校验）；UI 永不明文回显（D7）；日志脱敏 */
  accessToken?: string;
  /** 心跳间隔（秒，默认 15） */
  heartbeatIntervalSec: number;
  /** 启用状态（禁用实例不连接） */
  enabled: boolean;
  /** 显示昵称（V3）：机器人昵称——覆盖该实例 AstrBot 会话标题与登录信息昵称，缺省 "AstrBot" */
  displayName?: string;
  /** 显示头像 dataURL（V3）：同上覆盖 AstrBot 会话头像，缺省用首字母占位 */
  avatarPath?: string;
  /**
   * 机器人账号 ID（V7，身份拆分 2026-11-30）：AstrBot 侧的 bot 账号 ID /
   * 反向 WS 的 X-Self-ID / 登录信息。缺省（空）时由实例内部 id 派生 9 位数字兜底；
   * 配置后必须全局唯一且 ≠ 虚拟身份（用户账号）。
   */
  botSelfId?: string;
}

/** 虚拟身份（全局唯一，向导产出；用户账号：消息发送者 ID/昵称/头像。机器人账号见 InstanceConfig.botSelfId） */
export interface VirtualIdentity {
  /** 账号 ID（用户） */
  qqNumber: string;
  /** 昵称（会话展示 + get_login_info 响应） */
  nickname: string;
  /** 头像本地路径（媒体解析层产出，M2） */
  avatarPath?: string;
}

/** 连接状态字面量 */
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';

/** 连接状态（含错误消息与重连轮次，按实例区分） */
export interface ConnectionState {
  /** 所属实例 */
  instanceId: string;
  /** 当前状态 */
  status: ConnectionStatus;
  /** 说明文本（error/reconnecting 的原因；正常流转为空） */
  message?: string;
  /** 重连轮次（第 N 次指数退避尝试，从 1 起） */
  attempt?: number;
  /** 进入当前状态的时刻（Unix 毫秒） */
  since?: number;
}
