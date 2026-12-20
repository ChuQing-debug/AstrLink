/**
 * ISessionService：会话列表与消息读写（UI 层的唯一数据依赖面）。
 *
 * 语义约定：
 * - 所有写操作由实现层同步维护会话预览/未读/排序（listSessions 按 updatedAt 倒序）。
 * - `appendMessage` 兼作发送 outbox 入口：direction='send' 的消息持久化后，实现层负责
 *   上报（真实适配器走 WS 事件上报；Mock 适配器触发假 AstrBot 回复），状态流转经
 *   `updateMessageStatus` 回写。
 * - 收到的消息由 action 调度层（服务内部）先落库再经 onEvent 推给 UI；store 侧按
 *   messageId 去重即可，不重复落库。
 * - 会话不存在时由调度层先建会话（upsert），appendMessage 不隐式建会话。
 * - 轻绑定口径（2026-11-22 用户拍板，勿动）：聊天列表的展示过滤（persona 主会话始终
 *   显示 + 其余按有无聊天历史）由 UI 层从 listSessions 结果**派生**，store/服务层不做
 *   任何裁剪（保持数据完整性）。请勿把该过滤"优化"进服务层或 store。
 *   群会话显示门控（INC-3 v0.4.0，2026-12-14 修订）= 不含本人的成员数 ≥ 1，或已有聊天历史，
 *   或当前选中（Group.nonSelfMemberCount；判定见 lib/session-visibility），同为 UI 层派生
 *   （session-list），服务层与 store 不裁剪。
 */
import type { Message, MessageStatus, Session, SessionType } from '@/types';

/** 历史消息分页选项 */
export interface GetMessagesOptions {
  /** 从该 localId 之前（更旧）开始取，用于向上翻页 */
  beforeLocalId?: string;
  /** 单页条数，默认 50 */
  limit?: number;
}

/** 会话/消息服务接口 */
export interface ISessionService {
  /** 实例的会话列表（按最后活跃时间倒序；轻绑定口径见文件头——展示过滤由 UI 层派生） */
  listSessions(instanceId: string): Promise<Session[]>;
  /**
   * 确保会话存在（幂等 upsert）：(instanceId, type, peerId) 已存在时直接返回既有会话
   * （不覆盖标题）；不存在时创建（updatedAt=0，暂排列表末尾，首条消息后正常参与排序）。
   *
   * 调用场景均为明确意图，不构成绕开"appendMessage 不隐式建会话"不变量：
   * - 连接成功自动建 AstrBot persona 主会话（E-2，调度层）；
   * - 用户显式点击联系人打开会话（2026-11-22 用户拍板：点击直接打开、首条消息建会话）。
   *
   * 防御（S-1）：peerId 非法（非纯数字字符串）抛 Error。
   */
  ensureSession(instanceId: string, type: SessionType, peerId: string, title: string): Promise<Session>;
  /** 会话消息（按时间升序返回；beforeLocalId 用于向上翻页） */
  getMessages(sessionId: string, opts?: GetMessagesOptions): Promise<Message[]>;
  /** 追加消息（发送方向兼作 outbox 触发，见文件头语义约定） */
  appendMessage(msg: Message): Promise<void>;
  /** 更新消息发送状态（messageId 用于发送确认后回填 AstrLink 声明的 message_id） */
  updateMessageStatus(localId: string, status: MessageStatus, messageId?: string): Promise<void>;
  /** 标记会话已读（清零未读数） */
  markRead(sessionId: string): Promise<void>;
  /** 删除单条消息（本地删除，联动撤回上报为 M2/M3 事项） */
  deleteMessage(localId: string): Promise<void>;
  /**
   * 删除会话并级联清聊天记录（2026-12-14 解散群聊）：messages → message_id_map → sessions，
   * 显式顺序删除（不依赖外键级联）。会话不存在时幂等返回（零行）。
   */
  deleteSession(sessionId: string): Promise<void>;
  /** 按 message_id 回查本实例消息（get_msg / 引用回查用；非法 ID 返回 null） */
  getMessageByMessageId(instanceId: string, messageId: string): Promise<Message | null>;
  /** 跨实例按 message_id 回查消息（get_msg 跨实例回查用；非法 ID 返回 null） */
  findMessageByMessageId(messageId: string): Promise<Message | null>;
  /** 按会话 id 查会话（发送路径构造上报事件/回查用） */
  getSessionById(sessionId: string): Promise<Session | null>;
}
