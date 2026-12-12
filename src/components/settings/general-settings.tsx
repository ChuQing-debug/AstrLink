/**
 * 设置弹窗「通用」栏：外观（主题三态）、语言（只读，当前仅简体中文）、流式输出模式。
 * 虚拟身份/个人资料不在此处——顶部头像打开独立的 ProfileDialog。
 */
import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react'

import { Section, Segmented } from '@/components/settings/section'
import { useAppSettingsStore, type StreamMode } from '@/lib/settings'
import { useThemeStore, type ThemeMode } from '@/lib/theme'

export function GeneralSettings() {
  const themeMode = useThemeStore((s) => s.mode)
  const setThemeMode = useThemeStore((s) => s.setMode)
  const streamMode = useAppSettingsStore((s) => s.streamMode)
  const setStreamMode = useAppSettingsStore((s) => s.setStreamMode)

  return (
    <div className="flex flex-col gap-4">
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

      <Section title="语言" description="界面显示语言">
        <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-sm font-medium">简体中文</p>
            <p className="mt-0.5 text-xs text-muted-foreground">当前仅支持简体中文</p>
          </div>
          <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">只读</span>
        </div>
      </Section>

      <Section title="流式输出模式" description="bot 长回复的呈现方式；打字机逐字显示，分段聚合把连发消息合并进同一气泡">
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
    </div>
  )
}
