/**
 * 个人资料编辑弹窗（二级弹窗）：仅由用户主页「编辑资料」按钮打开
 * （无身份时由 App 层转向首次向导）。
 * 仅昵称/头像可编辑；账号 ID 只读展示（服务层守卫兜底：已有非空 ID 不可修改）。
 */
import { useEffect, useRef, useState } from 'react'
import { ImagePlusIcon, LockIcon, Trash2Icon, UserRoundIcon } from 'lucide-react'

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
import { InitialAvatar } from '@/components/common/initial-avatar'
import { useT } from '@/lib/i18n'
import { readImageAsDataUrl } from '@/lib/image-file'
import { toast } from '@/lib/toast'
import { useIdentityStore } from '@/stores'

export interface ProfileDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ProfileDialog({ open, onOpenChange }: ProfileDialogProps) {
  const t = useT()
  const identity = useIdentityStore((s) => s.identity)
  const [nickname, setNickname] = useState('')
  const [avatar, setAvatar] = useState<string | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  // 打开时以当前身份预填（关闭期间用户可能已完成首次配置）
  useEffect(() => {
    if (!open) return
    const current = useIdentityStore.getState().identity
    setNickname(current?.nickname ?? '')
    setAvatar(current?.avatarPath)
  }, [open])

  const trimmed = nickname.trim()
  const nicknameValid = trimmed.length >= 1 && trimmed.length <= 20

  const handlePickFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    try {
      setAvatar(await readImageAsDataUrl(file))
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('读取图片失败，请重试'))
    }
  }

  const handleSave = async (): Promise<void> => {
    if (!identity || !nicknameValid) return
    setSaving(true)
    try {
      await useIdentityStore.getState().save({
        qqNumber: identity.qqNumber,
        nickname: trimmed,
        ...(avatar ? { avatarPath: avatar } : {}),
      })
      toast('success', t('个人资料已保存'))
      onOpenChange(false)
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('保存失败，请重试'))
    } finally {
      setSaving(false)
    }
  }

  // 无身份不允许打开（由用户主页门控 + App 向导兜底；此处仅防御）
  if (!identity) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>{t('个人资料')}</DialogTitle>
          <DialogDescription>
            {t('你在对话中的展示身份；机器人身份由各实例独立配置，二者不会混用。')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-4 rounded-xl border bg-muted/20 p-4">
          <InitialAvatar name={trimmed || identity.nickname} src={avatar} className="size-16" />
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={() => fileRef.current?.click()}
              >
                <ImagePlusIcon data-icon="inline-start" />
                {t('选择图片')}
              </Button>
              {avatar ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={saving}
                  onClick={() => setAvatar(undefined)}
                >
                  <Trash2Icon data-icon="inline-start" />
                  {t('移除')}
                </Button>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">{t('支持 PNG / JPG / WebP / GIF / AVIF，≤ 2MB')}</p>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
              className="hidden"
              onChange={(e) => {
                void handlePickFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="profile-nickname">{t('昵称')}</Label>
          <Input
            id="profile-nickname"
            value={nickname}
            maxLength={20}
            disabled={saving}
            placeholder={t('会话中展示的名称')}
            aria-invalid={nickname.length > 0 && !nicknameValid}
            onChange={(e) => setNickname(e.target.value)}
          />
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>{t('1-20 个字符，必填')}</span>
            <span className="tabular-nums">{nickname.length}/20</span>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Label>{t('账号 ID')}</Label>
          <div className="flex h-8 items-center justify-between gap-3 rounded-lg border bg-muted/40 px-2.5">
            <span className="font-mono text-sm select-all">{identity.qqNumber}</span>
            <LockIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          </div>
          <p className="text-xs text-muted-foreground">{t('账号 ID 已配置，不可修改。')}</p>
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {t('取消')}
          </Button>
          <Button disabled={saving || !nicknameValid} onClick={() => void handleSave()}>
            <UserRoundIcon data-icon="inline-start" />
            {saving ? t('保存中…') : t('保存')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
