/**
 * 展示名/头像解析（会话列表、聊天窗头部、消息行、联系人页共用）：
 * - 内置实例好友（V8/V9）：每实例一条 contacts 行（origin='instance'；V9 起 userId=该实例
 *   机器人派生 ID）。name/avatar 可自定义（dirty 停跟随实例）。本模块以
 *   resolveInstanceFriendDisplay 为单点：聊天列表（persona 主会话）、聊天窗头部、消息气泡与
 *   联系人页好友行全部消费同一份好友记录，禁止调用方本地再派生（防口径漂移）；条目缺失时
 *   才回落实例 displayName/name 与 avatarPath。
 * - 会话级 resolveSessionDisplay：persona 主会话（private 且 peer=用户虚拟身份）标题/头像取
 *   内置实例好友资料；其余会话（普通好友/群/陌生人）保持服务端口径（session.title）。
 * - 好友会话头像 resolveContactAvatar：返回 { name, src }，与联系人页好友行同口径
 *   （字形/色相锚昵称、有 avatarPath 显示图片）。
 * - 群会话头像 resolveGroupAvatar：群会话返回对应群 avatarPath，供会话行与聊天窗头部使用；
 *   非群会话/条目缺失/未设置返回 null，调用方回落既有口径（首字母占位）。
 * - 群会话人数 resolveGroupMemberCount：聊天窗头部群名后括号人数的数据源（群条目 memberCount）。
 * - 发送者级 resolveSenderDisplay：消息气泡的头像/名称解析——自己 → 身份头像；实例 AstrBot
 *   persona（sender.userId ≡ 身份账号）与群内 bot（sender.userId ≡ 本实例机器人派生 ID，
 *   兼容 V9 之前落库的 persona 保留值 '10000'）→ 内置实例好友资料（含头像；缺省回落实例资料）；
 *   联系人/陌生人 → 群名片/昵称。渲染时解析（不落快照）：改头像/昵称后历史气泡即时跟随
 *   （与主流 IM 惯例一致）。
 */
import { t } from '@/lib/i18n';
import { PERSONA_PEER_ID, instanceFriendDisplayName, instanceFriendId } from '@/services/contacts';
import type { Contact, Group, InstanceConfig, Message, Session, VirtualIdentity } from '@/types';

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** 会话预览占位符展示本地化：只替换已知占位符，不翻译真实消息内容。 */
export function localizePreview(text: string, t: Translate): string {
  if (!text) return text;
  return text
    .replace(/\[表情:([^\]]+)\]/g, (_, id: string) => t('[表情:{id}]', { id }))
    .replace(/\[(图片|语音|合并转发|未知消息|表情)\]/g, (match) => t(match));
}

export interface SessionDisplay {
  title: string;
  avatarSrc?: string;
}

export interface SenderDisplay {
  name: string;
  avatarSrc?: string;
  /**
   * 头像占位样式（仅内置实例 persona 消费）：无头像图时实例头像用纯色块（色相锚实例 id、
   * 无字母），与联系人页内置行/聊天窗头部保持完全一致；普通联系人/群不设置（默认首字母）。
   */
  hueSeed?: string;
  variant?: 'letters' | 'solid';
}

/** 内置实例好友展示（联系人页/会话列表/聊天窗/消息气泡共用口径；name 恒非空） */
export interface InstanceFriendDisplay {
  name: string;
  avatarSrc?: string;
}

/**
 * 按实例查找内置好友条目（V9：origin='instance' 为唯一权威标记，userId 已按实例派生）；
 * 缺失返回 null，调用方回落实例资料。
 */
export function findInstanceFriend(friends: readonly Contact[], instanceId: string): Contact | null {
  return friends.find((f) => f.instanceId === instanceId && f.origin === 'instance') ?? null;
}

/**
 * 实例内置好友展示单点解析：好友记录优先（备注 > 昵称 > 实例名称）；
 * 好友记录缺失时回落实例 displayName/name 与 avatarPath。
 */
export function resolveInstanceFriendDisplay(
  instanceId: string,
  friends: readonly Contact[],
  instances: readonly InstanceConfig[] = [],
): InstanceFriendDisplay {
  const instance = instances.find((i) => i.id === instanceId);
  const friend = findInstanceFriend(friends, instanceId);
  if (friend) {
    return {
      name: instanceFriendDisplayName(friend, instance?.name),
      ...(friend.avatarPath ? { avatarSrc: friend.avatarPath } : {}),
    };
  }
  if (!instance) return { name: t('未命名实例') };
  const displayName = instance.displayName?.trim();
  return {
    name: displayName || instance.name.trim() || t('未命名实例'),
    ...(instance.avatarPath ? { avatarSrc: instance.avatarPath } : {}),
  };
}

