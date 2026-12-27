/**
 * 动态前端单测（Mock 服务全链路 + 权限字段 + 状态编排）：
 * - MockDynamicService：发布/编辑/删除、点赞/取消赞、评论/一层回复/删评论、外部来源只读、
 *   分页游标、媒体解析、旧来源配置/同步、实例凭据复制/重置；
 * - feedPostActions/feedCommentDeletable/feedAuthorNavigation：权限字段驱动的按钮显隐；
 * - dynamicStore：loadList/loadMore/publish/edit/remove/toggleLike 乐观更新与回滚、
 *   addComment/removeComment 统计同步；
 * - feed-query：公共流/用户主页/实例主页查询构造 + 作用域匹配；
 * - feed-format：凭据/wsUrl 脱敏与 Dashboard 基址推导。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { friendlyFeedError } from '@/lib/feed-errors';
import {
  defaultDashboardBaseUrl,
  formatFeedTimestamp,
  maskCredential,
  maskWsUrl,
} from '@/lib/feed-format';
import {
  feedAuthorNavigation,
  feedCommentDeletable,
  feedPostActions,
  isFeedAuthorClickable,
} from '@/lib/feed-permissions';
import {
  feedPostMatchesQuery,
  feedScopeKey,
  instanceLocalFeedQuery,
  instanceQzoneFeedQuery,
  publicFeedQuery,
  userFeedQuery,
} from '@/lib/feed-query';
import { getServices } from '@/services';
import { FeedError } from '@/services/dynamic';
import { MockDynamicService } from '@/services/adapters/mock/dynamic';
import { createMockWorld, MOCK_INSTANCE_B_ID, MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';
import { useDynamicStore } from '@/stores/dynamicStore';
import { useNavigationStore } from '@/stores/navigationStore';
import { useProfileOverlayStore } from '@/stores/profileOverlayStore';
import type { FeedPost, FeedPostDetail } from '@/types';

/** 等待微任务（store 异步编排完成） */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function freshService(): MockDynamicService {
  return new MockDynamicService(createMockWorld());
}

function resetDynamicStore(): void {
  useDynamicStore.getState().reset();
  useNavigationStore.setState({ view: 'messages', pendingComposerFocus: false });
  useProfileOverlayStore.setState({ instanceId: null });
}

beforeEach(() => {
  resetDynamicStore();
});

afterEach(() => {
  resetDynamicStore();
});

