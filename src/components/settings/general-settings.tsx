/**
 * 设置弹窗「通用」栏：外观（主题三态）、语言（跟随系统 / 简体中文 / 繁體中文 / English）、
 * 输出模式、允许后台运行（默认关闭）、通信传输模式（只读，当前仅 WebSocket）。
 * 虚拟身份/个人资料不在此处——顶部头像进入用户主页，编辑资料由主页按钮打开二级 ProfileDialog。
 */
import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react'

import { Section, Segmented } from '@/components/settings/section'
import { Switch } from '@/components/ui/switch'
import { useT, useLocaleStore, type LocaleMode } from '@/lib/i18n'
import { useAppSettingsStore, type StreamMode } from '@/lib/settings'
import { useThemeStore, type ThemeMode } from '@/lib/theme'

export function GeneralSettings() {
  const t = useT()
  const themeMode = useThemeStore((s) => s.mode)
  const setThemeMode = useThemeStore((s) => s.setMode)
  const localeMode = useLocaleStore((s) => s.mode)
  const setLocaleMode = useLocaleStore((s) => s.setMode)
  const streamMode = useAppSettingsStore((s) => s.streamMode)
  const setStreamMode = useAppSettingsStore((s) => s.setStreamMode)
  const backgroundRun = useAppSettingsStore((s) => s.backgroundRun)
  const setBackgroundRun = useAppSettingsStore((s) => s.setBackgroundRun)

  return (
    <div className="flex flex-col gap-4">
      <Section title={t('外观')} description={t('深浅色跟随主题 token，切换即时生效')}>
        <Segmented<ThemeMode>
          ariaLabel={t('主题模式')}
          value={themeMode}
          onChange={setThemeMode}
          options={[
            { value: 'light', label: t('浅色'), icon: SunIcon },
            { value: 'dark', label: t('深色'), icon: MoonIcon },
            { value: 'system', label: t('跟随系统'), icon: MonitorIcon },
          ]}
        />
      </Section>

      <Section title={t('语言')} description={t('界面显示语言')}>
        <Segmented<LocaleMode>
          ariaLabel={t('界面语言')}
          value={localeMode}
          onChange={setLocaleMode}
          options={[
            { value: 'system', label: t('跟随系统'), icon: MonitorIcon },
            // 语言名用各自语言书写（endonym），不参与翻译
            { value: 'zh-CN', label: '简体中文' },
            { value: 'zh-TW', label: '繁體中文' },
            { value: 'en', label: 'English' },
          ]}
        />
      </Section>

      <Section title={t('输出模式')} description={t('默认 = 消息到达后直接完整显示；流式 = 新到达的接收消息逐字显示')}>
        <Segmented<StreamMode>
          ariaLabel={t('输出模式')}
          value={streamMode}
          onChange={setStreamMode}
          options={[
            { value: 'default', label: t('默认') },
            { value: 'streaming', label: t('流式') },
          ]}
        />
      </Section>

      <Section title={t('后台与通知')} description={t('允许后台运行：开启后关闭窗口时隐藏到系统托盘并继续接收新消息；关闭时关闭窗口即退出程序')}>
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t('允许后台运行')}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t('关闭窗口后仍在后台运行并接收新消息（显示系统托盘，默认关闭）')}
            </p>
          </div>
          <Switch
            aria-label={t('允许后台运行')}
            checked={backgroundRun}
            onCheckedChange={setBackgroundRun}
          />
        </label>
      </Section>

      <Section title={t('通信传输模式')} description={t('与 AstrBot 的消息通道')}>
        <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-sm font-medium">WebSocket</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{t('OneBot v11 反向 WS；当前唯一传输方式')}</p>
          </div>
          <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">{t('只读')}</span>
        </div>
      </Section>
    </div>
  )
}
