/**
 * OneBot v11 事件序列化层（纯函数，AstrLink → AstrBot 上报方向）。
 *
 * 职责：
 * - 元事件/消息事件/通知事件的构造器（契约 camelCase 形态，供 onEvent 本地分发与单测）；
 * - 契约事件 → wire JSON（snake_case，按 内部规格 §4.3 约定消息段一律按数组段序列化上报）；
 * - action 响应 → wire JSON（echo 原样回带）。
 *
 * 纯函数无副作用，供单测直接驱动；time 缺省取当前 Unix 秒。
 */

import type {
  ActionResponse,
  EventSender,
  GroupMessageEvent,
  HeartbeatMetaEvent,
  LifecycleMetaEvent,
  NoticeEvent,
  OneBotEvent,
  PrivateMessageEvent,
  Segment,
} from '@/types';
import { ONLINE_STATUS } from '@/types';
import { parseMessageInput, segmentsToCQString, segmentsToWireSegments } from './parse';

/** 当前 Unix 秒（缺省时间戳） */
function nowUnixSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** 段数组是否含 base64:// 媒体源（出站 wire 省略 raw_message、get_msg 回查同口径） */
export function segmentsHaveBase64(segments: readonly Segment[]): boolean {
  for (const seg of segments) {
    const data = seg.data as Record<string, unknown> | null | undefined;
    if (!data || typeof data !== 'object') continue;
    for (const value of Object.values(data)) {
      if (typeof value === 'string' && value.includes('base64://')) return true;
    }
  }
  return false;
}

/** 把 message 字段（段数组或 CQ 码字符串）归一化为段数组 */
function asSegments(message: Segment[] | string, warnings: string[] = []): Segment[] {
  if (Array.isArray(message)) return message;
  const result = parseMessageInput(message);
  warnings.push(...result.warnings);
  return result.segments;
}

// ---------------------------------------------------------------------------
// 事件构造器（契约 camelCase 形态）
// ---------------------------------------------------------------------------

/** 构造 lifecycle.connect 元事件（连接建立/重连成功后立即上报，内部规格 §4.2） */
export function buildLifecycleConnectEvent(selfId: string, time: number = nowUnixSec()): LifecycleMetaEvent {
  return { postType: 'meta_event', metaEventType: 'lifecycle', subType: 'connect', selfId, time };
}

/** 构造心跳元事件（interval 为毫秒，协议字段）；status 与 get_status 同口径（任务 onebot-4304） */
export function buildHeartbeatEvent(selfId: string, intervalMs: number, time: number = nowUnixSec()): HeartbeatMetaEvent {
  return {
    postType: 'meta_event',
    metaEventType: 'heartbeat',
    interval: intervalMs,
    selfId,
    time,
    status: { ...ONLINE_STATUS },
  };
}

/** buildPrivateMessageEvent 参数 */
export interface PrivateMessageEventParams {
  selfId: string;
  messageId: string;
  /** 发送者 账号 ID（对端即会话 peer） */
  userId: string;
  segments: Segment[];
  sender: EventSender;
  time?: number;
  /** 缺省 friend */
  subType?: 'friend' | 'group' | 'other';
}

/** 构造私聊消息事件 */
export function buildPrivateMessageEvent(params: PrivateMessageEventParams): PrivateMessageEvent {
  return {
    postType: 'message',
    messageType: 'private',
    subType: params.subType ?? 'friend',
    selfId: params.selfId,
    time: params.time ?? nowUnixSec(),
    messageId: params.messageId,
    userId: params.userId,
    message: params.segments,
    sender: params.sender,
  };
}

/** buildGroupMessageEvent 参数 */
export interface GroupMessageEventParams {
  selfId: string;
  messageId: string;
  groupId: string;
  userId: string;
  segments: Segment[];
  sender: EventSender;
  time?: number;
}

/** 构造群聊消息事件（虚拟群体系仅产生 normal） */
export function buildGroupMessageEvent(params: GroupMessageEventParams): GroupMessageEvent {
  return {
    postType: 'message',
    messageType: 'group',
    subType: 'normal',
    selfId: params.selfId,
    time: params.time ?? nowUnixSec(),
    messageId: params.messageId,
    groupId: params.groupId,
    userId: params.userId,
    message: params.segments,
    sender: params.sender,
  };
}

/** buildNoticeEvent 参数（extra 为其余 wire 透传字段，如 message_id / duration） */
export interface NoticeEventParams {
  selfId: string;
  noticeType: string;
  subType?: string;
  time?: number;
  groupId?: string;
  userId?: string;
  operatorId?: string;
  extra?: Record<string, unknown>;
}

