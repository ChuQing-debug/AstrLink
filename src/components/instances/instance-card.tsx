/**
 * 实例卡片：名称 / wsUrl / 连接状态徽标 / 启停 switch / 连接-断开 / 测试连接 / 编辑 / 删除。
 * 连接状态经 connectionStore 镜像（states[instanceId]）。
 */
import { useState } from 'react'
import { motion } from 'motion/react'
import { LoaderCircleIcon, MessageSquareIcon, PencilIcon, PlugZapIcon, Trash2Icon, UnplugIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { ConnectionBadge } from '@/components/common/connection-badge'
import { useT, type TranslateVars } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { saveInstance, useConnectionStore, useInstanceStore } from '@/stores'
import type { InstanceConfig } from '@/types'

export interface InstanceCardProps {
  instance: InstanceConfig
  /** 是否为活跃实例 */
  active: boolean
  /** 编辑（父层打开表单） */
  onEdit: (cfg: InstanceConfig) => void
  /** 删除（父层打开确认框） */
  onDelete: (cfg: InstanceConfig) => void
  /** 打开与 AstrBot 的主会话（「聊天」按钮入口，父层 ensure + 导航） */
  onOpenBotChat: (cfg: InstanceConfig) => void
}

export function InstanceCard({ instance, active, onEdit, onDelete, onOpenBotChat }: InstanceCardProps) {
  const t = useT()
  const connectionState = useConnectionStore((s) => s.states[instance.id])
  const [connecting, setConnecting] = useState(false)

  const status = connectionState?.status
  const busy = status === 'connected' || status === 'connecting' || status === 'reconnecting'

  const handleToggleEnabled = (checked: boolean) => {
    // V8：实例保存会同步内置好友默认资料（dirty 条目豁免），统一经 saveInstance 编排刷新联系人镜像
    void saveInstance({ ...instance, enabled: checked })
      .then(() =>
        toast(
          'info',
          checked
            ? t('实例「{name}」已启用', { name: instance.name })
            : t('实例「{name}」已停用', { name: instance.name }),
        ),
      )
      .catch((err: unknown) => toast('error', err instanceof Error ? err.message : t('操作失败')))
  }

  const handleConnect = async () => {
    if (busy) {
      useConnectionStore.getState().disconnect(instance.id)
      return
    }
    setConnecting(true)
    try {
      // 标记活跃实例（徽标展示）；连接成功后由 stores 接线自动把该实例会话合并进聚合列表
      useInstanceStore.getState().setActive(instance.id)
      await useConnectionStore.getState().connect(instance.id)
      toast('success', t('已连接「{name}」', { name: instance.name }))
      // 2026-12-14 用户拍板：连接成功后不再自动跳转消息页——停留在实例管理页，
      // 需要进聊天时点「聊天」按钮（onOpenBotChat）显式进入。
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('连接失败'))
    } finally {
      setConnecting(false)
    }
  }

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      whileHover={{ y: -2 }}
      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
      className={cn(
        'flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs transition-colors duration-150 hover:border-ring/50 hover:shadow-sm motion-reduce:transition-none',
        active && 'ring-1 ring-primary/40',
      )}
    >
      {/* 名称行 */}
      <div className="flex items-center gap-2">
        <h3 className="min-w-0 truncate text-sm font-medium">{instance.name}</h3>
        {active ? <Badge variant="secondary" className="shrink-0">{t('活跃')}</Badge> : null}
        <div className="ml-auto shrink-0">
          <ConnectionBadge state={connectionState} compact />
        </div>
      </div>

      {/* 地址与元信息 */}
      <div className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
        <span className="truncate font-mono">{instance.wsUrl}</span>
        <span>
          {t('心跳 {seconds}s · token {status}', {
            seconds: instance.heartbeatIntervalSec,
            status: instance.accessToken ? t('已配置') : t('未配置'),
          })}
          {errorHint(connectionState, t)}
        </span>
      </div>

      {/* 操作行 */}
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Switch checked={instance.enabled} size="sm" onCheckedChange={handleToggleEnabled} />
          {t('启用')}
        </label>
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant={busy ? 'outline' : 'default'}
            onClick={() => void handleConnect()}
            disabled={connecting || !instance.enabled}
          >
            {connecting ? (
              <LoaderCircleIcon className="animate-spin" data-icon="inline-start" />
            ) : busy ? (
              <UnplugIcon data-icon="inline-start" />
            ) : (
              <PlugZapIcon data-icon="inline-start" />
            )}
            {busy ? t('断开') : t('连接')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onOpenBotChat(instance)} aria-label={t('与 {name} 的 AstrBot 聊天', { name: instance.name })}>
            <MessageSquareIcon />
            {t('聊天')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onEdit(instance)} aria-label={t('编辑 {name}', { name: instance.name })}>
            <PencilIcon />
            {t('编辑')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-status-error hover:text-status-error"
            onClick={() => onDelete(instance)}
            aria-label={t('删除 {name}', { name: instance.name })}
          >
            <Trash2Icon />
            {t('删除')}
          </Button>
        </div>
      </div>
    </motion.div>
  )
}

/** 错误态附加说明（仅 error 时展示原因，截断；reason 文案来自服务层，阶段 3 再统一处理） */
function errorHint(
  state: { status: string; message?: string; attempt?: number } | undefined,
  t: (key: string, vars?: TranslateVars) => string,
): string {
  if (state?.status === 'error' && state.message) return ` · ${state.message}`
  if (state?.status === 'reconnecting' && state.attempt) {
    return ` · ${t('重连第 {count} 次', { count: state.attempt })}`
  }
  return ''
}
