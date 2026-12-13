/**
 * 实例管理页：实例卡片列表 + 新建/编辑表单 + 删除确认。
 * 校验规则见 InstanceFormDialog（远端强制 token、公网 ws 风险提示等）；删除失败（mock 种子实例不可删）toast 提示。
 */
import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { PlusIcon } from 'lucide-react'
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
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { getServices } from '@/services'
import { removeInstance, useContactStore, useIdentityStore, useInstanceStore, useSessionStore } from '@/stores'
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
      const builtin = useContactStore
        .getState()
        .friends.find((f) => f.instanceId === cfg.id && f.origin === 'instance')
      const title =
        builtin?.remark.trim() ||
        builtin?.nickname.trim() ||
        cfg.displayName?.trim() ||
        cfg.name.trim() ||
        'AstrBot'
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

  return (
    <div className="h-full min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold">{t('实例管理')}</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t('每个实例对应一条与 AstrBot 的反向 WS 连接；多个实例可同时连接，会话聚合展示')}
            </p>
          </div>
          <Button onClick={openCreate}>
            <PlusIcon data-icon="inline-start" />
            {t('新建实例')}
          </Button>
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
        <DialogContent className="sm:max-w-[380px]">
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
