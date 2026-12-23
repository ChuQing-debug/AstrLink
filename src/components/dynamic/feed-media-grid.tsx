/**
 * 动态图片网格：1/2/3/4/5-9 张自适应布局；每张图经 `getServices().dynamic.resolveMedia`
 * 解析为 data URL（不直连后端/Tauri），加载中骨架、失败占位 + 重试按钮。
 */
import { useEffect, useState } from 'react'
import { ImageIcon, RotateCcwIcon } from 'lucide-react'

import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useDynamicStore } from '@/stores'
import type { FeedMedia } from '@/types'

type MediaLoadState =
  | { status: 'loading' }
  | { status: 'loaded'; src: string }
  | { status: 'error' }

function FeedMediaTile({ media }: { media: FeedMedia }) {
  const t = useT()
  const [state, setState] = useState<MediaLoadState>({ status: 'loading' })
  const [retrySeq, setRetrySeq] = useState(0)

  const cached = useDynamicStore((s) => s.mediaDataUrls[media.id])

  useEffect(() => {
    if (cached) {
      setState({ status: 'loaded', src: cached })
      return
    }
    let cancelled = false
    setState({ status: 'loading' })
    useDynamicStore
      .getState()
      .loadMedia(media.id)
      .then((src) => {
        if (!cancelled) setState({ status: 'loaded', src })
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error' })
      })
    return () => {
      cancelled = true
    }
  }, [media.id, retrySeq, cached])

  return (
    <div className="relative aspect-square overflow-hidden rounded-lg border bg-muted">
      {state.status === 'loading' ? (
        <div className="size-full animate-pulse bg-muted" aria-label={t('图片加载中')} />
      ) : state.status === 'loaded' ? (
        <img
          src={state.src}
          alt={t('动态图片')}
          className="size-full object-cover"
          draggable={false}
          onError={() => setState({ status: 'error' })}
        />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-1.5 px-2 text-center text-muted-foreground">
          <ImageIcon className="size-6 opacity-50" aria-hidden />
          <span className="text-[11px]">{t('图片加载失败')}</span>
          <button
            type="button"
            onClick={() => setRetrySeq((n) => n + 1)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <RotateCcwIcon className="size-3" aria-hidden />
            {t('重试')}
          </button>
        </div>
      )}
    </div>
  )
}

export interface FeedMediaGridProps {
  media: readonly FeedMedia[]
  className?: string
}

/** 网格列数/最大宽度按张数自适应（1 单列、4 两列、其余 2 列/3 列） */
function gridLayout(count: number): { className: string } {
  if (count <= 1) return { className: 'grid-cols-1 max-w-[280px]' }
  if (count === 2) return { className: 'grid-cols-2 max-w-[420px]' }
  if (count === 4) return { className: 'grid-cols-2 max-w-[360px]' }
  return { className: 'grid-cols-3 max-w-[420px]' }
}

export function FeedMediaGrid({ media, className }: FeedMediaGridProps) {
  if (media.length === 0) return null
  const layout = gridLayout(media.length)
  return (
    <div className={cn('grid w-full gap-1.5', layout.className, className)}>
      {media.map((item, index) => (
        <FeedMediaTile key={`${item.id}-${index}`} media={item} />
      ))}
    </div>
  )
}
