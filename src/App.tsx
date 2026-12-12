/**
 * App 外壳：自绘标题栏（与界面融为一体）+ 左侧窄竖导航（消息/动态流/联系人/实例/设置；
 * 激活消息/联系人/实例/设置，动态流为禁用占位）+ 主区页面切换。消息页内为「会话列表 | 聊天窗」三栏布局。
 *
 * 启动接线（main.tsx 已调 initStores）：主题初始化 → 实例列表就绪后聚合加载会话 →
 * 无虚拟身份时首次自动弹出三步向导。
 * 动画：Motion 统一编排——MotionConfig reducedMotion="user" 跟随系统减弱动效；
 * 页面切换 AnimatePresence mode="wait"（150ms 级淡入淡出 + 轻位移）。
 * 演示入口（仅 mock 开发环境）：连接后控制台执行 `window.__astrlinkDemo.mockConnectionFlap()`
 * 触发连接抖动（reconnecting → connected），观察五态指示与重连轮次。
 */
import { useEffect, useState } from 'react'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { NavRail, type AppView } from '@/components/layout/nav-rail'
import { CustomTitlebar } from '@/components/layout/custom-titlebar'
import { Toaster } from '@/components/common/toaster'
import { IdentityWizard } from '@/components/identity/identity-wizard'
import { UpdateDialogs } from '@/components/settings/update-dialogs'
import { MessagesPage } from '@/pages/messages-page'
import { ContactsPage } from '@/pages/contacts-page'
import { InstancesPage } from '@/pages/instances-page'
import { SettingsPage } from '@/pages/settings-page'
import { initTheme } from '@/lib/theme'
import { useUpdateStore } from '@/lib/update-store'
import { getServices } from '@/services'
import { useIdentityStore, useInstanceStore, useSessionStore } from '@/stores'

/** 连接抖动演示接口（挂载于 window，仅供控制台演示；类型见 vite-env.d.ts） */
interface AstrLinkDemo {
  /** 触发一次连接抖动：connected → reconnecting（1.2s）→ connected */
  mockConnectionFlap: () => Promise<void>
}

declare global {
  interface Window {
    __astrlinkDemo?: AstrLinkDemo
  }
}

function App() {
  const [view, setView] = useState<AppView>('messages')
  const [wizardOpen, setWizardOpen] = useState(false)

  // 主题：应用持久化模式 + 监听系统明暗变化（幂等）
  useEffect(() => {
    initTheme()
  }, [])

  // 更新：恢复待安装包 + 启动 5 秒后静默检查（store 内幂等，StrictMode 双执行安全）
  useEffect(() => {
    void useUpdateStore.getState().init()
  }, [])

  // 实例列表加载完成后：标记首个实例为活跃 + 聚合加载全部会话列表（不自动连接；连接时机由用户操作）
  const instancesLoaded = useInstanceStore((s) => s.loaded)
  const activeInstanceId = useInstanceStore((s) => s.activeInstanceId)
  const sessionsLoaded = useSessionStore((s) => s.loaded)
  useEffect(() => {
    if (!instancesLoaded) return
    if (!activeInstanceId) {
      const first = useInstanceStore.getState().instances[0]
      if (first) useInstanceStore.getState().setActive(first.id)
    }
    if (!sessionsLoaded) void useSessionStore.getState().loadSessions()
  }, [instancesLoaded, activeInstanceId, sessionsLoaded])

  // 无虚拟身份（真实适配器首次启动）时自动弹出向导；mock 世界预置身份，可从设置页进入
  const identityLoaded = useIdentityStore((s) => s.loaded)
  const hasIdentity = useIdentityStore((s) => s.identity !== null)
  useEffect(() => {
    if (identityLoaded && !hasIdentity) setWizardOpen(true)
  }, [identityLoaded, hasIdentity])

  // 演示入口：仅在开发环境暴露 mock 连接抖动，生产构建不向全局 window 挂载内部调试接口
  useEffect(() => {
    if (!import.meta.env.DEV) return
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
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen min-h-[600px] min-w-[940px] flex-col overflow-hidden bg-background text-foreground">
        <CustomTitlebar />
        <div className="flex min-h-0 flex-1">
          <NavRail view={view} onViewChange={setView} />
          <main className="flex min-w-0 flex-1 flex-col">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={view}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="flex h-full min-w-0 flex-1"
              >
                {view === 'messages' ? <MessagesPage onGoInstances={() => setView('instances')} /> : null}
                {view === 'contacts' ? (
                  <ContactsPage
                    onGoMessages={() => setView('messages')}
                    onGoInstances={() => setView('instances')}
                  />
                ) : null}
                {view === 'instances' ? (
                  <InstancesPage onGoMessages={() => setView('messages')} />
                ) : null}
                {view === 'settings' ? <SettingsPage /> : null}
                {/* 动态流：M5 页面未实现；此处兜底渲染消息页 */}
                {view === 'dynamic' ? <MessagesPage onGoInstances={() => setView('instances')} /> : null}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
      <IdentityWizard open={wizardOpen} onOpenChange={setWizardOpen} />
      <UpdateDialogs />
      <Toaster />
    </MotionConfig>
  )
}

export default App
