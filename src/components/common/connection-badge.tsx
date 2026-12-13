/**
 * 连接状态徽标（五态：未连接/连接中/已连接/重连中/连接失败）。
 * 配色使用 index.css 集中定义的 status-* 主题 token；重连态展示 attempt 轮次。
 */
import { CircleXIcon, LoaderCircleIcon, WifiOffIcon } from 'lucide-react'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import type { ConnectionStatus } from '@/types'

/** 状态 → 样式映射（五态；文案在 statusText/connectionTip 内联 t() 取当前语言） */
const STATUS_META: Record<ConnectionStatus, { dotClass: string; textClass: string; spin?: boolean }> = {
  disconnected: { dotClass: 'bg-status-disconnected', textClass: 'text-status-disconnected' },
  connecting: { dotClass: 'bg-status-connecting animate-pulse', textClass: 'text-status-connecting', spin: true },
  connected: { dotClass: 'bg-status-connected', textClass: 'text-status-connected' },
  reconnecting: { dotClass: 'bg-status-reconnecting animate-pulse', textClass: 'text-status-reconnecting', spin: true },
  error: { dotClass: 'bg-status-error', textClass: 'text-status-error' },
}

type Translate = (key: string, vars?: Record<string, string | number>) => string

interface ConnectionStateLike {
  status: ConnectionStatus
  message?: string
  attempt?: number
}

/** 基础状态文案（不含重连轮次） */
function baseStatusText(t: Translate, status: ConnectionStatus = 'disconnected'): string {
  switch (status) {
    case 'connecting':
      return t('连接中')
    case 'connected':
      return t('已连接')
    case 'reconnecting':
      return t('重连中')
    case 'error':
      return t('连接失败')
    case 'disconnected':
      return t('未连接')
  }
}

/** 状态文案（重连态附轮次；整句模板化，避免拼接翻译片段） */
function statusText(t: Translate, state?: ConnectionStateLike): string {
  const status = baseStatusText(t, state?.status)
  if (state?.status === 'reconnecting' && state.attempt) {
    return t('{status} · 第 {count} 次', { status, count: state.attempt })
  }
  return status
}

/** 悬停提示：实例名前缀 / 重连轮次 / 服务消息按出现组合整句翻译 */
function connectionTip(t: Translate, state?: ConnectionStateLike, label?: string): string {
  const vars = {
    label: label ?? '',
    status: baseStatusText(t, state?.status),
    count: state?.attempt ?? 0,
    message: state?.message ?? '',
  }
  const hasLabel = Boolean(label)
  const hasAttempt = state?.status === 'reconnecting' && Boolean(state.attempt)
  const hasMessage = Boolean(state?.message)
  if (hasLabel && hasAttempt && hasMessage) return t('{label}：{status} · 第 {count} 次（{message}）', vars)
  if (hasLabel && hasAttempt) return t('{label}：{status} · 第 {count} 次', vars)
  if (hasLabel && hasMessage) return t('{label}：{status}（{message}）', vars)
  if (hasLabel) return t('{label}：{status}', vars)
  if (hasAttempt && hasMessage) return t('{status} · 第 {count} 次（{message}）', vars)
  if (hasAttempt) return t('{status} · 第 {count} 次', vars)
  if (hasMessage) return t('{status}（{message}）', vars)
  return vars.status
}

export interface ConnectionBadgeProps {
  /** 连接状态（无活跃实例时传 undefined） */
  state?: { status: ConnectionStatus; message?: string; attempt?: number }
  /** 紧凑模式（仅圆点+文案，不展开说明） */
  compact?: boolean
  className?: string
}

/** 行内连接状态图标（会话列表实例名后缀用）：仅状态圆点 + 悬停提示，固定尺寸保证上下对齐 */
export function ConnectionDot({
  state,
  label,
  className,
}: {
  state?: { status: ConnectionStatus; message?: string; attempt?: number }
  /** 悬停提示前缀（实例名） */
  label?: string
  className?: string
}) {
  const t = useT()
  const meta = STATUS_META[state?.status ?? 'disconnected']
  const tip = connectionTip(t, state, label)
  return (
    <span
      className={cn(
        'inline-flex size-2 shrink-0 self-center rounded-full transition-colors duration-300 motion-reduce:transition-none',
        meta.dotClass,
        className,
      )}
      role="img"
      aria-label={tip}
      title={tip}
    />
  )
}

export function ConnectionBadge({ state, compact = false, className }: ConnectionBadgeProps) {
  const t = useT()
  if (!state) {
    return (
      <span className={cn('inline-flex items-center gap-1.5 text-xs text-muted-foreground', className)}>
        <WifiOffIcon className="size-3.5" data-icon="inline-start" />
        {t('未连接')}
      </span>
    )
  }
  const meta = STATUS_META[state.status]
  const label = statusText(t, state)
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 text-xs', meta.textClass, className)}
      title={state.message || label}
    >
      {meta.spin ? (
        <LoaderCircleIcon className={cn('size-3.5 animate-spin', meta.dotClass)} />
      ) : state.status === 'error' ? (
        <CircleXIcon className="size-3.5" />
      ) : (
        <span className={cn('size-2 rounded-full transition-colors duration-300 motion-reduce:transition-none', meta.dotClass)} aria-hidden="true" />
      )}
      <span className="whitespace-nowrap">{label}</span>
      {!compact && state.status === 'error' && state.message ? (
        <span className="max-w-40 truncate text-muted-foreground" title={state.message}>
          {state.message}
        </span>
      ) : null}
    </span>
  )
}
