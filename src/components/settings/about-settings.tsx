/**
 * 设置弹窗「关于」栏：应用内更新（渠道/检查/下载/重启安装）+ 应用介绍与版本号。
 * 更新逻辑仍由 UpdateSection / UpdateDialogs 承担（后者挂在 App 根部）。
 */
import { Section } from '@/components/settings/section'
import { UpdateSection } from '@/components/settings/update-section'
import { useT } from '@/lib/i18n'

export function AboutSettings() {
  const t = useT()

  return (
    <div className="flex flex-col gap-4">
      <UpdateSection />

      <Section title={t('关于')}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5 text-xs leading-relaxed text-muted-foreground">
            <p>
              {t(
                'AstrLink 是一个为 AstrBot 提供可视化对话界面的桌面客户端，让你在一个窗口里管理多个实例、联系人与群聊。',
              )}
            </p>
            <p>{t('本项目基于 AGPL-3.0 协议开源。')}</p>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-xs">
            <dt className="text-muted-foreground">{t('版本')}</dt>
            <dd className="font-mono">v{__APP_VERSION__}</dd>
          </dl>
        </div>
      </Section>
    </div>
  )
}
