/**
 * 动态服务契约（IDynamicService）。
 *
 * 页面/组件/Store 一律只通过 `getServices().dynamic` 访问动态数据；
 * 禁止直接 invoke / fetch / 访问 SQLite 或 Tauri。
 */
import type {
  FeedComment,
  FeedInstanceCredentials,
  FeedLegacySource,
  FeedLegacySourceInput,
  FeedListPage,
  FeedListQuery,
  FeedPost,
  FeedPostDetail,
  FeedPostInput,
  FeedStatus,
} from '@/types';

/** 服务可识别的错误码（与后端统一；错误文案不包含令牌等敏感信息） */
export type FeedErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'read_only'
  | 'not_found'
  | 'validation'
  | 'conflict'
  | 'network'
  | 'legacy_auth_failed'
  | 'legacy_unavailable'
  | 'internal';

/** 动态领域错误（code 供 UI 映射友好提示） */
export class FeedError extends Error {
  readonly code: FeedErrorCode;

  constructor(code: FeedErrorCode, message: string) {
    super(message);
    this.name = 'FeedError';
    this.code = code;
  }
}

/** 类型守卫：判断是否为 FeedError */
export function isFeedError(error: unknown): error is FeedError {
  return error instanceof FeedError;
}

/** 将任意错误归一化为 FeedError（保留 code，未知归为 internal） */
export function toFeedError(error: unknown): FeedError {
  if (isFeedError(error)) return error;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return new FeedError('internal', message || 'internal error');
}

/** 动态服务接口 */
export interface IDynamicService {
  /** 服务运行状态 + 用户动态统计 + 旧外部来源 / 插件心跳 */
  getStatus(): Promise<FeedStatus>;
  /** 动态列表（公共流 / 指定作者） */
  listFeed(query: FeedListQuery): Promise<FeedListPage>;
  /** 动态详情（含评论） */
  getPostDetail(postId: string): Promise<FeedPostDetail>;
  /** 发布本地动态（用户） */
  publishPost(input: FeedPostInput): Promise<FeedPost>;
  /** 编辑自己的本地动态（发布时间不变） */
  editPost(postId: string, input: FeedPostInput): Promise<FeedPost>;
  /** 删除自己的本地动态 */
  deletePost(postId: string): Promise<void>;
  /** 点赞本地动态 */
  likePost(postId: string): Promise<void>;
  /** 取消赞本地动态 */
  unlikePost(postId: string): Promise<void>;
  /** 评论本地动态（parentId 缺省为主评论，指定主评论 id 为一层回复） */
  createComment(postId: string, content: string, parentId?: string): Promise<FeedComment>;
  /** 删除评论（评论作者或动态作者可删） */
  deleteComment(commentId: string): Promise<void>;
  /** 解析动态媒体为可渲染 data URL */
  resolveMedia(mediaId: string): Promise<{ dataUrl: string }>;
  /** 读取旧外部来源配置 */
  getLegacySourceSettings(): Promise<FeedLegacySource[]>;
  /** 保存旧外部来源配置（credential 留空沿用原值） */
  setLegacySource(input: FeedLegacySourceInput): Promise<FeedLegacySource[]>;
  /** 移除旧外部来源配置 */
  removeLegacySource(instanceId: string): Promise<void>;
  /** 手动触发旧外部来源同步（可指定实例或全部） */
  syncLegacySource(instanceId?: string): Promise<FeedStatus>;
  /** 获取指定实例的插件接入凭据（仅设置页复制用） */
  getInstanceCredentials(instanceId: string): Promise<FeedInstanceCredentials>;
  /** 重置实例令牌（旧令牌立即失效） */
  resetInstanceToken(instanceId: string): Promise<FeedInstanceCredentials>;
  /** 设置本地动态服务端口（写 app_settings 并重启监听，返回最新服务状态） */
  setServicePort(port: number): Promise<FeedStatus['service']>;
}
