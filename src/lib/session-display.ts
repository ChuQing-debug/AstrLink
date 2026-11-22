/**
 * 展示名/头像解析（会话列表、聊天窗头部、消息行共用）：
 * - 会话级 resolveSessionDisplay：实例配置了显示昵称/头像（V3）时，覆盖该实例 AstrBot 会话
 *   （peer = 虚拟身份账号）的标题与头像；其余会话（M3a 联系人等）保持服务端口径。
 * - 发送者级 resolveSenderDisplay：消息气泡的头像/名称解析——
 *   自己 → 身份头像；实例 AstrBot persona（sender.userId ≡ 身份账号，身份恒等式）→
 *   实例昵称/头像；联系人/陌生人 → contacts.avatar_file（M3a 数据到位后接通，现回退服务端口径）。
 *   渲染时解析（不落快照）：改头像后历史气泡即时跟随（与主流 IM 惯例一致）。
 */
import type { Contact, InstanceConfig, Message, Session, VirtualIdentity } from '@/types';

export interface SessionDisplay {
  title: string;
  avatarSrc?: string;
}

export interface SenderDisplay {
  name: string;
  avatarSrc?: string;
}

export function resolveSessionDisplay(
  session: Session,
  instances: InstanceConfig[],
  identity: VirtualIdentity | null,
): SessionDisplay {
  const instance = instances.find((i) => i.id === session.instanceId);
  const isPersona = session.type === 'private' && Boolean(identity?.qqNumber) && session.peerId === identity?.qqNumber;
  if (!instance || !isPersona) return { title: session.title };
  // 用户拍板 2026-11-22：多实例下未配置显示名的实例不缺省叫 AstrBot（与 persona 主会话的
  // 服务端标题同串会混淆是哪个实例），统一呈现「未命名实例」。
  const displayName = instance.displayName?.trim();
  return {
    title: displayName || '未命名实例',
    ...(instance.avatarPath ? { avatarSrc: instance.avatarPath } : {}),
  };
}

/**
 * 联系人会话头像名解析（会话行/聊天窗头部共用）：好友私聊会话的头像锚定好友昵称（非显示名）。
 * 理由（R1）：消息气泡的头像色锚定发送时刻冻结的 sender.nickname（受保护不动）；会话行/头部
 * 若锚会话标题（remark||nickname）会随备注漂移，与气泡同屏不一致——锚定昵称后，备注编辑
 * 不改头像、昵称未改期间与气泡恒一致。
 * persona 主会话（peer=selfId，好友表恒无此 ID——保留值校验禁止占用）与群会话返回 null，
 * 调用方回落 resolveSessionDisplay 口径（实例头像/标题），既有颜色行为零变化。
 */
export function resolveContactAvatarName(
  session: Pick<Session, 'instanceId' | 'type' | 'peerId'>,
  friends: Contact[],
): string | null {
  if (session.type !== 'private') return null;
  const friend = friends.find((f) => f.instanceId === session.instanceId && f.userId === session.peerId);
  return friend ? friend.nickname || null : null;
}

export function resolveSenderDisplay(
  message: Pick<Message, 'direction' | 'sender' | 'instanceId'>,
  instances: InstanceConfig[],
  identity: VirtualIdentity | null,
): SenderDisplay {
  // 发送方向（自己）：身份昵称/头像
  if (message.direction === 'send') {
    return {
      name: message.sender.nickname || '我',
      ...(identity?.avatarPath ? { avatarSrc: identity.avatarPath } : {}),
    };
  }
  // 接收方向：实例 AstrBot persona（sender.userId ≡ 身份账号）→ 实例昵称/头像覆盖
  const isPersona = Boolean(identity?.qqNumber) && message.sender.userId === identity?.qqNumber;
  if (isPersona) {
    const instance = instances.find((i) => i.id === message.instanceId);
    if (instance) {
      const displayName = instance.displayName?.trim();
      return {
        name: message.sender.card || displayName || message.sender.nickname,
        ...(instance.avatarPath ? { avatarSrc: instance.avatarPath } : {}),
      };
    }
  }
  // 非 persona（联系人/陌生人）：群名片优先（原 MessageRow 口径）；头像 M3a 接通 contacts.avatar_file
  return { name: message.sender.card || message.sender.nickname };
}
