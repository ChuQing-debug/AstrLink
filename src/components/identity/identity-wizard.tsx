/**
 * 虚拟身份向导（三步）：① 账号 ID（5-11 位数字校验）② 昵称 ③ 头像上传（可选，dataURL 存 identityStore）。
 * 仅作为首次配置入口（无身份时 App 层自动弹出 / 点击顶部头像触发）；已有身份的昵称/头像修改走
 * ProfileDialog，账号 ID 由服务层守卫禁止二次修改。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { CircleCheckIcon, UserRoundIcon } from 'lucide-react'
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
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useIdentityStore } from '@/stores'

/** 步骤数（步骤文案在渲染时翻译） */
const STEP_COUNT = 3

/** 账号 ID 校验：5-11 位纯数字（模拟身份仅本地，不校验真实存在性） */
const QQ_RE = /^\d{5,11}$/

export interface IdentityWizardProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function IdentityWizard({ open, onOpenChange }: IdentityWizardProps) {
  const t = useT()
  const stepLabels = [t('账号 ID'), t('昵称'), t('头像（可选）')]
  const existing = useIdentityStore((s) => s.identity)
  const [step, setStep] = useState(0)
  const [qq, setQQ] = useState('')
  const [nickname, setNickname] = useState('')
  const [avatar, setAvatar] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  /** 打开（open prop 变化）时以已有身份预填（编辑模式）；关闭仅透传 */
  useEffect(() => {
    if (open) {
      setStep(0)
      setQQ(existing?.qqNumber ?? '')
      setNickname(existing?.nickname ?? '')
      setAvatar(existing?.avatarPath)
      setError(null)
    }
    // 仅响应 open 变化；existing 变化由保存流程触发（关闭后重开再预填）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const handleOpenChange = (next: boolean) => {
    onOpenChange(next)
  }

  const canNext = useMemo(() => {
    if (step === 0) return QQ_RE.test(qq) && qq !== '10000'
    if (step === 1) return nickname.trim().length >= 1 && nickname.trim().length <= 20
    return true
  }, [step, qq, nickname])

  const handleQQChange = (raw: string) => {
    // 仅允许数字，直接过滤非数字输入
    setQQ(raw.replace(/\D/g, '').slice(0, 11))
    setError(null)
  }

  const next = () => {
    if (step === 0 && !QQ_RE.test(qq)) {
      setError(t('账号 ID 需为 5-11 位数字（模拟身份仅保存在本地）'))
      return
    }
    if (step === 0 && qq === '10000') {
      setError(t('账号 ID 不能使用系统保留值 {id}', { id: '10000' }))
      return
    }
    if (step === 1) {
      const trimmed = nickname.trim()
      if (!trimmed) {
        setError(t('昵称不能为空'))
        return
      }
      if (trimmed.length > 20) {
        setError(t('昵称最长 20 个字符'))
        return
      }
    }
    setError(null)
    setStep((s) => Math.min(s + 1, STEP_COUNT - 1))
  }

  const handlePickFile = (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      toast('error', t('请选择图片文件（PNG/JPG 等）'))
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      toast('error', t('头像图片不能超过 2MB'))
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      setAvatar(typeof reader.result === 'string' ? reader.result : undefined)
      setError(null)
    }
    reader.onerror = () => toast('error', t('读取图片失败，请重试'))
    reader.readAsDataURL(file)
  }

  const finish = async () => {
    setSaving(true)
    try {
      await useIdentityStore.getState().save({
        qqNumber: qq,
        nickname: nickname.trim(),
        ...(avatar ? { avatarPath: avatar } : {}),
      })
      toast('success', t('虚拟身份已保存'))
      onOpenChange(false)
    } catch (err) {
      // 诊断增强（缺陷 E-1）：非 Error 拒绝值也展示原始信息，避免真实错误被吞
      const detail = err instanceof Error ? err.message
        : typeof err === 'string' && err ? err
        : JSON.stringify(err) ?? ''
      toast('error', detail || t('保存失败，请重试'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[420px]" showCloseButton={Boolean(existing)}>
        <DialogHeader>
          <DialogTitle>{existing ? t('修改虚拟身份') : t('配置虚拟身份')}</DialogTitle>
          <DialogDescription>
            {t('虚拟身份是你在对话中的账号身份（消息发送者 ID/昵称/头像）；每个实例的机器人账号使用实例昵称与独立 ID，二者不会混用')}
          </DialogDescription>
        </DialogHeader>

        {/* 步骤指示 */}
        <ol className="flex items-center gap-2 text-xs text-muted-foreground">
          {stepLabels.map((label, i) => (
            <li key={label} className="flex items-center gap-2">
              <span
                className={cn(
                  'flex size-5 items-center justify-center rounded-full border text-[11px]',
                  i < step && 'border-status-connected bg-status-connected text-white',
                  i === step && 'border-primary bg-primary text-primary-foreground',
                  i > step && 'border-border text-muted-foreground',
                )}
                aria-current={i === step ? 'step' : undefined}
              >
                {i < step ? <CircleCheckIcon className="size-3" /> : i + 1}
              </span>
              <span className={cn(i === step && 'font-medium text-foreground')}>{label}</span>
              {i < STEP_COUNT - 1 ? <span className="h-px w-6 bg-border" aria-hidden="true" /> : null}
            </li>
          ))}
        </ol>

        <div className="min-h-28">
          {step === 0 ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="wiz-qq">{t('账号 ID')}</Label>
              <Input
                id="wiz-qq"
                inputMode="numeric"
                placeholder={t('例如 10001（5-11 位数字）')}
                value={qq}
                onChange={(e) => handleQQChange(e.target.value)}
                aria-invalid={Boolean(error)}
              />
              <p className="text-xs text-muted-foreground">{t('模拟身份仅保存在本地，用于消息展示与协议上报')}</p>
            </div>
          ) : step === 1 ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="wiz-nickname">{t('昵称')}</Label>
              <Input
                id="wiz-nickname"
                placeholder={t('会话中展示的名称')}
                value={nickname}
                maxLength={20}
                onChange={(e) => {
                  setNickname(e.target.value)
                  setError(null)
                }}
                aria-invalid={Boolean(error)}
              />
              <p className="text-xs text-muted-foreground">{t('1-20 个字符；群聊中亦作为群名片兜底')}</p>
            </div>
          ) : (
            <div className="flex items-center gap-4">
              <InitialAvatar name={nickname || '?'} src={avatar} className="size-16" />
              <div className="flex flex-col gap-1.5">
                <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                  {t('选择图片')}
                </Button>
                {avatar ? (
                  <Button variant="ghost" size="sm" onClick={() => setAvatar(undefined)}>
                    {t('移除头像')}
                  </Button>
                ) : null}
                <p className="text-xs text-muted-foreground">{t('支持 PNG/JPG，≤ 2MB；可跳过')}</p>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                  className="hidden"
                  onChange={(e) => {
                    handlePickFile(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
              </div>
            </div>
          )}
          {error ? <p className="mt-3 text-xs text-status-error">{error}</p> : null}
        </div>

        <DialogFooter>
          {step > 0 ? (
            <Button variant="outline" onClick={() => setStep((s) => s - 1)} disabled={saving}>
              {t('上一步')}
            </Button>
          ) : null}
          {step < STEP_COUNT - 1 ? (
            <Button onClick={next} disabled={!canNext}>
              {t('下一步')}
            </Button>
          ) : (
            <Button onClick={() => void finish()} disabled={saving || !canNext}>
              <UserRoundIcon data-icon="inline-start" />
              {saving ? t('保存中…') : t('完成')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
