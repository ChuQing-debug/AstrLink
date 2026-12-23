/**
 * 动态发布器（公共动态顶部 / 用户主页可选复用）：
 * 文本输入 + 选图（最多 9 张，单张 ≤ 2MB，位图白名单）+ 待发缩略图移除 + 发布按钮。
 * 发布调用 dynamicStore.publish（经 getServices().dynamic）；空内容且无图禁止提交；
 * 成功后清空输入并 toast 提示；失败 toast 友好错误。
 */
import { useEffect, useRef, useState } from 'react'
import { ImagePlusIcon, LoaderCircleIcon, SendIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { FeedDraftImages } from '@/components/dynamic/feed-draft-images'
import {
  FEED_IMAGE_ACCEPT,
  MAX_FEED_IMAGES,
  feedDraftsToMediaInput,
  feedImageDraftFromFile,
  type FeedImageDraft,
} from '@/lib/feed-image'
import { friendlyFeedError } from '@/lib/feed-errors'
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useDynamicStore, useIdentityStore } from '@/stores'

export interface FeedComposerProps {
  /** 外部请求聚焦输入框（用户主页「写动态」跳转后使用） */
  focusRequest?: number
  /** 对齐外部改变（发布成功后） */
  onPublished?: () => void
}

export function FeedComposer({ focusRequest = 0, onPublished }: FeedComposerProps) {
  const t = useT()
  const identity = useIdentityStore((s) => s.identity)
  const [content, setContent] = useState('')
  const [drafts, setDrafts] = useState<FeedImageDraft[]>([])
  const [publishing, setPublishing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const draftsRef = useRef<FeedImageDraft[]>([])
  draftsRef.current = drafts
  // React 18 下 ui/textarea 不转发 ref（先例见 chat/composer.tsx）：经外层容器 querySelector 聚焦
  const inputBoxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (focusRequest > 0) inputBoxRef.current?.querySelector('textarea')?.focus()
  }, [focusRequest])

  const remaining = MAX_FEED_IMAGES - drafts.length
  const canPublish = !publishing && (content.trim().length > 0 || drafts.length > 0)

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
        setError(null)
      }
    }
  }

  const publish = async () => {
    if (!canPublish) return
    setPublishing(true)
    setError(null)
    try {
      await useDynamicStore.getState().publish({
        content: content.trim(),
        media: feedDraftsToMediaInput(drafts),
      })
      setContent('')
      setDrafts([])
      toast('success', t('动态已发布'))
      onPublished?.()
    } catch (err) {
      const message = friendlyFeedError(err)
      setError(message)
      toast('error', message)
    } finally {
      setPublishing(false)
    }
  }

  return (
    <section
      aria-label={t('发布动态')}
      className="flex flex-col gap-2.5 rounded-xl border bg-card p-3.5 shadow-xs"
    >
      <div ref={inputBoxRef} className="flex items-start gap-2.5">
        <Textarea
          value={content}
          onChange={(e) => {
            setContent(e.target.value)
            if (error) setError(null)
          }}
          placeholder={
            identity
              ? t('分享新鲜事…')
              : t('请先在设置中配置虚拟身份后再发布动态')
          }
          aria-label={t('动态内容')}
          rows={3}
          maxLength={2000}
          disabled={publishing}
          className="min-h-20 resize-none"
        />
      </div>

      {drafts.length > 0 ? (
        <FeedDraftImages
          drafts={drafts}
          onRemove={(key) => setDrafts((prev) => prev.filter((item) => item.key !== key))}
        />
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={publishing || remaining <= 0}
            onClick={() => fileRef.current?.click()}
          >
            <ImagePlusIcon data-icon="inline-start" />
            {t('图片')}
          </Button>
          <span className="text-xs text-muted-foreground tabular-nums">
            {drafts.length > 0
              ? t('{count}/{max} 张', { count: drafts.length, max: MAX_FEED_IMAGES })
              : t('最多 9 张图片')}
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
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground tabular-nums">{content.length}/2000</span>
          <Button size="sm" disabled={!canPublish} onClick={() => void publish()}>
            {publishing ? (
              <LoaderCircleIcon className="animate-spin" data-icon="inline-start" />
            ) : (
              <SendIcon data-icon="inline-start" />
            )}
            {publishing ? t('发布中…') : t('发布')}
          </Button>
        </div>
      </div>
      {error ? <p className="text-xs text-status-error">{error}</p> : null}
    </section>
  )
}
