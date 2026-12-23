/**
 * MockDynamicService：动态内存适配器（浏览器 mock / 单测用，无 Tauri 依赖）。
 *
 * 完整覆盖任务书契约：本地动态（用户 + 实例作者）、外部只读来源（qzone）、点赞/取消赞、
 * 评论与一层回复、编辑/删除权限校验、媒体解析、外部来源配置/同步、实例插件凭据。
 * 种子数据确定性生成（按 world.identity / world.instances），方便前端独立开发与测试。
 */
import { t } from '@/lib/i18n';
import type { IDynamicService } from '@/services/dynamic';
import { FeedError } from '@/services/dynamic';
import type {
  FeedAuthor,
  FeedComment,
  FeedInstanceCredentials,
  FeedLegacySource,
  FeedLegacySourceInput,
  FeedListPage,
  FeedListQuery,
  FeedMedia,
  FeedPost,
  FeedPostDetail,
  FeedPostInput,
  FeedStatus,
} from '@/types';
import { newLocalId, nowUnixSec } from '@/services/utils';
import { MOCK_DEMO_IMAGE_BASE64, MOCK_INSTANCE_B_ID, MOCK_INSTANCE_ID } from './world';
import type { MockWorld } from './world';

/** 动态种子创建时间基准（nowUnixSec 只用于相对偏移；避免时间漂移影响排序） */
const SEED_NOW = nowUnixSec();

/** 默认分页大小 */
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

const MOCK_MEDIA_ID = 'feed-media-mock-1';

/** Mock 外部只读作者（外部来源快照） */
const MOCK_QZONE_AUTHOR: FeedAuthor = {
  kind: 'qzone',
  id: '2273518266',
  nickname: '千葉',
};

function maskToken(token: string): string {
  if (token.length <= 10) return '••••••••';
  return `${token.slice(0, 4)}••••••${token.slice(-4)}`;
}

function isSafeImageDataUrl(value: string): boolean {
  return /^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(value);
}

/** 派生外部来源默认 Dashboard 基址：ws(s)://host:port(/path) → http(s)://host:port */
function defaultDashboardBaseUrl(wsUrl: string): string {
  try {
    const url = new URL(wsUrl);
    const protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    return `${protocol}//${url.host}`;
  } catch {
    return 'http://127.0.0.1:6185';
  }
}

interface StoredComment extends Omit<FeedComment, 'canDelete'> {
  deleted?: boolean;
}

interface StoredPost extends Omit<FeedPost, 'stats' | 'likedByMe' | 'canEdit' | 'canDelete' | 'canLike' | 'canComment'> {
  deleted?: boolean;
}

/** 外部来源配置内部态（credential 只保存“是否配置”，不保留明文/明文风格值） */
interface LegacySourceState {
  enabled: boolean;
  credentialConfigured: boolean;
  dashboardBaseUrl: string;
  boundAccountId?: string;
  syncStatus: FeedLegacySource['syncStatus'];
  lastSyncAt?: number;
  lastError?: string;
}

export class MockDynamicService implements IDynamicService {
  private readonly world: MockWorld;
  private readonly posts: StoredPost[] = [];
  private readonly comments: StoredComment[] = [];
  /** 点赞集合：`${postId}|${actorKind}|${actorId}` */
  private readonly likes = new Set<string>();
  private readonly sources = new Map<string, LegacySourceState>();
  private readonly instanceTokens = new Map<string, string>();
  private readonly pluginClients: { instanceId: string; pluginVersion?: string; lastSeenAt?: number }[] = [];
  private tokenSeq = 0;
  private servicePort = 18765;

  constructor(world: MockWorld) {
    this.world = world;
    this.seed();
  }

  private currentUser(): FeedAuthor | null {
    const identity = this.world.identity;
    if (!identity?.qqNumber) return null;
    return {
      kind: 'user',
      id: identity.qqNumber,
      nickname: identity.nickname,
      ...(identity.avatarPath ? { avatar: identity.avatarPath } : {}),
    };
  }

  private instanceAuthor(instanceId: string): FeedAuthor | null {
    const inst = this.world.instances.find((item) => item.id === instanceId);
    if (!inst) return null;
    return {
      kind: 'instance',
      id: inst.id,
      nickname: inst.displayName?.trim() || inst.name,
      ...(inst.avatarPath ? { avatar: inst.avatarPath } : {}),
    };
  }

