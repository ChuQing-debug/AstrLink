/**
 * QuoteBar：引用消息条（reply 段渲染；接收与发出方向共用）。
 * 通过 resolveQuoted 回查被引消息（本地已加载消息 → 跨实例 findMessageByMessageId），
 * 显示「{name}：{prevew}」；不可用/已撤回/加载中各占一行小字。
 */
import { useEffect, useState } from 'react'
import { useT } from '@/lib/i18n'
import type { QuotedInfo, QuotedResolver } from '@/lib/quoted'
import { cn } from '@/lib/utils'

export interface QuoteBarProps {
  /** 被引消息 message_id */
  quotedMessageId: string
  /** 引用解析器（聊天窗注入；缺省按不可用占位） */
  resolveQuoted?: QuotedResolver
  /** 发出方向（深色气泡浅色文字） */
  outgoing: boolean
}

interface BarState {
  phase: 'loading' | 'ready' | 'unavailable'
  info?: QuotedInfo
}

export function QuoteBar({ quotedMessageId, resolveQuoted, outgoing }: QuoteBarProps) {
  const t = useT()
  const [state, setState] = useState<BarState>({ phase: 'loading' })

  useEffect(() => {
    let cancelled = false
    if (!quotedMessageId || !resolveQuoted) {
      setState({ phase: 'unavailable' })
      return
    }
    setState({ phase: 'loading' })
    Promise.resolve(resolveQuoted(quotedMessageId))
      .then((info) => {
        if (cancelled) return
        if (!info) {
          setState({ phase: 'unavailable' })
          return
        }
        setState({ phase: 'ready', info })
      })
      .catch(() => {
        if (!cancelled) setState({ phase: 'unavailable' })
      })
    return () => {
      cancelled = true
    }
  }, [quotedMessageId, resolveQuoted])

  const toneClass = outgoing
    ? 'border-white/40 bg-white/15 text-primary-foreground/80'
    : 'border-muted bg-muted/60 text-muted-foreground'
  const lineClass = cn('min-w-0 max-w-full rounded-md border-l-2 px-2 py-1 text-xs', toneClass)

  if (state.phase === 'loading') {
    return <div className={lineClass}>{t('引用消息')}</div>
  }
  const info = state.info
  if (state.phase === 'unavailable' || !info || info.unavailable) {
    return <div className={lineClass} title={t('引用消息不可用')}>{t('引用消息不可用')}</div>
  }
  if (info.recalled) {
    return <div className={lineClass} title={t('原消息已撤回')}>{t('原消息已撤回')}</div>
  }
  return (
    <div className={lineClass}>
      <span className="block truncate">
        <span className="font-medium">{info.name}</span>
        {info.name ? '：' : ''}
        {info.prevew}
      </span>
    </div>
  )
}
