/**
 * 设置弹窗「数据」栏：数据根目录模块（数据管理上方，0.5.7）。
 *
 * 职责与流程：
 * - 展示当前数据根目录（默认 = App 配置目录；自定义 = 指针文件覆盖）；
 * - 修改路径：原生目录选择器 → 确认弹窗 → 关闭数据库连接（WAL 一致性）→ 后端复制迁移
 *   → 自动重启（用户拍板：迁移现有数据 + 自动重启）；
 * - 恢复默认：同流程反向（复制回默认目录 + 删除指针）；
 * - 迁移失败时数据仍在原目录（指针原子写入，失败不生效），但连接已关闭 → 必须重启恢复，
 *   报错提示后延迟自动重启；
 * - mock（纯浏览器）环境不渲染本模块（数据目录是桌面端概念）。
 */
import { useEffect, useState } from 'react'
import { FolderOpenIcon, TriangleAlertIcon } from 'lucide-react'
import { open as openDirectoryPicker } from '@tauri-apps/plugin-dialog'
import { relaunch } from '@tauri-apps/plugin-process'

import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Section } from '@/components/settings/section'
import { useT, t as translate } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { getServices } from '@/services'
import { useConnectionStore } from '@/stores'
import {
  changeDataDir,
  getDataDirInfo,
  resetDataDir,
  type DataDirInfo,
} from '@/services/adapters/tauri/datadir'

/** 是否桌面端运行时（mock 环境整个模块不渲染） */
function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** 迁移失败后的自动重启延迟（让 toast 可读） */
const FAILURE_RELAUNCH_DELAY_MS = 3000
/** 断开 WebSocket 后等待在途事件排空的缓冲时间 */
const WS_DRAIN_DELAY_MS = 350

/** 关库前先断开所有活跃连接，避免迁移窗口期内消息写入已关闭的数据库 */
async function disconnectAllAndCloseDb(): Promise<void> {
  const connStore = useConnectionStore.getState()
  const activeIds = Object.values(connStore.states)
    .filter((s) => s.status === 'connected' || s.status === 'connecting' || s.status === 'reconnecting')
    .map((s) => s.instanceId)
  for (const id of activeIds) {
    connStore.disconnect(id)
  }
  if (activeIds.length > 0) {
    await new Promise((resolve) => setTimeout(resolve, WS_DRAIN_DELAY_MS))
  }
  await getServices().data.close()
  // Rust 动态后端持有同一数据库的独立连接池与本地 HTTP 服务：迁移前先停 HTTP 并关闭其连接池，
  // 避免复制 astrlink.db + WAL 期间仍有动态写入导致副本不一致（迁移后前端必然重启）。
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('dynamic_shutdown_for_migration')
  } catch (err) {
    console.warn('[settings] 静默动态后端失败（继续迁移）', err)
  }
}

/** 失败后自动重启（数据库连接已关闭，留在原地只会持续报错） */
async function relaunchAfterFailure(message: string): Promise<void> {
  toast('error', message)
  toast('info', translate('应用即将重启以恢复数据连接…'))
  await new Promise((resolve) => setTimeout(resolve, FAILURE_RELAUNCH_DELAY_MS))
  await relaunch()
}

