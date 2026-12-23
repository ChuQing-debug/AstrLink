/**
 * 动态详情弹窗：完整正文 + 图片网格 + 评论列表（主评论 + 一层回复）+ 评论输入。
 * - 本地动态：可发主评论、回复主评论、删除有权限的评论（canDelete）；
 * - 外部来源（qzone）动态与评论只读：不渲染评论输入/删除/回复（即使后端字段误传也收敛）；
 * - 支持刷新详情；评论/删评论后同步 dynamicStore 列表与详情统计。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { LoaderCircleIcon, MessageCircleIcon, RefreshCwIcon, ReplyIcon, Trash2Icon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { FeedAuthorAvatar } from '@/components/dynamic/feed-author-avatar'
import { FeedMediaGrid } from '@/components/dynamic/feed-media-grid'
import { FeedOriginBadge } from '@/components/dynamic/feed-origin-badge'
import { formatRelativeTime } from '@/lib/format'
import { friendlyFeedError } from '@/lib/feed-errors'
import { feedCommentDeletable, feedPostActions } from '@/lib/feed-permissions'
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useDynamicStore } from '@/stores'
import type { FeedComment } from '@/types'

/** 评论树：主评论 + 其下回复（扁平 parentId → 子列表分组） */
function groupComments(comments: readonly FeedComment[]): Array<{ root: FeedComment; replies: FeedComment[] }> {
  const roots = comments.filter((c) => c.parentId === null).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  const byRoot = new Map<string, FeedComment[]>()
  for (const comment of comments) {
    if (comment.parentId === null) continue
    const list = byRoot.get(comment.parentId) ?? []
    list.push(comment)
    byRoot.set(comment.parentId, list)
  }
  return roots.map((root) => ({
    root,
    replies: (byRoot.get(root.id) ?? []).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
  }))
}

export interface FeedDetailDialogProps {
  /** 当前打开的 postId；null = 关闭 */
  postId: string | null
  onClose: () => void
  /** 点击「编辑」回调（父层打开编辑弹窗） */
  onEdit?: (postId: string) => void
}

