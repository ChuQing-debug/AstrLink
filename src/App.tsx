/**
 * App 外壳：左侧窄竖导航（消息/动态流/联系人/实例/设置；M1 激活消息/实例/设置）
 * + 主区页面切换。消息页内为「会话列表 | 聊天窗」三栏布局。
 *
 * 启动接线（main.tsx 已调 initStores）：主题初始化 → 默认激活首个实例 →
 * 无虚拟身份时首次自动弹出三步向导。
 * 演示入口（验收用）：连接后控制台执行 `window.__astrlinkDemo.mockConnectionFlap()` 触发
 * 连接抖动（reconnecting → connected），观察五态指示与重连轮次。
 */
import { useEffect, useState } from 'react'
import { NavRail, type AppView } from '@/components/layout/nav-rail'
import { Toaster } from '@/components/common/toaster'
import { IdentityWizard } from '@/components/identity/identity-wizard'
import { MessagesPage } from '@/pages/messages-page'
import { InstancesPage } from '@/pages/instances-page'
import { SettingsPage } from '@/pages/settings-page'
import { initTheme } from '@/lib/theme'
import { getServices } from '@/services'
import { activateInstance, useIdentityStore, useInstanceStore } from '@/stores'

/** 连接抖动演示接口（挂载于 window，仅供控制台演示；类型见 vite-env.d.ts） */
interface AstrlinkDemo {
  /** 触发一次连接抖动：connected → reconnecting（1.2s）→ connected */
  mockConnectionFlap: () => Promise<void>
}

declare global {
  interface Window {
    __astrlinkDemo?: AstrlinkDemo
  }
}

function App() {
  const [view, setView] = useState<AppView>('messages')
  const [wizardOpen, setWizardOpen] = useState(false)

  // 主题：应用持久化模式 + 监听系统明暗变化（幂等）
  useEffect(() => {
    initTheme()
  }, [])

  // 默认激活首个实例并加载会话列表（不自动连接；连接时机由用户操作）
  const instancesLoaded = useInstanceStore((s) => s.loaded)
  const activeInstanceId = useInstanceStore((s) => s.activeInstanceId)
  useEffect(() => {
    if (!instancesLoaded || activeInstanceId) return
    const first = useInstanceStore.getState().instances[0]
    if (first) void activateInstance(first.id)
  }, [instancesLoaded, activeInstanceId])

  // 无虚拟身份（真实适配器首次启动）时自动弹出向导；mock 世界预置身份，可从设置页进入
  const identityLoaded = useIdentityStore((s) => s.loaded)
  const hasIdentity = useIdentityStore((s) => s.identity !== null)
  useEffect(() => {
    if (identityLoaded && !hasIdentity) setWizardOpen(true)
  }, [identityLoaded, hasIdentity])

  // 演示入口：暴露 mock 连接抖动（仅 mock 适配器实现该方法；探测式挂载，不引用 mock 模块）
  useEffect(() => {
    const connection = getServices().connection as unknown as { mockConnectionFlap?: () => Promise<void> }
    if (typeof connection.mockConnectionFlap === 'function') {
      window.__astrlinkDemo = {
        mockConnectionFlap: () => connection.mockConnectionFlap?.() ?? Promise.resolve(),
      }
    }
    return () => {
      delete window.__astrlinkDemo
    }
  }, [])

  return (
    <div className="flex h-screen min-h-[600px] min-w-[940px] overflow-hidden bg-background text-foreground">
      <NavRail view={view} onViewChange={setView} />
      <main className="flex min-w-0 flex-1 flex-col">
        {view === 'messages' ? <MessagesPage onGoInstances={() => setView('instances')} /> : null}
        {view === 'instances' ? (
          <InstancesPage onGoMessages={() => setView('messages')} />
        ) : null}
        {view === 'settings' ? <SettingsPage /> : null}
        {/* 动态流/联系人：M1 导航禁用占位，不可达；此处兜底渲染消息页 */}
        {view === 'dynamic' || view === 'contacts' ? (
          <MessagesPage onGoInstances={() => setView('instances')} />
        ) : null}
      </main>
      <IdentityWizard open={wizardOpen} onOpenChange={setWizardOpen} />
      <Toaster />
    </div>
  )
}

export default App