  private currentActorKey(): string | null {
    const user = this.currentUser();
    return user ? `user|${user.id}` : null;
  }

  private isLiked(postId: string): boolean {
    const actor = this.currentActorKey();
    return actor ? this.likes.has(`${postId}|${actor}`) : false;
  }

  private likeKey(postId: string, actorKind: string, actorId: string): string {
    return `${postId}|${actorKind}|${actorId}`;
  }

  private likeCount(postId: string): number {
    let count = 0;
    const prefix = `${postId}|`;
    for (const key of this.likes) if (key.startsWith(prefix)) count += 1;
    return count;
  }

  private commentCount(postId: string): number {
    return this.comments.filter((c) => c.postId === postId && !c.deleted).length;
  }

  private canEditPost(post: StoredPost): boolean {
    const user = this.currentUser();
    return Boolean(user && post.origin === 'local' && post.author.kind === 'user' && post.author.id === user.id);
  }

  private toFeedPost(post: StoredPost): FeedPost {
    const isLocal = post.origin === 'local';
    return {
      id: post.id,
      origin: post.origin,
      author: { ...post.author },
      content: post.origin === 'local' ? post.content : post.content,
      media: post.media.map((m) => ({ ...m })),
      createdAt: post.createdAt,
      ...(post.editedAt !== undefined ? { editedAt: post.editedAt } : {}),
      stats: {
        likes: this.likeCount(post.id),
        comments: this.commentCount(post.id),
      },
      likedByMe: isLocal ? this.isLiked(post.id) : false,
      canEdit: this.canEditPost(post),
      canDelete: this.canEditPost(post),
      canLike: isLocal,
      canComment: isLocal,
      ...(post.sourceInstanceId ? { sourceInstanceId: post.sourceInstanceId } : {}),
    };
  }

  private toFeedComment(comment: StoredComment): FeedComment {
    const user = this.currentUser();
    const post = this.posts.find((p) => p.id === comment.postId);
    const isLocal = comment.origin === 'local';
    const canDelete =
      Boolean(user) &&
      isLocal &&
      (comment.author.kind === 'user'
        ? comment.author.id === user?.id
        : Boolean(post && post.origin === 'local' && post.author.kind === 'user' && post.author.id === user?.id));
    return {
      id: comment.id,
      postId: comment.postId,
      parentId: comment.parentId,
      origin: comment.origin,
      author: { ...comment.author },
      content: comment.content,
      createdAt: comment.createdAt,
      canDelete,
    };
  }

  private findVisiblePost(postId: string): StoredPost {
    const post = this.posts.find((p) => p.id === postId && !p.deleted);
    if (!post) throw new FeedError('not_found', t('动态不存在或已删除'));
    return post;
  }

  private isReadOnly(post: StoredPost): boolean {
    return post.origin !== 'local';
  }

