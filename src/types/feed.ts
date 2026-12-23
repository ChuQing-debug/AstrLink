/**
 * 动态共享契约类型（与后端 Rust DTO / Tauri IPC / Mock 适配器同源）。
 *
 * 角色：用户本人（全局唯一虚拟身份）+ 每个 AstrBot 实例；外部来源（qzone）只读。
 * 权限开关均由服务端计算后下发（canEdit/canDelete/canLike/canComment/likedByMe），
 * UI 只按字段渲染控件，不自行推断权限。
 */

/** 动态来源：本地发帖 / 旧外部来源（只读） */
export type FeedOrigin = 'local' | 'qzone';

/** 动态作者类别 */
export type FeedActorKind = 'user' | 'instance' | 'qzone';

/** 动态媒体元数据（图片二进制由本地媒体存储承接） */
export interface FeedMedia {
  id: string;
  kind: 'image';
  mime: string;
  width?: number;
  height?: number;
  size?: number;
}

/** 动态作者快照 */
export interface FeedAuthor {
  kind: FeedActorKind;
  id: string;
  nickname: string;
  avatar?: string;
}

/** 动态条目（列表 / 详情共用） */
export interface FeedPost {
  id: string;
  origin: FeedOrigin;
  author: FeedAuthor;
  content: string;
  media: FeedMedia[];
  /** Unix 秒 */
  createdAt: number;
  /** Unix 秒（编辑后记录；发布时间 createdAt 不变） */
  editedAt?: number;
  stats: { likes: number; comments: number };
  likedByMe: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canLike: boolean;
  canComment: boolean;
  sourceInstanceId?: string;
}

/** 动态评论（parentId=null 为主评论；一层回复指向主评论 id） */
export interface FeedComment {
  id: string;
  postId: string;
  parentId: string | null;
  origin: FeedOrigin;
  author: FeedAuthor;
  content: string;
  createdAt: number;
  canDelete: boolean;
}

/** 动态详情（含评论列表） */
export interface FeedPostDetail extends FeedPost {
  comments: FeedComment[];
}

/** 动态列表查询 */
export interface FeedListQuery {
  view: 'public' | 'actor';
  actorKind?: 'user' | 'instance';
  actorId?: string;
  origin?: 'all' | 'local' | 'qzone';
  cursor?: string;
  limit?: number;
}

/** 动态列表分页结果 */
export interface FeedListPage {
  items: FeedPost[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** 发布 / 编辑动态输入（图片以 data URL 上传，服务端存本地媒体存储） */
export interface FeedPostInput {
  content: string;
  media?: { dataUrl: string }[];
}

/** 旧外部来源单实例配置 / 同步状态 */
export interface FeedLegacySource {
  instanceId: string;
  enabled: boolean;
  /** 访问凭据是否已配置（不回显旧值） */
  credentialConfigured: boolean;
  dashboardBaseUrl: string;
  /** 已绑定的外部账号标识（如已读取到） */
  boundAccountId?: string;
  syncStatus: 'idle' | 'syncing' | 'ok' | 'error' | 'disabled';
  lastSyncAt?: number;
  lastError?: string;
}

/** 旧外部来源保存输入（credential 留空/缺省 = 沿用原值） */
export interface FeedLegacySourceInput {
  instanceId: string;
  enabled: boolean;
  dashboardBaseUrl: string;
  credential?: string;
}

/** 动态总体状态（设置页 / 用户主页统计） */
export interface FeedStatus {
  service: { running: boolean; baseUrl: string; port: number; error?: string };
  userStats: { posts: number; likesReceived: number; commentsReceived: number };
  legacySources: FeedLegacySource[];
  pluginClients: { instanceId: string; pluginVersion?: string; lastSeenAt?: number }[];
}

/** 单实例插件接入凭据（token 仅在设置页复制时经 IPC 获取，不写入日志/错误） */
export interface FeedInstanceCredentials {
  instanceId: string;
  /** 完整实例访问令牌（用于复制到插件配置；界面仅显示掩码） */
  token: string;
  /** 可选掩码（缺省由前端对 token 取掩码） */
  maskedToken?: string;
}
