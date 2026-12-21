/**
 * 实例新建/编辑表单（Dialog）：
 * - 名称、wsUrl（ws:// / wss:// 前缀校验；路径可省略自动补 /ws）、accessToken（可选，密码框，
 *   不明文回显：编辑时留空 = 沿用原 token；「测试连接」由服务层按实例 id 回填库中真实 token）、
 *   心跳间隔（数字，默认 15s）、机器人昵称/头像（可选：内置实例好友的默认资料，
 *   并作为 AstrBot 侧机器人身份的昵称/头像；联系人页自定义后以自定义为准）。
 *   （2026-12-03：机器人账号 ID 的设置与显示已取消——连接层恒用实例内部 id 派生的数字 ID。）
 * - 「测试连接」走 instance.testConnection，结果 toast 反馈。
 * - 保存校验：非本机实例需配置/沿用 token（toast 中文提示）；公网地址使用 ws:// 时
 *   在地址栏下方显示非阻塞风险提示（建议 wss://），用户确认风险后仍可保存/连接。
 * - 新建一律生成新实例（多实例并存）；编辑按 editing.id 原位更新。
 * - 「保存并继续新建」（仅新建模式）：保存后表单重置、弹窗保持打开，支持连续录入多个实例。
 */
import { useEffect, useRef, useState } from 'react'
import { LoaderCircleIcon, PlugZapIcon } from 'lucide-react'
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
import { blockNativeContextMenu } from '@/lib/native-context-menu'
import { toast } from '@/lib/toast'
import { readImageAsDataUrl } from '@/lib/image-file'
import { getServices } from '@/services'
import { MAX_INSTANCE_NAME_CHARS, isInsecurePublicWs, isLocalWsHost } from '@/services/utils'
import { saveInstance } from '@/stores'
import type { InstanceConfig } from '@/types'

/** wsUrl 前缀校验 */
const WS_URL_RE = /^wss?:\/\/\S+$/i

interface FormState {
  name: string
  wsUrl: string
  /** 输入值：编辑模式下初始为空；留空 = 沿用原 token */
  accessToken: string
  heartbeat: string
  /** 机器人昵称（可选；留空用 "AstrBot"） */
  displayName: string
  /** 显示头像 dataURL（可选） */
  avatar: string | undefined
}

function initialState(editing: InstanceConfig | null): FormState {
  return editing
    ? {
        name: editing.name,
        wsUrl: editing.wsUrl,
        // 编辑模式不回填掩码：留空 = 沿用原 token（save 服务层语义），避免掩码值被误当真实 token 拨测
        accessToken: '',
        heartbeat: String(editing.heartbeatIntervalSec),
        displayName: editing.displayName ?? '',
        avatar: editing.avatarPath,
      }
    : {
        name: '',
        wsUrl: '',
        accessToken: '',
        heartbeat: '15',
        displayName: '',
        avatar: undefined,
      }
}