  private seed(): void {
    const user = this.currentUser();
    if (user) {
      this.posts.push({
        id: 'feed-post-user-1',
        origin: 'local',
        author: user,
        content: '今天的风很温柔，适合发一条动态。',
        media: [],
        createdAt: SEED_NOW - 3600,
      });
      this.posts.push({
        id: 'feed-post-user-2',
        origin: 'local',
        author: user,
        content: '晒一张小图，测试图片网格与详情预览。',
        media: [
          {
            id: MOCK_MEDIA_ID,
            kind: 'image',
            mime: 'image/png',
            width: 1,
            height: 1,
            size: Math.ceil((MOCK_DEMO_IMAGE_BASE64.length * 3) / 4),
          },
        ],
        createdAt: SEED_NOW - 1800,
      });
    }

    const instA = this.instanceAuthor(MOCK_INSTANCE_ID);
    if (instA) {
      this.posts.push({
        id: 'feed-post-instance-1',
        origin: 'local',
        author: instA,
        content: '实例机器人也可以在自己的主页发布本地动态。',
        media: [],
        createdAt: SEED_NOW - 7200,
        sourceInstanceId: instA.id,
      });
      // 外部只读来源（绑定在实例 A 的旧来源）：全部互动字段为 false
      this.posts.push({
        id: 'feed-post-qzone-1',
        origin: 'qzone',
        author: { ...MOCK_QZONE_AUTHOR },
        content: '来自旧外部来源的只读动态快照。',
        media: [],
        createdAt: SEED_NOW - 14400,
        sourceInstanceId: instA.id,
      });
    }

    const instB = this.instanceAuthor(MOCK_INSTANCE_B_ID);
    if (instB) {
      this.posts.push({
        id: 'feed-post-instance-2',
        origin: 'local',
        author: instB,
        content: '远程实例 B 的第一条本地动态。',
        media: [],
        createdAt: SEED_NOW - 9000,
        sourceInstanceId: instB.id,
      });
      this.posts.push({
        id: 'feed-post-qzone-2',
        origin: 'qzone',
        author: { ...MOCK_QZONE_AUTHOR },
        content: '实例 B 绑定的外部只读条目。',
        media: [],
        createdAt: SEED_NOW - 16200,
        sourceInstanceId: instB.id,
      });
    }

    // 点赞种子（用户本人赞过实例 A 的本地动态）
    if (user && instA) {
      this.likes.add(this.likeKey('feed-post-instance-1', 'user', user.id));
    }

    // 评论种子：本地动态有主评论 + 一层回复；外部动态只读展示已有评论
    if (user) {
      this.comments.push({
        id: 'feed-comment-1',
        postId: 'feed-post-user-1',
        parentId: null,
        origin: 'local',
        author: { ...user },
        content: '第一条评论。',
        createdAt: SEED_NOW - 3000,
      });
      this.comments.push({
        id: 'feed-comment-2',
        postId: 'feed-post-user-1',
        parentId: 'feed-comment-1',
        origin: 'local',
        author: { kind: 'instance', id: MOCK_INSTANCE_ID, nickname: instA?.nickname ?? '实例机器人' },
        content: '这是一层回复。',
        createdAt: SEED_NOW - 2400,
      });
    }
    if (instA) {
      this.comments.push({
        id: 'feed-comment-qzone-1',
        postId: 'feed-post-qzone-1',
        parentId: null,
        origin: 'qzone',
        author: { ...MOCK_QZONE_AUTHOR },
        content: '外部来源已有评论（只读展示）。',
        createdAt: SEED_NOW - 13200,
      });
    }

    // 插件心跳种子：实例 A 已接入桥接插件
    this.pluginClients.push({
      instanceId: MOCK_INSTANCE_ID,
      pluginVersion: '1.0.0',
      lastSeenAt: SEED_NOW - 30,
    });
  }

  private ensureSources(): void {
    // 同步实例集合：新实例补默认来源配置，已删除实例清理（Mock 世界实例可被删除/重置）
    const validIds = new Set(this.world.instances.map((inst) => inst.id));
    for (const id of [...this.sources.keys()]) {
      if (!validIds.has(id)) this.sources.delete(id);
    }
    for (const inst of this.world.instances) {
      if (!this.sources.has(inst.id)) {
        this.sources.set(inst.id, {
          enabled: false,
          credentialConfigured: false,
          dashboardBaseUrl: defaultDashboardBaseUrl(inst.wsUrl),
          syncStatus: 'disabled',
        });
      }
    }
    for (const id of [...this.instanceTokens.keys()]) {
      if (!validIds.has(id)) this.instanceTokens.delete(id);
    }
    for (let i = this.pluginClients.length - 1; i >= 0; i -= 1) {
      if (!validIds.has(this.pluginClients[i].instanceId)) this.pluginClients.splice(i, 1);
    }
  }

  private sourceList(): FeedLegacySource[] {
    this.ensureSources();
    return [...this.sources.entries()].map(([instanceId, s]) => ({
      instanceId,
      enabled: s.enabled,
      credentialConfigured: s.credentialConfigured,
      dashboardBaseUrl: s.dashboardBaseUrl,
      ...(s.boundAccountId ? { boundAccountId: s.boundAccountId } : {}),
      syncStatus: s.syncStatus,
      ...(s.lastSyncAt !== undefined ? { lastSyncAt: s.lastSyncAt } : {}),
      ...(s.lastError ? { lastError: s.lastError } : {}),
    }));
  }

