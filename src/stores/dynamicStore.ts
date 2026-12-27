/**
 * dynamicStore：动态页面/组件共享状态与编排（只经 `getServices().dynamic` 读写）。
 *
 * 职责：
 * - 分页列表缓存（按查询作用域键 `feedScopeKey` 隔离：公共流 / 用户主页 / 实例主页双 tab）；
 * - 动态详情与评论缓存（详情弹窗）；
 * - 操作编排：发布 / 编辑 / 删除 / 点赞乐观更新与回滚 / 评论 / 删评论；
 * - 状态（FeedStatus）与各类加载/错误态。
 *
 * 列表内更新约定：任何写操作成功后，按 `feedPostMatchesQuery` 同步全部已缓存列表
 * （发布时间不变，按 createdAt 降序 + id 去重），并同步详情缓存，避免各页面重复刷新。
 */
import { create } from 'zustand';

import { friendlyFeedError } from '@/lib/feed-errors';
import { feedPostMatchesQuery, feedScopeKey } from '@/lib/feed-query';
import { getServices } from '@/services';
import { FeedError } from '@/services/dynamic';
import type {
  FeedComment,
  FeedInstanceCredentials,
  FeedLegacySource,
  FeedLegacySourceInput,
  FeedListQuery,
  FeedPost,
  FeedPostDetail,
  FeedPostInput,
  FeedStatus,
} from '@/types';

/** 单个列表作用域的缓存状态 */
export interface FeedListState {
  query: FeedListQuery;
  posts: FeedPost[];
  nextCursor: string | null;
  hasMore: boolean;
  /** 首次加载中 */
  loading: boolean;
  /** 加载更多中 */
  loadingMore: boolean;
  /** 至少成功加载过一次 */
  loaded: boolean;
  error: string | null;
}

/** 动态详情缓存状态 */
export interface FeedDetailState {
  postId: string;
  detail: FeedPostDetail | null;
  loading: boolean;
  error: string | null;
}

export interface DynamicStoreState {
  /** 作用域键 → 列表缓存 */
  lists: Record<string, FeedListState>;
  /** postId → 详情缓存 */
  details: Record<string, FeedDetailState>;
  /** 详情弹窗当前打开的 postId；null = 关闭 */
  detailPostId: string | null;
  /** 编辑弹窗当前目标 postId；null = 关闭 */
  editingPostId: string | null;
  /** 媒体 id → data URL 缓存（resolveMedia 统一经 store，组件不得绕过） */
  mediaDataUrls: Record<string, string>;
  /** 全局状态（本地服务/用户统计/旧来源，设置页与主页头部用） */
  status: FeedStatus | null;
  statusLoading: boolean;
  statusError: string | null;

  /** 拉取状态（可 force 刷新） */
  loadStatus: (force?: boolean) => Promise<void>;
  /** 拉取/刷新列表（force=false 且已加载则跳过） */
  loadList: (query: FeedListQuery, options?: { force?: boolean }) => Promise<void>;
  /** 加载下一页 */
  loadMore: (query: FeedListQuery) => Promise<void>;
  /** 轻量检查公共流首条是否变化（用于可见页面静默轮询）；不修改列表状态 */
  hasPublicFeedUpdate: (query: FeedListQuery) => Promise<boolean>;
  /** 刷新所有已缓存的公共流列表（可选跳过当前作用域，避免与单独 force 请求重复） */
  refreshPublicLists: (skipScopeKey?: string) => Promise<void>;
  /** 清理某作用域缓存（切换筛选/重置时可选） */
  clearList: (query: FeedListQuery) => void;

  /** 打开详情弹窗并加载详情（含评论） */
  openDetail: (postId: string) => Promise<void>;
  /** 重新加载当前打开/指定详情 */
  loadDetail: (postId: string) => Promise<void>;
  /** 关闭详情弹窗 */
  closeDetail: () => void;
  /** 打开编辑弹窗（目标动态从详情/列表缓存查找） */
  openEdit: (postId: string) => void;
  /** 关闭编辑弹窗 */
  closeEdit: () => void;

  /** 发布本地动态 */
  publish: (input: FeedPostInput) => Promise<FeedPost>;
  /** 编辑自己的本地动态 */
  edit: (postId: string, input: FeedPostInput) => Promise<FeedPost>;
  /** 删除自己的本地动态 */
  removePost: (postId: string) => Promise<void>;
  /** 点赞/取消赞（乐观更新；失败回滚并抛出错误） */
  toggleLike: (postId: string) => Promise<void>;
  /** 评论（parentId 缺省为主评论，否则为一层回复） */
  addComment: (postId: string, content: string, parentId?: string) => Promise<FeedComment>;
  /** 删除评论（评论作者或动态作者） */
  removeComment: (postId: string, commentId: string) => Promise<void>;

