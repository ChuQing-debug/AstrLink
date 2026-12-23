/**
 * 设置 → 动态：本地服务信息 + 实例插件接入凭据 + 旧外部来源配置/同步。
 *
 * - 本地服务：运行状态、地址、端口（来自 FeedStatus.service）；
 * - 实例插件凭据：每实例显示实例 ID + token 掩码（不展示旧值）+ 复制 + 重置 token，
 *   以及插件接入说明（地址 / 实例 ID / 实例 token 三项配置）；
 * - 旧外部来源（每实例）：启用开关、Dashboard Base URL（默认从实例 wsUrl 推导，可编辑）、
 *   访问凭据（密码型，已配置时提示「已配置，留空不修改」，不回显旧值）、
 *   「保存并同步」按钮与同步状态 / 最近同步时间 / 错误信息；说明旧来源只同步绑定账号
 *   自己的动态且只读。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { CopyIcon, GlobeIcon, LoaderCircleIcon, RefreshCwIcon, RotateCcwIcon, ServerIcon } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Section } from '@/components/settings/section'
import {
  defaultDashboardBaseUrl,
  feedSyncStatusKey,
  formatFeedTimestamp,
  maskCredential,
} from '@/lib/feed-format'
import { friendlyFeedError } from '@/lib/feed-errors'
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { getServices } from '@/services'
import type { FeedInstanceCredentials, FeedLegacySource } from '@/types'
import { useDynamicStore, useInstanceStore } from '@/stores'
import type { InstanceConfig } from '@/types'

/** 复制文本到剪贴板（不可用返回 false） */
async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }
  return false
}

