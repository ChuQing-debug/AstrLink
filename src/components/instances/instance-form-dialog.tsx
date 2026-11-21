/**
 * 实例新建/编辑表单（Dialog）：
 * - 名称、wsUrl（ws:// / wss:// 前缀校验）、accessToken（可选，密码框，回显掩码 ******，不明文）、
 *   心跳间隔（数字，默认 15s）。
 * - 「测试连接」走 instance.testConnection，结果 toast 反馈。
 * - 保存校验：wss://（远端）且无 token 拒绝保存（toast 中文提示）；服务层再次强校验。
 *
 * M1 单实例说明：mock 世界仅维护一份实例配置（MockWorld.instance，ARCH §M1 单实例主视角），
 * 新建时若已存在实例则按其 id 原位更新（保留种子会话数据）；M4 多实例时移除该逻辑。
 */
import { useEffect, useState } from 'react'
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
import { toast } from '@/lib/toast'
import { getServices } from '@/services'
import { activateInstance, useInstanceStore } from '@/stores'
import type { InstanceConfig } from '@/types'

/** wsUrl 前缀校验 */
const WS_URL_RE = /^wss?:\/\/\S+$/i

/** accessToken 掩码（与服务层 list() 回显掩码一致，D7：UI 永不明文回显） */
const TOKEN_MASK = '******'

export interface InstanceFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 编辑目标；null = 新建 */
  editing: InstanceConfig | null
}

interface FormState {
  name: string
  wsUrl: string
  /** 输入值：编辑模式下初始为掩码；留空 = 不带 token 保存 */
  accessToken: string
  heartbeat: string
}

function initialState(editing: InstanceConfig | null): FormState {
  return editing
    ? {
        name: editing.name,
        wsUrl: editing.wsUrl,
        accessToken: editing.accessToken ? TOKEN_MASK : '',
        heartbeat: String(editing.heartbeatIntervalSec),
      }
    : { name: '', wsUrl: '', accessToken: '', heartbeat: '15' }
}

export function InstanceFormDialog({ open, onOpenChange, editing }: InstanceFormDialogProps) {
  const [form, setForm] = useState<FormState>(() => initialState(editing))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)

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

  /** 组装待保存配置（不含 id；id 由保存逻辑决定） */
  const buildCfg = (): InstanceConfig | null => {
    const name = form.name.trim()
    const wsUrl = form.wsUrl.trim()
    const heartbeat = Number(form.heartbeat)
    if (!name) return fail('实例名称不能为空')
    if (!wsUrl) return fail('WS 地址不能为空')
    if (!WS_URL_RE.test(wsUrl)) return fail('WS 地址必须以 ws:// 或 wss:// 开头，例如 ws://127.0.0.1:6199/ws')
    if (!Number.isInteger(heartbeat) || heartbeat < 1 || heartbeat > 3600) {
      return fail('心跳间隔需为 1-3600 的整数（秒）')
    }
    const token = form.accessToken.trim()
    // 任务书校验：wss://（远端加密）且无 token 拒绝保存；服务层按主机名再做一道强校验
    if (/^wss:\/\//i.test(wsUrl) && !token) {
      return fail('远端 wss:// 实例必须配置 access_token')
    }
    return {
      id: '',
      name,
      wsUrl,
      ...(token ? { accessToken: token } : {}),
      heartbeatIntervalSec: heartbeat,
      enabled: editing?.enabled ?? true,
    }
  }

  const fail = (message: string): null => {
    setError(message)
    toast('error', message)
    return null
  }

  /** 保存：新建模式下若已存在实例则原位更新（M1 mock 单实例，见文件头说明） */
  const handleSave = async () => {
    const base = buildCfg()
    if (!base) return
    setSaving(true)
    try {
      const store = useInstanceStore.getState()
      let cfg = base
      if (!editing && store.instances.length > 0) {
        // M1 单实例世界：新建 = 更新既有唯一实例，保留其 id 与会话数据
        cfg = { ...base, id: store.instances[0].id, enabled: store.instances[0].enabled }
      } else if (editing) {
        cfg = { ...base, id: editing.id, enabled: editing.enabled }
      }
      const saved = await store.save(cfg)
      // 保存后设为活跃并加载会话列表，保证「新建 → 连接 → 收发」链路顺畅
      store.setActive(saved.id)
      await activateInstance(saved.id)
      toast('success', `实例「${saved.name}」已保存`)
      onOpenChange(false)
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存失败，请重试'
      setError(message)
      toast('error', message)
    } finally {
      setSaving(false)
    }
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
        toast('success', `测试连接成功：${result.detail}`)
      } else {
        toast('error', `测试连接失败：${result.detail}`)
      }
    } catch (err) {
      toast('error', err instanceof Error ? err.message : '测试连接失败')
    } finally {
      setTesting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>{editing ? '编辑实例' : '新建实例'}</DialogTitle>
          <DialogDescription>
            一条反向 WS 连接配置；本机实例可免 token，远端实例强制 access_token
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inst-name">实例名称</Label>
            <Input
              id="inst-name"
              placeholder="例如 MockBot 本地实例"
              value={form.name}
              onChange={(e) => patch({ name: e.target.value })}
              aria-invalid={error !== null && !form.name.trim()}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inst-url">WS 地址</Label>
            <Input
              id="inst-url"
              placeholder="ws://127.0.0.1:6199/ws"
              value={form.wsUrl}
              onChange={(e) => patch({ wsUrl: e.target.value })}
              aria-invalid={error !== null && !WS_URL_RE.test(form.wsUrl.trim())}
              className="font-mono text-xs"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inst-token">access_token（可选）</Label>
            <Input
              id="inst-token"
              type="password"
              placeholder={editing?.accessToken ? TOKEN_MASK + '（留空保持不变）' : '远端实例必填；本机可留空'}
              value={form.accessToken}
              onChange={(e) => patch({ accessToken: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">以掩码保存，永不明文回显</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="inst-heartbeat">心跳间隔（秒）</Label>
            <Input
              id="inst-heartbeat"
              inputMode="numeric"
              value={form.heartbeat}
              onChange={(e) => patch({ heartbeat: e.target.value.replace(/\D/g, '').slice(0, 4) })}
              className="w-32"
            />
          </div>
          {error ? <p className="text-xs text-status-error">{error}</p> : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => void handleTest()} disabled={saving || testing}>
            {testing ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : <PlugZapIcon data-icon="inline-start" />}
            测试连接
          </Button>
          <Button onClick={() => void handleSave()} disabled={saving || testing}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