export function FeedDetailDialog({ postId, onClose, onEdit }: FeedDetailDialogProps) {
  const t = useT()
  const detailState = useDynamicStore((s) => (postId ? s.details[postId] : undefined))
  const detail = detailState?.detail ?? null
  const loading = detailState?.loading ?? false
  const error = detailState?.error ?? null
  const [commentText, setCommentText] = useState('')
  const [replyTo, setReplyTo] = useState<{ id: string; name: string } | null>(null)
  const [posting, setPosting] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  // React 18 下 ui/textarea 不转发 ref：经外层容器 querySelector 聚焦
  const commentBoxRef = useRef<HTMLDivElement | null>(null)

  // postId 变化重置输入与回复态
  useEffect(() => {
    setCommentText('')
    setReplyTo(null)
  }, [postId])

  useEffect(() => {
    if (!postId) return
    const existing = useDynamicStore.getState().details[postId]
    if (!existing?.detail && !existing?.loading) void useDynamicStore.getState().loadDetail(postId)
  }, [postId])

  const readOnly = detail ? detail.origin !== 'local' || !detail.canComment : false
  const tree = useMemo(() => groupComments(detail?.comments ?? []), [detail])
  const actions = detail ? feedPostActions(detail) : null

  const submitComment = async () => {
    if (!detail || posting || readOnly) return
    const content = commentText.trim()
    if (!content) return
    setPosting(true)
    try {
      await useDynamicStore.getState().addComment(detail.id, content, replyTo?.id)
      setCommentText('')
      setReplyTo(null)
    } catch (err) {
      toast('error', friendlyFeedError(err))
    } finally {
      setPosting(false)
    }
  }

  const deleteComment = async (comment: FeedComment) => {
    if (!detail || deletingId) return
    setDeletingId(comment.id)
    try {
      await useDynamicStore.getState().removeComment(detail.id, comment.id)
    } catch (err) {
      toast('error', friendlyFeedError(err))
    } finally {
      setDeletingId(null)
    }
  }

  const startReply = (comment: FeedComment) => {
    if (readOnly) return
    setReplyTo({ id: comment.id, name: comment.author.nickname || comment.author.id })
    commentBoxRef.current?.querySelector('textarea')?.focus()
  }

  const renderComment = (comment: FeedComment, isReply: boolean) => {
    const deletable = feedCommentDeletable(comment)
    return (
      <div
        key={comment.id}
        className={cn('flex items-start gap-2', isReply && 'pl-8')}
      >
        <FeedAuthorAvatar author={comment.author} size="size-7" />
        <div className="min-w-0 flex-1 rounded-lg bg-muted/40 px-2.5 py-1.5">
          <div className="flex items-center gap-2 text-xs">
            <span className="min-w-0 truncate font-medium">{comment.author.nickname || comment.author.id}</span>
            <span className="shrink-0 text-muted-foreground">{formatRelativeTime(comment.createdAt)}</span>
          </div>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-sm">{comment.content}</p>
          <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
            {!readOnly && !isReply ? (
              <button
                type="button"
                onClick={() => startReply(comment)}
                className="inline-flex items-center gap-0.5 rounded px-0.5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <ReplyIcon className="size-3" aria-hidden />
                {t('回复')}
              </button>
            ) : null}
            {deletable ? (
              <button
                type="button"
                disabled={deletingId === comment.id}
                onClick={() => void deleteComment(comment)}
                className="inline-flex items-center gap-0.5 rounded px-0.5 text-status-error hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
              >
                <Trash2Icon className="size-3" aria-hidden />
                {deletingId === comment.id ? t('删除中…') : t('删除')}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    )
  }

  return (
    <Dialog open={postId !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="flex max-h-[86vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[600px]">
        <DialogHeader className="shrink-0 border-b px-4 py-3 pr-10">
          <DialogTitle>{t('动态详情')}</DialogTitle>
          <DialogDescription className="sr-only">{t('查看动态正文、图片与评论')}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {loading && !detail ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
              <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
              {t('加载中…')}
            </div>
          ) : error && !detail ? (
            <div className="flex flex-col items-center gap-3 py-10 text-sm text-muted-foreground">
              <p>{error}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void useDynamicStore.getState().loadDetail(postId!)}
              >
                {t('重试')}
              </Button>
            </div>
          ) : detail ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-3">
                <FeedAuthorAvatar author={detail.author} className="size-10" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{detail.author.nickname || detail.author.id}</span>
                    <FeedOriginBadge origin={detail.origin} />
                    {detail.editedAt !== undefined ? (
                      <span className="text-xs text-muted-foreground">· {t('已编辑')}</span>
                    ) : null}
                  </div>
                  <span className="text-xs text-muted-foreground">{formatRelativeTime(detail.createdAt)}</span>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={loading}
                  onClick={() => void useDynamicStore.getState().loadDetail(detail.id)}
                  aria-label={t('刷新详情')}
                  title={t('刷新详情')}
                >
                  <RefreshCwIcon className={cn(loading && 'animate-spin')} />
                </Button>
              </div>

              {error ? (
                <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-status-error">
                  <span className="min-w-0 flex-1 break-words">{error}</span>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={loading}
                    onClick={() => void useDynamicStore.getState().loadDetail(detail.id)}
                  >
                    {t('重试')}
                  </Button>
                </div>
              ) : null}

              {detail.content ? (
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{detail.content}</p>
              ) : null}
              {detail.media.length > 0 ? <FeedMediaGrid media={detail.media} /> : null}

              <div className="flex items-center gap-3 border-y py-2 text-xs text-muted-foreground">
                <span>{t('赞 {count}', { count: detail.stats.likes })}</span>
                <span>{t('评论 {count}', { count: detail.stats.comments })}</span>
                {actions?.edit && onEdit ? (
                  <Button variant="ghost" size="xs" className="ml-auto" onClick={() => onEdit(detail.id)}>
                    {t('编辑')}
                  </Button>
                ) : null}
              </div>

              <section aria-label={t('评论区')} className="flex flex-col gap-3">
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t('评论（{count}）', { count: detail.comments.length })}
                </h3>
                {tree.length === 0 ? (
                  <div className="flex flex-col items-center gap-1.5 py-6 text-xs text-muted-foreground">
                    <MessageCircleIcon className="size-6 opacity-40" aria-hidden />
                    <span>{t('还没有评论')}</span>
                  </div>
                ) : (
                  tree.map(({ root, replies }) => (
                    <div key={root.id} className="flex flex-col gap-2">
                      {renderComment(root, false)}
                      {replies.map((reply) => renderComment(reply, true))}
                    </div>
                  ))
                )}
              </section>

              {readOnly ? (
                <p className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
                  {t('外部来源动态与评论为只读，无法互动')}
                </p>
              ) : (
                <div ref={commentBoxRef} className="flex flex-col gap-2 rounded-xl border bg-muted/20 p-2.5">
                  {replyTo ? (
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="truncate">{t('回复 {name}', { name: replyTo.name })}</span>
                      <button
                        type="button"
                        onClick={() => setReplyTo(null)}
                        className="shrink-0 rounded px-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        {t('取消回复')}
                      </button>
                    </div>
                  ) : null}
                  <Textarea
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder={replyTo ? t('回复 {name}…', { name: replyTo.name }) : t('写评论…')}
                    aria-label={t('评论内容')}
                    rows={2}
                    maxLength={1000}
                    disabled={posting}
                    className="min-h-14 resize-none border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-muted-foreground tabular-nums">{commentText.length}/1000</span>
                    <Button
                      size="sm"
                      disabled={posting || commentText.trim().length === 0}
                      onClick={() => void submitComment()}
                    >
                      {posting ? t('发送中…') : replyTo ? t('回复') : t('发表评论')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