/** 单个实例的旧外部来源配置卡片 */
function LegacySourceRow({
  instance,
  source,
  onChanged,
}: {
  instance: InstanceConfig
  source: FeedLegacySource | undefined
  onChanged: () => Promise<void>
}) {
  const t = useT()
  const instanceName = instance.displayName?.trim() || instance.name
  const fallbackBaseUrl = useMemo(() => defaultDashboardBaseUrl(instance.wsUrl), [instance.wsUrl])
  const [enabled, setEnabled] = useState(source?.enabled ?? false)
  const [baseUrl, setBaseUrl] = useState(source?.dashboardBaseUrl || fallbackBaseUrl)
  const [credential, setCredential] = useState('')
  const [saving, setSaving] = useState(false)
  const [syncing, setSyncing] = useState(false)

  // 外部状态刷新（保存/同步/切换实例后）时同步表单初值； credential 始终不回显
  useEffect(() => {
    setEnabled(source?.enabled ?? false)
    setBaseUrl(source?.dashboardBaseUrl || fallbackBaseUrl)
  }, [source?.enabled, source?.dashboardBaseUrl, fallbackBaseUrl])

  const credentialConfigured = source?.credentialConfigured ?? false
  const syncStatus = source?.syncStatus ?? 'disabled'
  const lastSyncAt = source?.lastSyncAt
  const lastError = source?.lastError

  const save = async (alsoSync: boolean) => {
    if (saving) return
    const trimmedUrl = baseUrl.trim()
    if (!/^https?:\/\/\S+$/i.test(trimmedUrl)) {
      toast('error', t('Dashboard Base URL 必须以 http:// 或 https:// 开头'))
      return
    }
    if (enabled && !credentialConfigured && !credential.trim()) {
      toast('error', t('启用旧来源前请填写访问凭据'))
      return
    }
    setSaving(true)
    try {
      await useDynamicStore.getState().saveLegacySource({
        instanceId: instance.id,
        enabled,
        dashboardBaseUrl: trimmedUrl,
        ...(credential.trim() ? { credential: credential.trim() } : {}),
      })
      setCredential('')
      await onChanged()
      if (alsoSync && enabled) {
        setSyncing(true)
        try {
          await useDynamicStore.getState().syncLegacySource(instance.id)
          await onChanged()
          toast('success', t('旧来源配置已保存并同步'))
        } catch (syncErr) {
          toast('error', friendlyFeedError(syncErr))
          // 后端已把 last_sync_status 写为 error：刷新状态让行内显示失败原因
          await onChanged().catch(() => undefined)
        } finally {
          setSyncing(false)
        }
      } else {
        toast('success', t('旧来源配置已保存'))
      }
    } catch (err) {
      toast('error', friendlyFeedError(err))
    } finally {
      setSaving(false)
    }
  }

  const syncNow = async () => {
    if (syncing) return
    setSyncing(true)
    try {
      await useDynamicStore.getState().syncLegacySource(instance.id)
      await onChanged()
      toast('success', t('同步完成'))
    } catch (err) {
      toast('error', friendlyFeedError(err))
      await onChanged()
    } finally {
      setSyncing(false)
    }
  }

  const statusLabel = t(feedSyncStatusKey(syncStatus))
  const statusTone =
    syncStatus === 'ok'
      ? 'text-status-connected'
      : syncStatus === 'error'
        ? 'text-status-error'
        : 'text-muted-foreground'

  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-muted/10 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <GlobeIcon className="size-4 text-muted-foreground" aria-hidden />
        <span className="min-w-0 truncate text-sm font-medium">{instanceName}</span>
        <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{instance.id}</span>
        <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <Switch
            checked={enabled}
            onCheckedChange={setEnabled}
            aria-label={t('启用 {name} 的旧外部来源', { name: instanceName })}
            size="sm"
          />
          {t('启用旧来源')}
        </label>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`legacy-base-${instance.id}`}>{t('Dashboard Base URL')}</Label>
          <Input
            id={`legacy-base-${instance.id}`}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={fallbackBaseUrl}
            className="font-mono text-xs"
            disabled={saving || syncing}
          />
          <p className="text-[11px] text-muted-foreground">
            {t('默认从实例 wsUrl 推导，可手动覆盖（仅支持 http/https）')}
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`legacy-cred-${instance.id}`}>{t('访问凭据')}</Label>
          <Input
            id={`legacy-cred-${instance.id}`}
            type="password"
            autoComplete="new-password"
            value={credential}
            onChange={(e) => setCredential(e.target.value)}
            placeholder={
              credentialConfigured ? t('已配置，留空不修改') : t('填写旧插件 Dashboard 访问凭据')
            }
            disabled={saving || syncing}
            aria-describedby={`legacy-cred-hint-${instance.id}`}
          />
          <p id={`legacy-cred-hint-${instance.id}`} className="text-[11px] text-muted-foreground">
            {credentialConfigured
              ? t('已配置（不回显旧值）；留空保存时沿用原凭据')
              : t('凭据仅保存在系统凭据库，不写入数据库明文')}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5">
          <span className={statusTone}>●</span>
          <span className={statusTone}>{statusLabel}</span>
        </span>
        {lastSyncAt ? (
          <span className="text-muted-foreground">
            · {t('最近同步：{time}', { time: formatFeedTimestamp(lastSyncAt) })}
          </span>
        ) : null}
        {lastError ? (
          <span className="min-w-0 truncate text-status-error" title={lastError}>
            · {lastError}
          </span>
        ) : null}
        {source?.boundAccountId ? (
          <span className="text-muted-foreground">· {t('绑定账号：{id}', { id: source.boundAccountId })}</span>
        ) : null}

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            disabled={saving || syncing}
            onClick={() => void save(true)}
          >
            {saving || syncing ? (
              <LoaderCircleIcon className="animate-spin" data-icon="inline-start" />
            ) : null}
            {t('保存并同步')}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={syncing || !source?.enabled}
            onClick={() => void syncNow()}
            aria-label={t('立即同步 {name}', { name: instanceName })}
            title={t('立即同步（需先保存启用配置）')}
          >
            <RefreshCwIcon className={syncing ? 'animate-spin' : undefined} />
          </Button>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t('旧来源仅只读同步绑定账号自己发布的动态（不支持好友动态、点赞、评论、编辑或删除）。')}
      </p>
    </div>
  )
}

