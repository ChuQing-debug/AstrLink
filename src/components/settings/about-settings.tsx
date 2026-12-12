/**
 * 设置弹窗「关于」栏：应用内更新（渠道/检查/下载/重启安装）与版本信息。
 * 更新逻辑仍由 UpdateSection / UpdateDialogs 承担（后者挂在 App 根部）。
 */
import { Section } from '@/components/settings/section'
import { UpdateSection } from '@/components/settings/update-section'

export function AboutSettings() {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

  return (
    <div className="flex flex-col gap-4">
      <UpdateSection />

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
  )
}