  /** 保存旧外部来源配置并刷新状态 */
  saveLegacySource: (input: FeedLegacySourceInput) => Promise<FeedLegacySource[]>;
  /** 移除旧外部来源配置并刷新状态 */
  removeLegacySource: (instanceId: string) => Promise<void>;
  /** 触发旧外部来源同步并刷新状态 */
  syncLegacySource: (instanceId?: string) => Promise<void>;
  /** 读取实例插件接入凭据 */
  getInstanceCredentials: (instanceId: string) => Promise<FeedInstanceCredentials>;
  /** 重置实例令牌并刷新状态 */
  resetInstanceToken: (instanceId: string) => Promise<FeedInstanceCredentials>;

  /** 解析动态媒体为 data URL（写入缓存，重复调用复用） */
  loadMedia: (mediaId: string) => Promise<string>;
  /** 重置动态内存缓存（重置应用时调用） */
  reset: () => void;
}

/** 在途点赞集合（防重复点击/重复请求），模块级避免重渲染 */
const likeInFlight = new Set<string>();
/** 在途删除动态集合（防重复提交） */
const deleteInFlight = new Set<string>();
/** 列表代次：loadList（含 force）推进；loadMore 响应跨代次时丢弃，避免旧页覆盖刷新结果 */
const listEpochs = new Map<string, number>();
/** 详情请求序号：同一 postId 仅采纳最后发起的请求结果 */
const detailSeqs = new Map<string, number>();
/** 点赞变更代次：用于 loadDetail 晚到响应不覆盖在途点赞乐观态 */
const likeEpochs = new Map<string, number>();
/** 在途媒体解析：同 mediaId 并发调用复用同一 Promise */
const mediaInFlight = new Map<string, Promise<string>>();
/** 动态媒体 data URL 缓存上限（内容可能达数 MB；超限按插入序淘汰最旧） */
const MAX_MEDIA_DATA_URL_CACHE = 120;
/** 状态请求序号（force 并发时只采纳最新） */
let statusSeq = 0;

function bumpMapSeq(map: Map<string, number>, key: string): number {
  const next = (map.get(key) ?? 0) + 1;
  map.set(key, next);
  return next;
}

async function refreshNonLocalLists(get: () => DynamicStoreState): Promise<void> {
  const lists = Object.values(get().lists).filter((list) => (list.query.origin ?? 'all') !== 'local');
  await Promise.all(lists.map((list) => get().loadList(list.query, { force: true })));
}

function findPostInState(
  state: Pick<DynamicStoreState, 'details' | 'lists'>,
  postId: string,
): FeedPost | undefined {
  return (
    state.details[postId]?.detail ??
    Object.values(state.lists)
      .flatMap((list) => list.posts)
      .find((post) => post.id === postId)
  );
}

