/**
 * 编辑群聊对话框（INC-3 v0.4.0，先例 add-friend-dialog 编辑态 + add-group-dialog）：
 * - 群名必填（trim 非空，行内报错）；群号只读展示锁定（仅展示不可修改，编辑态锁定惯例同好友）；
 * - 头像行恒渲染：预填 group.avatarPath，可更换/移除（复用 readImageAsDataUrl：仅 image/*、
 *   ≤ 2MB、中文错误提示，失败 toast 原始信息——惯例对齐 add-friend-dialog 头像行）；
 * - 提交 avatarPath 三态：偏差态（设值/移除）传终态——string=设置、null=清除；未动不传
 *   （undefined=保留原值，改群名不清群头像）；
 * - 成功：contactStore.upsertGroup（服务层幂等 ensure 群会话 + 群名变更 syncSessionTitle 联动；
 *   store 内部 loadContacts(instanceId) 重拉联系人镜像，群行/群详情即时跟随）+ 按群所在实例
 *   刷新聚合会话列表（会话标题即时联动，惯例同 add-friend-dialog）；
 * - 失败 toast 原始错误信息（决策 #18）。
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
import { toast } from '@/lib/toast'
import { useT } from '@/lib/i18n'
import { readImageAsDataUrl } from '@/lib/image-file'
import { useContactStore, useSessionStore } from '@/stores'
import type { Group } from '@/types'

export interface EditGroupDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 编辑目标群（群号/归属实例锁定，只改群名与头像） */
  group: Group
}

export function EditGroupDialog({ open, onOpenChange, group }: EditGroupDialogProps) {
  const t = useT()
  const [name, setName] = useState('')
  /** 头像当前值（null=无头像即首字母占位） */
  const [avatar, setAvatar] = useState<string | null>(null)
  /** 打开时捕获的预填基线（头像）：提交时据此判定偏差态（未动不传，保留原值语义） */
  const [prefillAvatar, setPrefillAvatar] = useState<string | null>(null)
  const [nameError, setNameError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  /** 打开时重置表单并预填原值（群名/头像；群号恒为 group.groupId 只读锁定） */
  useEffect(() => {
    if (!open) return
    setNameError(null)
    setName(group.name)
    const prefillAvatar = group.avatarPath ?? null
    setAvatar(prefillAvatar)
    setPrefillAvatar(prefillAvatar)
  }, [open, group])

  /** 头像选择（惯例对齐 add-friend-dialog：仅 image/*、≤ 2MB，失败 toast 原始信息） */
  const handlePickAvatar = (file: File | undefined) => {
    if (!file) return
    readImageAsDataUrl(file)
      .then((dataUrl) => setAvatar(dataUrl))
      .catch((err: unknown) => toast('error', err instanceof Error ? err.message : t('读取图片失败，请重试')))
  }

  const save = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      setNameError(t('群名称不能为空'))
      return
    }
    setSaving(true)
    try {
      // 头像提交统一三态：偏差态（设值/移除）传终态——string=设置、null=清除（移除即契约
      // "清空"语义）；未动不传（undefined=保留原值）。
      const avatarInput: string | null | undefined = avatar !== prefillAvatar ? avatar : undefined
      const saved = await useContactStore.getState().upsertGroup(group.instanceId, {
        groupId: group.groupId,
        name: trimmed,
        ...(avatarInput !== undefined ? { avatarPath: avatarInput } : {}),
      })
      // 服务层已 ensure 群会话/群名变更联动标题刷新：按群所在实例刷新聚合会话列表，
      // 会话行与聊天窗头部标题即时跟随（惯例同 add-friend-dialog）
      await useSessionStore.getState().loadSessions(group.instanceId)
      toast('success', t('群聊「{name}」资料已保存', { name: saved.name }))
      onOpenChange(false)
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('保存失败，请重试'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{t('编辑群聊')}</DialogTitle>
          <DialogDescription>
            {t('修改群聊「{name}」的群名称与头像；群号不可修改', { name: group.name })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-group-name">{t('群名称')}</Label>
            <Input
              id="edit-group-name"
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
          {/* 头像行（恒渲染）：预览与群行/群详情同族（InitialAvatar 方形、无头像首字母占位、
              色相锚群名与保存后行呈现一致）；预填原头像，可更换或移除 */}
          <div className="flex flex-col gap-1.5">
            <Label>{t('群头像')}</Label>
            <div className="flex items-center gap-3">
              <InitialAvatar
                name={name.trim() || '?'}
                src={avatar ?? undefined}
                shape="square"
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
            <p className="text-xs text-muted-foreground">{t('可更换或移除头像；移除后即清空（≤ 2MB）')}</p>
          </div>
          {/* 群号只读展示锁定（编辑态锁定惯例同好友编辑）：仅展示不可修改 */}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-group-id">{t('群号')}</Label>
            <Input id="edit-group-id" value={group.groupId} disabled readOnly className="font-mono text-xs" />
            <p className="text-xs text-muted-foreground">{t('群号不可修改')}</p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('取消')}
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? t('保存中…') : t('保存')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
