/**
 * TauriSessionService：SQLite 会话/消息读写（ISessionService 真实实现，含 ensureSession
 * 幂等 upsert 契约方法）+ 调度层辅助（markRecalled 撤回标记、getMessageByMessageId 回查）。
 *
 * 语义与 MockSessionService 对齐：
 * - 发送方向 appendMessage 时从 AstrLink ID 空间预留 message_id（回填调用方对象，供上报事件使用）；
 * - appendMessage 后同步会话预览/未读/活跃时间；发送方向通知 outbox 监听者（上报 WS）；
 * - 会话 upsert 由调度层（连接服务）负责，appendMessage 不隐式建会话；
 * - 排序：会话按 updated_at 倒序；消息按 (time, created_at, id) 升序，翻页用同序游标。
 *
 * 安全铁律：全部 SQL 使用 $N 占位符参数绑定，无任何字符串拼接用户数据。
 */

import { t } from '@/lib/i18n';
import type { GetMessagesOptions, ISessionService } from '@/services/session';
import type { Message, MessageStatus, Segment, Session, SessionType } from '@/types';
import { isValidOneBotId, newMessageId, segmentsToPlainText } from '@/services/utils';
import type { SqlDriver } from './db';

/** 发送方向消息出站回调（工厂里接到 TauriConnectionService.handleLocalSend 上报 WS，返回最终投递状态） */
export type OutboxListener = (msg: Message) => Promise<MessageStatus | void> | MessageStatus | void;

/** sessions 表行（snake_case 列名） */
interface SessionRow {
  id: string;
  instance_id: string;
  type: string;
  peer_id: string;
  title: string;
  unread: number;
  last_msg_preview: string;
  last_msg_time: number;
  updated_at: number;
}

/** messages 表行（snake_case 列名） */
interface MessageRow {
  id: string;
  instance_id: string;
  session_id: string;
  direction: string;
  sender_user_id: string;
  sender_nickname: string;
  sender_card: string | null;
  time: number;
  content_json: string;
  status: string;
  reply_to: string | null;
  message_id: string | null;
  created_at: number;
  recalled?: number;
}

/** 会话行 → 领域模型 */
function rowToSession(row: SessionRow): Session {
  return {
    id: row.id,
    instanceId: row.instance_id,
    type: (row.type === 'group' ? 'group' : 'private') as SessionType,
    peerId: row.peer_id,
    title: row.title,
    unread: Number(row.unread ?? 0),
    lastMessagePreview: row.last_msg_preview ?? '',
    updatedAt: Number(row.updated_at ?? 0),
  };
}

/** content_json → 段数组（损坏 JSON 降级为空文本占位段并留痕） */
function parseContentJson(raw: string, messageId?: string | null): Segment[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as Segment[];
  } catch (err) {
    console.warn(`[session] content_json 解析失败（message_id=${messageId ?? rowToSessionErrMsg}），按占位段处理`, err);
  }
  return [{ type: 'text', data: { text: t('[内容解析失败]') } }];
}

/** 仅为告警文案占位（模块内无 row 上下文时使用） */
const rowToSessionErrMsg = 'unknown';

/** 消息行 → 领域模型 */
function rowToMessage(row: MessageRow): Message {
  const msg: Message = {
    localId: row.id,
    instanceId: row.instance_id,
    sessionId: row.session_id,
    direction: row.direction === 'send' ? 'send' : 'receive',
    sender: {
      userId: row.sender_user_id ?? '',
      nickname: row.sender_nickname ?? '',
      ...(row.sender_card ? { card: row.sender_card } : {}),
    },
    segments: parseContentJson(row.content_json, row.message_id),
    status: (row.status === 'sent' ? 'sent' : row.status === 'failed' ? 'failed' : 'pending') as MessageStatus,
    time: Number(row.time ?? 0),
    ...(row.reply_to ? { replyToMessageId: row.reply_to } : {}),
    ...(row.message_id ? { messageId: row.message_id } : {}),
    ...(Number(row.recalled ?? 0) === 1 ? { recalled: true } : {}),
  };
  return msg;
}

