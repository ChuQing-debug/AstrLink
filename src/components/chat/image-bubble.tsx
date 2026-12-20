/**
 * ImageBubble：图片段渲染（image 段，接收与发出共用）。
 * 经 MediaService.openImage 渐进加载（气泡只要略缩图 full:false，原图只在查看器解）；
 * 占位灰块（可显下载进度）/ 就绪略缩图（点击打开根层图片查看器）/ 失败占位 + 重试按钮。
 * 同源阶段缓存/单飞由数据层负责，列表滚动/重挂载即时命中，不与查看器重复下载/解码。
 * 拖出保存：按住图片拖动超过阈值经系统拖放（tauri-plugin-drag）拖到桌面按 fileName 落盘；
 * 拖拽预览图用当前图片在 canvas 上等比缩小（≤96 CSS px）而非原图，避免拖动时预览过大；
 * 未移动的点击仍打开查看器（手势状态由 useMediaDragOut 的 consumeDragGesture 区分）。
 * 右键菜单（聊天页）：图片就绪时提供「图片另存为…」（弹系统保存对话框选路径）；拖拽保存保留。
 */
import { useEffect, useRef, useState } from 'react'
import { ImageDownIcon, ImageIcon } from 'lucide-react'
import type { ImageSegment } from '@/types'
import { useT } from '@/lib/i18n'
import { buildDragPreviewDataUrl, isTauriRuntime, useMediaDragOut } from '@/lib/media-drag-out'
import { saveImageAs } from '@/lib/image-save'
import { toast } from '@/lib/toast'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { getServices } from '@/services'
import type { ImageLoadHandle, ImageLoadProgress } from '@/services/media'

export interface ImageBubbleProps {
  seg: ImageSegment
  instanceId?: string
  /** 点击略缩图：打开根层图片查看器（由 ChatWindow 定位索引） */
  onOpen?: () => void
}

export function ImageBubble({ seg, instanceId, onOpen }: ImageBubbleProps) {
  const t = useT()
  const source = seg.data.file?.trim() || seg.data.url?.trim() || ''
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [thumbSrc, setThumbSrc] = useState('')
  const [errorText, setErrorText] = useState('')
  const [retryable, setRetryable] = useState(true)
  const [progress, setProgress] = useState<ImageLoadProgress | null>(null)
  const handleRef = useRef<ImageLoadHandle | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)

  useEffect(() => {
    let receivedThumb = false
    setPhase('loading')
    setThumbSrc('')
    setErrorText('')
    setRetryable(true)
    setProgress(null)
    if (!source) {
      setRetryable(false)
      setErrorText(t('图片无法加载'))
      setPhase('failed')
      return
    }
    const handle = getServices().media.openImage(source, {
      ...(instanceId ? { instanceId } : {}),
      full: false,
      onStage: (event) => {
        if (event.stage === 'thumb' && event.src) {
          receivedThumb = true
          setThumbSrc(event.src)
          setPhase('ready')
          return
        }
        if (event.stage === 'failed') {
          // 已收到过略缩图后再收到原图解码失败广播：保持略缩图，不切失败占位
          if (receivedThumb) return
          setErrorText(event.error || t('图片无法加载'))
          setRetryable(event.retryable !== false)
          setPhase('failed')
        }
      },
      onProgress: (next) => setProgress(next),
    })
    handleRef.current = handle
    return () => {
      handle.cancel()
      if (handleRef.current === handle) handleRef.current = null
    }
  }, [source, instanceId])

  const handleRetry = () => {
    const handle = handleRef.current
    if (!handle) return
    setPhase('loading')
    setThumbSrc('')
    setErrorText('')
    setRetryable(true)
    setProgress(null)
    handle.retry()
  }

  /** 右键菜单「图片另存为…」：系统保存对话框选路径 → 复制缓存原图到目标路径 */
  const handleSaveAs = () => {
    void saveImageAs({
      source,
      ...(instanceId ? { instanceId } : {}),
      ...(seg.data.fileName ? { fileName: seg.data.fileName } : {}),
    })
      .then((result) => {
        if (result.saved) {
          toast('success', t('图片已另存为：{name}', { name: result.fileName ?? '' }))
        }
      })
      .catch((err: unknown) => {
        toast('error', err instanceof Error ? err.message : t('保存图片失败'))
      })
  }

  // 拖出保存：仅桌面端就绪图片启用；按住拖动超过阈值启动系统拖放
  // 拖拽预览图用已加载的缩略图 <img> 等比缩小成 PNG（≤96 CSS px），落盘仍是原图导出副本
  const dragOut = useMediaDragOut({
    enabled: phase === 'ready' && Boolean(source) && isTauriRuntime(),
    source,
    kind: 'image',
    ...(instanceId ? { instanceId } : {}),
    ...(seg.data.fileName ? { fileName: seg.data.fileName } : {}),
    icon: async () => {
      const img = imgRef.current
      if (!img) return null
      // 略缩图尚未解码完成时短暂等待（上限 150ms，超时按未就绪回落应用图标）
      if (!(img.complete && img.naturalWidth > 0)) {
        await Promise.race([
          img.decode().catch(() => undefined),
          new Promise<void>((resolve) => {
            setTimeout(resolve, 150)
          }),
        ])
      }
      if (!img.naturalWidth || !img.naturalHeight) return null
      return buildDragPreviewDataUrl(img, img.naturalWidth, img.naturalHeight)
    },
  })

  if (phase === 'loading') {
    const progressLabel =
      progress && progress.total && progress.total > 0
        ? `${t('图片加载中')} ${Math.min(100, Math.floor((progress.downloaded / progress.total) * 100))}%`
        : progress
          ? t('图片加载中')
          : ''
    return (
      <div
        className="flex h-40 w-60 items-center justify-center rounded-lg bg-muted/60 text-xs text-muted-foreground"
        aria-label={t('图片')}
      >
        {progressLabel ? <span>{progressLabel}</span> : null}
      </div>
    )
  }

  if (phase === 'failed' || !thumbSrc) {
    return (
      <div
        className="flex min-h-20 min-w-40 flex-col items-center justify-center gap-1.5 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground"
        title={errorText || t('图片无法加载')}
      >
        <ImageIcon className="size-5" />
        <span>{t('图片无法加载')}</span>
        {retryable ? (
          <button
            type="button"
            onClick={handleRetry}
            className="cursor-pointer rounded-md bg-transparent px-2 py-0.5 underline-offset-2 hover:bg-muted/60"
          >
            {t('重试')}
          </button>
        ) : null}
      </div>
    )
  }

  const image = (
    <img
      ref={imgRef}
      src={thumbSrc}
      alt={seg.data.fileName || t('图片')}
      referrerPolicy="no-referrer"
      draggable={false}
      title={isTauriRuntime() ? t('点击查看大图，按住拖到桌面保存') : undefined}
      className={`max-w-60 cursor-pointer touch-none rounded-lg select-none ${dragOut.dragging ? 'opacity-60' : ''}`}
      {...dragOut.handlers}
      onDragStart={(e) => e.preventDefault()}
      onClick={() => {
        if (dragOut.consumeDragGesture()) return
        onOpen?.()
      }}
    />
  )

  if (!isTauriRuntime()) return image

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div className="inline-flex max-w-full" />}>{image}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={handleSaveAs}>
          <ImageDownIcon />
          {t('图片另存为…')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