  private userStats(): FeedStatus['userStats'] {
    const user = this.currentUser();
    if (!user) return { posts: 0, likesReceived: 0, commentsReceived: 0 };
    const mine = this.posts.filter((p) => !p.deleted && p.origin === 'local' && p.author.kind === 'user' && p.author.id === user.id);
    return {
      posts: mine.length,
      likesReceived: mine.reduce((sum, p) => sum + this.likeCount(p.id), 0),
      commentsReceived: mine.reduce((sum, p) => sum + this.commentCount(p.id), 0),
    };
  }

  private pickLimit(limit?: number): number {
    if (!limit || !Number.isFinite(limit)) return DEFAULT_LIMIT;
    return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
  }

  async getStatus(): Promise<FeedStatus> {
    this.ensureSources();
    return {
      service: { running: true, baseUrl: `http://127.0.0.1:${this.servicePort}`, port: this.servicePort },
      userStats: this.userStats(),
      legacySources: this.sourceList(),
      pluginClients: this.pluginClients.map((c) => ({ ...c })),
    };
  }

  async listFeed(query: FeedListQuery): Promise<FeedListPage> {
    const limit = this.pickLimit(query.limit);
    const origin = query.origin ?? 'all';
    let filtered = this.posts.filter((post) => {
      if (post.deleted) return false;
      if (query.view === 'actor') {
        if (!query.actorKind || !query.actorId) return false;
        if (query.actorKind === 'user') {
          if (post.author.kind !== 'user' || post.author.id !== query.actorId) return false;
          if (post.origin !== 'local') return false;
        } else {
          if (post.sourceInstanceId !== query.actorId) return false;
          if (post.origin === 'local') {
            if (post.author.kind !== 'instance' || post.author.id !== query.actorId) return false;
          } else if (post.origin === 'qzone') {
            // 绑定到该实例的外部来源条目
            if (origin === 'local') return false;
          }
        }
      }
      if (origin === 'local') return post.origin === 'local';
      if (origin === 'qzone') return post.origin === 'qzone';
      return true;
    });
    filtered = filtered.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    const offset = query.cursor ? Math.max(0, Number.parseInt(query.cursor, 10) || 0) : 0;
    const page = filtered.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    const hasMore = nextOffset < filtered.length;
    return {
      items: page.map((p) => this.toFeedPost(p)),
      nextCursor: hasMore ? String(nextOffset) : null,
      hasMore,
    };
  }

  async getPostDetail(postId: string): Promise<FeedPostDetail> {
    const post = this.findVisiblePost(postId);
    const comments = this.comments
      .filter((c) => c.postId === postId && !c.deleted)
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .map((c) => this.toFeedComment(c));
    return { ...this.toFeedPost(post), comments };
  }

  private validateInput(input: FeedPostInput): { content: string; media: { dataUrl: string }[] } {
    const content = (input.content ?? '').trim();
    const media = input.media ?? [];
    if (media.length > 9) throw new FeedError('validation', t('最多上传 9 张图片'));
    for (const item of media) {
      if (!isSafeImageDataUrl(item.dataUrl)) throw new FeedError('validation', t('仅支持 PNG/JPG/WebP/GIF/AVIF 位图图片'));
    }
    if (!content && media.length === 0) throw new FeedError('validation', t('动态内容不能为空'));
    return { content, media };
  }

  private toMedia(media: { dataUrl: string }[]): FeedMedia[] {
    return media.map((item) => {
      const mime = /^data:(image\/[a-z]+);base64,/.exec(item.dataUrl)?.[1] ?? 'image/png';
      return { id: newLocalId(), kind: 'image' as const, mime };
    });
  }

  async publishPost(input: FeedPostInput): Promise<FeedPost> {
    const user = this.currentUser();
    if (!user) throw new FeedError('unauthorized', t('请先配置虚拟身份'));
    const { content, media } = this.validateInput(input);
    const post: StoredPost = {
      id: newLocalId(),
      origin: 'local',
      author: user,
      content,
      media: this.toMedia(media),
      createdAt: nowUnixSec(),
    };
    // 图片 data URL 保留在内存索引，供 resolveMedia 返回
    for (let i = 0; i < post.media.length; i += 1) {
      this.mediaUrls.set(post.media[i].id, media[i].dataUrl);
    }
    this.posts.push(post);
    return this.toFeedPost(post);
  }

