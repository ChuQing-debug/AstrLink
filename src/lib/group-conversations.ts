/**
 * 同群聚合（2026-12-14 多 bot 群聊）：同一个群号会在多个实例各有一条 group 会话
 * （群消息扇出后，各实例的 AstrBot 回复落在自己的会话里）。消息列表按群号合并成一条，
 * 聊天窗以「主会话」为聚合视图（见 sessionStore.openSession 的 relatedSessionIds）。
 *
 * 主会话选取：最近活跃者（updatedAt 最大；并列时按 instanceId 字典序稳定），
 * 保证同一次点击/发送总是路由到同一条会话，避免列表行与发送目标漂移。
 */
import type { Session } from '@/types';

export interface GroupConversation {
  /** 群号（= Session.peerId；同群跨实例同值） */
  groupId: string;
  /** 主会话（列表点击/发送路由的目标；聚合消息视图也挂在它的 id 下） */
  primary: Session;
  /** 该群号的全部实例会话（按 updatedAt 倒序） */
  sessions: Session[];
  /** 合计未读 */
  unread: number;
  lastMessagePreview: string;
  updatedAt: number;
}

/** 把群会话按群号合并为聚合条目（输入顺序无关；私聊原样返回由调用方处理） */
export function mergeGroupConversations(
  sessions: readonly Session[],
  options: { isMirror?: (session: Session) => boolean } = {},
): GroupConversation[] {
  const byGroup = new Map<string, Session[]>();
  for (const session of sessions) {
    if (session.type !== 'group') continue;
    const list = byGroup.get(session.peerId);
    if (list) list.push(session);
    else byGroup.set(session.peerId, [session]);
  }
  return [...byGroup.entries()].map(([groupId, list]) => {
    const sorted = [...list].sort((a, b) => {
      // 主会话优先取「非镜像群」会话（真实群归属实例）：用户消息默认落在它上面，
      // 账户/群归属语义稳定；镜像群只承载其它实例 bot 的回复。
      const mirrorDelta = Number(options.isMirror?.(a) ?? false) - Number(options.isMirror?.(b) ?? false);
      if (mirrorDelta !== 0) return mirrorDelta;
      return b.updatedAt - a.updatedAt || a.instanceId.localeCompare(b.instanceId);
    });
    const primary = sorted[0];
    // 预览/时间取「全组最新」，与主会话身份解耦（主会话可能因镜像偏好而不是最活跃的那条）
    const latest = [...list].sort(
      (a, b) => b.updatedAt - a.updatedAt || a.instanceId.localeCompare(b.instanceId),
    )[0];
    return {
      groupId,
      primary,
      sessions: sorted,
      unread: sorted.reduce((sum, s) => sum + s.unread, 0),
      lastMessagePreview: latest.lastMessagePreview,
      updatedAt: latest.updatedAt,
    };
  });
}

/** 取某群号在本地的全部会话 id（聚合加载/已读/实时追加共用） */
export function groupSessionIds(sessions: readonly Session[], groupId: string): string[] {
  return sessions.filter((s) => s.type === 'group' && s.peerId === groupId).map((s) => s.id);
}