export function DataRootSettings() {
  const t = useT()
  const [info, setInfo] = useState<DataDirInfo | null>(null)
  const [busy, setBusy] = useState<'change' | 'reset' | null>(null)
  /** 待确认的新目录（目录选择器返回后进入确认弹窗） */
  const [pendingRoot, setPendingRoot] = useState<string | null>(null)
  const [resetOpen, setResetOpen] = useState(false)

  useEffect(() => {
    if (!isTauriRuntime()) return
    void getDataDirInfo().then(setInfo).catch((err: unknown) => {
      console.warn('[settings] 读取数据目录信息失败', err)
    })
  }, [])

  if (!isTauriRuntime()) return null

  /** 修改路径：目录选择器 → 确认弹窗 */
  const handlePick = async (): Promise<void> => {
    const picked = await openDirectoryPicker({ directory: true, title: t('选择新的数据根目录') })
    if (typeof picked !== 'string' || picked.length === 0) return
    setPendingRoot(picked)
  }

  /** 确认迁移：关库 → 后端复制迁移 → 自动重启 */
  const handleChange = async (): Promise<void> => {
    if (!pendingRoot) return
    setBusy('change')
    try {
      // 先断连并关库再迁移：避免在途消息写入且保证 WAL 伴生文件处于一致状态
      await disconnectAllAndCloseDb()
      await changeDataDir(pendingRoot)
      toast('success', t('数据根目录已修改，正在重启应用…'))
      await relaunch()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[settings] 修改数据根目录失败', err)
      await relaunchAfterFailure(t('修改失败：{message}', { message }))
    }
  }

  /** 确认恢复默认：关库 → 复制回默认目录 → 自动重启 */
  const handleReset = async (): Promise<void> => {
    setBusy('reset')
    try {
      await disconnectAllAndCloseDb()
      await resetDataDir()
      toast('success', t('数据目录已恢复默认，正在重启应用…'))
      await relaunch()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[settings] 恢复默认数据目录失败', err)
      await relaunchAfterFailure(t('恢复失败：{message}', { message }))
    }
  }

  return (
    <>
      <Section
        title={t('数据根目录')}
        description={t('聊天记录、联系人、实例配置等全部本地数据的存放位置')}
      >
        <div className="flex flex-col gap-2">
          {info?.unavailable ? (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div>
                <p className="text-xs text-destructive">{info.unavailable}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t('回退期间的数据保存在独立回退库；点「恢复默认路径」可把它转为默认数据。若要改到新目录，只能选择不含数据库的空目录。')}
                </p>
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">{t('当前路径')}</span>
                {info ? (
                  <Badge variant={info.isDefault ? 'secondary' : 'default'}>
                    {info.isDefault ? t('默认') : t('自定义')}
                  </Badge>
                ) : null}
              </div>
              <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                {info ? info.root : t('读取中…')}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              {info && (!info.isDefault || info.unavailable) ? (
                <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => setResetOpen(true)}>
                  {info.unavailable ? t('恢复默认路径（使用回退数据）') : t('恢复默认路径')}
                </Button>
              ) : null}
              <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void handlePick()}>
                <FolderOpenIcon data-icon="inline-start" />
                {busy === 'change' ? t('正在迁移数据…') : t('修改路径')}
              </Button>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            {t('修改路径会把现有数据复制到新目录并自动重启应用；原目录数据保留作备份，可自行删除。')}
          </p>
        </div>
      </Section>

      <Dialog
        open={pendingRoot !== null}
        onOpenChange={(open) => {
          if (busy === null && !open) setPendingRoot(null)
        }}
      >
        <DialogContent showCloseButton={busy !== 'change'}>
          <DialogHeader>
            <DialogTitle>{t('修改数据根目录？')}</DialogTitle>
            <DialogDescription>
              {t('将把全部现有数据复制到新目录，并在完成后自动重启应用：')}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">{t('新路径：')}</p>
            <p className="mt-1 break-all font-mono text-xs">{pendingRoot}</p>
          </div>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>{t('现有数据（聊天记录、联系人、实例配置等）将复制到新目录')}</li>
            <li>{t('原目录数据保留作备份，可自行删除')}</li>
            <li>{t('若新目录已有同名数据文件，将自动改名为备份保留')}</li>
            <li>{t('应用将自动重启以生效')}</li>
          </ul>
          <DialogFooter>
            <Button variant="outline" disabled={busy === 'change'} onClick={() => setPendingRoot(null)}>
              {t('取消')}
            </Button>
            <Button disabled={busy === 'change'} onClick={() => void handleChange()}>
              {busy === 'change' ? t('正在迁移数据…') : t('确认修改并重启')}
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
            <DialogTitle>{t('恢复默认数据目录？')}</DialogTitle>
            <DialogDescription>
              {info?.unavailable
                ? t('将把当前回退库的数据转为默认数据目录并移除自定义目录配置，然后自动重启应用：')
                : t('将把全部数据复制回默认目录并自动重启应用：')}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">{t('默认路径：')}</p>
            <p className="mt-1 break-all font-mono text-xs">{info?.defaultRoot ?? ''}</p>
          </div>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {info?.unavailable ? (
              <>
                <li>{t('回退库数据将成为默认数据目录的数据')}</li>
                <li>{t('原自定义目录及其中的数据不受影响')}</li>
                <li>{t('将移除自定义数据目录配置（原目录恢复后不再自动切回）')}</li>
              </>
            ) : (
              <>
                <li>{t('自定义目录中的数据将复制回默认目录')}</li>
                <li>{t('自定义目录数据保留作备份，可自行删除')}</li>
                <li>{t('应用将自动重启以生效')}</li>
              </>
            )}
          </ul>
          <DialogFooter>
            <Button variant="outline" disabled={busy === 'reset'} onClick={() => setResetOpen(false)}>
              {t('取消')}
            </Button>
            <Button disabled={busy === 'reset'} onClick={() => void handleReset()}>
              {busy === 'reset' ? t('正在恢复默认目录…') : t('确认恢复并重启')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
