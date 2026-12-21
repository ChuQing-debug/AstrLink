/**
 * 实例管理页：实例卡片列表 + 新建/编辑表单 + 删除确认 + 一键连接。
 * 校验规则见 InstanceFormDialog（远端强制 token、公网 ws 风险提示等）；删除失败（mock 种子实例不可删）toast 提示。
 * 2026-12-14：卡片「连接」成功不再跳转消息页（停留本页）；新增「一键连接」批量连接已启用实例。
 */
import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { LoaderCircleIcon, PlugZapIcon, PlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { InstanceCard } from '@/components/instances/instance-card'
import { InstanceFormDialog } from '@/components/instances/instance-form-dialog'
import { planConnectAll } from '@/lib/connect-all'
import { useT } from '@/lib/i18n'
import { blockNativeContextMenu } from '@/lib/native-context-menu'
import { resolveInstanceFriendDisplay } from '@/lib/session-display'
import { toast } from '@/lib/toast'
import { getServices } from '@/services'
import { removeInstance, useConnectionStore, useContactStore, useIdentityStore, useInstanceStore, useSessionStore } from '@/stores'
import type { InstanceConfig } from '@/types'
import type { AppView } from '@/components/layout/nav-rail'

export interface InstancesPageProps {
  /** 连接成功后跳转消息页 */
  onGoMessages: () => void
  onViewChange?: (view: AppView) => void
}

/** 连接抖动演示仅 mock 开发环境可用（生产构建不挂载 window.__astrlinkDemo，与 App.tsx 同口径） */
function demoFlapAvailable(): boolean {
  if (!import.meta.env.DEV) return false
  const connection = getServices().connection as unknown as { mockConnectionFlap?: unknown }
  return typeof connection.mockConnectionFlap === 'function'
}

export function InstancesPage({ onGoMessages }: InstancesPageProps) {
  const t = useT()
  const instances = useInstanceStore((s) => s.instances)
  const activeInstanceId = useInstanceStore((s) => s.activeInstanceId)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<InstanceConfig | null>(null)
  const [deleting, setDeleting] = useState<InstanceConfig | null>(null)
  /** 一键连接进行中（按钮转圈 + 防重复点击） */
  const [connectingAll, setConnectingAll] = useState(false)

  const openCreate = () => {
    setEditing(null)
    setFormOpen(true)
  }

  const openEdit = (cfg: InstanceConfig) => {
    setEditing(cfg)
    setFormOpen(true)
  }

  /**
   * 打开与 AstrBot 的主会话（身份拆分 V7 的明确入口）：
   * 主会话 peer = 虚拟身份（用户）；V8 起标题取该实例内置好友展示名（与聊天列表/联系人页同源，
   * 自定义昵称可覆盖实例资料），缺省回落实例 displayName/name。
   */
  const openBotChat = async (cfg: InstanceConfig) => {
    const identity = useIdentityStore.getState().identity
    if (!identity?.qqNumber) {
      toast('error', t('请先在设置中配置虚拟身份'))
      return
    }
    try {
      const fs = useContactStore.getState().friends
      const title = resolveInstanceFriendDisplay(cfg.id, fs, instances).name
      const session = await getServices().session.ensureSession(cfg.id, 'private', identity.qqNumber, title)
      await useSessionStore.getState().loadSessions(cfg.id)
      await useSessionStore.getState().openSession(session.id)
      onGoMessages()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('打开 AstrBot 会话失败'))
    }
  }

  const confirmDelete = async () => {
    if (!deleting) return
    try {
      await removeInstance(deleting.id)
      toast('success', t('实例「{name}」已删除', { name: deleting.name }))
    } catch (err) {
      // mock 种子实例不可删（服务层报错）；真实适配器级联删除会话/消息
      toast('error', err instanceof Error ? err.message : t('删除失败'))
    } finally {
      setDeleting(null)
    }
  }

  /**
   * 一键连接（2026-12-14 用户需求）：批量连接全部「已配置且启用」的实例。
   * - 未配置实例时按钮不可用（instances.length===0）；全部停用时提示无可用实例；
   * - 跳过已连接/连接中/重连中的实例，避免打断进行中的连接；
   * - 并行发起（真实适配器多连接并存；mock 为单连接世界，结果以最终状态为准）；
   * - 不自动跳转消息页（与卡片连接同口径），结束后按实际结果汇总 toast。
   */
  const connectAll = async () => {
    if (connectingAll) return
    const { enabled, pending } = planConnectAll(instances, useConnectionStore.getState().states)
    if (enabled.length === 0) {
      toast('info', t('没有已启用的实例'))
      return
    }
    if (pending.length === 0) {
      toast('info', t('全部实例均已连接'))
      return
    }
    // 活跃实例缺省锚定首个目标（徽标/联系人页默认归属）；已有活跃实例则不改变用户选择
    const activeId = useInstanceStore.getState().activeInstanceId
    if (!activeId || !instances.some((inst) => inst.id === activeId)) {
      useInstanceStore.getState().setActive(enabled[0].id)
    }
    setConnectingAll(true)
    try {
      const results = await Promise.allSettled(
        pending.map((cfg) => useConnectionStore.getState().connect(cfg.id)),
      )
      const failed = results.filter((r) => r.status === 'rejected').length
      const connected = enabled.filter(
        (cfg) => useConnectionStore.getState().states[cfg.id]?.status === 'connected',
      ).length
      if (failed === 0 && connected === enabled.length) {
        toast('success', t('已连接 {count} 个实例', { count: connected }))
      } else {
        toast('error', t('连接完成：成功 {ok} 个，失败 {fail} 个', { ok: connected, fail: failed }))
      }
    } finally {
      setConnectingAll(false)
    }
  }

  return (
    <div className="h-full min-w-0 flex-1 overflow-y-auto" onContextMenu={blockNativeContextMenu}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold">{t('实例管理')}</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t('每个实例对应一条与 AstrBot 的反向 WS 连接；多个实例可同时连接，会话聚合展示')}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              onClick={() => void connectAll()}
              disabled={instances.length === 0 || connectingAll}
            >
              {connectingAll ? (
                <LoaderCircleIcon className="animate-spin" data-icon="inline-start" />
              ) : (
                <PlugZapIcon data-icon="inline-start" />
              )}
              {connectingAll ? t('连接中…') : t('一键连接')}
            </Button>
            <Button onClick={openCreate}>
              <PlusIcon data-icon="inline-start" />
              {t('新建实例')}
            </Button>
          </div>
        </div>

        {instances.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-12 text-muted-foreground">
            <p className="text-sm">{t('还没有实例配置')}</p>
            <Button variant="outline" size="sm" onClick={openCreate}>
              {t('新建第一个实例')}
            </Button>
          </div>
        ) : (
          <motion.div
            className="flex flex-col gap-3"
            initial="hidden"
            animate="show"
            variants={{ show: { transition: { staggerChildren: 0.04 } } }}
          >
            <AnimatePresence initial={false}>
              {instances.map((cfg) => (
                <InstanceCard
                  key={cfg.id}
                  instance={cfg}
                  active={cfg.id === activeInstanceId}
                  onEdit={openEdit}
                  onDelete={setDeleting}
                  onOpenBotChat={(cfg) => void openBotChat(cfg)}
                />
              ))}
            </AnimatePresence>
          </motion.div>
        )}

        {demoFlapAvailable() ? (
          <p className="text-xs text-muted-foreground/70">
            {t('连接抖动演示：连接后于控制台执行')}
            <code className="mx-1 rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
              window.__astrlinkDemo.mockConnectionFlap()
            </code>
            {t('可观察重连态')}
          </p>
        ) : null}
      </div>

      <InstanceFormDialog open={formOpen} onOpenChange={setFormOpen} editing={editing} />

      {/* 删除确认 */}
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent className="sm:max-w-[380px]" onContextMenu={blockNativeContextMenu}>
          <DialogHeader>
            <DialogTitle>{t('删除实例')}</DialogTitle>
            <DialogDescription>
              {t('将删除实例「{name}」及其会话与消息记录，此操作不可恢复。', { name: deleting?.name ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              {t('取消')}
            </Button>
            <Button variant="destructive" onClick={() => void confirmDelete()}>
              {t('确认删除')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