export function resolveSessionDisplay(
  session: Session,
  instances: InstanceConfig[],
  identity: VirtualIdentity | null,
  friends: readonly Contact[] = [],
): SessionDisplay {
  const isPersona = session.type === 'private' && Boolean(identity?.qqNumber) && session.peerId === identity?.qqNumber;
  if (!isPersona) return { title: session.title };
  // V8：persona 主会话展示与联系人页内置好友行同源（备注 > 昵称 > 实例名称/头像即时生效）；
  // 好友行缺失时回落实例资料，实例也缺失（消息残留）时保持会话原标题不崩溃
  const friend = findInstanceFriend(friends, session.instanceId);
  const instance = instances.find((i) => i.id === session.instanceId);
  if (!friend && !instance) return { title: session.title };
  const display = resolveInstanceFriendDisplay(session.instanceId, friends, instances);
  return display.avatarSrc ? { title: display.name, avatarSrc: display.avatarSrc } : { title: display.name };
}

/**
 * 好友私聊会话头像解析（会话行/聊天窗头部共用，2026-11-26 统一口径）：
 * 好友私聊返回 { name: 昵称, src: 好友头像 }，与联系人页好友行完全同源——
 * 字形锚昵称、色相锚昵称（默认 hueOf(name)）、有 avatarPath 显示图片。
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

/**
 * 群会话头部群人数解析（2026-12-21：群成员数从联系人页群聊行迁移到聊天窗口头部）：
 * 按会话所属实例 + 群号命中群条目，返回 memberCount（含本人合成口径，服务层 listGroups 提供）；
 * 同群多实例聚合时所属实例条目缺失则回退任意同群号条目；非群会话/条目缺失/无计数返回 null，
 * 调用方不渲染人数括号。
 */
export function resolveGroupMemberCount(
  session: Pick<Session, 'instanceId' | 'type' | 'peerId'>,
  groups: readonly Group[],
): number | null {
  if (session.type !== 'group') return null;
  const group =
    groups.find((g) => g.instanceId === session.instanceId && g.groupId === session.peerId) ??
    groups.find((g) => g.groupId === session.peerId);
  if (!group || group.memberCount === undefined || !Number.isFinite(group.memberCount)) return null;
  return group.memberCount;
}

export function resolveSenderDisplay(
  message: Pick<Message, 'direction' | 'sender' | 'instanceId'>,
  instances: InstanceConfig[],
  identity: VirtualIdentity | null,
  friends: readonly Contact[] = [],
): SenderDisplay {
  // 发送方向（自己）：身份昵称/头像
  if (message.direction === 'send') {
    return {
      name: message.sender.nickname || t('我'),
      ...(identity?.avatarPath ? { avatarSrc: identity.avatarPath } : {}),
    };
  }
  // 接收方向：实例 AstrBot persona（sender.userId ≡ 身份账号，主会话）与群内 bot
  //（sender.userId ≡ 本实例机器人派生 ID（V9）/ 旧 persona 保留值 '10000'（历史消息））
  // → 内置实例好友资料。
  // 条目缺失时回落实例 displayName/name 与 avatarPath；实例也缺失（消息残留）时回退
  // 服务端口径（sender.card||sender.nickname）不崩溃。
  const isPersona = Boolean(identity?.qqNumber) && message.sender.userId === identity?.qqNumber;
  const isInstanceBot =
    message.sender.userId === instanceFriendId(message.instanceId, identity?.qqNumber) ||
    message.sender.userId === PERSONA_PEER_ID; // 兼容 V9 之前落库的历史消息
  if (isPersona || isInstanceBot) {
    const instance = instances.find((i) => i.id === message.instanceId);
    if (!instance && !findInstanceFriend(friends, message.instanceId)) {
      return { name: message.sender.card || message.sender.nickname };
    }
    const display = resolveInstanceFriendDisplay(message.instanceId, friends, instances);
    return {
      name: message.sender.card || display.name || message.sender.nickname,
      ...(display.avatarSrc ? { avatarSrc: display.avatarSrc } : {}),
      // 与联系人页内置行/聊天窗头部同款占位：色相锚实例 id，无头像图时纯色无字母
      hueSeed: message.instanceId,
      variant: display.avatarSrc ? 'letters' : 'solid',
    };
  }
  // 非 persona（联系人/陌生人）：群名片优先（原 MessageRow 口径）；头像 M3a 接通 contacts.avatar_file
  return { name: message.sender.card || message.sender.nickname };
}
