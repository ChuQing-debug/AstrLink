/**
 * ImageViewer：根层全屏图片查看器（挂载于 App.tsx 一次，open=false 返回 null）。
 * - 使用 yet-another-react-lightbox@3.33.2 全屏弹窗，Zoom + Rotate 插件提供缩放/旋转；
 * - 幻灯片 src 随阶段缓存渐进替换：占位图 → 略缩图 → 原图；
 * - 仅当前 ±2 索引触发 openImage（仅当前索引 full:true），窗口外/关闭时 cancel；
 * - 当前张失败（且尚无任何图）时经 Lightbox render.controls 挂失败占位层 + 重试按钮。
 */
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { ImageIcon } from 'lucide-react'
import Lightbox, { ACTION_CLOSE } from 'yet-another-react-lightbox'
import Zoom from 'yet-another-react-lightbox/plugins/zoom'
import Rotate from 'yet-another-react-lightbox/plugins/rotate'
import Counter from 'yet-another-react-lightbox/plugins/counter'
import 'yet-another-react-lightbox/styles.css'
import 'yet-another-react-lightbox/plugins/counter.css'
import type { Labels, Plugin, Slide } from 'yet-another-react-lightbox'
import { useT } from '@/lib/i18n'
import {
  slideVisualForStage,
  useImageViewerStore,
  viewerItemStageKey,
  viewerWindow,
} from '@/lib/image-viewer'
import { getServices } from '@/services'
import type { ImageLoadHandle } from '@/services/media'

const VIEWER_PLUGINS: readonly Plugin[] = [Zoom, Rotate, Counter]
const VIEWER_CAROUSEL = { preload: 2 }
const VIEWER_CONTROLLER = { closeOnEscape: true, closeOnBackdropClick: true }
const VIEWER_TOOLBAR = { buttons: [ACTION_CLOSE] }

/** 当前张失败占位层（Lightbox 内部 controls 挂载，位于查看器 z 层内可点击） */
function ViewerFailureLayer({
  error,
  retryable,
  onRetry,
}: {
  error?: string
  retryable?: boolean
  onRetry: () => void
}) {
  const t = useT()
  return (
    <div
      className="pointer-events-none absolute inset-0 z-[10] flex flex-col items-center justify-center gap-2 bg-black/70 text-xs text-primary-foreground"
      title={error || t('图片无法加载')}
    >
      <ImageIcon className="size-8" />
      <span className="text-sm">{t('图片无法加载')}</span>
      {retryable === false ? null : (
        <button
          type="button"
          onClick={() => onRetry()}
          className="pointer-events-auto cursor-pointer rounded-md bg-transparent px-2 py-1 text-sm underline-offset-2 hover:bg-white/10"
        >
          {t('重试')}
        </button>
      )}
    </div>
  )
}

/** 查看器弹窗（仅 open=true 时挂载；按 openSeq 重新挂载保证初始索引生效） */
function ImageViewerPopup() {
  const t = useT()
  const items = useImageViewerStore((s) => s.items)
  const index = useImageViewerStore((s) => s.index)
  const stags = useImageViewerStore((s) => s.stages)
  const handlesRef = useRef<Map<number, ImageLoadHandle>>(new Map())

  const close = useCallback(() => {
    useImageViewerStore.getState().close()
  }, [])

  const handleView = useCallback(({ index: nextIndex }: { index: number }) => {
    useImageViewerStore.getState().setIndex(nextIndex)
  }, [])

  const handleExited = useCallback(() => {
    useImageViewerStore.getState().close()
  }, [])

  // 预加载/原图触发：仅当前 ±2 触发 openImage；full:true 仅当前索引
  useEffect(() => {
    const previous = handlesRef.current
    for (const handle of previous.values()) handle.cancel()
    const handles = new Map<number, ImageLoadHandle>()
    handlesRef.current = handles
    if (items.length === 0) return
    const window = viewerWindow(index, items.length, 2)
    for (const i of window) {
      const item = items[i]
      if (!item || !item.source) continue
      const key = viewerItemStageKey(item)
      const handle = getServices().media.openImage(item.source, {
        ...(item.instanceId ? { instanceId: item.instanceId } : {}),
        full: i === index,
        onStage: (event) => {
          useImageViewerStore.getState().setStage(key, event)
        },
      })
      handles.set(i, handle)
    }
    return () => {
      for (const handle of handles.values()) handle.cancel()
      if (handlesRef.current === handles) handlesRef.current = new Map()
    }
  }, [items, index])

  const slides = useMemo<Slide[]>(
    () =>
      items.map((item) => {
        const visual = slideVisualForStage(stags, viewerItemStageKey(item))
        return {
          type: 'image' as const,
          src: visual.src,
          alt: item.fileName || t('图片'),
          ...(visual.width !== undefined ? { width: visual.width } : {}),
          ...(visual.height !== undefined ? { height: visual.height } : {}),
        } as Slide
      }),
    [items, stags, t],
  )

  const labels = useMemo<Labels>(
    () => ({
      Previous: t('上一张'),
      Next: t('下一张'),
      Close: t('关闭'),
      Slide: t('第 {index} 张，共 {total} 张'),
      Carousel: t('图片查看器'),
      Lightbox: t('图片查看器'),
      'Photo gallery': t('图片查看器'),
      '{index} of {total}': t('第 {index} 张，共 {total} 张'),
    }),
    [t],
  )

  const currentItem = items[index]
  const currentKey = currentItem ? viewerItemStageKey(currentItem) : ''
  const currentStage = currentKey ? stags.get(currentKey) : undefined
  const failed = currentStage?.stage === 'failed' && !currentStage.src

  const handleRetry = useCallback(() => {
    const item = items[index]
    if (!item) return
    const key = viewerItemStageKey(item)
    const handle = handlesRef.current.get(index)
    useImageViewerStore.getState().clearStage(key)
    handle?.retry()
  }, [items, index])

  return (
    <Lightbox
      open={true}
      close={close}
      index={index}
      slides={slides}
      plugins={VIEWER_PLUGINS}
      labels={labels}
      carousel={VIEWER_CAROUSEL}
      controller={VIEWER_CONTROLLER}
      toolbar={VIEWER_TOOLBAR}
      on={{ view: handleView, exited: handleExited }}
      render={{
        controls: () =>
          failed ? (
            <ViewerFailureLayer
              error={currentStage?.error}
              retryable={currentStage?.retryable}
              onRetry={handleRetry}
            />
          ) : null,
      }}
    />
  )
}

/** 根层挂载一次；未打开时不渲染任何内容 */
export function ImageViewer() {
  const open = useImageViewerStore((s) => s.open)
  const openSeq = useImageViewerStore((s) => s.openSeq)
  if (!open) return null
  return <ImageViewerPopup key={openSeq} />
}
