/**
 * 左侧窄竖导航（rail）：顶部虚拟身份头像，中部功能页签，底部实例/设置。
 * 激活「消息 / 联系人 / 实例 / 设置」；M3a 开放联系人；动态流为禁用占位（M5 开放）。
 */
import { MessageSquareIcon, NewspaperIcon, ServerIcon, SettingsIcon, UsersIcon } from 'lucide-react'
import { motion } from 'motion/react'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { useIdentityStore } from '@/stores'
import { selectUpdateBadge, useUpdateStore } from '@/lib/update-store'
import { cn } from '@/lib/utils'

/** 页面视图标识 */
export type AppView = 'messages' | 'dynamic' | 'contacts' | 'instances' | 'settings'

interface NavItem {
  key: AppView
  label: string
  icon: typeof MessageSquareIcon
  /** 未实现页（禁用占位） */
  disabled?: boolean
}

/** 中部页签（顺序固定） */
const MAIN_ITEMS: NavItem[] = [
  { key: 'messages', label: '消息', icon: MessageSquareIcon },
  { key: 'dynamic', label: '动态流', icon: NewspaperIcon, disabled: true },
  { key: 'contacts', label: '联系人', icon: UsersIcon },
]

const BOTTOM_ITEMS: NavItem[] = [
  { key: 'instances', label: '实例', icon: ServerIcon },
  { key: 'settings', label: '设置', icon: SettingsIcon },
]

export interface NavRailProps {
  view: AppView
  onViewChange: (view: AppView) => void
}

function RailButton({
  item,
  active,
  badge = false,
  onClick,
}: {
  item: NavItem
  active: boolean
  badge?: boolean
  onClick: () => void
}) {
  const Icon = item.icon
  return (
    <button
      type="button"
      disabled={item.disabled}
      onClick={onClick}
      title={item.disabled ? `${item.label}（后续里程碑开放）` : badge ? `${item.label}（有新版本）` : item.label}
      className={cn(
        'relative flex w-12 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[10px] leading-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        active ? 'text-accent-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
        item.disabled && 'cursor-not-allowed opacity-40 hover:bg-transparent',
      )}
    >
      {active ? (
        <motion.span
          layoutId="nav-active-pill"
          transition={{ type: 'spring', stiffness: 480, damping: 38 }}
          className="absolute inset-0 rounded-lg bg-accent"
        />
      ) : null}
      <Icon className="relative z-10 size-5" />
      <span className="relative z-10">{item.label}</span>
      {badge ? (
        <span
          aria-hidden
          data-testid="settings-update-badge"
          className="absolute right-1.5 top-1.5 z-10 size-1.5 rounded-full bg-destructive"
        />
      ) : null}
    </button>
  )
}

export function NavRail({ view, onViewChange }: NavRailProps) {
  const identity = useIdentityStore((s) => s.identity)
  const updateBadge = useUpdateStore(selectUpdateBadge)
  return (
    <nav
      aria-label="主导航"
      className="flex w-16 shrink-0 flex-col items-center gap-1 border-r bg-sidebar py-3 text-sidebar-foreground"
    >
      <button
        type="button"
        title="虚拟身份（前往设置修改）"
        onClick={() => onViewChange('settings')}
        className="mb-3 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <InitialAvatar
          name={identity?.nickname || '?'}
          src={identity?.avatarPath}
          className="size-9"
        />
      </button>
      <div className="flex flex-col items-center gap-1">
        {MAIN_ITEMS.map((item) => (
          <RailButton
            key={item.key}
            item={item}
            active={view === item.key}
            onClick={() => onViewChange(item.key)}
          />
        ))}
      </div>
      <div className="mt-auto flex flex-col items-center gap-1">
        {BOTTOM_ITEMS.map((item) => (
          <RailButton
            key={item.key}
            item={item}
            active={view === item.key}
            badge={item.key === 'settings' && updateBadge}
            onClick={() => onViewChange(item.key)}
          />
        ))}
      </div>
    </nav>
  )
}
