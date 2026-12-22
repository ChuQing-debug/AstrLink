/**
 * 动态作者头像：按作者类别决定点击行为（纯展示或可访问按钮）。
 * - 用户 → 用户主页（navigationStore.view = 'profile'）
 * - 实例 → 实例主页弹窗（profileOverlayStore.openInstanceProfile）
 * - QQ 空间外部作者 → 不可点击，不渲染按钮
 * 点击头像不会触发外层卡片的其它动作（如会话选择/编辑）。
 */
import { InitialAvatar } from '@/components/common/initial-avatar'
import { useT } from '@/lib/i18n'
import { feedAuthorNavigation, isFeedAuthorClickable } from '@/lib/feed-permissions'
import { cn } from '@/lib/utils'
import { useNavigationStore, useProfileOverlayStore } from '@/stores'
import type { FeedAuthor } from '@/types'

export interface FeedAuthorAvatarProps {
  author: FeedAuthor
  /** Tailwind 尺寸类（默认 size-10） */
  size?: string
  className?: string
}

export function FeedAuthorAvatar({ author, size = 'size-10', className }: FeedAuthorAvatarProps) {
  const t = useT()
  const navigation = feedAuthorNavigation(author)
  const clickable = isFeedAuthorClickable(author)
  const avatar = (
    <InitialAvatar
      name={author.nickname || author.id}
      src={author.avatar}
      hueSeed={author.kind === 'instance' ? author.id : undefined}
      variant={author.kind === 'instance' && !author.avatar ? 'solid' : 'letters'}
      className={cn(size, 'shrink-0', className)}
    />
  )

  if (navigation === 'user-profile') {
    return (
      <button
        type="button"
        onClick={() => useNavigationStore.getState().setView('profile')}
        aria-label={t('查看用户主页：{name}', { name: author.nickname || author.id })}
        title={t('查看用户主页：{name}', { name: author.nickname || author.id })}
        className="shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {avatar}
      </button>
    )
  }

  if (navigation === 'instance-profile') {
    return (
      <button
        type="button"
        onClick={() => useProfileOverlayStore.getState().openInstanceProfile(author.id)}
        aria-label={t('查看实例主页：{name}', { name: author.nickname || author.id })}
        title={t('查看实例主页：{name}', { name: author.nickname || author.id })}
        className="shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {avatar}
      </button>
    )
  }

  // QQ 空间外部作者只读不可点击（保留非交互容器）
  return clickable ? avatar : <span className="shrink-0">{avatar}</span>
}