function sortPosts(posts: FeedPost[]): FeedPost[] {
  return [...posts].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function makeListState(query: FeedListQuery): FeedListState {
  return {
    query: { ...query },
    posts: [],
    nextCursor: null,
    hasMore: false,
    loading: false,
    loadingMore: false,
    loaded: false,
    error: null,
  };
}

/** 更新所有列表与详情缓存中的动态（按 patch 变换）；返回是否命中 */
function mapPostEverywhere(
  state: Pick<DynamicStoreState, 'lists' | 'details'>,
  postId: string,
  patch: (post: FeedPost) => FeedPost | null,
): Pick<DynamicStoreState, 'lists' | 'details'> {
  const lists: Record<string, FeedListState> = {};
  for (const [key, list] of Object.entries(state.lists)) {
    let changed = false;
    const posts: FeedPost[] = [];
    for (const post of list.posts) {
      if (post.id !== postId) {
        posts.push(post);
        continue;
      }
      const next = patch(post);
      changed = true;
      if (next) posts.push(next);
    }
    lists[key] = changed ? { ...list, posts } : list;
  }
  const details: Record<string, FeedDetailState> = { ...state.details };
  const detailState = details[postId];
  if (detailState?.detail) {
    const next = patch(detailState.detail);
    if (next === null) {
      delete details[postId];
    } else if (next !== detailState.detail) {
      details[postId] = { ...detailState, detail: { ...next, comments: detailState.detail.comments } };
    }
  }
  return { lists, details };
}

/** 将新发布/同步的动态合并进所有匹配的已缓存列表（按发布时间倒序去重） */
function mergePostIntoMatchingLists(
  lists: Record<string, FeedListState>,
  post: FeedPost,
): Record<string, FeedListState> {
  const out: Record<string, FeedListState> = {};
  for (const [key, list] of Object.entries(lists)) {
    if (!feedPostMatchesQuery(post, list.query)) {
      out[key] = list;
      continue;
    }
    if (list.posts.some((item) => item.id === post.id)) {
      out[key] = { ...list, posts: sortPosts(list.posts.map((item) => (item.id === post.id ? post : item))) };
    } else if (list.loaded) {
      out[key] = { ...list, posts: sortPosts([post, ...list.posts]) };
    } else {
      out[key] = list;
    }
  }
  return out;
}

/** 从所有列表中移除动态，并清理详情缓存 */
function removePostEverywhere(
  state: Pick<DynamicStoreState, 'lists' | 'details' | 'detailPostId'>,
  postId: string,
): Pick<DynamicStoreState, 'lists' | 'details' | 'detailPostId'> {
  const lists: Record<string, FeedListState> = {};
  for (const [key, list] of Object.entries(state.lists)) {
    const had = list.posts.some((post) => post.id === postId);
    if (!had) {
      lists[key] = list;
      continue;
    }
    const posts = list.posts.filter((post) => post.id !== postId);
    // offset 游标：删除已加载项后服务端分页位置前移 1，保持游标同步避免下一页跳条
    let nextCursor = list.nextCursor;
    if (nextCursor) {
      const offset = Number.parseInt(nextCursor, 10);
      if (Number.isFinite(offset) && offset > 0) nextCursor = String(offset - 1);
    }
    lists[key] = { ...list, posts, nextCursor };
  }
  const details = { ...state.details };
  delete details[postId];
  return {
    lists,
    details,
    detailPostId: state.detailPostId === postId ? null : state.detailPostId,
  };
}

export const useDynamicStore = create<DynamicStoreState>()((set, get) => ({
  lists: {},
  details: {},
  detailPostId: null,
  editingPostId: null,
  mediaDataUrls: {},
  status: null,
  statusLoading: false,
  statusError: null,

  loadStatus: async (force = false) => {
    const state = get();
    if (state.statusLoading && !force) return;
    if (!force && state.status) return;
    const seq = (statusSeq += 1);
    set({ statusLoading: true, statusError: null });
    try {
      const status = await getServices().dynamic.getStatus();
      if (seq !== statusSeq) return;
      set({ status, statusLoading: false, statusError: null });
    } catch (err) {
      if (seq !== statusSeq) return;
      set({ statusLoading: false, statusError: friendlyFeedError(err) });
    }
  },

  loadList: async (query, options = {}) => {
    const key = feedScopeKey(query);
    const existing = get().lists[key];
    if (existing?.loading) return;
    if (!options.force && existing?.loaded) return;
    bumpMapSeq(listEpochs, key);
    set((state) => ({
      lists: {
        ...state.lists,
        [key]: { ...(state.lists[key] ?? makeListState(query)), query: { ...query }, loading: true, error: null },
      },
    }));
    try {
      const page = await getServices().dynamic.listFeed(query);
      set((state) => ({
        lists: {
          ...state.lists,
          [key]: {
            ...(state.lists[key] ?? makeListState(query)),
            query: { ...query },
            posts: dedupeById(sortPosts(page.items)),
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
            loading: false,
            loadingMore: false,
            loaded: true,
            error: null,
          },
        },
      }));
    } catch (err) {
      set((state) => ({
        lists: {
          ...state.lists,
          [key]: {
            ...(state.lists[key] ?? makeListState(query)),
            query: { ...query },
            loading: false,
            loadingMore: false,
            error: friendlyFeedError(err),
          },
        },
      }));
    }
  },

  loadMore: async (query) => {
    const key = feedScopeKey(query);
    const existing = get().lists[key];
    if (!existing || existing.loadingMore || existing.loading || !existing.hasMore || !existing.nextCursor) return;
    const epochAtStart = listEpochs.get(key) ?? 0;
    const cursor = existing.nextCursor;
    set((state) => ({
      lists: {
        ...state.lists,
        [key]: { ...state.lists[key], loadingMore: true, error: null },
      },
    }));
    try {
      const page = await getServices().dynamic.listFeed({ ...query, cursor });
      set((state) => {
        const current = state.lists[key];
        if (!current) return state;
        // 分页请求期间列表已被刷新/重建：丢弃旧页，避免覆盖新列表与游标
        if ((listEpochs.get(key) ?? 0) !== epochAtStart) return state;
        return {
          lists: {
            ...state.lists,
            [key]: {
              ...current,
              posts: dedupeById(sortPosts([...current.posts, ...page.items])),
              nextCursor: page.nextCursor,
              hasMore: page.hasMore,
              loadingMore: false,
              error: null,
            },
          },
        };
      });
    } catch (err) {
      set((state) => {
        const current = state.lists[key];
        if (!current) return state;
        return {
          lists: {
            ...state.lists,
            [key]: { ...current, loadingMore: false, error: friendlyFeedError(err) },
          },
        };
      });
    }
  },

  hasPublicFeedUpdate: async (query) => {
    const key = feedScopeKey(query);
    const cached = get().lists[key];
    if (!cached?.loaded) return false;
    const page = await getServices().dynamic.listFeed({ ...query, limit: 1, cursor: undefined });
    const remoteTop = page.items[0];
    const cachedTop = cached.posts[0];
    if (!remoteTop) return Boolean(cachedTop);
    if (!cachedTop) return true;
    return (
      remoteTop.id !== cachedTop.id ||
      remoteTop.createdAt !== cachedTop.createdAt ||
      (remoteTop.editedAt ?? 0) !== (cachedTop.editedAt ?? 0) ||
      remoteTop.stats.likes !== cachedTop.stats.likes ||
      remoteTop.stats.comments !== cachedTop.stats.comments
    );
  },

  refreshPublicLists: async (skipScopeKey) => {
    const state = get();
    const publicLists = Object.entries(state.lists).filter(
      ([key, list]) => list.query.view === 'public' && key !== skipScopeKey,
    );
    await Promise.all(publicLists.map(([, list]) => get().loadList(list.query, { force: true })));
  },

  clearList: (query) => {
    const key = feedScopeKey(query);
    set((state) => {
      const lists = { ...state.lists };
      delete lists[key];
      return { lists };
    });
  },

  openDetail: async (postId) => {
    set({ detailPostId: postId });
    await get().loadDetail(postId);
  },

  loadDetail: async (postId) => {
    const seq = bumpMapSeq(detailSeqs, postId);
    const likeEpochAtStart = likeEpochs.get(postId) ?? 0;
    set((state) => ({
      details: {
        ...state.details,
        [postId]: {
          postId,
          detail: state.details[postId]?.detail ?? null,
          loading: true,
          error: null,
        },
      },
    }));
    try {
      const detail = await getServices().dynamic.getPostDetail(postId);
      // 仅采纳最后一次发起的详情请求结果，避免旧响应覆盖新评论/点赞
      if ((detailSeqs.get(postId) ?? 0) !== seq) return;
      set((state) => {
        const currentPost =
          state.details[postId]?.detail ??
          Object.values(state.lists)
            .flatMap((list) => list.posts)
            .find((post) => post.id === postId);
        // 请求期间发生过点赞乐观更新/回滚：保留当前点赞态与点赞数，其余字段用服务端详情
        const nextDetail =
          currentPost && (likeEpochs.get(postId) ?? 0) !== likeEpochAtStart
            ? {
                ...detail,
                likedByMe: currentPost.likedByMe,
                stats: { ...detail.stats, likes: currentPost.stats.likes },
              }
            : detail;
        const base = {
          ...state,
          details: {
            ...state.details,
            [postId]: { postId, detail: nextDetail, loading: false, error: null },
          },
        };
        return { ...mapPostEverywhere(base, postId, () => nextDetail) };
      });
    } catch (err) {
      if ((detailSeqs.get(postId) ?? 0) !== seq) return;
      set((state) => ({
        details: {
          ...state.details,
          [postId]: {
            postId,
            detail: state.details[postId]?.detail ?? null,
            loading: false,
            error: friendlyFeedError(err),
          },
        },
      }));
    }
  },

  closeDetail: () => set({ detailPostId: null }),

  openEdit: (postId) => set({ editingPostId: postId }),
  closeEdit: () => set({ editingPostId: null }),

  publish: async (input) => {
    const post = await getServices().dynamic.publishPost(input);
    set((state) => {
      const lists = mergePostIntoMatchingLists(state.lists, post);
      const status = state.status
        ? {
            ...state.status,
            userStats: { ...state.status.userStats, posts: state.status.userStats.posts + 1 },
          }
        : state.status;
      return { lists, status };
    });
    return post;
  },

  edit: async (postId, input) => {
    const updated = await getServices().dynamic.editPost(postId, input);
    set((state) => ({
      ...mapPostEverywhere(state, postId, () => updated),
      editingPostId: state.editingPostId === postId ? null : state.editingPostId,
      status: state.status
        ? { ...state.status, userStats: { ...state.status.userStats } }
        : state.status,
    }));
    return updated;
  },

  removePost: async (postId) => {
    if (deleteInFlight.has(postId)) return;
    deleteInFlight.add(postId);
    const targetBefore = findPostInState(get(), postId);
    try {
      await getServices().dynamic.deletePost(postId);
      set((state) => {
        const removed = removePostEverywhere(state, postId);
        const status = state.status
          ? {
              ...state.status,
              userStats: {
                ...state.status.userStats,
                posts: Math.max(0, state.status.userStats.posts - 1),
                ...(targetBefore?.author.kind === 'user'
                  ? {
                      likesReceived: Math.max(
                        0,
                        state.status.userStats.likesReceived - (targetBefore.stats.likes ?? 0),
                      ),
                      commentsReceived: Math.max(
                        0,
                        state.status.userStats.commentsReceived - (targetBefore.stats.comments ?? 0),
                      ),
                    }
                  : {}),
              },
            }
          : state.status;
        return { ...removed, status };
      });
    } finally {
      deleteInFlight.delete(postId);
    }
  },

  toggleLike: async (postId) => {
    if (likeInFlight.has(postId)) return;
    const state = get();
    const target =
      state.details[postId]?.detail ??
      Object.values(state.lists)
        .flatMap((list) => list.posts)
        .find((post) => post.id === postId);
    if (!target) return;
    if (!target.canLike || target.origin !== 'local') {
      throw new FeedError('read_only', 'read_only');
    }
    likeInFlight.add(postId);
    bumpMapSeq(likeEpochs, postId);
    const nextLiked = !target.likedByMe;
    const priorLiked = target.likedByMe;
    const delta = nextLiked ? 1 : -1;
    const optimistic = (post: FeedPost): FeedPost => ({
      ...post,
      likedByMe: nextLiked,
      stats: {
        ...post.stats,
        likes: Math.max(0, post.stats.likes + delta),
      },
    });
    set((current) => mapPostEverywhere(current, postId, optimistic));
    try {
      const svc = getServices().dynamic;
      if (nextLiked) await svc.likePost(postId);
      else await svc.unlikePost(postId);
      if (target.author.kind === 'user') {
        set((state) =>
          state.status
            ? {
                status: {
                  ...state.status,
                  userStats: {
                    ...state.status.userStats,
                    likesReceived: Math.max(0, state.status.userStats.likesReceived + delta),
                  },
                },
              }
            : state,
        );
      }
    } catch (err) {
      // 回滚仅撤销本次点赞增量，保留同期的评论数等其它字段变化
      set((current) =>
        mapPostEverywhere(current, postId, (post) => ({
          ...post,
          likedByMe: priorLiked,
          stats: { ...post.stats, likes: Math.max(0, post.stats.likes - delta) },
        })),
      );
      throw err;
    } finally {
      likeInFlight.delete(postId);
    }
  },

  addComment: async (postId, content, parentId) => {
    const targetBefore = findPostInState(get(), postId);
    const comment = await getServices().dynamic.createComment(postId, content, parentId);
    // 详情缓存就地追加（无详情时由调用方先 openDetail/loadDetail）
    set((state) => {
      const detailState = state.details[postId];
      const details = detailState?.detail
        ? {
            ...state.details,
            [postId]: {
              ...detailState,
              detail: {
                ...detailState.detail,
                stats: { ...detailState.detail.stats, comments: detailState.detail.stats.comments + 1 },
                comments: [...detailState.detail.comments, comment],
              },
            },
          }
        : state.details;
      const lists: Record<string, FeedListState> = {};
      for (const [key, list] of Object.entries(state.lists)) {
        const posts = list.posts.map((post) =>
          post.id === postId
            ? { ...post, stats: { ...post.stats, comments: post.stats.comments + 1 } }
            : post,
        );
        lists[key] = { ...list, posts };
      }
      const status =
        state.status && targetBefore?.author.kind === 'user'
          ? {
              ...state.status,
              userStats: {
                ...state.status.userStats,
                commentsReceived: state.status.userStats.commentsReceived + 1,
              },
            }
          : state.status;
      return { details, lists, status };
    });
    return comment;
  },

  removeComment: async (postId, commentId) => {
    const targetBefore = findPostInState(get(), postId);
    await getServices().dynamic.deleteComment(commentId);
    set((state) => {
      const detailState = state.details[postId];
      let removedCount = 1;
      let details = state.details;
      if (detailState?.detail) {
        const target = detailState.detail.comments.find((c) => c.id === commentId);
        const removeIds = new Set<string>([commentId]);
        if (target && target.parentId === null) {
          for (const child of detailState.detail.comments) {
            if (child.parentId === commentId) removeIds.add(child.id);
          }
        }
        removedCount = removeIds.size;
        details = {
          ...state.details,
          [postId]: {
            ...detailState,
            detail: {
              ...detailState.detail,
              stats: {
                ...detailState.detail.stats,
                comments: Math.max(0, detailState.detail.stats.comments - removedCount),
              },
              comments: detailState.detail.comments.filter((c) => !removeIds.has(c.id)),
            },
          },
        };
      }
      const lists: Record<string, FeedListState> = {};
      for (const [key, list] of Object.entries(state.lists)) {
        const posts = list.posts.map((post) =>
          post.id === postId
            ? { ...post, stats: { ...post.stats, comments: Math.max(0, post.stats.comments - removedCount) } }
            : post,
        );
        lists[key] = { ...list, posts };
      }
      const status =
        state.status && targetBefore?.author.kind === 'user'
          ? {
              ...state.status,
              userStats: {
                ...state.status.userStats,
                commentsReceived: Math.max(
                  0,
                  state.status.userStats.commentsReceived - removedCount,
                ),
              },
            }
          : state.status;
      return { details, lists, status };
    });
  },

  loadMedia: async (mediaId) => {
    const cached = get().mediaDataUrls[mediaId];
    if (cached) return cached;
    const inflight = mediaInFlight.get(mediaId);
    if (inflight) return inflight;
    const request = getServices()
      .dynamic.resolveMedia(mediaId)
      .then(({ dataUrl }) => {
        set((state) => {
          const existing = state.mediaDataUrls;
          if (existing[mediaId] === dataUrl) return state;
          const next: Record<string, string> = { ...existing, [mediaId]: dataUrl };
          const keys = Object.keys(next);
          if (keys.length > MAX_MEDIA_DATA_URL_CACHE) {
            for (const key of keys) {
              if (Object.keys(next).length <= MAX_MEDIA_DATA_URL_CACHE) break;
              if (key !== mediaId) delete next[key];
            }
          }
          return { mediaDataUrls: next };
        });
        return dataUrl;
      })
      .finally(() => {
        mediaInFlight.delete(mediaId);
      });
    mediaInFlight.set(mediaId, request);
    return request;
  },

  saveLegacySource: async (input) => {
    const legacySources = await getServices().dynamic.setLegacySource(input);
    set((state) => ({
      status: state.status ? { ...state.status, legacySources } : state.status,
    }));
    // 旧来源配置变更影响公共流/实例主页的 qzone 与 all 列表：强制刷新已缓存列表
    await refreshNonLocalLists(get);
    return legacySources;
  },

  removeLegacySource: async (instanceId) => {
    await getServices().dynamic.removeLegacySource(instanceId);
    await get().loadStatus(true);
    await refreshNonLocalLists(get);
  },

  syncLegacySource: async (instanceId) => {
    const status = await getServices().dynamic.syncLegacySource(instanceId);
    set({ status, statusError: null });
    await refreshNonLocalLists(get);
  },

  getInstanceCredentials: async (instanceId) => {
    return getServices().dynamic.getInstanceCredentials(instanceId);
  },

  resetInstanceToken: async (instanceId) => {
    const credentials = await getServices().dynamic.resetInstanceToken(instanceId);
    await get().loadStatus(true);
    return credentials;
  },

  reset: () => {
    likeInFlight.clear();
    deleteInFlight.clear();
    listEpochs.clear();
    detailSeqs.clear();
    likeEpochs.clear();
    mediaInFlight.clear();
    set({
      lists: {},
      details: {},
      detailPostId: null,
      editingPostId: null,
      mediaDataUrls: {},
      status: null,
      statusLoading: false,
      statusError: null,
    });
  },
}));