export function InstanceFormDialog({ open, onOpenChange, editing }: InstanceFormDialogProps) {
  const t = useT()
  const [form, setForm] = useState<FormState>(() => initialState(editing))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  /** 公网明文 ws://：仅提示风险，不阻断保存/连接（2026-12-12 策略调整） */
  const insecurePublicWs = isInsecurePublicWs(form.wsUrl)

  /** 打开/切换编辑目标时重置表单 */
  useEffect(() => {
    if (open) {
      setForm(initialState(editing))
      setError(null)
    }
  }, [open, editing])

  const patch = (p: Partial<FormState>) => {
    setForm((f) => ({ ...f, ...p }))
    setError(null)
  }

  const handlePickFile = (file: File | undefined) => {
    if (!file) return
    readImageAsDataUrl(file)
      .then((dataUrl) => patch({ avatar: dataUrl }))
      .catch((err: unknown) => toast('error', err instanceof Error ? err.message : t('读取图片失败，请重试')))
  }

  /** 组装待保存配置（不含 id；id 由保存逻辑决定） */
  const buildCfg = (): InstanceConfig | null => {
    const name = form.name.trim()
    const displayName = form.displayName.trim()
    const wsUrl = form.wsUrl.trim()
    const heartbeat = Number(form.heartbeat)
    if (!name) return fail(t('实例名称不能为空'))
    if (name.length > MAX_INSTANCE_NAME_CHARS) return fail(t('实例名称最长 20 个字符'))
    if (displayName.length > 20) return fail(t('昵称最长 20 个字符'))
    if (!wsUrl) return fail(t('WS 地址不能为空'))
    if (!WS_URL_RE.test(wsUrl)) return fail(t('WS 地址必须以 ws:// 或 wss:// 开头，例如 ws://127.0.0.1:6199'))
    if (!Number.isInteger(heartbeat) || heartbeat < 1 || heartbeat > 3600) {
      return fail(t('心跳间隔需为 1-3600 的整数（秒）'))
    }
    const token = form.accessToken.trim()
    const hasExistingToken = Boolean(editing?.accessToken)
    const isLocal = isLocalWsHost(wsUrl)
    if (!isLocal && !token && !hasExistingToken) {
      return fail(t('远端实例必须配置 access_token'))
    }
    return {
      id: '',
      name,
      wsUrl,
      ...(token ? { accessToken: token } : {}),
      heartbeatIntervalSec: heartbeat,
      enabled: editing?.enabled ?? true,
      ...(displayName ? { displayName } : {}),
      ...(form.avatar ? { avatarPath: form.avatar } : {}),
    }
  }

  const fail = (message: string): null => {
    setError(message)
    toast('error', message)
    return null
  }

  /** 保存：新建生成独立实例（多实例并存）；编辑按 editing.id 原位更新。
   *  V8（好友列表绑定实例名单）：服务层保存时同步内置好友默认资料（dirty 条目豁免），
   *  saveInstance 编排随后重拉联系人镜像，联系人页/聊天列表展示即时跟随。 */
  const save = async (keepOpen: boolean): Promise<boolean> => {
    const base = buildCfg()
    if (!base) return false
    setSaving(true)
    try {
      const cfg = editing ? { ...base, id: editing.id, enabled: editing.enabled } : base
      const saved = await saveInstance(cfg)
      toast('success', t('实例「{name}」已保存', { name: saved.name }))
      if (!keepOpen) onOpenChange(false)
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : t('保存失败，请重试')
      setError(message)
      toast('error', message)
      return false
    } finally {
      setSaving(false)
    }
  }

  /** 保存并关闭（编辑模式唯一路径；新建模式主按钮） */
  const handleSave = () => void save(false)

  /** 保存并继续新建（仅新建模式）：表单重置、弹窗保持打开，支持连续录入 */
  const handleSaveAndCreate = () => {
    void save(true).then((ok) => {
      if (ok) setForm(initialState(null))
    })
  }

  /** 测试连接（以当前表单值发起；mock 环境返回校验模拟结果） */
  const handleTest = async () => {
    const base = buildCfg()
    if (!base) return
    setTesting(true)
    try {
      const target = editing ? { ...base, id: editing.id } : base
      const result = await getServices().instance.testConnection(target)
      if (result.ok) {
        toast('success', t('测试连接成功：{detail}', { detail: result.detail }))
      } else {
        toast('error', t('测试连接失败：{detail}', { detail: result.detail }))
      }
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('测试连接失败'))
    } finally {
      setTesting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[440px]" onContextMenu={blockNativeContextMenu}>
        <DialogHeader>
          <DialogTitle>{editing ? t('编辑实例') : t('新建实例')}</DialogTitle>
          <DialogDescription>
            {t('一条反向 WS 连接配置；本机免 token，局域网可用 ws://，公网建议 wss:// + access_token')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inst-name">{t('实例名称')}</Label>
            <Input
              id="inst-name"
              placeholder={t('例如 本机 AstrBot')}
              maxLength={MAX_INSTANCE_NAME_CHARS}
              value={form.name}
              onChange={(e) => patch({ name: e.target.value })}
              aria-invalid={error !== null && !form.name.trim()}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inst-url">{t('WS 地址')}</Label>
            <Input
              id="inst-url"
              placeholder={t('ws://127.0.0.1:6199（路径可省略）')}
              value={form.wsUrl}
              onChange={(e) => patch({ wsUrl: e.target.value })}
              aria-invalid={error !== null && !WS_URL_RE.test(form.wsUrl.trim())}
              className="font-mono text-xs"
            />
            <p className="text-xs text-muted-foreground">{t('不填路径时自动补 /ws（AstrBot 默认反向 WS 路径）')}</p>
            {insecurePublicWs ? (
              <p className="text-xs text-status-warning" role="status">
                {t('公网地址建议使用 wss:// 加密连接，防止凭据与聊天内容泄露；仍可继续使用 ws:// 保存并连接。')}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inst-token">{t('access_token（可选）')}</Label>
            <Input
              id="inst-token"
              type="password"
              placeholder={editing?.accessToken ? t('留空保持原 token 不变') : t('远端实例必填；本机可留空')}
              value={form.accessToken}
              onChange={(e) => patch({ accessToken: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">{t('永不明文回显；编辑时留空即沿用原值')}</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inst-heartbeat">{t('心跳间隔（秒）')}</Label>
            <Input
              id="inst-heartbeat"
              inputMode="numeric"
              value={form.heartbeat}
              onChange={(e) => patch({ heartbeat: e.target.value.replace(/\D/g, '').slice(0, 4) })}
              className="w-32"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inst-display">{t('机器人昵称（可选）')}</Label>
            <div className="flex items-center gap-3">
              {/* 验收改进 #2：编辑态预览与真实呈现一致——未配置头像时纯色色块，色相锚实例 id；新建态无 id 保持首字母 */}
              <InitialAvatar
                name={form.displayName.trim() || form.name.trim() || '?'}
                src={form.avatar}
                hueSeed={editing?.id}
                variant={editing && !form.avatar ? 'solid' : 'letters'}
                className="size-10 shrink-0"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Input
                  id="inst-display"
                  placeholder={t('AstrBot 机器人昵称（会话展示与协议登录信息；默认 AstrBot）')}
                  maxLength={20}
                  value={form.displayName}
                  onChange={(e) => patch({ displayName: e.target.value })}
                />
                <div className="flex items-center gap-1.5">
                  <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                    {t('选择头像')}
                  </Button>
                  {form.avatar ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => patch({ avatar: undefined })}>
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
                    handlePickFile(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
              </div>
            </div>
                  <p className="text-xs text-muted-foreground">{t('机器人昵称/头像：内置实例好友的默认资料（联系人页自定义后以自定义为准）；头像 ≤ 2MB')}</p>
          </div>
          {error ? <p className="text-xs text-status-error">{error}</p> : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => void handleTest()} disabled={saving || testing}>
            {testing ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : <PlugZapIcon data-icon="inline-start" />}
            {t('测试连接')}
          </Button>
          {!editing ? (
            <Button variant="outline" onClick={handleSaveAndCreate} disabled={saving || testing}>
              {t('保存并继续新建')}
            </Button>
          ) : null}
          <Button onClick={handleSave} disabled={saving || testing}>
            {saving ? t('保存中…') : t('保存')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export interface InstanceFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 编辑目标；null = 新建 */
  editing: InstanceConfig | null
}
