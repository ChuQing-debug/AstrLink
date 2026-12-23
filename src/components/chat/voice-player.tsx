/**
 * VoicePlayer：语音段接收播放（record 段；语音发出本批不做）。
 * - base64 源按魔数嗅探：mp3/wav 直放，silk 经 silk-decode（silk-wasm）解码为 WAV；
 * - http/file 源经 MediaService.resolve 取 data URL 后同上前缀嗅探；
 * - 播放/暂停按钮 + 进度条（点击跳转）+ 时间文本；模块级单例播放（新播放先暂停旧的）；
 * - 失败占位「语音无法播放」（title=error）；
 * - 拖出保存：就绪后右侧握柄按住拖动经系统拖放保存到桌面（按 fileName/来源推导文件名）。
 */
import { useEffect, useRef, useState } from 'react'
import { GripVerticalIcon, MicIcon } from 'lucide-react'
import type { RecordSegment } from '@/types'
import { useT } from '@/lib/i18n'
import { isTauriRuntime, useMediaDragOut } from '@/lib/media-drag-out'
import { getServices } from '@/services'
import {
  base64DataUrl,
  base64Decode,
  base64DecodeHead,
  isRecordMime,
  payloadFromDataUrl,
  sniffMime,
} from '@/lib/media-sniff'
import { decodSilkToWavBase64 } from '@/lib/silk-decode'
import { wavDurationMs } from '@/lib/wav'
import { cn } from '@/lib/utils'

/** 全局单例正在播放的 audio 元素（新播放先暂停旧的） */
let activityAudio: HTMLAudioElement | null = null

export interface VoicePlayerProps {
  seg: RecordSegment
  instanceId?: string
}

