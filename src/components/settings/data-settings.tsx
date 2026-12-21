/**
 * 设置弹窗「数据」栏：数据根目录（0.5.7）+ 本地数据统计、分类删除（运行缓存/聊天记录/联系人）与重置应用。
 * 逻辑与原设置页一致：仅首次进入拉取统计，删除/重置成功后刷新；确认弹窗保持独立。
 */
import { useEffect, useState } from 'react'
import { Trash2Icon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { DataRootSettings } from '@/components/settings/data-root-settings'
import { Section } from '@/components/settings/section'
import { formatBytes } from '@/lib/format'
import { useT } from '@/lib/i18n'
import { blockNativeContextMenu } from '@/lib/native-context-menu'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { getServices, type DataStats, type LocalDataCategory } from '@/services'
import { deleteLocalData, resetApplication } from '@/stores'

/** 删除数据类别 → 确认弹窗中文原文 key（渲染时经 t()，语言切换即时生效） */
const DATA_CATEGORY_LABELS: Record<LocalDataCategory, string> = {
  cache: '运行缓存（媒体/图片缓存）',
  chat: '聊天记录（消息、会话、合并转发存档与群管日志）',
  contacts: '联系人数据（手动好友、群与群成员；内置实例好友保留）',
}

/** 勾选初始值（每次复位用新对象，避免共享引用） */
function emptySelection(): Record<LocalDataCategory, boolean> {
  return { cache: false, chat: false, contacts: false }
}

/** 数据清理勾选项（原生 checkbox，避免为单个区块引入新组件依赖） */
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

export interface DataSettingsProps {
  /** 重置成功后通知外层关闭设置弹窗（未配置身份时由 App 层自动接管为向导） */
  onResetComplete?: () => void
}

export function DataSettings({ onResetComplete }: DataSettingsProps) {
  const t = useT()
  // 数据管理：统计（null = 读取中/失败）、勾选、弹窗与操作态
  const [stats, setStats] = useState<DataStats | null>(null)
  const [selected, setSelected] = useState<Record<LocalDataCategory, boolean>>(emptySelection)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [resetAcknowledged, setResetAcknowledged] = useState(false)
  const [busy, setBusy] = useState<'delete' | 'reset' | null>(null)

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
      toast('success', t('已删除所选数据'))
      setSelected(emptySelection())
      setDeleteOpen(false)
      await refreshStats()
    } catch (err) {
      console.error('[settings] 删除本地数据失败', err)
      toast('error', t('删除失败：{message}', { message: err instanceof Error ? err.message : String(err) }))
    } finally {
      setBusy(null)
    }
  }

  const handleReset = async (): Promise<void> => {
    if (!resetAcknowledged) return
    setBusy('reset')
    try {
      await resetApplication()
      toast('success', t('应用已重置'))
      setResetOpen(false)
      setSelected(emptySelection())
      setResetAcknowledged(false)
      await refreshStats()
      onResetComplete?.()
    } catch (err) {
      console.error('[settings] 重置应用失败', err)
      toast('error', t('重置失败：{message}', { message: err instanceof Error ? err.message : String(err) }))
    } finally {
      setBusy(null)
    }
  }

  const cacheMeta = stats
    ? t('{count} 项 · {size}', { count: stats.cache.entryCount, size: formatBytes(stats.cache.sizeBytes) })
    : t('读取中…')
  const chatMeta = stats
    ? t('{messages} 条消息 · {sessions} 个会话', {
        messages: stats.chat.messageCount,
        sessions: stats.chat.sessionCount,
      })
    : t('读取中…')
  const contactsMeta = stats
    ? t('{contacts} 位联系人 · {groups} 个群 · {members} 名群成员', {
        contacts: stats.contacts.contactCount,
        groups: stats.contacts.groupCount,
        members: stats.contacts.memberCount,
      })
    : t('读取中…')

  return (
    <div className="flex flex-col gap-4">
      <DataRootSettings />

      <Section title={t('数据管理')} description={t('选择需要删除的本地数据；删除后不可恢复（运行缓存仅清媒体/图片缓存）')}>
        <div className="flex flex-col gap-2">
          <DataOption
            checked={selected.cache}
            onChange={(checked) => setSelected((prev) => ({ ...prev, cache: checked }))}
            title={t('运行缓存')}
            description={t('媒体/图片缓存，不影响聊天记录与联系人')}
            meta={cacheMeta}
            disabled={busy !== null}
          />
          <DataOption
            checked={selected.chat}
            onChange={(checked) => setSelected((prev) => ({ ...prev, chat: checked }))}
            title={t('聊天记录')}
            description={t('全部实例的消息、会话、合并转发存档与群管日志')}
            meta={chatMeta}
            disabled={busy !== null}
          />
          <DataOption
            checked={selected.contacts}
            onChange={(checked) => setSelected((prev) => ({ ...prev, contacts: checked }))}
            title={t('联系人数据')}
            description={t('手动好友、群与群成员资料；内置实例好友保留，会话与历史保留')}
            meta={contactsMeta}
            disabled={busy !== null}
          />
          <div className="flex items-center justify-between gap-3 pt-1">
            <p className="text-xs text-muted-foreground">
              {selectedCategories.length > 0
                ? t('已选择 {count} 项', { count: selectedCategories.length })
                : t('勾选需要删除的数据')}
            </p>
            <Button
              variant="destructive"
              size="sm"
              disabled={selectedCategories.length === 0 || busy !== null}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2Icon data-icon="inline-start" />
              {t('删除选中数据')}
            </Button>
          </div>
        </div>

        <div className="mt-4 rounded-lg border border-destructive/30 p-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-destructive">{t('重置应用')}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t('清空全部本地数据与偏好（实例、虚拟身份、聊天记录、联系人、缓存与界面偏好），恢复到首次启动状态。')}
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
              {t('重置应用')}
            </Button>
          </div>
        </div>
      </Section>

      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (busy === null) setDeleteOpen(open)
        }}
      >
        <DialogContent showCloseButton={busy !== 'delete'} onContextMenu={blockNativeContextMenu}>
          <DialogHeader>
            <DialogTitle>{t('删除所选数据？')}</DialogTitle>
            <DialogDescription>{t('以下本地数据将被永久删除，且无法恢复：')}</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {selectedCategories.map((category) => (
              <li key={category}>{t(DATA_CATEGORY_LABELS[category])}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" disabled={busy === 'delete'} onClick={() => setDeleteOpen(false)}>
              {t('取消')}
            </Button>
            <Button variant="destructive" disabled={busy === 'delete'} onClick={() => void handleDelete()}>
              {busy === 'delete' ? t('正在删除…') : t('确认删除')}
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
        <DialogContent showCloseButton={busy !== 'reset'} onContextMenu={blockNativeContextMenu}>
          <DialogHeader>
            <DialogTitle>{t('重置应用？')}</DialogTitle>
            <DialogDescription>
              {t('此操作将永久清空全部本地数据与偏好，并恢复到首次启动状态（需要重新配置虚拟身份与实例）：')}
            </DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>{t('实例配置与虚拟身份')}</li>
            <li>{t('全部聊天记录与联系人数据')}</li>
            <li>{t('运行缓存与界面偏好（主题、输出模式）')}</li>
          </ul>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-destructive"
              checked={resetAcknowledged}
              disabled={busy === 'reset'}
              onChange={(e) => setResetAcknowledged(e.target.checked)}
            />
            {t('我已知晓此操作不可恢复')}
          </label>
          <DialogFooter>
            <Button variant="outline" disabled={busy === 'reset'} onClick={() => setResetOpen(false)}>
              {t('取消')}
            </Button>
            <Button
              variant="destructive"
              disabled={busy === 'reset' || !resetAcknowledged}
              onClick={() => void handleReset()}
            >
              {busy === 'reset' ? t('正在重置…') : t('确认重置')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
