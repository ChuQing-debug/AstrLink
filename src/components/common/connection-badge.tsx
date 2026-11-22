/**
 * 连接状态徽标（五态：未连接/连接中/已连接/重连中/连接失败）。
 * 配色使用 index.css 集中定义的 status-* 主题 token；重连态展示 attempt 轮次。
 */
import { CircleXIcon, LoaderCircleIcon, WifiOffIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ConnectionStatus } from '@/types'

/** 状态 → 文案/样式映射（五态，含重连轮次由调用方拼入文案） */
const STATUS_META: Record<
  ConnectionStatus,
  { label: string; dotClass: string; textClass: string; spin?: boolean }
> = {
  disconnected: { label: '未连接', dotClass: 'bg-status-disconnected', textClass: 'text-status-disconnected' },
  connecting: { label: '连接中', dotClass: 'bg-status-connecting animate-pulse', textClass: 'text-status-connecting', spin: true },
  connected: { label: '已连接', dotClass: 'bg-status-connected', textClass: 'text-status-connected' },
  reconnecting: { label: '重连中', dotClass: 'bg-status-reconnecting animate-pulse', textClass: 'text-status-reconnecting', spin: true },
  error: { label: '连接失败', dotClass: 'bg-status-error', textClass: 'text-status-error' },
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
  const meta = STATUS_META[state?.status ?? 'disconnected']
  const tip = `${label ? `${label}：` : ''}${meta.label}${state?.status === 'reconnecting' && state.attempt ? ` · 第 ${state.attempt} 次` : ''}${state?.message ? `（${state.message}）` : ''}`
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
  if (!state) {
    return (
      <span className={cn('inline-flex items-center gap-1.5 text-xs text-muted-foreground', className)}>
        <WifiOffIcon className="size-3.5" data-icon="inline-start" />
        未选择实例
      </span>
    )
  }
  const meta = STATUS_META[state.status]
  const attemptSuffix = state.status === 'reconnecting' && state.attempt ? ` · 第 ${state.attempt} 次` : ''
  const label = `${meta.label}${attemptSuffix}`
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
