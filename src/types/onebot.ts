/**
 * OneBot v11 协议类型（契约唯一源之一）。
 *
 * 命名约定（本文件头部统一说明，全契约生效）：
 * - `Segment` / `OneBotEvent` 为 **归一化形态（camelCase）**：UI/store 高频消费，字段经解析层统一；
 *   线上原始 JSON（snake_case）由阶段二解析/序列化层负责转换（RawSegment 等见下）。
 * - `ActionRequest.params` 与 action 响应 `data` 载荷保持 **wire 原样（snake_case）**：
 *   它们是协议管道透传物，几乎不被 UI 直接触碰。
 * - 所有 OneBot ID（user_id / group_id / message_id）一律 string（int64 → string，ARCH §5.1）。
 * - 消息内容统一为段数组；CQ 码字符串在解析层归一化，本文件仅定义类型。
 */

// ---------------------------------------------------------------------------
// 协议常量
// ---------------------------------------------------------------------------

/** 心跳默认间隔（秒）——内部规格 §2：默认 15s，可按实例配置覆盖 */
export const DEFAULT_HEARTBEAT_INTERVAL_SEC = 15;

/** OneBot v11 协议版本标识（get_version_info 响应的 protocol_version） */
export const ONEBOT_PROTOCOL_VERSION = 'v11';

/** WS 握手鉴权头名（值为 `Bearer <access_token>`） */
export const WS_AUTH_HEADER = 'Authorization';

/** WS 握手 self_id 头名（实测缺失 → 服务端 400） */
export const WS_SELF_ID_HEADER = 'X-Self-ID';

/** WS 握手客户端角色头名（实测缺失 → 服务端 400） */
export const WS_CLIENT_ROLE_HEADER = 'X-Client-Role';

/** WS 握手客户端角色取值：Universal（单连接双向承载事件与 action，实测验证） */
export const WS_CLIENT_ROLE_UNIVERSAL = 'Universal';

// ---------------------------------------------------------------------------
// 消息段（Segment）
// ---------------------------------------------------------------------------

/** 文本段 */
export interface TextSegment {
  type: 'text';
  /** 文本内容 */
  data: { text: string };
}

/** 表情段（face 码，M2 接表情映射表） */
export interface FaceSegment {
  type: 'face';
  /** 表情码：通常为数字，个别实现给字符串，解析层透传不归一化 */
  data: { id: number | string; text?: string };
}

/** 图片段 */
export interface ImageSegment {
  type: 'image';
  /** file：发送时可为 http/base64/file 源或文件名；接收时 url 为可下载地址 */
  data: { file: string; url?: string; fileName?: string; fileSize?: number };
}

/** 语音段（接收渲染播放；拖入音频文件时作为发送段，base64:// 内联） */
export interface RecordSegment {
  type: 'record';
  data: { file: string; url?: string; fileName?: string };
}

/** @ 段（qq 为归一化后的 string，'all' 表示全体成员） */
export interface AtSegment {
  type: 'at';
  data: { qq: string };
}

/** 引用回复段（id 为被引用消息的 message_id，int64 → string） */
export interface ReplySegment {
  type: 'reply';
  data: { id: string };
}

/** 合并转发节点段：引用已有消息的形态 */
export interface NodeRefSegment {
  type: 'node';
  data: { id: string };
}

/** 合并转发节点段：内联自定义内容的形态（bot 发来的合并转发直接内联渲染，内部规格 §4.3） */
export interface NodeInlineSegment {
  type: 'node';
  data: { userId: string; nickname: string; content: Segment[] | string };
}

/** 合并转发引用段（id 为 forward_id，展开时经 get_forward_msg 回查） */
export interface ForwardSegment {
  type: 'forward';
  data: { id: string };
}

/** 未知/扩展段：解析层把无法识别的段归一化为此类型，保留原始信息以便兜底渲染占位 */
export interface UnknownSegment {
  type: 'unknown';
  data: { /** 原始段类型名（如 'json'、'video'） */ originalType: string; /** 原始 data 原样保留 */ raw: Record<string, unknown> };
}

/** 消息段判别联合（含 unknown 扩展位；switch 收窄后各分支为具体类型） */
export type Segment =
  | TextSegment
  | FaceSegment
  | ImageSegment
  | RecordSegment
  | AtSegment
  | ReplySegment
  | NodeRefSegment
  | NodeInlineSegment
  | ForwardSegment
  | UnknownSegment;

/** 消息段类型名的字面量联合 */
export type SegmentType = Segment['type'];