/** 单个实例的插件接入凭据卡片 */
function InstanceCredentialRow({ instance }: { instance: InstanceConfig }) {
  const t = useT()
  const instanceName = instance.displayName?.trim() || instance.name
  const [credentials, setCredentials] = useState<FeedInstanceCredentials | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<'copy' | 'reset' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await useDynamicStore.getState().getInstanceCredentials(instance.id)
      setCredentials(result)
    } catch (err) {
      setError(friendlyFeedError(err))
    } finally {
      setLoading(false)
    }
  }, [instance.id])

  useEffect(() => {
    void load()
  }, [load])

  const token = credentials?.token ?? ''
  const masked = credentials?.maskedToken || (token ? maskCredential(token) : '')

  const copyToken = async () => {
    if (!token || busy) return
    setBusy('copy')
    try {
      const ok = await copyText(token)
      if (ok) toast('success', t('实例令牌已复制'))
      else toast('error', t('复制失败，请手动复制令牌'))
    } finally {
      setBusy(null)
    }
  }

  const reset = async () => {
    if (busy) return
    setBusy('reset')
    try {
      const result = await useDynamicStore.getState().resetInstanceToken(instance.id)
      setCredentials(result)
      toast('success', t('实例令牌已重置，旧令牌立即失效'))
    } catch (err) {
      toast('error', friendlyFeedError(err))
    } finally {
      setBusy(null)
    }
  }

  const service = useDynamicStore((s) => s.status?.service)

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border bg-muted/10 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <ServerIcon className="size-4 text-muted-foreground" aria-hidden />
        <span className="min-w-0 truncate text-sm font-medium">{instanceName}</span>
        <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{instance.id}</span>
      </div>

      {loading ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden />
          {t('读取实例凭据…')}
        </p>
      ) : error ? (
        <div className="flex items-center gap-2 text-xs text-status-error">
          <span>{error}</span>
          <Button variant="outline" size="xs" onClick={() => void load()}>
            {t('重试')}
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md border bg-background px-2 py-1 font-mono text-xs">
              {masked || '—'}
            </code>
            <Button
              variant="outline"
              size="sm"
              disabled={!token || busy !== null}
              onClick={() => void copyToken()}
            >
              <CopyIcon data-icon="inline-start" />
              {t('复制')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void reset()}
            >
              <RotateCcwIcon data-icon="inline-start" />
              {t('重置令牌')}
            </Button>
          </div>
          <div className="rounded-lg border border-dashed bg-background/60 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
            <p className="font-medium text-foreground/80">{t('插件接入配置')}</p>
            <ul className="mt-1 space-y-0.5 font-mono">
              <li>
                astrlink_base_url = {service?.baseUrl ?? 'http://127.0.0.1:18765'}
              </li>
              <li>instance_id = {instance.id}</li>
              <li>instance_token = {t('点击「复制」获取完整令牌')}</li>
            </ul>
          </div>
        </>
      )}
    </div>
  )
}

