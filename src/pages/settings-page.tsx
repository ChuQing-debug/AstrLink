/**
 * 设置页：主题（浅色/深色/跟随系统）、流式输出模式（M1 仅存偏好，行为 M2 接）、
 * 虚拟身份查看/修改（打开向导）、数据管理（运行缓存/聊天记录/联系人删除 + 重置应用）、
 * 关于（版本经 __APP_VERSION__ 单源注入）。
 */
import { useEffect, useState } from 'react'
import { MonitorIcon, MoonIcon, PencilIcon, SunIcon, Trash2Icon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { IdentityWizard } from '@/components/identity/identity-wizard'
import { UpdateSection } from '@/components/settings/update-section'
import { formatBytes } from '@/lib/format'
import { useAppSettingsStore, type StreamMode } from '@/lib/settings'
import { useThemeStore, type ThemeMode } from '@/lib/theme'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { getServices, type DataStats, type LocalDataCategory } from '@/services'
import { deleteLocalData, resetApplication, useIdentityStore } from '@/stores'

/** 设置区块卡片 */
function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <h2 className="text-sm font-medium">{title}</h2>
      {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  )
}

/** 三态选择条（浅色/深色/跟随系统 与 打字机/分段聚合 复用） */
function Segmented<T extends string>({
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
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex w-fit gap-1 rounded-lg border bg-background p-1">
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
              'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {Icon ? <Icon className="size-3.5" /> : null}
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

/** 删除数据类别 → 确认弹窗文案 */
const DATA_CATEGORY_LABELS: Record<LocalDataCategory, string> = {
  cache: '运行缓存（媒体/图片缓存）',
  chat: '聊天记录（消息、会话、合并转发存档与群管日志）',
  contacts: '联系人数据（手动好友、群与群成员；内置实例好友保留）',
}

/** 勾选初始值（每次复位用新对象，避免共享引用） */
function emptySelection(): Record<LocalDataCategory, boolean> {
  return { cache: false, chat: false, contacts: false }
}

/** 数据清理勾选项（原生 checkbox，避免为单页引入新组件依赖） */
function DataOption({
  checked,
  onChange,
  title,
  description,
  meta,
  disabled,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  title: string
  description: string
  meta: string
  disabled: boolean
}) {
  return (
    <label
      className={cn(
        'flex items-start gap-3 rounded-lg border p-3 transition-colors',
        checked ? 'border-primary/40 bg-primary/5' : 'hover:bg-muted/50',
        disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
      )}
    >
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-primary"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">{title}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{meta}</span>
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
      </span>
    </label>
  )
}

export function SettingsPage() {
  const themeMode = useThemeStore((s) => s.mode)
  const setThemeMode = useThemeStore((s) => s.setMode)
  const streamMode = useAppSettingsStore((s) => s.streamMode)
  const setStreamMode = useAppSettingsStore((s) => s.setStreamMode)
  const identity = useIdentityStore((s) => s.identity)
  const [wizardOpen, setWizardOpen] = useState(false)

  // 数据管理：统计（null = 读取中/失败）、勾选、弹窗与操作态
  const [stats, setStats] = useState<DataStats | null>(null)
  const [selected, setSelected] = useState<Record<LocalDataCategory, boolean>>(emptySelection)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [resetAcknowledged, setResetAcknowledged] = useState(false)
  const [busy, setBusy] = useState<'delete' | 'reset' | null>(null)

  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const selectedCategories = (Object.keys(selected) as LocalDataCategory[]).filter((key) => selected[key])

  const refreshStats = async (): Promise<void> => {
    try {
      setStats(await getServices().data.getStats())
    } catch (err) {
      // 统计失败不阻塞删除能力：显示占位，操作仍可执行
      console.warn('[settings] 读取本地数据统计失败', err)
      setStats(null)
    }
  }

  // 仅首次进入拉取统计；删除/重置成功后手动刷新
  useEffect(() => {
    void refreshStats()
  }, [])

  const handleDelete = async (): Promise<void> => {
    if (selectedCategories.length === 0) return
    setBusy('delete')
    try {
      await deleteLocalData(selectedCategories)
      toast('success', '已删除所选数据')
      setSelected(emptySelection())
      setDeleteOpen(false)
      await refreshStats()
    } catch (err) {
      console.error('[settings] 删除本地数据失败', err)
      toast('error', `删除失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  const handleReset = async (): Promise<void> => {
    if (!resetAcknowledged) return
    setBusy('reset')
    try {
      await resetApplication()
      toast('success', '应用已重置')
      setResetOpen(false)
      setSelected(emptySelection())
      setResetAcknowledged(false)
      await refreshStats()
    } catch (err) {
      console.error('[settings] 重置应用失败', err)
      toast('error', `重置失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  const cacheMeta = stats ? `${stats.cache.entryCount} 项 · ${formatBytes(stats.cache.sizeBytes)}` : '读取中…'
  const chatMeta = stats ? `${stats.chat.messageCount} 条消息 · ${stats.chat.sessionCount} 个会话` : '读取中…'
  const contactsMeta = stats
    ? `${stats.contacts.contactCount} 位联系人 · ${stats.contacts.groupCount} 个群 · ${stats.contacts.memberCount} 名群成员`
    : '读取中…'

  return (
    <div className="h-full min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-6 py-5">
        <div>
          <h1 className="text-base font-semibold">设置</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">外观、消息偏好、虚拟身份与本地数据</p>
        </div>

        <Section title="外观" description="深浅色跟随主题 token，切换即时生效">
          <Segmented<ThemeMode>
            ariaLabel="主题模式"
            value={themeMode}
            onChange={setThemeMode}
            options={[
              { value: 'light', label: '浅色', icon: SunIcon },
              { value: 'dark', label: '深色', icon: MoonIcon },
              { value: 'system', label: '跟随系统', icon: MonitorIcon },
            ]}
          />
        </Section>

        <Section
          title="流式输出模式"
          description="bot 长回复的呈现方式；M1 仅保存偏好，打字机/分段聚合行为在 M2 接入"
        >
          <Segmented<StreamMode>
            ariaLabel="流式输出模式"
            value={streamMode}
            onChange={setStreamMode}
            options={[
              { value: 'typewriter', label: '打字机' },
              { value: 'segment', label: '分段聚合' },
            ]}
          />
        </Section>

        <Section title="虚拟身份" description="你自己在对话中的账号身份（消息发送者 ID/昵称与头像来源）">
          <div className="flex items-center gap-3">
            <InitialAvatar name={identity?.nickname || '?'} src={identity?.avatarPath} className="size-11" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{identity?.nickname ?? '未配置'}</p>
              <p className="text-xs text-muted-foreground">账号 ID：{identity?.qqNumber ?? '未配置'}</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => setWizardOpen(true)}>
              <PencilIcon data-icon="inline-start" />
              {identity ? '修改身份' : '配置身份'}
            </Button>
          </div>
        </Section>

        <Section title="数据管理" description="选择需要删除的本地数据；删除后不可恢复（运行缓存仅清媒体/图片缓存）">
          <div className="flex flex-col gap-2">
            <DataOption
              checked={selected.cache}
              onChange={(checked) => setSelected((prev) => ({ ...prev, cache: checked }))}
              title="运行缓存"
              description="媒体/图片缓存，不影响聊天记录与联系人"
              meta={cacheMeta}
              disabled={busy !== null}
            />
            <DataOption
              checked={selected.chat}
              onChange={(checked) => setSelected((prev) => ({ ...prev, chat: checked }))}
              title="聊天记录"
              description="全部实例的消息、会话、合并转发存档与群管日志"
              meta={chatMeta}
              disabled={busy !== null}
            />
            <DataOption
              checked={selected.contacts}
              onChange={(checked) => setSelected((prev) => ({ ...prev, contacts: checked }))}
              title="联系人数据"
              description="手动好友、群与群成员资料；内置实例好友保留，会话与历史保留"
              meta={contactsMeta}
              disabled={busy !== null}
            />
            <div className="flex items-center justify-between gap-3 pt-1">
              <p className="text-xs text-muted-foreground">
                {selectedCategories.length > 0 ? `已选择 ${selectedCategories.length} 项` : '勾选需要删除的数据'}
              </p>
              <Button
                variant="destructive"
                size="sm"
                disabled={selectedCategories.length === 0 || busy !== null}
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2Icon data-icon="inline-start" />
                删除选中数据
              </Button>
            </div>
          </div>

          <div className="mt-4 rounded-lg border border-destructive/30 p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-destructive">重置应用</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  清空全部本地数据与偏好（实例、虚拟身份、聊天记录、联系人、缓存与界面偏好），恢复到首次启动状态。
                </p>
              </div>
              <Button
                variant="destructive"
                size="sm"
                className="shrink-0"
                disabled={busy !== null}
                onClick={() => {
                  setResetAcknowledged(false)
                  setResetOpen(true)
                }}
              >
                重置应用
              </Button>
            </div>
          </div>
        </Section>

        <UpdateSection />

        <Section title="关于" description="AstrLink — AstrBot 可视化对话桌面客户端">
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-xs">
            <dt className="text-muted-foreground">版本</dt>
            <dd className="font-mono">v{__APP_VERSION__}</dd>
            <dt className="text-muted-foreground">协议</dt>
            <dd>OneBot v11（反向 WS 客户端）</dd>
            <dt className="text-muted-foreground">技术栈</dt>
            <dd>Tauri 2 · React 18 · TypeScript · Tailwind CSS 4 · shadcn/ui · Zustand</dd>
            <dt className="text-muted-foreground">适配器</dt>
            <dd>{isTauri ? 'Tauri（真实实现）' : 'Mock（浏览器开发环境自动选择）'}</dd>
          </dl>
        </Section>
      </div>

      <IdentityWizard open={wizardOpen} onOpenChange={setWizardOpen} />

      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (busy === null) setDeleteOpen(open)
        }}
      >
        <DialogContent showCloseButton={busy !== 'delete'}>
          <DialogHeader>
            <DialogTitle>删除所选数据？</DialogTitle>
            <DialogDescription>以下本地数据将被永久删除，且无法恢复：</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {selectedCategories.map((category) => (
              <li key={category}>{DATA_CATEGORY_LABELS[category]}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" disabled={busy === 'delete'} onClick={() => setDeleteOpen(false)}>
              取消
            </Button>
            <Button variant="destructive" disabled={busy === 'delete'} onClick={() => void handleDelete()}>
              {busy === 'delete' ? '正在删除…' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={resetOpen}
        onOpenChange={(open) => {
          if (busy === null) setResetOpen(open)
        }}
      >
        <DialogContent showCloseButton={busy !== 'reset'}>
          <DialogHeader>
            <DialogTitle>重置应用？</DialogTitle>
            <DialogDescription>
              此操作将永久清空全部本地数据与偏好，并恢复到首次启动状态（需要重新配置虚拟身份与实例）：
            </DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>实例配置与虚拟身份</li>
            <li>全部聊天记录与联系人数据</li>
            <li>运行缓存与界面偏好（主题、流式输出模式）</li>
          </ul>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-destructive"
              checked={resetAcknowledged}
              disabled={busy === 'reset'}
              onChange={(e) => setResetAcknowledged(e.target.checked)}
            />
            我已知晓此操作不可恢复
          </label>
          <DialogFooter>
            <Button variant="outline" disabled={busy === 'reset'} onClick={() => setResetOpen(false)}>
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={busy === 'reset' || !resetAcknowledged}
              onClick={() => void handleReset()}
            >
              {busy === 'reset' ? '正在重置…' : '确认重置'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
