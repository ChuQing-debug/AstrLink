/**
 * 动态卡片操作显隐与作者头像导航判定（纯函数，单测直测）：
 * - 权限字段（canLike/canComment/canEdit/canDelete）缺省 false，一律不显示互动控件；
 * - 外部来源（qzone）彻底只读：即使后端误传 true 也不展示互动/编辑/删除动作；
 * - 点击作者头像：用户 → 用户主页；实例 → 实例主页弹窗；外部来源作者不可点击。
 */
import type { FeedActorKind, FeedAuthor, FeedComment, FeedOrigin, FeedPost } from '@/types';

export interface FeedPostActionVisibility {
  /** 点赞/取消赞按钮 */
  like: boolean;
  /** 打开评论/详情（本地动态）；只读动态仅「查看详情」 */
  detail: boolean;
  /** 编辑按钮 */
  edit: boolean;
  /** 删除按钮 */
  delete: boolean;
  /** 只读来源标记（展示说明文案，不展示任何写操作） */
  readOnly: boolean;
}

/** 动态操作显隐：按权限字段 + 来源收敛（QQ 空间来源恒只读） */
export function feedPostActions(
  post: Pick<FeedPost, 'origin' | 'canLike' | 'canComment' | 'canEdit' | 'canDelete'>,
): FeedPostActionVisibility {
  if (post.origin !== 'local') {
    return { like: false, detail: true, edit: false, delete: false, readOnly: true };
  }
  const canLike = post.canLike === true;
  const canComment = post.canComment === true;
  return {
    like: canLike,
    detail: true,
    edit: post.canEdit === true,
    delete: post.canDelete === true,
    readOnly: !canLike && !canComment && post.canEdit !== true && post.canDelete !== true,
  };
}

/** 评论删除显隐：外部来源永远只读；仅 canDelete === true 才展示 */
export function feedCommentDeletable(
  comment: Pick<FeedComment, 'origin' | 'canDelete'>,
): boolean {
  return comment.origin === 'local' && comment.canDelete === true;
}

/** 作者头像点击导航判定 */
export type FeedAuthorNavigation = 'user-profile' | 'instance-profile' | 'none';

export function feedAuthorNavigation(author: Pick<FeedAuthor, 'kind'> | FeedActorKind): FeedAuthorNavigation {
  const kind = typeof author === 'string' ? author : author.kind;
  if (kind === 'user') return 'user-profile';
  if (kind === 'instance') return 'instance-profile';
  return 'none';
}

/** 作者头像是否可点击（真实可访问性：不可点击时不渲染 button） */
export function isFeedAuthorClickable(author: Pick<FeedAuthor, 'kind'>): boolean {
  return feedAuthorNavigation(author) !== 'none';
}

/** 动态来源徽标文案 key（供组件 t() 与测试共用） */
export function feedOriginLabelKey(origin: FeedOrigin): string {
  return origin === 'qzone' ? 'QQ空间' : '本地';
}
