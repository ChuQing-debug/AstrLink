/**
 * 动态流查询构造与作用域匹配（纯函数，无副作用，供 store / 页面 / 单测复用）：
 * - 公共流：view='public'，origin 过滤 全部/本地/外部只读来源；
 * - 用户主页：view='actor', actorKind='user', origin='local'（仅本人本地动态）；
 * - 实例主页：本地动态 tab（view='actor', actorKind='instance', origin='local'）与
 *   旧外部来源 tab（同 actor、origin='qzone'）。
 */
import type { FeedListQuery, FeedPost } from '@/types';

/** 公共流来源筛选值 */
export type PublicFeedOriginFilter = 'all' | 'local' | 'qzone';

/** 公共动态流查询 */
export function publicFeedQuery(
  origin: PublicFeedOriginFilter = 'all',
  opts: { limit?: number; cursor?: string } = {},
): FeedListQuery {
  return {
    view: 'public',
    origin,
    ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    ...(opts.cursor !== undefined ? { cursor: opts.cursor } : {}),
  };
}

/** 用户主页动态查询（仅用户本人本地动态） */
export function userFeedQuery(
  actorId: string,
  opts: { limit?: number; cursor?: string } = {},
): FeedListQuery {
  return {
    view: 'actor',
    actorKind: 'user',
    actorId,
    origin: 'local',
    ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    ...(opts.cursor !== undefined ? { cursor: opts.cursor } : {}),
  };
}

/** 实例主页「本地动态」查询 */
export function instanceLocalFeedQuery(
  instanceId: string,
  opts: { limit?: number; cursor?: string } = {},
): FeedListQuery {
  return {
    view: 'actor',
    actorKind: 'instance',
    actorId: instanceId,
    origin: 'local',
    ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    ...(opts.cursor !== undefined ? { cursor: opts.cursor } : {}),
  };
}

/** 实例主页「旧外部来源」查询（只读） */
export function instanceQzoneFeedQuery(
  instanceId: string,
  opts: { limit?: number; cursor?: string } = {},
): FeedListQuery {
  return {
    view: 'actor',
    actorKind: 'instance',
    actorId: instanceId,
    origin: 'qzone',
    ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    ...(opts.cursor !== undefined ? { cursor: opts.cursor } : {}),
  };
}

/** 查询作用域键（忽略 cursor，用于 store 缓存分页列表；字段顺序固定） */
export function feedScopeKey(query: FeedListQuery): string {
  return [
    query.view,
    query.actorKind ?? '',
    query.actorId ?? '',
    query.origin ?? 'all',
    query.limit ?? '',
  ].join('|');
}

/** 判断动态是否命中查询作用域（不含 cursor；用于发布/编辑后的本地列表同步） */
export function feedPostMatchesQuery(post: FeedPost, query: FeedListQuery): boolean {
  const origin = query.origin ?? 'all';
  if (origin === 'local' && post.origin !== 'local') return false;
  if (origin === 'qzone' && post.origin !== 'qzone') return false;
  if (query.view === 'actor') {
    if (!query.actorKind || !query.actorId) return false;
    if (query.actorKind === 'user') {
      return post.origin === 'local' && post.author.kind === 'user' && post.author.id === query.actorId;
    }
    if (post.origin === 'local') {
      return post.author.kind === 'instance' && post.author.id === query.actorId;
    }
    return post.origin === 'qzone' && post.sourceInstanceId === query.actorId;
  }
  return true;
}
