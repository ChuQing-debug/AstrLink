/**
 * MockSessionService：内存会话/消息读写 + 发送 outbox 触发（假 AstrBot 回复）。
 * 排序与预览维护语义与 Tauri 适配器（SQLite）一致。
 */
import type { GetMessagesOptions, ISessionService } from '@/services/session';
import type { Message, MessageStatus, Session, SessionType } from '@/types';
import { isValidOneBotId, segmentsToPlainText } from '@/services/utils';
import type { MockWorld } from './world';
import { nextMessageId } from './world';

/** 发送方向消息出站回调（工厂里接到 MockConnectionService.handleLocalSend，返回投递状态） */
export type OutboxListener = (msg: Message) => Promise<MessageStatus | void> | MessageStatus | void;

/** Mock 会话服务 */
export class MockSessionService implements ISessionService {
  private world: MockWorld;
  private outboxListener: OutboxListener | null = null;

  constructor(world: MockWorld) {
    this.world = world;
  }

  /** 由工厂注入出站监听（连接服务负责触发 bot 回复） */
  setOutboxListener(listener: OutboxListener): void {
    this.outboxListener = listener;
  }

  async listSessions(instanceId: string): Promise<Session[]> {
    const list = [...this.world.sessions.values()]
      .filter((s) => s.instanceId === instanceId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return list.map((s) => ({ ...s }));
  }

  async getMessages(sessionId: string, opts?: GetMessagesOptions): Promise<Message[]> {
    const all = this.world.messages.get(sessionId) ?? [];
    const limit = opts?.limit ?? 50;
    let end = all.length;
    if (opts?.beforeLocalId) {
      const idx = all.findIndex((m) => m.localId === opts.beforeLocalId);
      if (idx >= 0) end = idx;
    }
    const start = Math.max(0, end - limit);
    return all.slice(start, end).map((m) => ({ ...m, sender: { ...m.sender } }));
  }

  async appendMessage(msg: Message): Promise<void> {
    const session = this.world.sessions.get(msg.sessionId);
    if (!session) {
      // 契约：会话须由调度层先 upsert；mock 防御式报错提示接线错误
      throw new Error(`appendMessage: 会话不存在（sessionId=${msg.sessionId}），应先由调度层创建会话`);
    }
    // 发送方向：入账前从 AstrLink ID 空间预留 message_id（上报事件即用此 id；调用方对象同步获得）
    if (msg.direction === 'send' && !msg.messageId) {
      msg.messageId = nextMessageId(this.world);
    }
    const list = this.world.messages.get(msg.sessionId) ?? [];
    // 浅拷贝入账，避免调用方持有引用直接改动内存态
    list.push({ ...msg, sender: { ...msg.sender } });
    this.world.messages.set(msg.sessionId, list);

    // 同步会话预览与活跃时间；接收方向累加未读（激活会话由 store 随后 markRead 归零）
    session.lastMessagePreview = segmentsToPlainText(msg.segments);
    session.updatedAt = msg.time;
    if (msg.direction === 'receive') session.unread += 1;

    // 发送方向走 outbox：交由连接服务同步判定投递状态并触发假 bot 回复
    if (msg.direction === 'send' && this.outboxListener) {
      const deliveredStatus = await this.outboxListener({ ...msg });
      if (deliveredStatus) {
        msg.status = deliveredStatus;
        await this.updateMessageStatus(msg.localId, deliveredStatus);
      }
    }
  }

  async updateMessageStatus(localId: string, status: MessageStatus, messageId?: string): Promise<void> {
    for (const list of this.world.messages.values()) {
      const msg = list.find((m) => m.localId === localId);
      if (msg) {
        msg.status = status;
        if (messageId !== undefined) msg.messageId = messageId;
        return;
      }
    }
  }

  async markRead(sessionId: string): Promise<void> {
    const session = this.world.sessions.get(sessionId);
    if (session) session.unread = 0;
  }

  async deleteMessage(localId: string): Promise<void> {
    for (const [sessionId, list] of this.world.messages) {
      const idx = list.findIndex((m) => m.localId === localId);
      if (idx >= 0) {
        list.splice(idx, 1);
        this.world.messages.set(sessionId, list);
        return;
      }
    }
  }

  /** 删除会话并级联清消息（2026-12-14 解散群聊；不存在时幂等） */
  async deleteSession(sessionId: string): Promise<void> {
    this.world.sessions.delete(sessionId);
    this.world.messages.delete(sessionId);
  }

  /**
   * 确保会话存在（ISessionService 契约实现，幂等 upsert；peer persona 首次出现时新建），
   * 返回会话模型。已存在不覆盖标题；防御（S-1）peerId 非法抛错（与 Tauri 适配器同语义）。
   */
  async ensureSession(instanceId: string, type: SessionType, peerId: string, title: string): Promise<Session> {
    // 防御（S-1）：对端标识（user_id/group_id）必须为纯数字字符串，非法绝不入内存世界
    if (!isValidOneBotId(peerId)) {
      throw new Error('ensureSession: 对端标识非法（应为纯数字字符串）');
    }
    const existing = [...this.world.sessions.values()].find(
      (s) => s.instanceId === instanceId && s.type === type && s.peerId === peerId,
    );
    if (existing) return { ...existing };
    const session: Session = {
      // 与 Tauri 适配器同口径：会话 id 含实例段，多实例并存时天然隔离
      id: `sess-${instanceId}-${type}-${peerId}`,
      instanceId,
      type,
      peerId,
      title,
      unread: 0,
      lastMessagePreview: '',
      updatedAt: 0,
    };
    this.world.sessions.set(session.id, session);
    this.world.messages.set(session.id, []);
    return { ...session };
  }

  /**
   * M3a 联系人联动：刷新同实例同 peer 的会话标题（联系人改名/备注 → 会话标题同步，
   * 显示名口径 remark||nickname）。无会话时返回 false（跳过语义）——内存世界直接改写。
   */
  syncSessionTitle(instanceId: string, type: Session['type'], peerId: string, title: string): boolean {
    const existing = [...this.world.sessions.values()].find(
      (s) => s.instanceId === instanceId && s.type === type && s.peerId === peerId,
    );
    if (!existing) return false;
    existing.title = title;
    return true;
  }

  /** 按 message_id 回查本实例消息（非法 ID 返回 null） */
  async getMessageByMessageId(instanceId: string, messageId: string): Promise<Message | null> {
    if (!isValidOneBotId(messageId)) return null;
    let found: Message | null = null;
    for (const list of this.world.messages.values()) {
      for (const msg of list) {
        if (msg.instanceId === instanceId && msg.messageId === messageId) {
          if (!found || msg.time >= found.time) found = msg;
        }
      }
    }
    return found ? { ...found, sender: { ...found.sender } } : null;
  }

  /** 跨实例按 message_id 回查消息（非法 ID 返回 null） */
  async findMessageByMessageId(messageId: string): Promise<Message | null> {
    if (!isValidOneBotId(messageId)) return null;
    let found: Message | null = null;
    for (const list of this.world.messages.values()) {
      for (const msg of list) {
        if (msg.messageId === messageId) {
          if (!found || msg.time >= found.time) found = msg;
        }
      }
    }
    return found ? { ...found, sender: { ...found.sender } } : null;
  }

  /** 按会话 id 查会话 */
  async getSessionById(sessionId: string): Promise<Session | null> {
    const session = this.world.sessions.get(sessionId);
    return session ? { ...session } : null;
  }
}
