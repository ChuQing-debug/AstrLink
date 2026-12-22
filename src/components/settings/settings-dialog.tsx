/**
 * 设置弹窗（4 栏：通用 / 动态流 / 数据 / 关于，左侧分类栏 + 右侧可滚动内容区）。
 * 复用 Dialog 基元；关闭 × 在左栏顶部，Esc/遮罩经 Dialog 默认行为关闭。
 * 设置内不再包含虚拟身份/用户资料——顶部头像进入用户主页，编辑资料由主页按钮打开二级 ProfileDialog。
 */
import { useEffect, useState } from 'react'
import { DatabaseIcon, InfoIcon, NewspaperIcon, Settings2Icon, XIcon } from 'lucide-react'

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { AboutSettings } from '@/components/settings/about-settings'
import { DataSettings } from '@/components/settings/data-settings'
import { DynamicFeedSettings } from '@/components/settings/dynamic-feed-settings'
import { GeneralSettings } from '@/components/settings/general-settings'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** 设置分类标识 */
type SettingsTab = 'general' | 'dynamic' | 'data' | 'about'

interface SettingsTabItem {
  key: SettingsTab
  /** 中文原文即 i18n key，渲染时经 t() 翻译 */
  label: string
  description: string
  icon: typeof Settings2Icon
}

/** 左栏分类（顺序固定） */
const TABS: SettingsTabItem[] = [
  { key: 'general', label: '通用', description: '外观、语言与消息偏好', icon: Settings2Icon },
  { key: 'dynamic', label: '动态流', description: '本地服务、实例凭据与旧外部来源', icon: NewspaperIcon },
  { key: 'data', label: '数据', description: '本地数据清理与重置', icon: DatabaseIcon },
  { key: 'about', label: '关于', description: '更新与版本信息', icon: InfoIcon },
]

export interface SettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const t = useT()
  const [tab, setTab] = useState<SettingsTab>('general')

  // 每次打开都回到「通用」，避免上次停留的栏目造成困惑
  useEffect(() => {
    if (open) setTab('general')
  }, [open])

  const active = TABS.find((item) => item.key === tab) ?? TABS[0]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[calc(100vh-4rem)] max-h-[640px] w-[calc(100vw-3rem)] max-w-[960px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[960px]"
      >
        {/* 可访问名称保留在 sr-only；可见标题为左栏「设置」与右栏当前分类 */}
        <DialogTitle className="sr-only">{t('设置')}</DialogTitle>
        <DialogDescription className="sr-only">{t('应用设置：通用、动态流、数据与关于')}</DialogDescription>

        <div className="flex min-h-0 flex-1">
          <aside className="flex w-[200px] shrink-0 flex-col bg-muted/30">
            <div className="flex h-14 items-center justify-between pr-2 pl-4">
              <span className="text-sm font-semibold">{t('设置')}</span>
              <DialogClose
                aria-label={t('关闭设置')}
                className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <XIcon className="size-4" />
              </DialogClose>
            </div>
            <nav aria-label={t('设置分类')} className="flex flex-col gap-1 p-2">
              {TABS.map((item) => {
                const Icon = item.icon
                const selected = item.key === tab
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-current={selected ? 'page' : undefined}
                    onClick={() => setTab(item.key)}
                    className={cn(
                      'flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                      selected
                        ? 'bg-accent font-medium text-accent-foreground'
                        : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                    )}
                  >
                    <Icon className="size-4 shrink-0" />
                    {t(item.label)}
                  </button>
                )
              })}
            </nav>
          </aside>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="flex min-h-14 shrink-0 flex-col justify-center px-6 py-2.5">
              <h2 className="text-sm font-semibold">{t(active.label)}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{t(active.description)}</p>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              {/* 面板常驻挂载：切换分类不丢数据勾选/删除弹窗状态 */}
              <div hidden={tab !== 'general'}>
                <GeneralSettings />
              </div>
              <div hidden={tab !== 'dynamic'}>
                <DynamicFeedSettings />
              </div>
              <div hidden={tab !== 'data'}>
                <DataSettings
                  onResetComplete={() => {
                    onOpenChange(false)
                  }}
                />
              </div>
              <div hidden={tab !== 'about'}>
                <AboutSettings />
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