/** 线上原始段（wire JSON 形态，data 不定形）：解析层输入，转为归一化 Segment */
export interface RawSegment {
  type: string;
  data: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// 事件（OneBotEvent，AstrLink 生成并上报给 AstrBot）
// ---------------------------------------------------------------------------

/** 事件公共头 */
export interface OneBotEventBase {
  /** 事件大类 */
  postType: 'message' | 'meta_event' | 'notice';
  /** 机器人（即 AstrLink 虚拟身份）账号 ID */
  selfId: string;
  /** 事件时间戳（Unix 秒） */
  time: number;
}

/** 私聊消息事件 */
export interface PrivateMessageEvent extends OneBotEventBase {
  postType: 'message';
  messageType: 'private';
  /** friend=好友私聊；group=群临时会话；other=其他 */
  subType: 'friend' | 'group' | 'other';
  /** 消息 ID（AstrLink ID 空间，int64 → string） */
  messageId: string;
  /** 发送者 账号 ID（用户消息即虚拟身份 账号 ID；见阶段二实测待定项） */
  userId: string;
  /** 消息内容：解析层保证归一化为段数组；string 仅为 CQ 码兼容形态 */
  message: Segment[] | string;
  /** 原始 CQ 码字符串（可选上报） */
  rawMessage?: string;
  /** 字体（协议兼容字段，恒为占位值） */
  font?: number;
  sender: EventSender;
}

/** 群聊消息事件 */
export interface GroupMessageEvent extends OneBotEventBase {
  postType: 'message';
  messageType: 'group';
  /** normal=普通；anonymous=匿名；notice=系统提示（虚拟群体系仅产生 normal） */
  subType: 'normal' | 'anonymous' | 'notice';
  messageId: string;
  /** 群号 */
  groupId: string;
  userId: string;
  /** 匿名信息（虚拟群体系不产生，预留协议兼容） */
  anonymous?: { id: string; name: string; flag: string } | null;
  message: Segment[] | string;
  rawMessage?: string;
  font?: number;
  sender: EventSender;
}

/** 生命周期元事件（连接建立/重连成功后立即上报，含 self_id） */
export interface LifecycleMetaEvent extends OneBotEventBase {
  postType: 'meta_event';
  metaEventType: 'lifecycle';
  /** connect=连接成功（重连成功后重新发送，内部规格 §4.2）；enable/disable 预留 */
  subType: 'connect' | 'enable' | 'disable';
}

/** 心跳元事件（默认 15s 可配；重连后计时重置） */
export interface HeartbeatMetaEvent extends OneBotEventBase {
  postType: 'meta_event';
  metaEventType: 'heartbeat';
  /** 心跳间隔（毫秒，协议字段） */
  interval: number;
  /** 附加状态数据（协议兼容，AstrLink 填充在线状态） */
  status?: Record<string, unknown>;
}

/** 通知事件：内部规格 §4.6 子集（poke/group_increase/group_decrease/friend_add/friend_recall/group_recall/group_admin/group_ban），noticeType 用 string 留扩展 */
export interface NoticeEvent extends OneBotEventBase {
  postType: 'notice';
  noticeType: string;
  subType?: string;
  /** 群号（群相关 notice） */
  groupId?: string;
  /** 涉事用户 */
  userId?: string;
  /** 操作者（如禁言操作来源） */
  operatorId?: string;
  /** 其余协议字段按 notice 类型透传（如禁言 duration） */
  [key: string]: unknown;
}

/** OneBot 事件判别联合（AstrLink 上报的事件全集；M2/M3 新 notice 子类经 NoticeEvent 扩展） */
export type OneBotEvent =
  | PrivateMessageEvent
  | GroupMessageEvent
  | LifecycleMetaEvent
  | HeartbeatMetaEvent
  | NoticeEvent;

/** 事件发送者信息 */
export interface EventSender {
  userId: string;
  nickname: string;
  /** 群名片（群消息有值；私聊为空） */
  card?: string;
  /**
   * 群成员角色（仅群消息事件输出；私聊事件序列化时强制忽略）：
   * AstrBot 4.30.4 依赖 sender.role 判定群内权限/身份，缺失时按 member 处理。
   */
  role?: GroupRole;
}

// ---------------------------------------------------------------------------
// action 请求与响应
// ---------------------------------------------------------------------------

/** action 请求（AstrBot → AstrLink；params 保持 wire snake_case） */
export interface ActionRequest {
  action: ActionName;
  params: Record<string, unknown>;
  /**
   * 请求标识：响应必须原样回带，支撑并发在途 action（内部规格 §2）。
   * OneBot 11 规范：echo 可为任意 JSON 值——AstrBot aiocqhttp 1.4.4 实证发送 action 时
   * echo 为嵌套 dict {"seq": <int>}（其 api_impl.py 的 ResultStore.add 只匹配
   * result['echo']['seq'] 为 int 的响应）。按 string 收窄会静默丢弃 dict echo →
   * 响应帧缺 echo → 对端 future 永不 resolve（E-3：对端视角全部 action 调用 180s 超时
   * 的根因），故此处不做类型收窄，原样透传。
   */
  echo?: unknown;
}

/** action 响应（data 泛型默认 unknown，调用方按 action 断言为对应 XxxData） */
export interface ActionResponse<T = unknown> {
  status: 'ok' | 'failed' | 'async';
  retcode: number;
  data: T;
  /** 原样回带请求的 echo（任意 JSON 值，含 aiocqhttp 的 {"seq":int} dict 形态，E-3） */
  echo?: unknown;
  /** 失败原因（failed 时） */
  msg?: string;
  /** 失败原因的措辞化文本（协议兼容字段） */
  wordings?: string;
}

/** OneBot v11 retcode 常量（规范状态码） */
export const Retcode = {
  /** 成功 */
  OK: 0,
  /** 已受理异步执行（status='async'） */
  ASYNC: 1,
  /** 参数缺失或无效 */
  BAD_PARAM: 100,
  /** 请求执行失败（如发送消息失败、目标不存在） */
  OPERATION_FAILED: 1400,
  /** action 不存在 */
  ACTION_NOT_FOUND: 1404,
  /** 目标数据不存在（NapCat/go-cqhttp 生态惯例：get_msg/get_image 等查询对象缺失时的标准失败码，M1 阶段二约定） */
  DATA_NOT_FOUND: 1200,
} as const;

// ---------------------------------------------------------------------------
// action 三档（内部规格 §4.1 铁律）
// ---------------------------------------------------------------------------

/** 真实实现档 action 清单（按语义真实响应，数据来自本地模型/存储） */
export const REAL_ACTIONS = [
  'send_private_msg',
  'send_group_msg',
  'send_msg',
  'delete_msg',
  'get_msg',
  'get_forward_msg',
  'get_login_info',
  'get_friend_list',
  'get_group_list',
  'get_group_info',
  'get_group_member_list',
  'get_group_member_info',
  'get_stranger_info',
  'get_image',
] as const;

/** 真实实现档 action 名 */
export type RealActionName = (typeof REAL_ACTIONS)[number];

/** 可模拟档 action 清单（返回协议兼容的固定/推导值） */
export const SIMULATED_ACTIONS = ['get_version_info', 'get_status', 'can_send_image', 'can_send_record'] as const;

/** 可模拟档 action 名 */
export type SimulatedActionName = (typeof SIMULATED_ACTIONS)[number];

/** action 名：三档字面量可自动补全，同时放行任意扩展 action（落入静默兜底） */
export type ActionName = RealActionName | SimulatedActionName | (string & {});

/** action 三档归类 */
export type ActionTier = 'real' | 'simulated' | 'fallback';

/** 运行时判定 action 所属三档（静默兜底标记方式：不在前两档清单内的全部 action） */
export function resolveActionTier(action: string): ActionTier {
  if ((REAL_ACTIONS as readonly string[]).includes(action)) return 'real';
  if ((SIMULATED_ACTIONS as readonly string[]).includes(action)) return 'simulated';
  return 'fallback';
}

/** 构造静默兜底响应：{status:"ok", retcode:0, data:{}}，绝不让插件收到错误（内部规格 §4.1）；
 *  echo 原样回带（任意 JSON 值，含 aiocqhttp 的 {"seq":int} dict 形态，E-3） */
export function silentFallbackResponse(echo?: unknown): ActionResponse<Record<string, never>> {
  return { status: 'ok', retcode: Retcode.OK, data: {}, ...(echo !== undefined ? { echo } : {}) };
}

// ---------------------------------------------------------------------------
// action 参数类型（wire snake_case，供调度层从 params 断言）
// ---------------------------------------------------------------------------

/** 发送消息参数公共部分（message 为归一化段数组；string 为 CQ 码兼容形态） */
export interface SendMsgParams {
  message: Segment[] | string;
  /** true 时 message 按 CQ 码原样发送，不做段解析 */
  auto_escape?: boolean;
}

/** send_private_msg 参数（user_id 为目标私聊对象） */
export interface SendPrivateMsgParams extends SendMsgParams {
  user_id: string;
}

/** send_group_msg 参数 */
export interface SendGroupMsgParams extends SendMsgParams {
  group_id: string;
}

/** send_msg 参数（message_type 消歧 private/group；二者必有其一） */
export interface SendMsgParamsUnion extends SendMsgParams {
  message_type?: 'private' | 'group';
  user_id?: string;
  group_id?: string;
}

/** delete_msg 参数（撤回指定消息） */
export interface DeleteMsgParams {
  message_id: string;
}

/** get_msg 参数 */
export interface GetMsgParams {
  message_id: string;
}

/** get_forward_msg 参数（id 为合并转发 forward_id） */
export interface GetForwardMsgParams {
  id: string;
}

/** get_group_info 参数 */
export interface GetGroupInfoParams {
  group_id: string;
}

/** get_stranger_info 参数 */
export interface GetStrangerInfoParams {
  user_id: string;
  /** true 时不走缓存（协议兼容，AstrLink 本地模型恒即时） */
  no_cache?: boolean;
}

/** get_group_member_info 参数 */
export interface GetGroupMemberInfoParams {
  group_id: string;
  user_id: string;
  no_cache?: boolean;
}

/** get_image 参数（候选键顺序对应 AstrBot ImageResolver：file → file_id → id → image） */
export interface GetImageParams {
  file?: string;
  file_id?: string;
  id?: string;
  image?: string;
}

// ---------------------------------------------------------------------------
// action 响应 data 载荷类型（wire snake_case）
// ---------------------------------------------------------------------------

/** get_login_info 响应载荷（返回 AstrLink 虚拟身份） */
export interface LoginInfoData {
  user_id: string;
  nickname: string;
}

/** 好友条目（get_friend_list 数组元素） */
export interface FriendInfoData {
  user_id: string;
  nickname: string;
  remark: string;
}

/** 群条目（get_group_list 数组元素） */
export interface GroupInfoData {
  group_id: string;
  group_name: string;
  member_count: number;
  max_member_count: number;
}

/** 群成员角色（协议取值） */
export type GroupRole = 'owner' | 'admin' | 'member';

/** 群成员条目（get_group_member_list 数组元素 / get_group_member_info 载荷） */
export interface GroupMemberInfoData {
  group_id: string;
  user_id: string;
  nickname: string;
  card: string;
  role: GroupRole;
  /** 群等级（协议兼容字段，恒为 0） */
  level?: number;
}

/** get_stranger_info 响应载荷 */
export interface StrangerInfoData {
  user_id: string;
  nickname: string;
}

/** send_*_msg 响应载荷（AstrLink 声明并上报的 message_id） */
export interface SendMsgResponseData {
  message_id: string;
}

/** get_image 响应载荷（file 为可取的 base64:// 源，AstrBot MediaResolver 直接接受） */
export interface GetImageData {
  file: string;
  file_name?: string;
}

/** get_msg 响应载荷（完整 OneBot v11 消息对象；AstrBot 4.30.4 Event.from_payload 依赖
 *  message_type/group_id/self_id/user_id 等字段，缺一即引用回复回查失败） */
export interface MessageDetailData {
  /** 消息类型（由消息所属会话判定，不猜测） */
  message_type: 'private' | 'group';
  /** AstrLink ID 空间的消息 ID */
  message_id: string;
  /** 真实消息 ID（本实现与 message_id 同值，协议兼容字段） */
  real_id: string;
  /** 机器人（AstrLink 实例派生）账号 ID */
  self_id: string;
  /** 发送者账号 ID */
  user_id: string;
  /** 群号（群聊消息提供；私聊省略） */
  group_id?: string;
  /** 消息时间（Unix 秒） */
  time: number;
  sender: {
    user_id: string;
    nickname: string;
    card?: string;
    /** 群成员角色（群聊提供，查不到默认 member；私聊省略） */
    role?: GroupRole;
  };
  message: RawSegment[];
  raw_message: string;
  /** 字体（协议兼容占位，恒 0） */
  font: number;
}

/** get_version_info 响应载荷 */
export interface VersionInfoData {
  app_name: string;
  app_version: string;
  protocol_version: string;
}

/** get_status 响应载荷（其余协议字段经索引签名透传） */
export interface StatusData {
  online: boolean;
  good: boolean;
  app_initialized: boolean;
  app_enabled: boolean;
  plugins_good: boolean;
  [key: string]: unknown;
}

/**
 * 在线状态对象（get_status 与 heartbeat.status 的唯一口径，任务 onebot-4304）：
 * AstrBot 4.30.4 读取 heartbeat.status 判定实现端健康度，字段须与 get_status 完全一致。
 */
export const ONLINE_STATUS: StatusData = {
  online: true,
  good: true,
  app_initialized: true,
  app_enabled: true,
  plugins_good: true,
};

/** can_send_image / can_send_record 响应载荷（can_send_record 声明覆盖语音+视频，表协议兼容，内部规格 §4.1） */
export interface CanSendData {
  yes: boolean;
}