export function DynamicFeedSettings() {
  const t = useT()
  const instances = useInstanceStore((s) => s.instances)
  const status = useDynamicStore((s) => s.status)
  const statusLoading = useDynamicStore((s) => s.statusLoading)
  const statusError = useDynamicStore((s) => s.statusError)
  const loadStatus = useDynamicStore((s) => s.loadStatus)

  // 进入设置栏时拉取（强制刷新一次，保证端口/同步状态最新）
  useEffect(() => {
    void loadStatus(true)
  }, [loadStatus])

  const service = status?.service
  const [portInput, setPortInput] = useState('')
  const [portBusy, setPortBusy] = useState(false)
  useEffect(() => {
    if (service?.port) setPortInput(String(service.port))
  }, [service?.port])
  const applyPort = async () => {
    if (portBusy) return
    const parsed = Number.parseInt(portInput.trim(), 10)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      toast('error', t('端口必须在 1-65535 之间'))
      return
    }
    setPortBusy(true)
    try {
      const info = await getServices().dynamic.setServicePort(parsed)
      await loadStatus(true)
      if (info.error) toast('error', info.error)
      else toast('success', t('本地动态服务端口已更新'))
    } catch (err) {
      toast('error', friendlyFeedError(err))
    } finally {
      setPortBusy(false)
    }
  }
  const sources = status?.legacySources ?? []
  const sourceByInstance = useMemo(
    () => new Map(sources.map((item) => [item.instanceId, item])),
    [sources],
  )
  const pluginClients = status?.pluginClients ?? []
  const pluginByInstance = useMemo(
    () => new Map(pluginClients.map((item) => [item.instanceId, item])),
    [pluginClients],
  )

  const refresh = useCallback(async () => {
    await loadStatus(true)
  }, [loadStatus])

  return (
    <div className="flex flex-col gap-4">
      <Section
        title={t('本地动态服务')}
        description={t('AstrLink 在本机托管的动态后端，供新插件通过实例令牌访问')}
      >
        {statusLoading && !service ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden />
            {t('读取服务状态…')}
          </p>
        ) : statusError && !service ? (
          <div className="flex items-center gap-2 text-xs text-status-error">
            <span>{statusError}</span>
            <Button variant="outline" size="xs" onClick={() => void refresh()}>
              {t('重试')}
            </Button>
          </div>
        ) : service ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge
                variant={service.running ? 'default' : 'destructive'}
                className="h-5"
              >
                {service.running ? t('运行中') : t('未运行')}
              </Badge>
              <span className="font-mono text-muted-foreground">{service.baseUrl}</span>
              <span className="text-muted-foreground">
                · {t('端口 {port}', { port: service.port })}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                disabled={statusLoading}
                onClick={() => void refresh()}
                aria-label={t('刷新服务状态')}
                title={t('刷新服务状态')}
              >
                <RefreshCwIcon className={statusLoading ? 'animate-spin' : undefined} />
              </Button>
            </div>
            {!service.running && service.error ? (
              <p className="text-xs text-status-error">{service.error}</p>
            ) : null}
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="feed-service-port" className="text-xs">
                  {t('监听端口')}
                </Label>
                <Input
                  id="feed-service-port"
                  value={portInput}
                  onChange={(e) => setPortInput(e.target.value.replace(/\D/g, '').slice(0, 5))}
                  className="h-8 w-28 font-mono text-xs"
                  inputMode="numeric"
                  disabled={portBusy}
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={portBusy || statusLoading}
                onClick={() => void applyPort()}
              >
                {portBusy ? t('应用中…') : t('应用端口')}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t('仅监听本机回环地址；远端 AstrBot 请通过 SSH 隧道或端口转发访问，不建议直接暴露公网。')}
            </p>
          </div>
        ) : null}
      </Section>

      <Section
        title={t('实例插件凭据')}
        description={t('每个实例使用独立令牌接入本地动态服务；重置后旧令牌立即失效')}
      >
        {instances.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('还没有实例配置，请先到实例管理页新建实例。')}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {instances.map((instance) => {
              const client = pluginByInstance.get(instance.id)
              return (
                <div key={instance.id} className="flex flex-col gap-1.5">
                  {client ? (
                    <p className="px-0.5 text-[11px] text-muted-foreground">
                      {t('插件心跳：{version} · 最近在线 {time}', {
                        version: client.pluginVersion ?? '—',
                        time: client.lastSeenAt ? formatFeedTimestamp(client.lastSeenAt) : t('未知'),
                      })}
                    </p>
                  ) : null}
                  <InstanceCredentialRow instance={instance} />
                </div>
              )
            })}
          </div>
        )}
      </Section>

      <Section
        title={t('旧外部来源')}
        description={t('可选：把旧插件中绑定账号自己发布的动态以只读快照方式同步到本地动态')}
      >
        {instances.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('还没有实例配置。')}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {instances.map((instance) => (
              <LegacySourceRow
                key={instance.id}
                instance={instance}
                source={sourceByInstance.get(instance.id)}
                onChanged={refresh}
              />
            ))}
          </div>
        )}
      </Section>
    </div>
  )
}