export class TauriSessionService implements ISessionService {
  private readonly db: Promise<SqlDriver>;
  private outboxListener: OutboxListener | null = null;

  constructor(db: Promise<SqlDriver>) {
    this.db = db;
  }

  /** 由工厂注入出站监听（连接服务负责把消息事件上报 WS） */
  setOutboxListener(listener: OutboxListener): void {
    this.outboxListener = listener;
  }

  async listSessions(instanceId: string): Promise<Session[]> {
    const db = await this.db;
    const rows = await db.select<SessionRow>(
      'SELECT * FROM sessions WHERE instance_id = $1 ORDER BY updated_at DESC, id ASC',
      [instanceId],
    );
    return rows.map(rowToSession);
  }

  async getMessages(sessionId: string, opts?: GetMessagesOptions): Promise<Message[]> {
    const db = await this.db;
    const limit = Math.max(1, opts?.limit ?? 50);

    let rows: MessageRow[];
    if (opts?.beforeLocalId) {
      // 游标行定位（同会话内），随后按 (time, created_at, id) 降序取更早的 limit 条
      const cursor = await db.select<Pick<MessageRow, 'time' | 'created_at' | 'id'>>(
        'SELECT time, created_at, id FROM messages WHERE id = $1 AND session_id = $2',
        [opts.beforeLocalId, sessionId],
      );
      const anchor = cursor[0];
      if (!anchor) return [];
      rows = await db.select<MessageRow>(
        `SELECT * FROM messages WHERE session_id = $1
           AND (time < $2 OR (time = $2 AND created_at < $3) OR (time = $2 AND created_at = $3 AND id < $4))
         ORDER BY time DESC, created_at DESC, id DESC LIMIT $5`,
        [sessionId, anchor.time, anchor.created_at, anchor.id, limit],
      );
    } else {
      rows = await db.select<MessageRow>(
        'SELECT * FROM messages WHERE session_id = $1 ORDER BY time DESC, created_at DESC, id DESC LIMIT $2',
        [sessionId, limit],
      );
    }
    return rows.map(rowToMessage).reverse();
  }

