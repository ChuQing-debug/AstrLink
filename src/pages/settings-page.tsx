/**
 * 设置页：主题（浅色/深色/跟随系统）、流式输出模式（M1 仅存偏好，行为 M2 接）、
 * 虚拟身份查看/修改（打开向导）、关于（版本经 __APP_VERSION__ 单源注入）。
 */
import { useState } from 'react'
import { MonitorIcon, MoonIcon, PencilIcon, SunIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { IdentityWizard } from '@/components/identity/identity-wizard'
import { useAppSettingsStore, type StreamMode } from '@/lib/settings'
import { useThemeStore, type ThemeMode } from '@/lib/theme'
import { cn } from '@/lib/utils'
import { useIdentityStore } from '@/stores'

/** 设置区块卡片 */
function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <h2 className="text-sm font-medium">{title}</h2>
      {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  )
}

/** 三态选择条（浅色/深色/跟随系统 与 打字机/分段聚合 复用） */
function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T
  options: { value: T; label: string; icon?: typeof SunIcon }[]
  onChange: (v: T) => void
  ariaLabel: string
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex w-fit gap-1 rounded-lg border bg-background p-1">
      {options.map((opt) => {
        const Icon = opt.icon
        const active = value === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {Icon ? <Icon className="size-3.5" /> : null}
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

export function SettingsPage() {
  const themeMode = useThemeStore((s) => s.mode)
  const setThemeMode = useThemeStore((s) => s.setMode)
  const streamMode = useAppSettingsStore((s) => s.streamMode)
  const setStreamMode = useAppSettingsStore((s) => s.setStreamMode)
  const identity = useIdentityStore((s) => s.identity)
  const [wizardOpen, setWizardOpen] = useState(false)

  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

  return (
    <div className="h-full min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-6 py-5">
        <div>
          <h1 className="text-base font-semibold">设置</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">外观、消息偏好与虚拟身份</p>
        </div>

        <Section title="外观" description="深浅色跟随主题 token，切换即时生效">
          <Segmented<ThemeMode>
            ariaLabel="主题模式"
            value={themeMode}
            onChange={setThemeMode}
            options={[
              { value: 'light', label: '浅色', icon: SunIcon },
              { value: 'dark', label: '深色', icon: MoonIcon },
              { value: 'system', label: '跟随系统', icon: MonitorIcon },
            ]}
          />
        </Section>

        <Section
          title="流式输出模式"
          description="bot 长回复的呈现方式；M1 仅保存偏好，打字机/分段聚合行为在 M2 接入"
        >
          <Segmented<StreamMode>
            ariaLabel="流式输出模式"
            value={streamMode}
            onChange={setStreamMode}
            options={[
              { value: 'typewriter', label: '打字机' },
              { value: 'segment', label: '分段聚合' },
            ]}
          />
        </Section>

        <Section title="虚拟身份" description="AstrBot 视角的账号身份（self_id 昵称与头像来源）">
          <div className="flex items-center gap-3">
            <InitialAvatar name={identity?.nickname || '?'} src={identity?.avatarPath} className="size-11" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{identity?.nickname ?? '未配置'}</p>
              <p className="text-xs text-muted-foreground">账号 ID：{identity?.qqNumber ?? '未配置'}</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => setWizardOpen(true)}>
              <PencilIcon data-icon="inline-start" />
              {identity ? '修改身份' : '配置身份'}
            </Button>
          </div>
        </Section>

        <Section title="关于" description="AstrLink — AstrBot 可视化对话桌面客户端">
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-xs">
            <dt className="text-muted-foreground">版本</dt>
            <dd className="font-mono">v{__APP_VERSION__}</dd>
            <dt className="text-muted-foreground">协议</dt>
            <dd>OneBot v11（反向 WS 客户端）</dd>
            <dt className="text-muted-foreground">技术栈</dt>
            <dd>Tauri 2 · React 18 · TypeScript · Tailwind CSS 4 · shadcn/ui · Zustand</dd>
            <dt className="text-muted-foreground">适配器</dt>
            <dd>{isTauri ? 'Tauri（真实实现）' : 'Mock（浏览器开发环境自动选择）'}</dd>
          </dl>
        </Section>
      </div>

      <IdentityWizard open={wizardOpen} onOpenChange={setWizardOpen} />
    </div>
  )
}
