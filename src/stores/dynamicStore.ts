/**
 * dynamicStore：动态流页面/组件共享状态与编排（只经 `getServices().dynamic` 读写）。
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
  /** 刷新所有已缓存的公共流列表（动态页刷新按钮） */
  refreshPublicLists: () => Promise<void>;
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
  /** 重置动态流内存缓存（重置应用时调用） */
  reset: () => void;
}

/** 在途点赞集合（防重复点击/重复请求），模块级避免重渲染 */
const likeInFlight = new Set<string>();
/** 在途删除动态集合（防重复提交） */
const deleteInFlight = new Set<string>();

const EMPTY_LIST_QUERY: FeedListQuery = { view: 'public', origin: 'all' };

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
    const posts = list.posts.filter((post) => post.id !== postId);
    lists[key] = posts.length === list.posts.length ? list : { ...list, posts };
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
    if (state.statusLoading) return;
    if (!force && state.status) return;
    set({ statusLoading: true, statusError: null });
    try {
      const status = await getServices().dynamic.getStatus();
      set({ status, statusLoading: false, statusError: null });
    } catch (err) {
      set({ statusLoading: false, statusError: friendlyFeedError(err) });
    }
  },

  loadList: async (query, options = {}) => {
    const key = feedScopeKey(query);
    const existing = get().lists[key];
    if (existing?.loading) return;
    if (!options.force && existing?.loaded) return;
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
    set((state) => ({
      lists: {
        ...state.lists,
        [key]: { ...state.lists[key], loadingMore: true, error: null },
      },
    }));
    try {
      const page = await getServices().dynamic.listFeed({ ...query, cursor: existing.nextCursor });
      set((state) => {
        const current = state.lists[key];
        if (!current) return state;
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

  refreshPublicLists: async () => {
    const state = get();
    const publicLists = Object.values(state.lists).filter((list) => list.query.view === 'public');
    if (publicLists.length === 0) {
      await get().loadList(EMPTY_LIST_QUERY, { force: true });
      return;
    }
    await Promise.all(publicLists.map((list) => get().loadList(list.query, { force: true })));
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
      set((state) => ({
        details: {
          ...state.details,
          [postId]: { postId, detail, loading: false, error: null },
        },
      }));
      // 详情拉取后同步列表中的统计/权限字段
      set((state) => mapPostEverywhere(state, postId, () => detail));
    } catch (err) {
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
    const nextLiked = !target.likedByMe;
    const optimistic = (post: FeedPost): FeedPost => ({
      ...post,
      likedByMe: nextLiked,
      stats: {
        ...post.stats,
        likes: Math.max(0, post.stats.likes + (nextLiked ? 1 : -1)),
      },
    });
    const snapshot = state;
    set((current) => mapPostEverywhere(current, postId, optimistic));
    try {
      const svc = getServices().dynamic;
      if (nextLiked) await svc.likePost(postId);
      else await svc.unlikePost(postId);
    } catch (err) {
      // 回滚（以快照的该 post 为准）
      const original =
        snapshot.details[postId]?.detail ??
        Object.values(snapshot.lists)
          .flatMap((list) => list.posts)
          .find((post) => post.id === postId);
      if (original) set((current) => mapPostEverywhere(current, postId, () => original));
      throw err;
    } finally {
      likeInFlight.delete(postId);
    }
  },

  addComment: async (postId, content, parentId) => {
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
      return { details, lists };
    });
    return comment;
  },

  removeComment: async (postId, commentId) => {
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
      return { details, lists };
    });
  },

  loadMedia: async (mediaId) => {
    const cached = get().mediaDataUrls[mediaId];
    if (cached) return cached;
    const { dataUrl } = await getServices().dynamic.resolveMedia(mediaId);
    set((state) => ({
      mediaDataUrls: state.mediaDataUrls[mediaId] === dataUrl
        ? state.mediaDataUrls
        : { ...state.mediaDataUrls, [mediaId]: dataUrl },
    }));
    return dataUrl;
  },

  saveLegacySource: async (input) => {
    const legacySources = await getServices().dynamic.setLegacySource(input);
    set((state) => ({
      status: state.status ? { ...state.status, legacySources } : state.status,
    }));
    return legacySources;
  },

  removeLegacySource: async (instanceId) => {
    await getServices().dynamic.removeLegacySource(instanceId);
    await get().loadStatus(true);
  },

  syncLegacySource: async (instanceId) => {
    const status = await getServices().dynamic.syncLegacySource(instanceId);
    set({ status, statusError: null });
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