  async appendMessage(msg: Message): Promise<void> {
    const db = await this.db;
    const session = await db.select<SessionRow>('SELECT * FROM sessions WHERE id = $1 AND instance_id = $2', [
      msg.sessionId,
      msg.instanceId,
    ]);
    if (session.length === 0) {
      // 契约：会话须由调度层先 upsert；防御式报错提示接线错误（与 Mock 语义一致）
      throw new Error(`appendMessage: 会话不存在（sessionId=${msg.sessionId}），应先由调度层创建会话`);
    }

    // 防御（S-1）：外部来源的 message_id 必须为纯数字字符串，非法即剥离，绝不落库
    if (msg.messageId !== undefined && !isValidOneBotId(msg.messageId)) {
      console.warn('[session] appendMessage 收到非法 message_id，已剥离不落库');
      msg.messageId = undefined;
    }
    // 发送方向：入账前从 AstrLink ID 空间预留 message_id（上报事件即用此 id；调用方对象同步获得）
    if (msg.direction === 'send' && !msg.messageId) {
      msg.messageId = newMessageId();
    }

    await db.execute(
      `INSERT INTO messages
         (id, instance_id, session_id, direction, sender_user_id, sender_nickname, sender_card,
          time, content_json, status, reply_to, message_id, created_at, recalled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        msg.localId,
        msg.instanceId,
        msg.sessionId,
        msg.direction,
        msg.sender.userId,
        msg.sender.nickname,
        msg.sender.card ?? null,
        msg.time,
        JSON.stringify(msg.segments),
        msg.status,
        msg.replyToMessageId ?? null,
        msg.messageId ?? null,
        Date.now(),
        msg.recalled ? 1 : 0,
      ],
    );

    // 同步会话预览/活跃时间；接收方向累加未读（激活会话由 store 随后 markRead 归零）
    await db.execute(
      'UPDATE sessions SET last_msg_preview = $2, last_msg_time = $3, updated_at = $3, unread = unread + $4 WHERE id = $1',
      [msg.sessionId, segmentsToPlainText(msg.segments), msg.time, msg.direction === 'receive' ? 1 : 0],
    );

    // 发送方向走 outbox：等待连接服务完成 WS 上报并回填真实投递状态（避免 UI 假成功）
    if (msg.direction === 'send' && this.outboxListener) {
      const deliveredStatus = await this.outboxListener({ ...msg });
      if (deliveredStatus) msg.status = deliveredStatus;
    }
  }

  async updateMessageStatus(localId: string, status: MessageStatus, messageId?: string): Promise<void> {
    const db = await this.db;
    // 防御（S-1）：action 响应回填的 message_id 必须为纯数字字符串；非法则置 failed 并不回填该 ID
    if (messageId !== undefined && !isValidOneBotId(messageId)) {
      console.warn('[session] updateMessageStatus 收到非法 message_id，已按 failed 处理且不回填该 ID');
      return this.updateMessageStatus(localId, 'failed');
    }
    if (messageId !== undefined) {
      await db.execute('UPDATE messages SET status = $2, message_id = $3 WHERE id = $1', [localId, status, messageId]);
    } else {
      await db.execute('UPDATE messages SET status = $2 WHERE id = $1', [localId, status]);
    }
  }

  async markRead(sessionId: string): Promise<void> {
    const db = await this.db;
    await db.execute('UPDATE sessions SET unread = 0 WHERE id = $1', [sessionId]);
  }

  async deleteMessage(localId: string): Promise<void> {
    const db = await this.db;
    await db.execute('DELETE FROM messages WHERE id = $1', [localId]);
  }

  /**
   * 删除会话并级联清聊天记录（2026-12-14 解散群聊）。
   * plugin-sql 连接池跨语句不保证同连接（见 data.ts 头注释），故不用事务，
   * 按「引用方 → 被引用方」顺序逐条删除（message_id_map → messages → sessions），全部幂等。
   */
  async deleteSession(sessionId: string): Promise<void> {
    const db = await this.db;
    await db.execute(
      'DELETE FROM message_id_map WHERE local_message_id IN (SELECT id FROM messages WHERE session_id = $1)',
      [sessionId],
    );
    await db.execute('DELETE FROM messages WHERE session_id = $1', [sessionId]);
    await db.execute('DELETE FROM sessions WHERE id = $1', [sessionId]);
  }

  // ---------------------------------------------------------------------------
  // 契约方法 ensureSession + 联动辅助（供 TauriConnectionService 与 UI 点击联系人共用）
  // ---------------------------------------------------------------------------

  /**
   * 确保会话存在（ISessionService 契约实现，幂等 upsert），返回会话模型。
   * 已存在的会话不覆盖标题（沿用 Mock 语义）；并发竞态由 UNIQUE 约束 + 回查兜底。
   * 调用场景与防绕开说明见契约（@/services/session）：连接成功自动建（E-2）+
   * 用户显式点击联系人打开会话（2026-11-22 拍板）。
   */
  async ensureSession(instanceId: string, type: SessionType, peerId: string, title: string): Promise<Session> {
    // 防御（S-1）：对端标识（user_id/group_id）必须为纯数字字符串，非法绝不入持久化
    if (!isValidOneBotId(peerId)) {
      throw new Error(t('ensureSession: 对端标识非法（应为纯数字字符串）'));
    }
    const db = await this.db;
    const existing = await db.select<SessionRow>(
      'SELECT * FROM sessions WHERE instance_id = $1 AND type = $2 AND peer_id = $3',
      [instanceId, type, peerId],
    );
    if (existing.length > 0) return rowToSession(existing[0]);

    const id = `sess-${instanceId}-${type}-${peerId}`;
    try {
      await db.execute(
        `INSERT INTO sessions (id, instance_id, type, peer_id, title, unread, last_msg_preview, last_msg_time, updated_at)
         VALUES ($1, $2, $3, $4, $5, 0, '', 0, 0)`,
        [id, instanceId, type, peerId, title],
      );
    } catch {
      // 并发竞态（唯一约束冲突）：回落查询；新建会话活跃时间为 0，排在列表末尾
    }
    const rows = await db.select<SessionRow>(
      'SELECT * FROM sessions WHERE instance_id = $1 AND type = $2 AND peer_id = $3',
      [instanceId, type, peerId],
    );
    if (rows.length === 0) throw new Error(t('ensureSession: 会话创建失败（peer={peerId}）', { peerId }));
    return rowToSession(rows[0]);
  }

  /**
   * M3a 联系人联动：刷新同实例同 peer 的会话标题（联系人改名/备注 → sessions.title 同步，
   * 显示名口径 remark||nickname）。无会话时零行更新（跳过语义），返回是否有会话被刷新。
   */
  async syncSessionTitle(instanceId: string, type: SessionType, peerId: string, title: string): Promise<boolean> {
    // 防御（S-1）：peer 非法时直接按"无会话"处置（形态守卫，绝不进入查询）
    if (!isValidOneBotId(peerId)) return false;
    const db = await this.db;
    const result = await db.execute(
      'UPDATE sessions SET title = $4 WHERE instance_id = $1 AND type = $2 AND peer_id = $3',
      [instanceId, type, peerId, title],
    );
    return result.rowsAffected > 0;
  }

  /** 按 id 查会话（发送路径构造上报事件用） */
  async getSessionById(sessionId: string): Promise<Session | null> {
    const db = await this.db;
    const rows = await db.select<SessionRow>('SELECT * FROM sessions WHERE id = $1', [sessionId]);
    return rows.length > 0 ? rowToSession(rows[0]) : null;
  }

  /**
   * 撤回标记（delete_msg 真实档联动）：按 AstrLink 声明的 message_id 找消息并标记
   * recalled=1（行保留）。返回撤回联动上报所需信息（会话 + 消息发送者）；找不到返回 null。
   */
  async markRecalled(
    instanceId: string,
    messageId: string,
  ): Promise<{ session: Session; senderUserId: string; localId: string } | null> {
    // 防御（S-1）：非法 message_id 直接按不存在处置，绝不进入查询/更新
    if (!isValidOneBotId(messageId)) {
      console.warn('[session] markRecalled 收到非法 message_id，已按消息不存在处置');
      return null;
    }
    const db = await this.db;
    const rows = await db.select<MessageRow>(
      `SELECT m.* FROM messages m JOIN sessions s ON m.session_id = s.id
       WHERE m.instance_id = $1 AND m.message_id = $2 LIMIT 1`,
      [instanceId, messageId],
    );
    const row = rows[0];
    if (!row) return null;
    await db.execute('UPDATE messages SET recalled = 1 WHERE id = $1', [row.id]);
    const session = await db.select<SessionRow>('SELECT * FROM sessions WHERE id = $1', [row.session_id]);
    if (session.length === 0) return null;
    return { session: rowToSession(session[0]), senderUserId: row.sender_user_id, localId: row.id };
  }

  /** 按 message_id 回查消息详情（get_msg 真实档；recalled 行仍可回查） */
  async getMessageByMessageId(instanceId: string, messageId: string): Promise<Message | null> {
    // 防御（S-1）：非法 message_id 直接按不存在处置，绝不进入查询
    if (!isValidOneBotId(messageId)) {
      console.warn('[session] getMessageByMessageId 收到非法 message_id，已按消息不存在处置');
      return null;
    }
    const db = await this.db;
    const rows = await db.select<MessageRow>(
      'SELECT * FROM messages WHERE instance_id = $1 AND message_id = $2 ORDER BY time DESC LIMIT 1',
      [instanceId, messageId],
    );
    return rows.length > 0 ? rowToMessage(rows[0]) : null;
  }

  /** 跨实例按 message_id 回查消息（get_msg 跨实例回查用；非法 ID 返回 null） */
  async findMessageByMessageId(messageId: string): Promise<Message | null> {
    if (!isValidOneBotId(messageId)) {
      console.warn('[session] findMessageByMessageId 收到非法 message_id，已按消息不存在处置');
      return null;
    }
    const db = await this.db;
    const rows = await db.select<MessageRow>(
      'SELECT * FROM messages WHERE message_id = $1 ORDER BY time DESC LIMIT 1',
      [messageId],
    );
    return rows.length > 0 ? rowToMessage(rows[0]) : null;
  }
}
