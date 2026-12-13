/**
 * 添加/编辑好友对话框（M3a 最小 CRUD；INC-2：bind 机制退役——实例 persona 条目展示改为直接
 * 跟随实例资料（resolveSessionDisplay / resolveInstancePersonaDisplay 统一口径），本对话框
 * 回归纯手动录入口径，历史非 bind 行为逐字节保留）：
 * - 新增态：昵称必填；备注可选（显示名口径 remark||nickname）；账号 ID 预填自动分配、可自定义，
 *   非法/保留值行内报错（VirtualIdField，S-1 红线），已占用（好友+群跨类查重）行内拦截；
 * - 编辑态（editTarget 非空）：预填昵称/备注/ID/头像，账号 ID 锁定不可修改；成功后服务层联动
 *   会话标题刷新。契约 upsert 的"静默更新"分支仅经此编辑入口触发（新增态被占用拦截挡住）；
 * - 头像行恒渲染（新增/编辑全开放，用户拍板 2026-11-22：对话框整体双态开放）。
 *   预填分档：新增态=空（M3a 语义，用户自选）；编辑态=editTarget.avatarPath，可更换/移除。
 *   提交 avatarPath 统一三态：偏差态（设值/移除）传终态（string=设置/null=清除），未动不传
 *   （undefined=保留原值）；
 * - 成功：contactStore.upsertFriend（服务层自动 ensure 私聊会话/联动标题）+ 按对话框实际
 *   instanceId 刷新聚合会话列表；失败 toast 原始错误信息（决策 #18）。
 */
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { InitialAvatar } from '@/components/common/initial-avatar'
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
import { readImageAsDataUrl } from '@/lib/image-file'
import { validateVirtualContactId } from '@/services/contacts'
import { useContactStore, useSessionStore } from '@/stores'
import type { Contact } from '@/types'
import {
  VirtualIdField,
  allocateContactId,
  occupiedContactIdMessage,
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

export function AddFriendDialog({
  open,
  onOpenChange,
  instanceId,
  instanceName,
  editTarget,
}: AddFriendDialogProps) {
  const t = useT()
  const editing = editTarget ?? null
  /**
   * V8：内置实例好友编辑（origin='instance'，userId='10000'）——ID 为系统保留值、条目由实例
   * 绑定管理，跳过保留值/占用校验（服务层 updateInstanceFriend 只更新既有绑定行）。
   */
  const builtinEditing = editing?.origin === 'instance'
  const [nickname, setNickname] = useState('')
  const [remark, setRemark] = useState('')
  const [userId, setUserId] = useState('')
  /** 头像当前值（头像行恒渲染；null=无头像即首字母占位） */
  const [avatar, setAvatar] = useState<string | null>(null)
  /** 打开时捕获的预填基线（头像）：提交时据此判定偏差态（未动不传，保留原值语义） */
  const [prefillAvatar, setPrefillAvatar] = useState<string | null>(null)
  const [nicknameError, setNicknameError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  /**
   * 打开时重置表单：编辑态预填原值（ID 锁定；头像预填 editTarget.avatarPath 可更换/移除）；
   * 新增态预填自动分配的账号 ID（好友+群全库查重口径），昵称/头像预填为空（M3a 语义，用户自选）。
   * 好友/群镜像经 getState() 现读（惯例同 save 内用法），不把 store 状态引入依赖——后台镜像
   * 更新不重置打开中的表单。
   */
  useEffect(() => {
    if (!open) return
    setNicknameError(null)
    if (editing) {
      setNickname(editing.nickname)
      setRemark(editing.remark)
      setUserId(editing.userId)
      // 编辑态：头像预填 editTarget.avatarPath，可更换/移除（移除=清除语义）
      const prefillAvatar = editing.avatarPath ?? null
      setAvatar(prefillAvatar)
      setPrefillAvatar(prefillAvatar)
    } else {
      const occupied = occupiedIdsOf(instanceId, useContactStore.getState().friends, useContactStore.getState().groups)
      setUserId(allocateContactId((id) => occupied.has(id)))
      setRemark('')
      setNickname('')
      setAvatar(null)
      setPrefillAvatar(null)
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
   * 内置实例好友编辑：ID 为绑定保留值，恒不报错（服务层按内置条目路径更新）。
   */
  const idError = builtinEditing
    ? null
    : userId
      ? validateVirtualContactId(userId, reservedContactIds()) ??
        (!editing && isTaken(userId) ? occupiedContactIdMessage(t) : null)
      : null

  /** 头像选择（惯例对齐实例表单：仅 image/*、≤ 2MB，失败 toast 原始信息） */
  const handlePickAvatar = (file: File | undefined) => {
    if (!file) return
    readImageAsDataUrl(file)
      .then((dataUrl) => setAvatar(dataUrl))
      .catch((err: unknown) => toast('error', err instanceof Error ? err.message : t('读取图片失败，请重试')))
  }

  const save = async () => {
    const name = nickname.trim()
    if (!name) {
      setNicknameError(t('昵称不能为空'))
      return
    }
    // 提交前统一校验（含清空 ID 字段的场景；行内错误仅对非空输入实时提示）。
    // 内置实例好友编辑跳过校验（ID 为绑定保留值，服务层只更新既有 origin='instance' 行）
    if (!builtinEditing) {
      const invalid = validateVirtualContactId(userId, reservedContactIds())
      if (invalid) {
        toast('error', invalid)
        return
      }
      // save 内二次占用判据兜底（防 render→click 间隙 store 变化的竞态；编辑态自身即目标不检查）
      if (!editing && isTaken(userId)) {
        toast('error', occupiedContactIdMessage(t))
        return
      }
    }
    setSaving(true)
    try {
      // 头像提交统一三态：偏差态（设值/移除）传终态——string=设置、null=清除（编辑态移除即
      // 契约"清空"语义）；未动不传（undefined=保留原值 / 新增无头像）。
      const avatarInput: string | null | undefined = avatar !== prefillAvatar ? avatar : undefined
      const saved = await useContactStore.getState().upsertFriend(instanceId, {
        userId,
        nickname: name,
        remark: remark.trim(),
        ...(avatarInput !== undefined ? { avatarPath: avatarInput } : {}),
      })
      // 服务层已自动 ensure 私聊会话/联动标题刷新：按对话框实际 instanceId 刷新聚合会话列表
      await useSessionStore.getState().loadSessions(instanceId)
      toast(
        'success',
        editing
          ? t('好友「{name}」资料已保存', { name: saved.remark || saved.nickname })
          : t('好友「{name}」已添加', { name: saved.remark || saved.nickname }),
      )
      onOpenChange(false)
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('保存失败，请重试'))
    } finally {
      setSaving(false)
    }
  }

  const editDisplayName = editing ? editing.remark || editing.nickname : ''
  // 头像行说明文案分档：编辑态提示移除即清空；新增态中性（可设置）
  const avatarHint = editing
    ? t('可更换或移除头像；移除后即清空（≤ 2MB）')
    : t('可设置头像（≤ 2MB）')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{editing ? t('编辑好友') : t('添加好友')}</DialogTitle>
          <DialogDescription>
            {editing
              ? t('修改实例「{instance}」中好友「{name}」的昵称与备注；账号 ID 不可修改', {
                  instance: instanceName,
                  name: editDisplayName,
                })
              : t('将添加到实例「{instance}」；添加后自动建立私聊会话', { instance: instanceName })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="friend-nickname">{t('昵称')}</Label>
            <Input
              id="friend-nickname"
              placeholder={t('好友昵称')}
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
          {/* 头像行（恒渲染，新增/编辑全开放——用户拍板对话框整体双态开放）：
              预览与联系人行同族（InitialAvatar，无头像首字母占位、色相锚账号 ID 与保存后行呈现一致）；
              预填分档见文件头（新增=空 / 编辑=原头像），可更换或移除 */}
          <div className="flex flex-col gap-1.5">
            <Label>{t('头像')}</Label>
            <div className="flex items-center gap-3">
              <InitialAvatar
                name={nickname.trim() || '?'}
                src={avatar ?? undefined}
                hueSeed={userId || undefined}
                className="size-10 shrink-0"
              />
              <div className="flex items-center gap-1.5">
                <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                  {t('选择头像')}
                </Button>
                {avatar ? (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setAvatar(null)}>
                    {t('移除')}
                  </Button>
                ) : null}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                className="hidden"
                onChange={(e) => {
                  handlePickAvatar(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
            </div>
            <p className="text-xs text-muted-foreground">{avatarHint}</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="friend-remark">{t('备注（可选）')}</Label>
            <Input
              id="friend-remark"
              placeholder={t('备注名（列表与会话优先显示）')}
              maxLength={30}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
            />
          </div>
          <VirtualIdField
            htmlId="friend-user-id"
            label={t('账号 ID')}
            value={userId}
            onChange={setUserId}
            isTaken={isTaken}
            error={idError}
            disabled={editing !== null}
            showRegenerate={editing === null}
            hint={editing ? t('账号 ID 不可修改') : undefined}
          />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('取消')}
          </Button>
          {/* 行内错误（非法/保留/占用）时禁用提交：与红框提示一致，避免依赖提交时拦截 */}
          <Button onClick={() => void save()} disabled={saving || idError !== null}>
            {saving ? (editing ? t('保存中…') : t('添加中…')) : editing ? t('保存') : t('添加')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