function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes < 10 ? '0' : ''}${minutes}:${seconds < 10 ? '0' : ''}${seconds}`
}

export function VoicePlayer({ seg, instanceId }: VoicePlayerProps) {
  const t = useT()
  const source = (seg.data.file || seg.data.url || '').trim()
  const [phase, setPhase] = useState<'loading' | 'decoding' | 'ready' | 'failed'>('loading')
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [durationMs, setDurationMs] = useState(0)
  const [currentMs, setCurrentMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [errorText, setErrorText] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  const audioEl = () => audioRef.current ?? boxRef.current?.querySelector<HTMLAudioElement>('audio')

  // 拖出保存：仅桌面端就绪后右侧握柄可按住拖到桌面（播放/暂停与进度条保持普通点击语义）
  const canDragOut = isTauriRuntime()
  const dragOut = useMediaDragOut({
    enabled: phase === 'ready' && Boolean(source) && canDragOut,
    source,
    kind: 'record',
    ...(instanceId ? { instanceId } : {}),
    ...(seg.data.fileName ? { fileName: seg.data.fileName } : {}),
  })

  useEffect(() => {
    let cancelled = false
    setPhase('loading')
    setAudioUrl(null)
    setDurationMs(0)
    setCurrentMs(0)
    setPlaying(false)
    setErrorText('')
    if (!source) {
      setPhase('failed')
      setErrorText(t('语音无法播放'))
      return
    }
    const fail = (message?: string) => {
      if (cancelled) return
      setErrorText(message || t('语音无法播放'))
      setPhase('failed')
    }
    const loadFromPayload = async (payload: string, knownMime: string): Promise<void> => {
      let mime = knownMime
      const sniffer = sniffMime(base64DecodeHead(payload, 16))
      if (sniffer) mime = sniffer.mime
      if (!isRecordMime(mime)) {
        fail(t('语音无法播放'))
        return
      }
      if (mime === 'audio/silk') {
        setPhase('decoding')
        const decoded = await decodSilkToWavBase64(payload)
        if (cancelled) return
        if (!decoded) {
          fail(t('语音无法播放'))
          return
        }
        setAudioUrl(base64DataUrl('audio/wav', decoded.base64))
        setDurationMs(decoded.durationMs)
        setPhase('ready')
        return
      }
      setAudioUrl(base64DataUrl(mime, payload))
      if (mime === 'audio/wav') {
        const ms = wavDurationMs(base64Decode(payload))
        if (ms > 0) setDurationMs(ms)
      }
      setPhase('ready')
    }
    void (async () => {
      try {
        if (source.startsWith('base64://')) {
          const payload = source.slice(9);
          if (payload.replace(/\s/g, '').length === 0) {
            fail(t('语音无法播放'))
            return
          }
          await loadFromPayload(payload, '')
          return
        }
        const resolved = await getServices().media.resolve(source, {
          kind: 'record',
          ...(instanceId ? { instanceId } : {}),
        })
        if (cancelled) return
        if (resolved.status !== 'resolved' || !resolved.localPath) {
          fail(resolved.error || t('语音无法播放'))
          return
        }
        const local = resolved.localPath
        const payload = payloadFromDataUrl(local)
        if (payload) {
          await loadFromPayload(payload, resolved.mime ?? '')
        } else {
          fail(t('语音无法播放'))
        }
      } catch {
        fail(t('语音无法播放'))
      }
    })()
    return () => {
      cancelled = true
      // 卸载/源切换时停止播放并清理单例引用，避免 <audio> 脱离 UI 后继续发声
      const el = audioRef.current
      if (el) {
        try {
          el.pause()
        } catch {
          // 忽略暂停失败
        }
        if (activityAudio === el) activityAudio = null
      }
    }
  }, [source, instanceId])

  const handleToggle = () => {
    const el = audioEl()
    if (!el) return
    if (playing) {
      el.pause()
      setPlaying(false)
      return
    }
    if (activityAudio && activityAudio !== el) activityAudio.pause()
    activityAudio = el
    try {
      const played = el.play()
      if (played && typeof played.catch === 'function') {
        played.catch(() => {
          setPlaying(false)
          setErrorText(t('语音无法播放'))
        })
      }
      setPlaying(true)
    } catch {
      setPlaying(false)
      setErrorText(t('语音无法播放'))
    }
  }

  if (phase === 'loading' || phase === 'decoding') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0.5 text-xs text-muted-foreground">
        <MicIcon className="size-3.5" />
        {t('语音')}
      </span>
    )
  }
  if (phase === 'failed') {
    return (
      <span
        className={cn('inline-flex items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0.5 text-xs text-muted-foreground')}
        title={errorText || t('语音无法播放')}
      >
        <MicIcon className="size-3.5" />
        {t('语音无法播放')}
      </span>
    )
  }

  const percent = durationMs > 0 ? Math.min(100, Math.max(0, (currentMs / durationMs) * 100)) : 0
  return (
    <div
      ref={boxRef}
      className="inline-flex max-w-full items-center gap-2 rounded-md bg-muted/60 px-2 py-1 text-xs text-muted-foreground"
    >
      <audio
        ref={audioRef}
        src={audioUrl ?? ''}
        className="hidden"
        onPlay={() => {
          const el = audioEl()
          if (!el) return
          if (activityAudio && activityAudio !== el) activityAudio.pause()
          activityAudio = el
          setPlaying(true)
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false)
          setCurrentMs(0)
          activityAudio = null
        }}
        onTimeUpdate={() => {
          const el = audioEl()
          if (el && typeof el.currentTime === 'number') setCurrentMs(Math.floor(el.currentTime * 1000))
        }}
        onLoadedMetadata={() => {
          const el = audioEl()
          if (el && typeof el.duration === 'number' && el.duration > 0) {
            setDurationMs(Math.floor(el.duration * 1000))
          }
        }}
      />
      <button
        type="button"
        className="shrink-0 cursor-pointer rounded-md bg-transparent px-1 text-sm"
        title={playing ? t('暂停') : t('播放')}
        aria-label={playing ? t('暂停') : t('播放')}
        onClick={handleToggle}
      >
        {playing ? '⏸' : '▶'}
      </button>
      <div
        role="slider"
        aria-label={t('播放')}
        className="relative h-1.5 min-w-30 flex-1 cursor-pointer rounded-full bg-muted/80"
        onClick={(e) => {
          const el = audioEl()
          if (!el || durationMs <= 0) return
          const rect = e.currentTarget.getBoundingClientRect()
          if (!(rect.width > 0)) return
          const ratio = Math.min(1, Math.max(0, (e.clientX - rect.x) / rect.width))
          const seconds = (durationMs / 1000) * ratio
          el.currentTime = seconds
          setCurrentMs(Math.floor(seconds * 1000))
        }}
      >
        <div className="absolute left-0 top-0 h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
      </div>
      <span className="shrink-0 text-xs">{formatTime(currentMs)} / {formatTime(durationMs)}</span>
      {canDragOut ? (
        <button
          type="button"
          className={`shrink-0 cursor-grab touch-none rounded-md bg-transparent px-0.5 py-0.5 text-muted-foreground hover:bg-muted/60 active:cursor-grabbing ${
            dragOut.dragging ? 'opacity-60' : ''
          }`}
          title={t('按住拖到桌面保存')}
          aria-label={t('拖拽保存')}
          {...dragOut.handlers}
          onDragStart={(e) => e.preventDefault()}
        >
          <GripVerticalIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  )
}
