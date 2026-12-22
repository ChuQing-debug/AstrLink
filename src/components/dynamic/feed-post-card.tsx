/**
 * 动态卡片：作者头像（点击进入对应用户/实例主页；外部来源不可点）+ 昵称 + 时间 + 来源徽标 +
 * 正文 + 图片网格 + 操作栏（点赞/取消赞、评论/查看详情、编辑/删除仅按权限字段显示）。
 * - 点赞乐观更新由 dynamicStore.toggleLike 负责，失败自动回滚并 toast 友好文案；
 * - 外部来源（qzone）卡片只读：不渲染点赞/编辑/删除，仅保留查看详情入口；
 * - 删除需二次确认（由父层/自身确认弹窗承接）。
 */
import { useMemo, useState } from 'react'
import { motion } from 'motion/react'
import {
  HeartIcon,
  MessageCircleIcon,
  PencilIcon,
  Trash2Icon,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FeedAuthorAvatar } from '@/components/dynamic/feed-author-avatar'
import { FeedMediaGrid } from '@/components/dynamic/feed-media-grid'
import { FeedOriginBadge } from '@/components/dynamic/feed-origin-badge'
import { formatRelativeTime } from '@/lib/format'
import { friendlyFeedError } from '@/lib/feed-errors'
import { feedOriginLabelKey, feedPostActions } from '@/lib/feed-permissions'
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useDynamicStore } from '@/stores'
import type { FeedPost } from '@/types'

export interface FeedPostCardProps {
  post: FeedPost
  /** 点击「评论数」或正文/时间：打开详情弹窗（父层可覆写） */
  onOpenDetail?: (postId: string) => void
  /** 点击「编辑」：父层打开编辑弹窗（缺省时按权限显示按钮但无动作） */
  onEdit?: (post: FeedPost) => void
}

export function FeedPostCard({ post, onOpenDetail, onEdit }: FeedPostCardProps) {
  const t = useT()
  const actions = useMemo(() => feedPostActions(post), [post])
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [liking, setLiking] = useState(false)

  const openDetail = () => {
    if (onOpenDetail) onOpenDetail(post.id)
    else void useDynamicStore.getState().openDetail(post.id)
  }

  const handleLike = async () => {
    if (liking || !actions.like) return
    setLiking(true)
    try {
      await useDynamicStore.getState().toggleLike(post.id)
    } catch (err) {
      toast('error', friendlyFeedError(err))
    } finally {
      setLiking(false)
    }
  }

  const handleDelete = async () => {
    if (deleting) return
    setDeleting(true)
    try {
      await useDynamicStore.getState().removePost(post.id)
      toast('success', t('动态已删除'))
      setDeleteOpen(false)
    } catch (err) {
      toast('error', friendlyFeedError(err))
    } finally {
      setDeleting(false)
    }
  }

  const timeText = formatRelativeTime(post.createdAt)
  const edited = post.editedAt !== undefined

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ type: 'spring', stiffness: 460, damping: 34 }}
      aria-label={t('{name} 的动态', { name: post.author.nickname || post.author.id })}
      className={cn(
        'flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs transition-colors duration-150 motion-reduce:transition-none',
        post.origin === 'qzone' && 'bg-card/80',
      )}
    >
      <header className="flex items-center gap-3">
        <FeedAuthorAvatar author={post.author} className="size-10" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-medium">{post.author.nickname || post.author.id}</span>
            <FeedOriginBadge origin={post.origin} className="shrink-0" />
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <button
              type="button"
              onClick={openDetail}
              className="rounded-sm text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              title={t('查看详情')}
            >
              <time dateTime={new Date(post.createdAt * 1000).toISOString()}>{timeText}</time>
            </button>
            {edited ? <span className="shrink-0">· {t('已编辑')}</span> : null}
            {post.origin === 'qzone' ? (
              <span className="shrink-0" title={t('外部来源动态为只读快照')}>
                · {t('只读')}
              </span>
            ) : null}
          </div>
        </div>
      </header>

      {post.content ? (
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
          {post.content}
        </p>
      ) : null}

      {post.media.length > 0 ? <FeedMediaGrid media={post.media} /> : null}

      <footer className="flex items-center gap-1 border-t pt-2.5 text-xs text-muted-foreground">
        {actions.like ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={liking}
            onClick={() => void handleLike()}
            aria-pressed={post.likedByMe}
            aria-label={
              post.likedByMe
                ? t('取消赞，当前 {count} 个赞', { count: post.stats.likes })
                : t('点赞，当前 {count} 个赞', { count: post.stats.likes })
            }
            className={cn(
              'gap-1 px-2 text-xs',
              post.likedByMe && 'text-destructive hover:text-destructive',
            )}
          >
            <HeartIcon className={cn('size-3.5', post.likedByMe && 'fill-current')} aria-hidden />
            <span className="tabular-nums">{post.stats.likes}</span>
          </Button>
        ) : (
          <span className="inline-flex items-center gap-1 px-2 py-1.5">
            <HeartIcon className="size-3.5" aria-hidden />
            <span className="tabular-nums">{post.stats.likes}</span>
          </span>
        )}

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={openDetail}
          aria-label={t('查看评论，共 {count} 条', { count: post.stats.comments })}
          className="gap-1 px-2 text-xs"
        >
          <MessageCircleIcon className="size-3.5" aria-hidden />
          <span className="tabular-nums">{post.stats.comments}</span>
          <span className="hidden sm:inline">{t('评论')}</span>
        </Button>

        {actions.edit && onEdit ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onEdit(post)}
            aria-label={t('编辑动态')}
            className="ml-auto gap-1 px-2 text-xs"
          >
            <PencilIcon className="size-3.5" aria-hidden />
            {t('编辑')}
          </Button>
        ) : null}

        {actions.delete ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDeleteOpen(true)}
            aria-label={t('删除动态')}
            className={cn(
              'gap-1 px-2 text-xs text-status-error hover:text-status-error dark:hover:text-status-error',
              !actions.edit && 'ml-auto',
            )}
          >
            <Trash2Icon className="size-3.5" aria-hidden />
            {t('删除')}
          </Button>
        ) : null}
      </footer>

      {/* 删除确认 */}
      <Dialog open={deleteOpen} onOpenChange={(open) => !deleting && setDeleteOpen(open)}>
        <DialogContent className="sm:max-w-[380px]">
          <DialogHeader>
            <DialogTitle>{t('删除动态')}</DialogTitle>
            <DialogDescription>
              {t('删除后不可恢复，确定要删除这条动态吗？')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={deleting} onClick={() => setDeleteOpen(false)}>
              {t('取消')}
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void handleDelete()}>
              {deleting ? t('删除中…') : t('确认删除')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </motion.article>
  )
}

/** 来源徽标语义用于测试与文案一致性（避免未使用告警） */
export function feedOriginDescription(origin: FeedPost['origin']): string {
  return origin === 'qzone' ? 'qzone-readonly' : 'local'
}

export { feedOriginLabelKey }
