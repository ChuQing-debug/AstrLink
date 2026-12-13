/**
 * 创建群聊对话框（M3a 最小 CRUD）：
 * - 群名必填；群号预填自动分配、可自定义，非法/保留值行内报错（VirtualIdField，S-1 红线）；
 * - 成功：contactStore.upsertGroup（M3a 群不建会话，决策 #22）→ 群列表即时刷新；
 *   拉人放到建群后的群详情「添加成员」里做，避免对话框过重；
 * - 失败 toast 原始错误信息（决策 #18）。
 */
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { validateVirtualContactId } from '@/services/contacts'
import { useContactStore } from '@/stores'
import {
  VirtualIdField,
  allocateContactId,
  occupiedContactIdMessage,
  occupiedIdsOf,
  reservedContactIds,
} from './virtual-id-field'

export interface AddGroupDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 目标实例（群归属实例；取活跃实例或首个实例，由父层决定） */
  instanceId: string
  /** 目标实例名（描述文案展示） */
  instanceName: string
}

export function AddGroupDialog({ open, onOpenChange, instanceId, instanceName }: AddGroupDialogProps) {
  const t = useT()
  const [name, setName] = useState('')
  const [groupId, setGroupId] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  /** 打开时重置表单并预填自动分配的群号（好友+群全库查重口径） */
  useEffect(() => {
    if (!open) return
    const occupied = occupiedIdsOf(instanceId, useContactStore.getState().friends, useContactStore.getState().groups)
    setGroupId(allocateContactId((id) => occupied.has(id)))
    setName('')
    setNameError(null)
  }, [open, instanceId])

  /** 判重注入：好友+群全库口径（重新生成时避开当前已占用 ID；占用拦截亦用同一判据） */
  const isTaken = (id: string): boolean => {
    const { friends, groups } = useContactStore.getState()
    return (
      friends.some((f) => f.instanceId === instanceId && f.userId === id) ||
      groups.some((g) => g.instanceId === instanceId && g.groupId === id)
    )
  }

  /** 行内错误（实时）：validateVirtualContactId（形态 + 保留值）优先；通过且 isTaken（好友+群跨类查重）命中 → 占用拦截 */
  const idError = groupId
    ? validateVirtualContactId(groupId, reservedContactIds()) ??
      (isTaken(groupId) ? occupiedContactIdMessage(t) : null)
    : null

  const save = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      setNameError(t('群名称不能为空'))
      return
    }
    // 提交前统一校验（含清空群号字段的场景；行内错误仅对非空输入实时提示）
    const invalid = validateVirtualContactId(groupId, reservedContactIds())
    if (invalid) {
      toast('error', invalid)
      return
    }
    // save 内二次占用判据兜底（防 render→click 间隙 store 变化的竞态）
    if (isTaken(groupId)) {
      toast('error', occupiedContactIdMessage(t))
      return
    }
    setSaving(true)
    try {
      const saved = await useContactStore.getState().upsertGroup(instanceId, { groupId, name: trimmed })
      toast('success', t('群聊「{name}」已创建，可在群详情中添加成员', { name: saved.name }))
      onOpenChange(false)
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('创建失败，请重试'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{t('创建群聊')}</DialogTitle>
          <DialogDescription>
            {t('将创建到实例「{instance}」；创建后在群详情中添加成员', { instance: instanceName })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="group-name">{t('群名称')}</Label>
            <Input
              id="group-name"
              placeholder={t('群聊名称')}
              maxLength={30}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setNameError(null)
              }}
              aria-invalid={nameError !== null}
            />
            {nameError ? (
              <p className="text-xs text-status-error" role="alert">
                {nameError}
              </p>
            ) : null}
          </div>
          <VirtualIdField
            htmlId="group-id"
            label={t('群号')}
            value={groupId}
            onChange={setGroupId}
            isTaken={isTaken}
            error={idError}
          />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('取消')}
          </Button>
          {/* 行内错误（非法/保留/占用）时禁用提交：与红框提示一致，避免依赖提交时拦截 */}
          <Button onClick={() => void save()} disabled={saving || idError !== null}>
            {saving ? t('创建中…') : t('创建')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