/** 构造通知事件（内部规格 §4.6 子集，noticeType 用 string 留扩展） */
export function buildNoticeEvent(params: NoticeEventParams): NoticeEvent {
  return {
    postType: 'notice',
    noticeType: params.noticeType,
    selfId: params.selfId,
    time: params.time ?? nowUnixSec(),
    ...(params.subType !== undefined ? { subType: params.subType } : {}),
    ...(params.groupId !== undefined ? { groupId: params.groupId } : {}),
    ...(params.userId !== undefined ? { userId: params.userId } : {}),
    ...(params.operatorId !== undefined ? { operatorId: params.operatorId } : {}),
    ...(params.extra ?? {}),
  };
}

// ---------------------------------------------------------------------------
// 契约事件 → wire JSON（snake_case）
// ---------------------------------------------------------------------------

/** sender → wire 形态；role 仅群消息输出（私聊事件强制不带，任务 onebot-4304） */
function senderToWire(sender: EventSender, includeRole: boolean): Record<string, unknown> {
  return {
    user_id: sender.userId,
    nickname: sender.nickname,
    ...(sender.card !== undefined && sender.card !== '' ? { card: sender.card } : {}),
    ...(includeRole && sender.role !== undefined ? { role: sender.role } : {}),
  };
}

/**
 * 契约事件 → wire JSON。
 * message 字段一律按数组段序列化（内部规格 §4.3），并附带 raw_message（CQ 码字符串）。
 */
export function serializeEvent(event: OneBotEvent): Record<string, unknown> {
  const warnings: string[] = [];
  switch (event.postType) {
    case 'message': {
      const segments = asSegments(event.message, warnings);
      const common = {
        time: event.time,
        self_id: event.selfId,
        message_id: event.messageId,
        message: segmentsToWireSegments(segments),
        // 含 base64 内联媒体时省略 raw_message 内容（保留字段位，避免帧翻倍）
        raw_message: segmentsHaveBase64(segments) ? '' : segmentsToCQString(segments),
        font: event.font ?? 0,
      };
      if (event.messageType === 'group') {
        return {
          post_type: 'message',
          message_type: 'group',
          sub_type: event.subType,
          group_id: event.groupId,
          user_id: event.userId,
          anonymous: event.anonymous ?? null,
          ...common,
          sender: senderToWire(event.sender, true),
        };
      }
      return {
        post_type: 'message',
        message_type: 'private',
        sub_type: event.subType,
        user_id: event.userId,
        ...common,
        sender: senderToWire(event.sender, false),
      };
    }
    case 'meta_event': {
      if (event.metaEventType === 'lifecycle') {
        return {
          post_type: 'meta_event',
          meta_event_type: 'lifecycle',
          sub_type: event.subType,
          self_id: event.selfId,
          time: event.time,
        };
      }
      return {
        post_type: 'meta_event',
        meta_event_type: 'heartbeat',
        self_id: event.selfId,
        time: event.time,
        status: event.status ?? { online: true },
        interval: event.interval,
      };
    }
    case 'notice': {
      // index signature 透传字段：剔除已知 camelCase 键后原样下发（wire 命名）
      const passthrough: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(event)) {
        if (!['postType', 'selfId', 'time', 'noticeType', 'subType', 'groupId', 'userId', 'operatorId'].includes(key)) {
          passthrough[key] = value;
        }
      }
      return {
        post_type: 'notice',
        notice_type: event.noticeType,
        self_id: event.selfId,
        time: event.time,
        ...(event.subType !== undefined ? { sub_type: event.subType } : {}),
        ...(event.groupId !== undefined ? { group_id: event.groupId } : {}),
        ...(event.userId !== undefined ? { user_id: event.userId } : {}),
        ...(event.operatorId !== undefined ? { operator_id: event.operatorId } : {}),
        ...passthrough,
      };
    }
    default: {
      warnings.push('未知事件类型，已忽略序列化');
      return {};
    }
  }
}

// ---------------------------------------------------------------------------
// action 响应 → wire JSON
// ---------------------------------------------------------------------------

/** action 响应 → wire JSON（echo 原样回带；msg 仅在有值时下发）。
 *  echo 为任意 JSON 值原样透传（OneBot 11 规范；aiocqhttp 1.4.4 的 dict echo {"seq":<int>}
 *  依赖此透传才能回带，E-3）——此处不做任何 string 断言/转换。 */
export function serializeActionResponse(response: ActionResponse): Record<string, unknown> {
  return {
    status: response.status,
    retcode: response.retcode,
    data: response.data,
    ...(response.echo !== undefined ? { echo: response.echo } : {}),
    ...(response.msg !== undefined ? { msg: response.msg } : {}),
  };
}

/** 构造成功响应（data 由调度层按 action 装配，可为数组/对象；echo 由回包层回填） */
export function okResponse(data: unknown): ActionResponse {
  return { status: 'ok', retcode: 0, data };
}

/** 构造失败响应（真实档语义失败；data 恒为空对象） */
export function failResponse(msg: string, retcode: number): ActionResponse {
  return { status: 'failed', retcode, msg, data: {} };
}
