/**
 * ImageBubble：图片段渲染（image 段，接收与发出共用）。
 * 经 MediaService.resolve 取可渲染 data URL；loading 灰块 / failed 占位芯片；
 * 点击打开组件内预览遮罩（背板/Esc 关闭，遮罩内点击不冒泡）。
 */
import { useEffect, useState } from 'react'
import { ImageIcon } from 'lucide-react'
import type { ImageSegment } from '@/types'
import { useT } from '@/lib/i18n'
import { getServices } from '@/services'

export interface ImageBubbleProps {
  seg: ImageSegment
  instanceId?: string
  /** 可选外部预览钩子；缺省组件自管预览遮罩 */
  onOpen?: (src: string) => void
}

export function ImageBubble({ seg, instanceId, onOpen }: ImageBubbleProps) {
  const t = useT()
  const source = (seg.data.file || seg.data.url || '').trim()
  const [phase, setPhase] = useState<'loading' | 'resolved' | 'failed'>('loading')
  const [localPath, setLocalPath] = useState('')
  const [errorText, setErrorText] = useState('')
  const [preview, setPrevew] = useState(false)

  useEffect(() => {
    let cancelled = false
    setPhase('loading')
    setLocalPath('')
    setErrorText('')
    if (!source) {
      setPhase('failed')
      setErrorText(t('图片无法加载'))
      return
    }
    getServices()
      .media.resolve(source, { kind: 'image', ...(instanceId ? { instanceId } : {}) })
      .then((res) => {
        if (cancelled) return
        if (res.status === 'resolved' && res.localPath) {
          setLocalPath(res.localPath)
          setPhase('resolved')
        } else {
          setErrorText(res.error || t('图片无法加载'))
          setPhase('failed')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setErrorText(t('图片无法加载'))
          setPhase('failed')
        }
      })
    return () => {
      cancelled = true
    }
  }, [source, instanceId])

  useEffect(() => {
    if (!preview) return
    if (typeof window === 'undefined') return
    const win = window as unknown as {
      addEventListener?: (type: string, cb: (e: { key?: string }) => void) => void
      removeEventListener?: (type: string, cb: (e: { key?: string }) => void) => void
    }
    if (!win || typeof win.addEventListener !== 'function') return
    const onKey = (e: { key?: string }) => {
      if (e.key === 'Escape') setPrevew(false)
    }
    win.addEventListener('keydown', onKey)
    return () => {
      if (typeof win.removeEventListener === 'function') win.removeEventListener('keydown', onKey)
    }
  }, [preview])

  if (phase === 'loading') {
    return <div className="h-40 w-60 rounded-lg bg-muted/60" aria-label={t('图片')} />
  }
  if (phase === 'failed') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0.5 text-xs text-muted-foreground"
        title={errorText || t('图片无法加载')}
      >
        <ImageIcon className="size-3.5" />
        {t('图片无法加载')}
      </span>
    )
  }

  return (
    <>
      <img
        src={localPath}
        alt={t('图片')}
        referrerPolicy="no-referrer"
        className="max-w-60 cursor-pointer rounded-lg"
        onClick={() => {
          if (onOpen) onOpen(localPath)
          else setPrevew(true)
        }}
      />
      {preview ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
          onClick={() => setPrevew(false)}
        >
          <img
            src={localPath}
            alt={t('图片')}
            referrerPolicy="no-referrer"
            className="max-h-[80vh] max-w-[90vw] rounded-lg"
            onClick={(e) => {
              e.stopPropagation()
            }}
          />
        </div>
      ) : null}
    </>
  )
}
