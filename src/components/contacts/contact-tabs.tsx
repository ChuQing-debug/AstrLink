/**
 * 联系人页签（好友 | 群聊）：分段控件，激活项用 Motion layoutId 滑动 pill（对齐 nav-rail
 * 的既有滑动指示条动效）。App 级 MotionConfig reducedMotion="user" 时 layout 动画自动降级。
 */
import { motion } from 'motion/react'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** 页签标识 */
export type ContactsTab = 'friends' | 'groups'

/** 页签定义（顺序固定；文案在渲染时按当前语言取） */
const TABS: ContactsTab[] = ['friends', 'groups']

export interface ContactTabsProps {
  value: ContactsTab
  onChange: (tab: ContactsTab) => void
}

export function ContactTabs({ value, onChange }: ContactTabsProps) {
  const t = useT()
  return (
    <div className="flex rounded-lg bg-muted p-0.5" role="tablist" aria-label={t('联系人分类')}>
      {TABS.map((tabKey) => {
        const active = tabKey === value
        return (
          <button
            key={tabKey}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tabKey)}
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
            <span className="relative z-10">{tabKey === 'friends' ? t('好友') : t('群聊')}</span>
          </button>
        )
      })}
    </div>
  )
}
