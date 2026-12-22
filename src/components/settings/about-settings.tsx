/**
 * 设置弹窗「关于」栏：应用内更新（渠道/检查/下载/重启安装）+ 应用介绍与版本号 + 反馈渠道。
 * 更新逻辑仍由 UpdateSection / UpdateDialogs 承担（后者挂在 App 根部）。
 * 2026-12-14 用户指定：反馈渠道展示「QQ群:1097711732」，点击群号复制到剪贴板
 * （复制失败时回退系统浏览器打开公开 Issues 反馈页）。
 */
import { Section } from '@/components/settings/section'
import { UpdateSection } from '@/components/settings/update-section'
import { useT } from '@/lib/i18n'
import { SUPPORT_GROUP_ID, openSupportGroup } from '@/lib/support'

export function AboutSettings() {
  const t = useT()
  const intro = t(
    'AstrLink 是一个为 AstrBot 提供可视化对话界面的桌面客户端，让你在一个窗口里管理多个实例、联系人与群聊。',
  )
  const brandPrefix = 'AstrLink'
  const introRest = intro.startsWith(brandPrefix) ? intro.slice(brandPrefix.length) : ''

  return (
    <div className="flex flex-col gap-4">
      <UpdateSection />

      <Section title={t('关于')}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5 text-xs leading-relaxed text-muted-foreground">
            <p>
              {introRest ? (
                <>
                  <span className="font-brand font-bold">{brandPrefix}</span>
                  {introRest}
                </>
              ) : (
                intro
              )}
            </p>
            <p>{t('本项目基于 AGPL-3.0 协议开源。')}</p>
          </div>
          <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-6 gap-y-1.5 text-xs">
            <dt className="text-muted-foreground">{t('版本')}</dt>
            <dd className="font-mono">v{__APP_VERSION__}</dd>
            <dt className="text-muted-foreground">{t('反馈渠道')}</dt>
            <dd>
              {/* 文本为「QQ群:1097711732」；只有群号可点击 → 复制群号（失败回退打开公开反馈页） */}
              <span className="text-muted-foreground">
                {t('QQ群:')}
                <button
                  type="button"
                  onClick={() => void openSupportGroup()}
                  className="cursor-pointer font-mono text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  title={t('点击复制群号')}
                  aria-label={t('复制反馈群号 {id}', { id: SUPPORT_GROUP_ID })}
                >
                  {SUPPORT_GROUP_ID}
                </button>
              </span>
            </dd>
          </dl>
        </div>
      </Section>
    </div>
  )
}
