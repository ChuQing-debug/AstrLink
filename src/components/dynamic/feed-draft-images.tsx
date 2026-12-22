/**
 * 待发/编辑图片缩略图网格：显示已选图片、移除按钮；用于发布器与编辑弹窗。
 */
import { XIcon } from 'lucide-react'

import { useT } from '@/lib/i18n'
import type { FeedImageDraft } from '@/lib/feed-image'

export interface FeedDraftImagesProps {
  drafts: readonly FeedImageDraft[]
  /** 提供则显示移除按钮 */
  onRemove?: (key: string) => void
}

export function FeedDraftImages({ drafts, onRemove }: FeedDraftImagesProps) {
  const t = useT()
  if (drafts.length === 0) return null
  return (
    <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
      {drafts.map((draft) => (
        <div
          key={draft.key}
          className="group relative aspect-square overflow-hidden rounded-lg border bg-muted"
        >
          <img
            src={draft.dataUrl}
            alt={draft.fileName || t('图片')}
            className="size-full object-cover"
            draggable={false}
          />
          {onRemove ? (
            <button
              type="button"
              onClick={() => onRemove(draft.key)}
              aria-label={t('移除图片 {name}', { name: draft.fileName || t('图片') })}
              title={t('移除图片')}
              className="absolute top-1 right-1 inline-flex size-5 items-center justify-center rounded-full bg-background/90 text-foreground shadow-xs ring-1 ring-foreground/10 outline-none transition-colors hover:bg-background focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <XIcon className="size-3" aria-hidden />
            </button>
          ) : null}
        </div>
      ))}
    </div>
  )
}
