/**
 * 设置弹窗共用视觉基元：区块卡片（标题/说明/内容）与分段选择条。
 * 外观、输出模式等多组 Segmented 共用；选中胶囊用 240ms layout 动画横向滑动。
 */
import { useId } from 'react'
import type { SunIcon } from 'lucide-react'
import { motion } from 'motion/react'

import { cn } from '@/lib/utils'

/** 设置区块卡片 */
export function Section({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <h2 className="text-sm font-medium">{title}</h2>
      {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  )
}

/** 分段选择条（浅色/深色/跟随系统 与 默认/流式 复用；选中胶囊 layoutId 按实例隔离） */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T
  options: { value: T; label: string; icon?: typeof SunIcon }[]
  onChange: (v: T) => void
  ariaLabel: string
}) {
  // 每组选择条独立 layoutId：外观/输出模式（及未来更多组）切换时不互相串动画
  const pillLayoutId = `segmented-pill-${useId()}`
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="flex w-fit gap-1 rounded-lg border bg-background p-1"
    >
      {options.map((opt) => {
        const Icon = opt.icon
        const active = value === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              'relative flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              active ? 'text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {active ? (
              <motion.span
                aria-hidden
                layoutId={pillLayoutId}
                transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                className="absolute inset-0 rounded-md bg-primary"
              />
            ) : null}
            {Icon ? <Icon className="relative z-10 size-3.5" /> : null}
            <span className="relative z-10">{opt.label}</span>
          </button>
        )
      })}
    </div>
  )
}