  private readonly mediaUrls = new Map<string, string>([[MOCK_MEDIA_ID, `data:image/png;base64,${MOCK_DEMO_IMAGE_BASE64}`]]);

  async editPost(postId: string, input: FeedPostInput): Promise<FeedPost> {
    const post = this.findVisiblePost(postId);
    if (this.isReadOnly(post)) throw new FeedError('read_only', t('外部来源动态只读'));
    if (!this.canEditPost(post)) throw new FeedError('forbidden', t('只能编辑自己的动态'));
    const { content, media } = this.validateInput(input);
    post.content = content;
    post.media = this.toMedia(media);
    for (let i = 0; i < post.media.length; i += 1) {
      this.mediaUrls.set(post.media[i].id, media[i].dataUrl);
    }
    post.editedAt = nowUnixSec();
    return this.toFeedPost(post);
  }

  async deletePost(postId: string): Promise<void> {
    const post = this.findVisiblePost(postId);
    if (this.isReadOnly(post)) throw new FeedError('read_only', t('外部来源动态只读'));
    if (!this.canEditPost(post)) throw new FeedError('forbidden', t('只能删除自己的动态'));
    post.deleted = true;
  }

  async likePost(postId: string): Promise<void> {
    const post = this.findVisiblePost(postId);
    if (this.isReadOnly(post)) throw new FeedError('read_only', t('外部来源动态只读'));
    const user = this.currentUser();
    if (!user) throw new FeedError('unauthorized', t('请先配置虚拟身份'));
    this.likes.add(this.likeKey(postId, 'user', user.id));
  }

  async unlikePost(postId: string): Promise<void> {
    const post = this.findVisiblePost(postId);
    if (this.isReadOnly(post)) throw new FeedError('read_only', t('外部来源动态只读'));
    const user = this.currentUser();
    if (!user) throw new FeedError('unauthorized', t('请先配置虚拟身份'));
    this.likes.delete(this.likeKey(postId, 'user', user.id));
  }

  async createComment(postId: string, content: string, parentId?: string): Promise<FeedComment> {
    const post = this.findVisiblePost(postId);
    if (this.isReadOnly(post)) throw new FeedError('read_only', t('外部来源动态只读'));
    const user = this.currentUser();
    if (!user) throw new FeedError('unauthorized', t('请先配置虚拟身份'));
    const trimmed = (content ?? '').trim();
    if (!trimmed) throw new FeedError('validation', t('评论内容不能为空'));
    if (parentId) {
      const parent = this.comments.find((c) => c.id === parentId && c.postId === postId && !c.deleted);
      if (!parent) throw new FeedError('not_found', t('回复的评论不存在'));
      if (parent.parentId !== null) throw new FeedError('validation', t('仅支持一层回复'));
    }
    const comment: StoredComment = {
      id: newLocalId(),
      postId,
      parentId: parentId ?? null,
      origin: 'local',
      author: user,
      content: trimmed,
      createdAt: nowUnixSec(),
    };
    this.comments.push(comment);
    return this.toFeedComment(comment);
  }

  async deleteComment(commentId: string): Promise<void> {
    const comment = this.comments.find((c) => c.id === commentId && !c.deleted);
    if (!comment) throw new FeedError('not_found', t('评论不存在或已删除'));
    if (comment.origin !== 'local') throw new FeedError('read_only', t('外部来源评论只读'));
    const post = this.findVisiblePost(comment.postId);
    const user = this.currentUser();
    if (!user) throw new FeedError('unauthorized', t('请先配置虚拟身份'));
    const ownComment = comment.author.kind === 'user' && comment.author.id === user.id;
    const postAuthor = post.author.kind === 'user' && post.author.id === user.id;
    if (!ownComment && !postAuthor) throw new FeedError('forbidden', t('无权删除该评论'));
    comment.deleted = true;
    // 删除主评论时一并移除其一层回复
    for (const child of this.comments) {
      if (child.parentId === comment.id) child.deleted = true;
    }
  }

  async resolveMedia(mediaId: string): Promise<{ dataUrl: string }> {
    const dataUrl = this.mediaUrls.get(mediaId);
    if (!dataUrl) {
      throw new FeedError('not_found', t('媒体不存在'));
    }
    return { dataUrl };
  }

