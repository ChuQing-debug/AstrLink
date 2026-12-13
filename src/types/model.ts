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
  /**
   * UI-only：本次运行中新到达的接收消息标记（不落库）。流式输出仅消费该标记，
   * 历史水合/自己发送的消息恒无此字段。
   */
  live?: boolean;
  /** UI-only：到达时刻（Unix 毫秒，与 live 配套、不落库）——打字机以它为动画起点 */
  liveAt?: number;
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
 * 联系人条目来源（contacts.origin 列镜像）：
 * - 'manual'：用户手动添加的好友/陌生人/群；
 * - 'instance'：实例绑定内置好友（每实例一条，userId='10000'，V8 起落库）——资料默认跟随
 *   实例 displayName/avatarPath，用户经编辑入口改昵称/头像后 dirty=1 停止跟随。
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
   * 条目来源（可选，缺省 'manual' 向后兼容；contacts 库列镜像）：
   * - 'instance'：实例绑定内置好友（每实例恒一条 userId='10000'，V8 落库；listFriends 置顶）；
   * - 'manual'：用户手动条目。内置条目可编辑昵称/头像（dirty 停跟随），不可删除。
   */
  origin?: ContactOrigin;
  /**
   * 用户手改标记（可选，缺省 false 向后兼容；contacts 库列镜像）：仅内置实例好友消费——
   * 改昵称/设头像/清头像任一命中即置真（computeDirtyOnEdit，只置真不回退，仅改备注不置），
   * 置真后实例 displayName/avatarPath 变更不再同步到该条目。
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
   * listGroups 提供；群会话显示门控（不含本人的成员数 ≥ 1 / 有历史 / 当前选中，见
   * lib/session-visibility）由 UI 层派生消费，服务层与 store 不裁剪。未配置虚拟身份时视为无本人，全员计入。
   */
  nonSelfMemberCount?: number;
  /**
   * 镜像群标记（2026-12-14 多 bot 群聊）：跨实例机器人被加入某个群时，为它所属实例自动建立的
   * 同号群行（contacts.origin='mirror'）。镜像群只用于「群消息扇出 + 该实例 send_group_msg 校验」，
   * 不在联系人页作为真实群展示（群归属仍是源群所在实例）。
   */
  mirror?: boolean;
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
  /**
   * 显示昵称（V3；V8 起为内置好友默认值）：机器人昵称——实例保存时同步到该实例内置好友行
   * （contacts.remote_id='10000'）的默认昵称；用户在好友编辑入口自定义后（dirty）不再跟随。
   */
  displayName?: string;
  /**
   * 显示头像 dataURL（V3；V8 起为内置好友默认值）：同上，实例保存时同步到内置好友行；
   * 用户自定义后（dirty）不再跟随。缺省用首字母/纯色占位。
   */
  avatarPath?: string;
  /**
   * 机器人账号 ID（V7 引入；2026-12-03 已停用配置与显示）：字段保留仅为兼容旧调用方；
   * instances.bot_self_id 列保留在库中但不再写入/显示，UI 不再提供设置；连接层恒使用由实例
   * 内部 id 派生的 9 位数字 ID（deriveBotSelfId，避开虚拟身份与 persona 10000）。
   */
  botSelfId?: string;
}

/** 虚拟身份（全局唯一，向导产出；用户账号：消息发送者 ID/昵称/头像。机器人身份由实例内部 id 派生，见 deriveBotSelfId） */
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
