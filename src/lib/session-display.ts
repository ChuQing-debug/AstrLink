/**
 * 会话展示名/头像解析（会话列表与聊天窗头部共用）：
 * 实例配置了显示昵称/头像（V3）时，覆盖该实例 AstrBot 会话（peer = 虚拟身份账号）的
 * 标题与头像；其余会话（M3a 联系人等）保持服务端口径，不受实例配置影响。
 */
import type { Session, VirtualIdentity, InstanceConfig } from '@/types';

export interface SessionDisplay {
  title: string;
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
  const displayName = instance.displayName?.trim();
  return {
    title: displayName || session.title,
    ...(instance.avatarPath ? { avatarSrc: instance.avatarPath } : {}),
  };
}