  async getLegacySourceSettings(): Promise<FeedLegacySource[]> {
    return this.sourceList();
  }

  async setLegacySource(input: FeedLegacySourceInput): Promise<FeedLegacySource[]> {
    this.ensureSources();
    const inst = this.world.instances.find((item) => item.id === input.instanceId);
    if (!inst) throw new FeedError('not_found', t('实例不存在'));
    const baseUrl = input.dashboardBaseUrl.trim();
    if (!/^https?:\/\/\S+$/i.test(baseUrl)) throw new FeedError('validation', t('Dashboard Base URL 必须以 http:// 或 https:// 开头'));
    const prev = this.sources.get(input.instanceId);
    const credentialConfigured = Boolean(input.credential && input.credential.trim()) || Boolean(prev?.credentialConfigured);
    this.sources.set(input.instanceId, {
      enabled: input.enabled,
      credentialConfigured,
      dashboardBaseUrl: baseUrl,
      ...(prev?.boundAccountId ? { boundAccountId: prev.boundAccountId } : {}),
      syncStatus: input.enabled ? 'idle' : 'disabled',
      ...(prev?.lastSyncAt !== undefined ? { lastSyncAt: prev.lastSyncAt } : {}),
    });
    return this.sourceList();
  }

  async removeLegacySource(instanceId: string): Promise<void> {
    this.ensureSources();
    const inst = this.world.instances.find((item) => item.id === instanceId);
    if (!inst) throw new FeedError('not_found', t('实例不存在'));
    this.sources.set(instanceId, {
      enabled: false,
      credentialConfigured: false,
      dashboardBaseUrl: defaultDashboardBaseUrl(inst.wsUrl),
      syncStatus: 'disabled',
    });
  }

  async syncLegacySource(instanceId?: string): Promise<FeedStatus> {
    this.ensureSources();
    const ids = instanceId ? [instanceId] : [...this.sources.keys()];
    for (const id of ids) {
      const source = this.sources.get(id);
      if (!source) continue;
      if (!source.enabled) {
        source.syncStatus = 'disabled';
        source.lastError = undefined;
        continue;
      }
      if (!source.credentialConfigured) {
        source.syncStatus = 'error';
        source.lastError = t('未配置访问凭据');
        continue;
      }
      source.syncStatus = 'ok';
      source.lastSyncAt = nowUnixSec();
      source.lastError = undefined;
      source.boundAccountId = MOCK_QZONE_AUTHOR.id;
    }
    return this.getStatus();
  }

  async getInstanceCredentials(instanceId: string): Promise<FeedInstanceCredentials> {
    this.ensureSources();
    const inst = this.world.instances.find((item) => item.id === instanceId);
    if (!inst) throw new FeedError('not_found', t('实例不存在'));
    let token = this.instanceTokens.get(instanceId);
    if (!token) {
      token = `mock-feed-${instanceId}`;
      this.instanceTokens.set(instanceId, token);
    }
    return { instanceId, token, maskedToken: maskToken(token) };
  }

  async resetInstanceToken(instanceId: string): Promise<FeedInstanceCredentials> {
    this.ensureSources();
    const inst = this.world.instances.find((item) => item.id === instanceId);
    if (!inst) throw new FeedError('not_found', t('实例不存在'));
    this.tokenSeq += 1;
    const token = `mock-feed-${instanceId}-${this.tokenSeq}`;
    this.instanceTokens.set(instanceId, token);
    return { instanceId, token, maskedToken: maskToken(token) };
  }

  async setServicePort(port: number): Promise<FeedStatus['service']> {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new FeedError('validation', t('端口必须在 1-65535 之间'));
    }
    this.servicePort = port;
    return { running: true, baseUrl: `http://127.0.0.1:${port}`, port };
  }

  /** 测试辅助：重置动态内存态（重新生成确定性种子） */
  resetForTest(): void {
    this.posts.length = 0;
    this.comments.length = 0;
    this.likes.clear();
    this.sources.clear();
    this.instanceTokens.clear();
    this.pluginClients.length = 0;
    this.mediaUrls.clear();
    this.mediaUrls.set(MOCK_MEDIA_ID, `data:image/png;base64,${MOCK_DEMO_IMAGE_BASE64}`);
    this.tokenSeq = 0;
    this.seed();
  }
}
