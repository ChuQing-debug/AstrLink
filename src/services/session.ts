/**
 * ISessionService：会话列表与消息读写（frontend-dev 的唯一数据依赖面）。
 *
 * 语义约定：
 * - 所有写操作由实现层同步维护会话预览/未读/排序（listSessions 按 updatedAt 倒序）。
 * - `appendMessage` 兼作发送 outbox 入口：direction='send' 的消息持久化后，实现层负责
 *   上报（真实适配器走 WS 事件上报；Mock 适配器触发假 AstrBot 回复），状态流转经
 *   `updateMessageStatus` 回写。
 * - 收到的消息由 action 调度层（服务内部）先落库再经 onEvent 推给 UI；store 侧按
 *   messageId 去重即可，不重复落库。
 * - 会话不存在时由调度层先建会话（upsert），appendMessage 不隐式建会话。
 */
import type { Message, MessageStatus, Session } from '@/types';

/** 历史消息分页选项 */
export interface GetMessagesOptions {
  /** 从该 localId 之前（更旧）开始取，用于向上翻页 */
  beforeLocalId?: string;
  /** 单页条数，默认 50 */
  limit?: number;
}

/** 会话/消息服务接口 */
export interface ISessionService {
  /** 实例的会话列表（按最后活跃时间倒序） */
  listSessions(instanceId: string): Promise<Session[]>;
  /** 会话消息（按时间升序返回；beforeLocalId 用于向上翻页） */
  getMessages(sessionId: string, opts?: GetMessagesOptions): Promise<Message[]>;
  /** 追加消息（发送方向兼作 outbox 触发，见文件头语义约定） */
  appendMessage(msg: Message): Promise<void>;
  /** 更新消息发送状态（messageId 用于发送确认后回填 Astrlink 声明的 message_id） */
  updateMessageStatus(localId: string, status: MessageStatus, messageId?: string): Promise<void>;
  /** 标记会话已读（清零未读数） */
  markRead(sessionId: string): Promise<void>;
  /** 删除单条消息（本地删除，联动撤回上报为 M2/M3 事项） */
  deleteMessage(localId: string): Promise<void>;
}
