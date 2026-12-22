/**
 * 资料卡头部（用户主页 / 实例主页共用排版参考）：
 * 大圆角卡片 + 大头像 + 昵称（状态点）+ 账号副标题 + 信息行 + 操作按钮行。
 * 全部使用 Tailwind 主题 token（深浅色自动适配），不硬编码参考图配色。
 */
import type { ReactNode } from 'react'

import { InitialAvatar } from '@/components/common/initial-avatar'
import { cn } from '@/lib/utils'

export interface ProfileHeaderCardProps {
  name: string
  avatarSrc?: string
  /** 头像色相锚（实例 id：改名不变色） */
  hueSeed?: string
  /** 无头像时是否纯色块（实例缺省样式） */
  solidAvatar?: boolean
  /** 账号副标题（如 QQ 账号 / 实例 ID + 地址脱敏） */
  subtitle: ReactNode
  /** 昵称下方状态点与说明（可选） */
  statusDot?: 'online' | 'offline' | 'warning' | 'none'
  /** 信息行（统计项等） */
  infoRows: ReactNode
  /** 操作按钮行 */
  actions: ReactNode
  className?: string
}

const DOT_CLASS: Record<NonNullable<ProfileHeaderCardProps['statusDot']>, string> = {
  online: 'bg-status-connected',
  offline: 'bg-status-disconnected',
  warning: 'bg-status-warning',
  none: '',
}

export function ProfileHeaderCard({
  name,
  avatarSrc,
  hueSeed,
  solidAvatar = false,
  subtitle,
  statusDot = 'none',
  infoRows,
  actions,
  className,
}: ProfileHeaderCardProps) {
  return (
    <section
      className={cn(
        'relative overflow-hidden rounded-2xl border bg-gradient-to-br from-primary/12 via-card to-card p-5 shadow-xs',
        className,
      )}
    >
      {/* 顶部柔光装饰（纯主题 token 透明度，浅深色都自然） */}
      <div
        aria-hidden
        className="pointer-events-none absolute -top-16 -right-10 size-44 rounded-full bg-primary/10 blur-2xl"
      />

      <div className="relative flex items-start gap-4">
        <InitialAvatar
          name={name}
          src={avatarSrc}
          hueSeed={hueSeed}
          variant={solidAvatar && !avatarSrc ? 'solid' : 'letters'}
          className="size-18 shrink-0 ring-2 ring-background"
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="min-w-0 truncate text-lg font-semibold leading-tight">{name}</h1>
            {statusDot !== 'none' ? (
              <span
                className={cn('inline-block size-2 shrink-0 rounded-full', DOT_CLASS[statusDot])}
                aria-hidden
              />
            ) : null}
          </div>
          <div className="mt-1 min-w-0 text-xs text-muted-foreground">{subtitle}</div>
        </div>
      </div>

      <div className="relative mt-4">{infoRows}</div>
      <div className="relative mt-4 flex flex-wrap items-center justify-end gap-2">{actions}</div>
    </section>
  )
}

/** 资料卡信息行项（标签 + 值；窄屏两列） */
export function ProfileInfoItem({
  label,
  children,
  className,
}: {
  label: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5', className)}>
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-sm font-medium">{children}</span>
    </div>
  )
}
