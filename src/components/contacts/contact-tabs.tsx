/**
 * 联系人页签（好友 | 群聊）：分段控件，激活项用 Motion layoutId 滑动 pill（对齐 nav-rail
 * 的既有滑动指示条动效）。App 级 MotionConfig reducedMotion="user" 时 layout 动画自动降级。
 */
import { motion } from 'motion/react'
import { cn } from '@/lib/utils'

/** 页签标识 */
export type ContactsTab = 'friends' | 'groups'

/** 页签定义（顺序固定） */
const TABS: { key: ContactsTab; label: string }[] = [
  { key: 'friends', label: '好友' },
  { key: 'groups', label: '群聊' },
]

export interface ContactTabsProps {
  value: ContactsTab
  onChange: (tab: ContactsTab) => void
}

export function ContactTabs({ value, onChange }: ContactTabsProps) {
  return (
    <div className="flex rounded-lg bg-muted p-0.5" role="tablist" aria-label="联系人分类">
      {TABS.map((tab) => {
        const active = tab.key === value
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.key)}
            className={cn(
              'relative flex-1 rounded-md px-2 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {active ? (
              <motion.span
                layoutId="contacts-tab-pill"
                transition={{ type: 'spring', stiffness: 480, damping: 38 }}
                className="absolute inset-0 rounded-md bg-background shadow-xs"
              />
            ) : null}
            <span className="relative z-10">{tab.label}</span>
          </button>
        )
      })}
    </div>
  )
}
