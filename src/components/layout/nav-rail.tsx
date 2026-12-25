/**
 * 左侧窄竖导航（rail）：顶部虚拟身份头像（进入用户主页），中部功能页签，
 * 底部实例页签与设置入口（打开设置弹窗）。
 * 激活「消息 / 通讯录 / 动态 / 实例 / 用户主页」；设置与资料编辑为弹窗，不属于主视图。
 */
import { MessageSquareIcon, NewspaperIcon, ServerIcon, SettingsIcon, UsersIcon } from 'lucide-react'
import { motion } from 'motion/react'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { useT } from '@/lib/i18n'
import { useIdentityStore } from '@/stores'
import type { AppView } from '@/stores/navigationStore'
import { selectUpdateBadge, useUpdateStore } from '@/lib/update-store'
import { cn } from '@/lib/utils'

export type { AppView } from '@/stores/navigationStore'

interface NavItem {
  key: string
  /** 中文原文即 i18n key，渲染时经 t() 翻译 */
  label: string
  icon: typeof MessageSquareIcon
  /** 未实现页（禁用占位） */
  disabled?: boolean
}

/** 可切换的主视图页签 */
interface ViewNavItem extends NavItem {
  key: AppView
}

/** 中部页签（顺序固定） */
const MAIN_ITEMS: ViewNavItem[] = [
  { key: 'messages', label: '消息', icon: MessageSquareIcon },
  { key: 'contacts', label: '通讯录', icon: UsersIcon },
  { key: 'dynamic', label: '动态', icon: NewspaperIcon },
]

/** 底部实例页签 */
const INSTANCES_ITEM: ViewNavItem = { key: 'instances', label: '实例', icon: ServerIcon }

/** 底部设置入口（打开弹窗，非视图） */
const SETTINGS_ITEM: NavItem = { key: 'settings', label: '设置', icon: SettingsIcon }

export interface NavRailProps {
  view: AppView
  onViewChange: (view: AppView) => void
  /** 打开设置弹窗（底部齿轮） */
  onOpenSettings: () => void
  /** 点击顶部头像：进入用户主页（无身份时由 App 层转向首次向导） */
  onOpenProfile: () => void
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
  const t = useT()
  const label = t(item.label)
  return (
    <button
      type="button"
      disabled={item.disabled}
      onClick={onClick}
      title={
        item.disabled
          ? t('{label}（后续里程碑开放）', { label })
          : badge
            ? t('{label}（有新版本）', { label })
            : label
      }
      className={cn(
        'relative flex min-w-12 flex-col items-center gap-1 rounded-lg p-1.5 text-[10px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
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
      {/* 统一几何：20px 图标槽 + 4px 图标文字间距 + 10px 标签行高 + 选中框 6px 对称内边距 */}
      <span aria-hidden className="relative z-10 flex size-5 shrink-0 items-center justify-center">
        <Icon className="size-5" />
      </span>
      <span className="relative z-10 leading-none whitespace-nowrap">{label}</span>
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

export function NavRail({ view, onViewChange, onOpenSettings, onOpenProfile }: NavRailProps) {
  const t = useT()
  const identity = useIdentityStore((s) => s.identity)
  const updateBadge = useUpdateStore(selectUpdateBadge)
  return (
    <nav
      aria-label={t('主导航')}
      className="flex w-16 shrink-0 flex-col items-center gap-1 bg-sidebar py-3 text-sidebar-foreground"
    >
      <button
        type="button"
        title={identity ? t('进入用户主页') : t('配置虚拟身份')}
        aria-label={identity ? t('进入用户主页') : t('配置虚拟身份')}
        aria-current={view === 'profile' ? 'page' : undefined}
        onClick={onOpenProfile}
        className={cn(
          'mb-3 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
          view === 'profile' && 'ring-2 ring-primary/60',
        )}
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
        <RailButton
          item={INSTANCES_ITEM}
          active={view === 'instances'}
          onClick={() => onViewChange('instances')}
        />
        <RailButton item={SETTINGS_ITEM} active={false} badge={updateBadge} onClick={onOpenSettings} />
      </div>
    </nav>
  )
}