describe('MockDynamicService 契约行为', () => {
  it('公共流混合本地用户/实例动态与外部只读条目，按时间倒序并分页', async () => {
    const svc = freshService();
    const page = await svc.listFeed(publicFeedQuery('all', { limit: 3 }));
    expect(page.items).toHaveLength(3);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).not.toBeNull();
    const times = page.items.map((p) => p.createdAt);
    expect(times).toEqual([...times].sort((a, b) => b - a));

    const page2 = await svc.listFeed(publicFeedQuery('all', { limit: 10, cursor: page.nextCursor ?? undefined }));
    expect(page2.items.length).toBeGreaterThan(0);
    const ids = new Set([...page.items, ...page2.items].map((p) => p.id));
    expect(ids.size).toBe(page.items.length + page2.items.length);

    const locals = await svc.listFeed(publicFeedQuery('local'));
    expect(locals.items.every((p) => p.origin === 'local')).toBe(true);
    const qzones = await svc.listFeed(publicFeedQuery('qzone'));
    expect(qzones.items.length).toBeGreaterThan(0);
    expect(qzones.items.every((p) => p.origin === 'qzone')).toBe(true);
  });

  it('用户主页仅本人本地动态；实例主页本地/外部两 tab 分离', async () => {
    const svc = freshService();
    const user = await svc.listFeed(userFeedQuery('10001'));
    expect(user.items.length).toBeGreaterThan(0);
    expect(user.items.every((p: FeedPost) => p.author.kind === 'user' && p.origin === 'local')).toBe(true);

    const local = await svc.listFeed(instanceLocalFeedQuery(MOCK_INSTANCE_ID));
    expect(local.items.length).toBeGreaterThan(0);
    expect(local.items.every((p) => p.author.kind === 'instance' && p.author.id === MOCK_INSTANCE_ID)).toBe(true);

    const qzone = await svc.listFeed(instanceQzoneFeedQuery(MOCK_INSTANCE_ID));
    expect(qzone.items.length).toBeGreaterThan(0);
    expect(qzone.items.every((p) => p.origin === 'qzone' && p.sourceInstanceId === MOCK_INSTANCE_ID)).toBe(true);

    const other = await svc.listFeed(instanceLocalFeedQuery(MOCK_INSTANCE_B_ID));
    expect(other.items.every((p) => p.author.id === MOCK_INSTANCE_B_ID)).toBe(true);
  });

  it('外部来源全部只读：DTO 字段为 false 且写操作抛 read_only', async () => {
    const svc = freshService();
    const page = await svc.listFeed(publicFeedQuery('qzone'));
    const post = page.items[0];
    expect(post.canLike).toBe(false);
    expect(post.canComment).toBe(false);
    expect(post.canEdit).toBe(false);
    expect(post.canDelete).toBe(false);
    expect(post.likedByMe).toBe(false);

    await expect(svc.likePost(post.id)).rejects.toMatchObject({ code: 'read_only' });
    await expect(svc.unlikePost(post.id)).rejects.toMatchObject({ code: 'read_only' });
    await expect(svc.editPost(post.id, { content: 'x' })).rejects.toMatchObject({ code: 'read_only' });
    await expect(svc.deletePost(post.id)).rejects.toMatchObject({ code: 'read_only' });
    await expect(svc.createComment(post.id, 'x')).rejects.toMatchObject({ code: 'read_only' });

    const detail = await svc.getPostDetail(post.id);
    expect(detail.comments.length).toBeGreaterThan(0);
    expect(detail.comments.every((c) => c.canDelete === false)).toBe(true);
    await expect(svc.deleteComment(detail.comments[0].id)).rejects.toMatchObject({ code: 'read_only' });
  });

  it('发布/编辑/删除自己的动态：发布时间不变，editedAt 记录，删除后不可见', async () => {
    const svc = freshService();
    const before = (await svc.listFeed(userFeedQuery('10001'))).items[0];
    const edited = await svc.editPost(before.id, { content: '更新后的正文' });
    expect(edited.content).toBe('更新后的正文');
    expect(edited.createdAt).toBe(before.createdAt);
    expect(edited.editedAt).toBeGreaterThan(0);

    const created = await svc.publishPost({ content: '全新动态' });
    expect(created.origin).toBe('local');
    expect(created.author.id).toBe('10001');
    expect(created.canEdit).toBe(true);
    expect(created.canDelete).toBe(true);
    expect(created.canLike).toBe(true);
    expect(created.canComment).toBe(true);

    await svc.deletePost(created.id);
    await expect(svc.getPostDetail(created.id)).rejects.toMatchObject({ code: 'not_found' });
    const ids = (await svc.listFeed(publicFeedQuery('all'))).items.map((p) => p.id);
    expect(ids).not.toContain(created.id);
  });

  it('空内容且无图被拒绝；超 9 张拒绝；非法 data URL 被拒绝', async () => {
    const svc = freshService();
    await expect(svc.publishPost({ content: '   ' })).rejects.toMatchObject({ code: 'validation' });
    await expect(
      svc.publishPost({ content: 'x', media: Array.from({ length: 10 }, () => ({ dataUrl: 'data:image/png;base64,AAAA' })) }),
    ).rejects.toMatchObject({ code: 'validation' });
    await expect(
      svc.publishPost({ content: 'x', media: [{ dataUrl: 'data:text/html;base64,AAAA' }] }),
    ).rejects.toMatchObject({ code: 'validation' });
  });

  it('点赞/取消赞：同角色重复点赞不累加，likedByMe 切换', async () => {
    const svc = freshService();
    const list = await svc.listFeed(instanceLocalFeedQuery(MOCK_INSTANCE_ID));
    const post = list.items[0];
    const first = await svc.getPostDetail(post.id);
    expect(first.stats.likes).toBe(1);
    expect(first.likedByMe).toBe(true);

    await svc.unlikePost(post.id);
    const afterUnlike = await svc.getPostDetail(post.id);
    expect(afterUnlike.stats.likes).toBe(0);
    expect(afterUnlike.likedByMe).toBe(false);

    await svc.likePost(post.id);
    await svc.likePost(post.id);
    const afterLike = await svc.getPostDetail(post.id);
    expect(afterLike.stats.likes).toBe(1);
    expect(afterLike.likedByMe).toBe(true);
  });

  it('评论/一层回复/删评论：评论作者与动态作者可删，回复只允许一层', async () => {
    const svc = freshService();
    const mine = (await svc.listFeed(userFeedQuery('10001'))).items[0];
    const root = await svc.createComment(mine.id, '新评论');
    expect(root.parentId).toBeNull();
    expect(root.canDelete).toBe(true);

    const reply = await svc.createComment(mine.id, '回复', root.id);
    expect(reply.parentId).toBe(root.id);
    await expect(svc.createComment(mine.id, '二级回复', reply.id)).rejects.toMatchObject({ code: 'validation' });
    await expect(svc.createComment(mine.id, '   ')).rejects.toMatchObject({ code: 'validation' });

    let detail = await svc.getPostDetail(mine.id);
    expect(detail.stats.comments).toBe(
      detail.comments.filter((c) => c.parentId === null).length + detail.comments.filter((c) => c.parentId !== null).length,
    );
    // 删除根评论级联删除其回复
    await svc.deleteComment(root.id);
    detail = await svc.getPostDetail(mine.id);
    expect(detail.comments.some((c) => c.id === root.id || c.id === reply.id)).toBe(false);
  });

  it('媒体解析：动态图片 id 返回 data URL，未知 id 抛 not_found', async () => {
    const svc = freshService();
    const list = await svc.listFeed(userFeedQuery('10001'));
    const withMedia = list.items.find((p) => p.media.length > 0);
    expect(withMedia).toBeDefined();
    const { dataUrl } = await svc.resolveMedia(withMedia!.media[0].id);
    expect(dataUrl.startsWith('data:image/')).toBe(true);
    await expect(svc.resolveMedia('missing')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('旧来源配置/同步与实例凭据：凭据不回显、重置后令牌变化', async () => {
    const svc = freshService();
    const sources = await svc.getLegacySourceSettings();
    expect(sources.some((s) => s.instanceId === MOCK_INSTANCE_ID)).toBe(true);

    const saved = await svc.setLegacySource({
      instanceId: MOCK_INSTANCE_ID,
      enabled: true,
      dashboardBaseUrl: 'http://127.0.0.1:6185',
      credential: 'secret-value',
    });
    const row = saved.find((s) => s.instanceId === MOCK_INSTANCE_ID)!;
    expect(row.enabled).toBe(true);
    expect(row.credentialConfigured).toBe(true);
    // 留空保存沿用已配置状态
    const saved2 = await svc.setLegacySource({
      instanceId: MOCK_INSTANCE_ID,
      enabled: true,
      dashboardBaseUrl: 'http://127.0.0.1:6185',
    });
    expect(saved2.find((s) => s.instanceId === MOCK_INSTANCE_ID)!.credentialConfigured).toBe(true);

    const status = await svc.syncLegacySource(MOCK_INSTANCE_ID);
    const row2 = status.legacySources.find((s) => s.instanceId === MOCK_INSTANCE_ID)!;
    expect(row2.syncStatus).toBe('ok');
    expect(row2.boundAccountId).toBeTruthy();
    expect(row2.lastSyncAt).toBeGreaterThan(0);

    await expect(
      svc.setLegacySource({ instanceId: MOCK_INSTANCE_ID, enabled: true, dashboardBaseUrl: 'ftp://x' }),
    ).rejects.toMatchObject({ code: 'validation' });

    const cred1 = await svc.getInstanceCredentials(MOCK_INSTANCE_ID);
    expect(cred1.token.length).toBeGreaterThan(0);
    expect(cred1.maskedToken).toBe(maskCredential(cred1.token));
    expect(cred1.maskedToken).not.toBe(cred1.token);
    const cred2 = await svc.resetInstanceToken(MOCK_INSTANCE_ID);
    expect(cred2.token).not.toBe(cred1.token);
  });
});

describe('权限字段驱动的按钮显隐', () => {
  it('本地动态按 can* 字段显隐；外部来源恒只读', () => {
    const base: FeedPost = {
      id: 'p',
      origin: 'local',
      author: { kind: 'user', id: '10001', nickname: 'u' },
      content: '',
      media: [],
      createdAt: 1,
      stats: { likes: 0, comments: 0 },
      likedByMe: false,
      canEdit: true,
      canDelete: true,
      canLike: true,
      canComment: true,
    };
    expect(feedPostActions(base)).toMatchObject({ like: true, detail: true, edit: true, delete: true, readOnly: false });
    expect(
      feedPostActions({ ...base, canEdit: false, canDelete: false, canLike: false, canComment: false }),
    ).toMatchObject({ like: false, detail: true, edit: false, delete: false, readOnly: true });
    expect(feedPostActions({ ...base, origin: 'qzone' })).toMatchObject({
      like: false,
      detail: true,
      edit: false,
      delete: false,
      readOnly: true,
    });
  });

  it('评论删除与作者头像点击判定', () => {
    expect(feedCommentDeletable({ origin: 'local', canDelete: true })).toBe(true);
    expect(feedCommentDeletable({ origin: 'local', canDelete: false })).toBe(false);
    expect(feedCommentDeletable({ origin: 'qzone', canDelete: true })).toBe(false);

    expect(feedAuthorNavigation({ kind: 'user' })).toBe('user-profile');
    expect(feedAuthorNavigation({ kind: 'instance' })).toBe('instance-profile');
    expect(feedAuthorNavigation({ kind: 'qzone' })).toBe('none');
    expect(isFeedAuthorClickable({ kind: 'qzone' })).toBe(false);
  });
});

describe('dynamicStore 状态编排（Mock 服务）', () => {
  it('loadList/loadMore 分页聚合；发布后插入匹配列表顶部并累计 userStats', async () => {
    const store = useDynamicStore.getState();
    await store.loadStatus(true);
    const beforePosts = useDynamicStore.getState().status?.userStats.posts ?? 0;
    const query = publicFeedQuery('all', { limit: 2 });
    await store.loadList(query);
    const key = feedScopeKey({ ...query, cursor: undefined });
    expect(useDynamicStore.getState().lists[key]?.posts.length).toBe(2);
    expect(useDynamicStore.getState().lists[key]?.hasMore).toBe(true);
    await useDynamicStore.getState().loadMore(query);
    expect(useDynamicStore.getState().lists[key]!.posts.length).toBeGreaterThan(2);

    const created = await useDynamicStore.getState().publish({ content: 'store 发布' });
    expect(useDynamicStore.getState().lists[key]!.posts[0].id).toBe(created.id);
    expect(useDynamicStore.getState().status?.userStats.posts).toBe(beforePosts + 1);
  });

  it('edit 更新列表与详情缓存；removePost 从列表与详情移除并回退统计', async () => {
    const store = useDynamicStore.getState();
    await store.loadStatus(true);
    await store.loadList(userFeedQuery('10001'));
    const key = feedScopeKey(userFeedQuery('10001'));
    const target = useDynamicStore.getState().lists[key]!.posts[0];
    await useDynamicStore.getState().openDetail(target.id);
    expect(useDynamicStore.getState().details[target.id]?.detail?.id).toBe(target.id);

    const edited = await useDynamicStore.getState().edit(target.id, { content: '已改写' });
    expect(edited.editedAt).toBeDefined();
    expect(useDynamicStore.getState().lists[key]!.posts.find((p) => p.id === target.id)?.content).toBe('已改写');

    const before = useDynamicStore.getState().status?.userStats.posts ?? 0;
    await useDynamicStore.getState().removePost(target.id);
    expect(useDynamicStore.getState().lists[key]!.posts.some((p) => p.id === target.id)).toBe(false);
    expect(useDynamicStore.getState().details[target.id]).toBeUndefined();
    expect(useDynamicStore.getState().status?.userStats.posts).toBe(before - 1);
  });

  it('toggleLike 乐观更新并在服务失败时回滚', async () => {
    const store = useDynamicStore.getState();
    const query = instanceLocalFeedQuery(MOCK_INSTANCE_ID);
    await store.loadList(query);
    const key = feedScopeKey(query);
    const post = useDynamicStore.getState().lists[key]!.posts[0];
    const svc = getServices().dynamic;
    const originalLike = svc.likePost.bind(svc);
    const originalUnlike = svc.unlikePost.bind(svc);
    let failNext = false;
    (svc as unknown as { likePost: typeof svc.likePost }).likePost = async (id: string) => {
      if (failNext) throw new FeedError('network', '失败');
      return originalLike(id);
    };
    (svc as unknown as { unlikePost: typeof svc.unlikePost }).unlikePost = async (id: string) => {
      if (failNext) throw new FeedError('network', '失败');
      return originalUnlike(id);
    };
    try {
      const before = useDynamicStore.getState().lists[key]!.posts[0];
      await useDynamicStore.getState().toggleLike(post.id);
      const after = useDynamicStore.getState().lists[key]!.posts[0];
      expect(after.likedByMe).toBe(!before.likedByMe);
      expect(after.stats.likes).toBe(before.stats.likes + (before.likedByMe ? -1 : 1));

      failNext = true;
      await expect(useDynamicStore.getState().toggleLike(post.id)).rejects.toMatchObject({ code: 'network' });
      const rolled = useDynamicStore.getState().lists[key]!.posts[0];
      expect(rolled.likedByMe).toBe(after.likedByMe);
      expect(rolled.stats.likes).toBe(after.stats.likes);
    } finally {
      (svc as unknown as { likePost: typeof svc.likePost }).likePost = originalLike;
      (svc as unknown as { unlikePost: typeof svc.unlikePost }).unlikePost = originalUnlike;
    }
  });

  it('addComment / removeComment 同步详情与列表评论统计', async () => {
    const store = useDynamicStore.getState();
    await store.loadList(userFeedQuery('10001'));
    const key = feedScopeKey(userFeedQuery('10001'));
    const post = useDynamicStore.getState().lists[key]!.posts[0];
    await useDynamicStore.getState().openDetail(post.id);
    const before = useDynamicStore.getState().details[post.id]!.detail!;
    const beforeCount = before.stats.comments;
    const comment = await useDynamicStore.getState().addComment(post.id, 'hello');
    const detail: FeedPostDetail = useDynamicStore.getState().details[post.id]!.detail!;
    expect(detail.comments.some((c) => c.id === comment.id)).toBe(true);
    expect(detail.stats.comments).toBe(beforeCount + 1);
    expect(useDynamicStore.getState().lists[key]!.posts.find((p) => p.id === post.id)!.stats.comments).toBe(beforeCount + 1);

    await useDynamicStore.getState().removeComment(post.id, comment.id);
    const after = useDynamicStore.getState().details[post.id]!.detail!;
    expect(after.comments.some((c) => c.id === comment.id)).toBe(false);
    expect(after.stats.comments).toBe(beforeCount);
    expect(useDynamicStore.getState().lists[key]!.posts.find((p) => p.id === post.id)!.stats.comments).toBe(beforeCount);
  });

  it('qzone 动态 toggleLike 被拒绝且不改状态', async () => {
    const store = useDynamicStore.getState();
    await store.loadList(publicFeedQuery('qzone'));
    const key = feedScopeKey(publicFeedQuery('qzone'));
    const post = useDynamicStore.getState().lists[key]!.posts[0];
    await expect(useDynamicStore.getState().toggleLike(post.id)).rejects.toMatchObject({ code: 'read_only' });
    const after = useDynamicStore.getState().lists[key]!.posts[0];
    expect(after.likedByMe).toBe(false);
  });
  it('hasPublicFeedUpdate 检测公共流首条变化且不修改列表', async () => {
    const store = useDynamicStore.getState();
    const query = publicFeedQuery('all', { limit: 5 });
    await store.loadList(query);
    const key = feedScopeKey({ ...query, cursor: undefined });
    expect(await useDynamicStore.getState().hasPublicFeedUpdate(query)).toBe(false);

    // 其他实例发布新动态后，轻量检测应感知变化但暂不覆盖当前列表
    await getServices().dynamic.publishPost({ content: '其他来源新动态' });
    const before = useDynamicStore.getState().lists[key]!.posts.map((p) => p.id);
    expect(await useDynamicStore.getState().hasPublicFeedUpdate(query)).toBe(true);
    expect(useDynamicStore.getState().lists[key]!.posts.map((p) => p.id)).toEqual(before);

    await useDynamicStore.getState().loadList(query, { force: true });
    expect(useDynamicStore.getState().lists[key]!.posts[0].content).toBe('其他来源新动态');
    expect(await useDynamicStore.getState().hasPublicFeedUpdate(query)).toBe(false);
  });

  it('loadMedia 经 dynamicStore 解析并缓存 data URL', async () => {
    const store = useDynamicStore.getState();
    await store.loadList(userFeedQuery('10001'));
    const key = feedScopeKey(userFeedQuery('10001'));
    const post = useDynamicStore.getState().lists[key]!.posts.find((p) => p.media.length > 0);
    expect(post).toBeDefined();
    const mediaId = post!.media[0].id;
    const first = await useDynamicStore.getState().loadMedia(mediaId);
    expect(first.startsWith('data:image/')).toBe(true);
    expect(useDynamicStore.getState().mediaDataUrls[mediaId]).toBe(first);
    const second = await useDynamicStore.getState().loadMedia(mediaId);
    expect(second).toBe(first);
  });
});

describe('feed-query 与 feed-format 纯函数', () => {
  it('查询构造与作用域匹配一致', () => {
    const qUser = userFeedQuery('10001');
    expect(qUser).toEqual({ view: 'actor', actorKind: 'user', actorId: '10001', origin: 'local' });
    const qLocal = instanceLocalFeedQuery('inst-1');
    const qQzone = instanceQzoneFeedQuery('inst-1');
    expect(feedScopeKey(qLocal)).not.toBe(feedScopeKey(qQzone));

    const post: FeedPost = {
      id: 'p',
      origin: 'local',
      author: { kind: 'instance', id: 'inst-1', nickname: 'n' },
      content: '',
      media: [],
      createdAt: 1,
      stats: { likes: 0, comments: 0 },
      likedByMe: false,
      canEdit: false,
      canDelete: false,
      canLike: true,
      canComment: true,
      sourceInstanceId: 'inst-1',
    };
    expect(feedPostMatchesQuery(post, qLocal)).toBe(true);
    expect(feedPostMatchesQuery(post, qQzone)).toBe(false);
    expect(feedPostMatchesQuery({ ...post, origin: 'qzone' }, qQzone)).toBe(true);
    expect(feedPostMatchesQuery(post, userFeedQuery('10001'))).toBe(false);
  });

  it('凭据/地址脱敏、Dashboard 推导、同步状态与友好错误映射', () => {
    expect(maskCredential('1234567890')).toBe('••••••••');
    expect(maskCredential('abcdefghijklmnop')).toBe('abcd••••••mnop');
    expect(maskWsUrl('wss://example.com:6199/ws?token=secret')).toBe('wss://example.com:6199');
    expect(maskWsUrl('not-a-url')).toBe('ws://…');
    expect(defaultDashboardBaseUrl('ws://127.0.0.1:6199/ws')).toBe('http://127.0.0.1:6199');
    expect(defaultDashboardBaseUrl('wss://bot.example.com/ws')).toBe('https://bot.example.com');
    expect(formatFeedTimestamp(0)).toBe('');
    expect(formatFeedTimestamp(undefined)).toBe('');

    const readOnly = new FeedError('read_only', 'x');
    expect(friendlyFeedError(readOnly)).toContain('只读');
    const validation = new FeedError('validation', '自定义校验错误');
    expect(friendlyFeedError(validation)).toBe('自定义校验错误');
    expect(friendlyFeedError(new Error('普通错误'))).toBe('普通错误');
  });

  it('导航与实例主页浮层 store：切换视图、写动态聚焦请求、实例主页开关', () => {
    useNavigationStore.getState().openFeedComposer();
    expect(useNavigationStore.getState().view).toBe('dynamic');
    expect(useNavigationStore.getState().pendingComposerFocus).toBe(true);
    useNavigationStore.getState().consumeComposerFocus();
    expect(useNavigationStore.getState().pendingComposerFocus).toBe(false);

    useProfileOverlayStore.getState().openInstanceProfile(MOCK_INSTANCE_ID);
    expect(useProfileOverlayStore.getState().instanceId).toBe(MOCK_INSTANCE_ID);
    useProfileOverlayStore.getState().openInstanceProfile('');
    expect(useProfileOverlayStore.getState().instanceId).toBe(MOCK_INSTANCE_ID);
    useProfileOverlayStore.getState().close();
    expect(useProfileOverlayStore.getState().instanceId).toBeNull();
  });
});
