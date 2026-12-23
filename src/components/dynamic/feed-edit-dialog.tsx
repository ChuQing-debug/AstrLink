/**
 * 动态编辑弹窗：预填原正文与图片（图片经 resolveMedia 解析回 dataUrl）；可增删图片；
 * 保存调用 dynamicStore.edit（发布时间 createdAt 不变，服务端记录 editedAt）。
 */
import { useEffect, useRef, useState } from 'react'
import { ImagePlusIcon, LoaderCircleIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { FeedDraftImages } from '@/components/dynamic/feed-draft-images'
import {
  FEED_IMAGE_ACCEPT,
  MAX_FEED_IMAGES,
  feedDraftsToMediaInput,
  feedImageDraftFromDataUrl,
  feedImageDraftFromFile,
  type FeedImageDraft,
} from '@/lib/feed-image'
import { friendlyFeedError } from '@/lib/feed-errors'
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useDynamicStore } from '@/stores'
import type { FeedPost } from '@/types'

export interface FeedEditDialogProps {
  /** 编辑目标动态；null = 关闭 */
  post: FeedPost | null
  onClose: () => void
  onSaved?: (post: FeedPost) => void
}

export function FeedEditDialog({ post, onClose, onSaved }: FeedEditDialogProps) {
  const t = useT()
  const [content, setContent] = useState('')
  const [drafts, setDrafts] = useState<FeedImageDraft[]>([])
  const [loadingMedia, setLoadingMedia] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const draftsRef = useRef<FeedImageDraft[]>([])
  draftsRef.current = drafts
  const postRef = useRef<FeedPost | null>(post)
  postRef.current = post
  const postId = post?.id ?? null

  // 仅在打开目标动态（postId）变化时预填正文 + 解析已有图片；
  // 同一 post 对象因列表/详情刷新被替换时不重置用户正在编辑的内容。
  useEffect(() => {
    if (!postId) {
      setLoadingMedia(false)
      return
    }
    const currentPost = postRef.current
    if (!currentPost || currentPost.id !== postId) return
    setContent(currentPost.content)
    setDrafts([])
    setError(null)
    if (currentPost.media.length === 0) {
      setLoadingMedia(false)
      return
    }
    let cancelled = false
    const mediaList = currentPost.media
    setLoadingMedia(true)
    Promise.all(
      mediaList.map(async (media) => {
        try {
          const dataUrl = await useDynamicStore.getState().loadMedia(media.id)
          return feedImageDraftFromDataUrl(dataUrl)
        } catch {
          return null
        }
      }),
    )
      .then((list) => {
        if (cancelled) return
        const loaded = list.filter((item): item is FeedImageDraft => item !== null)
        setDrafts(loaded)
        if (loaded.length < mediaList.length) {
          toast('info', t('部分图片加载失败，保存时将不包含这些图片'))
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingMedia(false)
      })
    return () => {
      cancelled = true
      setLoadingMedia(false)
    }
    // 语言切换不重置表单，故意不把 t 放进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId])

  if (!post) return null

  const remaining = MAX_FEED_IMAGES - drafts.length

  const pickImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const selected = Array.from(files)
    const remainingAtStart = MAX_FEED_IMAGES - draftsRef.current.length
    if (selected.length > remainingAtStart) {
      toast('error', t('最多上传 {max} 张图片', { max: MAX_FEED_IMAGES }))
    }
    const accepted: FeedImageDraft[] = []
    for (const file of selected.slice(0, Math.max(0, remainingAtStart))) {
      try {
        accepted.push(await feedImageDraftFromFile(file))
      } catch (err) {
        toast('error', friendlyFeedError(err))
      }
    }
    if (accepted.length > 0) {
      // 以完成解码时的最新草稿为底追加，避免并发选择互相覆盖/超上限
      const latest = draftsRef.current
      const room = Math.max(0, MAX_FEED_IMAGES - latest.length)
      const acceptedNow = accepted.slice(0, room)
      if (acceptedNow.length > 0) {
        const next = [...latest, ...acceptedNow]
        draftsRef.current = next
        setDrafts(next)
      }
    }
  }

  const save = async () => {
    if (saving || loadingMedia) return
    const trimmed = content.trim()
    if (!trimmed && drafts.length === 0) {
      setError(t('动态内容不能为空'))
      return
    }
    setSaving(true)
    setError(null)
    try {
      const updated = await useDynamicStore.getState().edit(post.id, {
        content: trimmed,
        media: feedDraftsToMediaInput(drafts),
      })
      toast('success', t('动态已更新'))
      onSaved?.(updated)
      onClose()
    } catch (err) {
      const message = friendlyFeedError(err)
      setError(message)
      toast('error', message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={post !== null} onOpenChange={(open) => (!open && !saving ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{t('编辑动态')}</DialogTitle>
          <DialogDescription>{t('修改正文或图片，发布时间保持不变。')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <Textarea
            value={content}
            onChange={(e) => {
              setContent(e.target.value)
              if (error) setError(null)
            }}
            placeholder={t('分享新鲜事…')}
            aria-label={t('动态内容')}
            rows={4}
            maxLength={2000}
            disabled={saving}
          />

          {loadingMedia ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden />
              {t('正在加载图片…')}
            </div>
          ) : (
            <FeedDraftImages
              drafts={drafts}
              onRemove={(key) => setDrafts((prev) => prev.filter((item) => item.key !== key))}
            />
          )}

          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving || loadingMedia || remaining <= 0}
              onClick={() => fileRef.current?.click()}
            >
              <ImagePlusIcon data-icon="inline-start" />
              {t('添加图片')}
            </Button>
            <span className="tabular-nums">
              {t('{count}/{max} 张', { count: drafts.length, max: MAX_FEED_IMAGES })}
            </span>
            <input
              ref={fileRef}
              type="file"
              accept={FEED_IMAGE_ACCEPT}
              multiple
              className="hidden"
              onChange={(e) => {
                void pickImages(e.target.files)
                e.target.value = ''
              }}
            />
          </div>
          <p className="text-[11px] text-muted-foreground">{t('支持 PNG / JPG / WebP / GIF / AVIF，单张 ≤ 2MB')}</p>
          {error ? <p className="text-xs text-status-error">{error}</p> : null}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>
            {t('取消')}
          </Button>
          <Button disabled={saving || loadingMedia} onClick={() => void save()}>
            {saving ? t('保存中…') : t('保存')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
