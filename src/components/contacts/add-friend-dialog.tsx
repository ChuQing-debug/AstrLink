/**
 * 添加/编辑好友对话框（M3a 最小 CRUD）：
 * - 新增态：昵称必填；备注可选（显示名口径 remark||nickname）；账号 ID 预填自动分配、可自定义，
 *   非法/保留值行内报错（VirtualIdField，S-1 红线），已占用（好友+群跨类查重）行内拦截；
 * - 编辑态（editTarget 非空）：预填昵称/备注/ID，账号 ID 锁定不可修改；成功后服务层联动
 *   会话标题刷新。契约 upsert 的"静默更新"分支仅经此编辑入口触发（新增态被占用拦截挡住）；
 * - 提交恒不传 avatarPath（契约保留原值，编辑不改头像）；
 * - 成功：contactStore.upsertFriend（服务层自动 ensure 私聊会话/联动标题）+ 按对话框实际
 *   instanceId 刷新聚合会话列表；失败 toast 原始错误信息（决策 #18）。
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
import { toast } from '@/lib/toast'
import { validateVirtualContactId } from '@/services/contacts'
import { useContactStore, useSessionStore } from '@/stores'
import type { Contact } from '@/types'
import {
  OCCUPIED_CONTACT_ID_MESSAGE,
  VirtualIdField,
  allocateContactId,
  occupiedIdsOf,
  reservedContactIds,
} from './virtual-id-field'

export interface AddFriendDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 目标实例（新增态=活跃实例或首个实例；编辑态=editTarget.instanceId，由父层决定） */
  instanceId: string
  /** 目标实例名（描述文案展示） */
  instanceName: string
  /** 编辑目标；null/缺省 = 新增态 */
  editTarget?: Contact | null
}

export function AddFriendDialog({ open, onOpenChange, instanceId, instanceName, editTarget }: AddFriendDialogProps) {
  const editing = editTarget ?? null
  const [nickname, setNickname] = useState('')
  const [remark, setRemark] = useState('')
  const [userId, setUserId] = useState('')
  const [nicknameError, setNicknameError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  /** 打开时重置表单：编辑态预填原值（ID 锁定）；新增态预填自动分配的账号 ID（好友+群全库查重口径） */
  useEffect(() => {
    if (!open) return
    setNicknameError(null)
    if (editing) {
      setNickname(editing.nickname)
      setRemark(editing.remark)
      setUserId(editing.userId)
    } else {
      const occupied = occupiedIdsOf(instanceId, useContactStore.getState().friends, useContactStore.getState().groups)
      setUserId(allocateContactId((id) => occupied.has(id)))
      setNickname('')
      setRemark('')
    }
  }, [open, instanceId, editing])

  /** 判重注入：好友+群全库口径（重新生成避开已占用 ID；新增态占用拦截亦用同一判据） */
  const isTaken = (id: string): boolean => {
    const { friends, groups } = useContactStore.getState()
    return (
      friends.some((f) => f.instanceId === instanceId && f.userId === id) ||
      groups.some((g) => g.instanceId === instanceId && g.groupId === id)
    )
  }

  /**
   * 行内错误（实时）：validateVirtualContactId（形态 + 保留值）优先；
   * 通过且【新增态】且 isTaken 命中 → 占用拦截（编辑态自身即目标，不做占用检查）。
   */
  const idError = userId
    ? validateVirtualContactId(userId, reservedContactIds()) ??
      (!editing && isTaken(userId) ? OCCUPIED_CONTACT_ID_MESSAGE : null)
    : null

  const save = async () => {
    const name = nickname.trim()
    if (!name) {
      setNicknameError('昵称不能为空')
      return
    }
    // 提交前统一校验（含清空 ID 字段的场景；行内错误仅对非空输入实时提示）
    const invalid = validateVirtualContactId(userId, reservedContactIds())
    if (invalid) {
      toast('error', invalid)
      return
    }
    // save 内二次占用判据兜底（防 render→click 间隙 store 变化的竞态；编辑态自身即目标不检查）
    if (!editing && isTaken(userId)) {
      toast('error', OCCUPIED_CONTACT_ID_MESSAGE)
      return
    }
    setSaving(true)
    try {
      // 恒不传 avatarPath：契约语义下缺省保留原值（新增无头像、编辑不清空）
      const saved = await useContactStore.getState().upsertFriend(instanceId, {
        userId,
        nickname: name,
        remark: remark.trim(),
      })
      // 服务层已自动 ensure 私聊会话/联动标题刷新：按对话框实际 instanceId 刷新聚合会话列表
      await useSessionStore.getState().loadSessions(instanceId)
      toast('success', editing ? `好友「${saved.remark || saved.nickname}」资料已保存` : `好友「${saved.remark || saved.nickname}」已添加`)
      onOpenChange(false)
    } catch (err) {
      toast('error', err instanceof Error ? err.message : '保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  const editDisplayName = editing ? editing.remark || editing.nickname : ''

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{editing ? '编辑好友' : '添加好友'}</DialogTitle>
          <DialogDescription>
            {editing
              ? `修改实例「${instanceName}」中好友「${editDisplayName}」的昵称与备注；账号 ID 不可修改`
              : `将添加到实例「${instanceName}」；添加后自动建立私聊会话`}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="friend-nickname">昵称</Label>
            <Input
              id="friend-nickname"
              placeholder="好友昵称"
              maxLength={30}
              value={nickname}
              onChange={(e) => {
                setNickname(e.target.value)
                setNicknameError(null)
              }}
              aria-invalid={nicknameError !== null}
            />
            {nicknameError ? (
              <p className="text-xs text-status-error" role="alert">
                {nicknameError}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="friend-remark">备注（可选）</Label>
            <Input
              id="friend-remark"
              placeholder="备注名（列表与会话优先显示）"
              maxLength={30}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
            />
          </div>
          <VirtualIdField
            htmlId="friend-user-id"
            label="账号 ID"
            value={userId}
            onChange={setUserId}
            isTaken={isTaken}
            error={idError}
            disabled={editing !== null}
            showRegenerate={editing === null}
            hint={editing ? '账号 ID 不可修改' : undefined}
          />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            取消
          </Button>
          {/* 行内错误（非法/保留/占用）时禁用提交：与红框提示一致，避免依赖提交时拦截 */}
          <Button onClick={() => void save()} disabled={saving || idError !== null}>
            {saving ? (editing ? '保存中…' : '添加中…') : editing ? '保存' : '添加'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
