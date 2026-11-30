/**
 * 展示名/头像解析（会话列表、聊天窗头部、消息行、联系人页共用）：
 * - 实例 persona 共享派生 instancePersonaDisplay（INC-2，模块内私有）：name = 实例显示名
 *   （trim 非空，否则「未命名实例」——用户拍板 2026-11-22：不再缺省 AstrBot）；
 *   avatarSrc = avatarPath（可空，未配置时调用方回落纯色哈希族呈现）。会话级与联系人条目级
 *   解析统一消费此派生，禁止调用方本地再派生（防口径漂移）。
 * - 会话级 resolveSessionDisplay：实例配置了显示昵称/头像（V3）时，覆盖该实例 AstrBot 会话
 *   （peer = 虚拟身份账号）的标题与头像；其余会话（M3a 联系人等）保持服务端口径。
 * - 联系人条目级 resolveInstancePersonaDisplay（INC-2 新增导出）：按实例 id 解析 persona
 *   置头条目（userId='10000'）的展示，供联系人页传入 FriendRow；实例缺失防御性回落
 *   「未命名实例」（实际不可达——实例删除级联清联系人镜像）。
 * - 好友会话头像 resolveContactAvatar（2026-11-26 替代 resolveContactAvatarName）：返回
 *   { name, src }，与联系人页好友行同口径（字形/色相锚昵称、有 avatarPath 显示图片）。
 * - 群会话头像 resolveGroupAvatar（INC-3 v0.4.0 新增导出）：群会话返回对应群 avatarPath
 *   （contacts.avatar_file 沿袭），供会话行与聊天窗头部使用；非群会话/条目缺失/未设置返回 null，
 *   调用方回落既有口径（首字母占位），颜色行为零变化。
 * - 发送者级 resolveSenderDisplay：消息气泡的头像/名称解析——
 *   自己 → 身份头像；实例 AstrBot persona（sender.userId ≡ 身份账号，身份恒等式）→
 *   实例昵称/头像；群内 bot 消息（sender.userId='10000'，send_group_msg 入账的 persona 展示
 *   条目，INC-3 v0.4.0）→ 同 INC-2 口径跟随实例资料显示（name=实例显示名||'AstrBot'、
 *   avatarSrc=实例 avatarPath）；联系人/陌生人 → contacts.avatar_file（M3a 数据到位后接通，
 *   现回退服务端口径）。渲染时解析（不落快照）：改头像后历史气泡即时跟随（与主流 IM 惯例一致）。
 */
import { PERSONA_PEER_ID } from '@/services/contacts';
import type { Contact, Group, InstanceConfig, Message, Session, VirtualIdentity } from '@/types';

export interface SessionDisplay {
  title: string;
  avatarSrc?: string;
}

export interface SenderDisplay {
  name: string;
  avatarSrc?: string;
}

/** 实例 persona 展示（联系人页 persona 条目消费；name 恒非空，avatarSrc 可空） */
export interface InstancePersonaDisplay {
  name: string;
  avatarSrc?: string;
}

/**
 * 实例 persona 展示共享派生（INC-2 口径单点）：显示名 trim 非空否则「未命名实例」；
 * avatarSrc 仅在 avatarPath 非空时存在（键缺失语义与历史 resolveSessionDisplay 一致）。
 */
function instancePersonaDisplay(instance: InstanceConfig): InstancePersonaDisplay {
  const displayName = instance.displayName?.trim();
  return {
    name: displayName || '未命名实例',
    ...(instance.avatarPath ? { avatarSrc: instance.avatarPath } : {}),
  };
}

/**
 * 联系人页 persona 置头条目展示（userId='10000'）：按实例 id 走共享派生。
 * 实例缺失防御性回落「未命名实例」且无头像（实际不可达——实例删除级联清联系人镜像）。
 */
export function resolveInstancePersonaDisplay(
  instanceId: string,
  instances: readonly InstanceConfig[],
): InstancePersonaDisplay {
  const instance = instances.find((i) => i.id === instanceId);
  return instance ? instancePersonaDisplay(instance) : { name: '未命名实例' };
}

export function resolveSessionDisplay(
  session: Session,
  instances: InstanceConfig[],
  identity: VirtualIdentity | null,
): SessionDisplay {
  const instance = instances.find((i) => i.id === session.instanceId);
  const isPersona = session.type === 'private' && Boolean(identity?.qqNumber) && session.peerId === identity?.qqNumber;
  if (!instance || !isPersona) return { title: session.title };
  const persona = instancePersonaDisplay(instance);
  return persona.avatarSrc
    ? { title: persona.name, avatarSrc: persona.avatarSrc }
    : { title: persona.name };
}

/**
 * 好友私聊会话头像解析（会话行/聊天窗头部共用，2026-11-26 统一口径）：
 * 好友私聊返回 { name: 昵称, src: 好友头像 }，与联系人页好友行完全同源——
 * 字形锚昵称、色相锚昵称（默认 hueOf(name)）、有 avatarPath 显示图片。
 * 此前会话行/头部只取昵称作字形、色相也锚昵称，但未接好友图片头像；联系人页则色相锚
 * userId，导致同一好友三处呈现不一致。现三处统一消费本解析器：
 * - name：friend.nickname（昵称为空时按联系人行 fallback 口径 remark → userId，防漂移）；
 * - src：friend.avatarPath（未设置时缺省键，调用方回落 resolveSessionDisplay 口径）。
 * persona 主会话（peer=用户虚拟身份，好友表恒无此 ID——保留值校验禁止占用）、群会话与无好友
 * 条目的私聊返回 null，调用方回落 resolveSessionDisplay / resolveGroupAvatar 口径。
 */
export function resolveContactAvatar(
  session: Pick<Session, 'instanceId' | 'type' | 'peerId'>,
  friends: Contact[],
): { name: string; src?: string } | null {
  if (session.type !== 'private') return null;
  const friend = friends.find((f) => f.instanceId === session.instanceId && f.userId === session.peerId);
  if (!friend) return null;
  return {
    name: friend.nickname || friend.remark || friend.userId,
    ...(friend.avatarPath ? { src: friend.avatarPath } : {}),
  };
}

/**
 * 群会话头像解析（会话行/聊天窗头部共用，先例 resolveContactAvatar；INC-3 v0.4.0）：
 * 群会话返回对应群 avatarPath（contacts.avatar_file 沿袭）；非群会话、群条目缺失或未设置头像
 * 返回 null，调用方回落 resolveSessionDisplay 口径（首字母占位），既有颜色行为零变化。
 * 渲染时解析（不落快照）：编辑群头像保存后列表与头部即时跟随（与好友头像同惯例）。
 */
export function resolveGroupAvatar(
  session: Pick<Session, 'instanceId' | 'type' | 'peerId'>,
  groups: Group[],
): string | null {
  if (session.type !== 'group') return null;
  const group = groups.find((g) => g.instanceId === session.instanceId && g.groupId === session.peerId);
  return group?.avatarPath ?? null;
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
  // 群内 bot 消息（INC-3 v0.4.0）：send_group_msg 入账以 persona 展示条目发言
  //（sender.userId='10000' 保留值，恒不与身份账号重叠——保留值校验禁止占用）→ 对齐 INC-2
  // 「persona 跟随实例资料显示」口径：name=实例显示名||'AstrBot'、avatarSrc=实例 avatarPath。
  // 分支排布在身份恒等式之后（二者互斥）；实例缺失回退服务端口径不崩溃（与 persona 分支同惯例）。
  if (message.sender.userId === PERSONA_PEER_ID) {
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
