/**
 * App 外壳：自绘标题栏（与界面融为一体）+ 左侧窄竖导航（消息/动态流/联系人/实例；
 * 顶部头像进入用户主页）+ 主区页面切换（含用户主页 profile 视图）。消息页内为
 * 「会话列表 | 聊天窗」三栏布局。
 * 根层弹窗：设置弹窗、实例主页弹窗（任意实例头像点击）、动态详情弹窗、动态编辑弹窗、
 * 用户主页内二级资料编辑弹窗（ProfileDialog 仅由用户主页按钮触发）、身份向导、图片查看器。
 *
 * 启动接线（main.tsx 已调 initStores）：主题初始化 → 实例列表就绪后聚合加载会话 →
 * 无虚拟身份时首次自动弹出三步向导。
 * 动画：Motion 统一编排——MotionConfig reducedMotion="user" 跟随系统减弱动效；
 * 页面切换 AnimatePresence mode="wait"（150ms 级淡入淡出 + 轻位移）。
 * 演示入口（仅 mock 开发环境）：连接后控制台执行 `window.__astrlinkDemo.mockConnectionFlap()`
 * 触发连接抖动（reconnecting → connected），观察五态指示与重连轮次。
 */
import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { NavRail } from '@/components/layout/nav-rail'
import { CustomTitlebar } from '@/components/layout/custom-titlebar'
import { Toaster } from '@/components/common/toaster'
import { IdentityWizard } from '@/components/identity/identity-wizard'
import { SettingsDialog } from '@/components/settings/settings-dialog'
import { UpdateDialogs } from '@/components/settings/update-dialogs'
import { ImageViewer } from '@/components/chat/image-viewer'
import { FeedDetailDialog } from '@/components/dynamic/feed-detail-dialog'
import { FeedEditDialog } from '@/components/dynamic/feed-edit-dialog'
import { InstanceProfileDialog } from '@/components/profile/instance-profile-dialog'
import { MessagesPage } from '@/pages/messages-page'
import { ContactsPage } from '@/pages/contacts-page'
import { InstancesPage } from '@/pages/instances-page'
import { DynamicPage } from '@/pages/dynamic-page'
import { ProfilePage } from '@/pages/profile-page'
import { initTheme } from '@/lib/theme'
import { initLocale } from '@/lib/i18n'
import { useUpdateStore } from '@/lib/update-store'
import { getServices } from '@/services'
import {
  useDynamicStore,
  useIdentityStore,
  useInstanceStore,
  useNavigationStore,
  useSessionStore,
} from '@/stores'
import type { FeedPost } from '@/types'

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
  // 主视图放全局 navigationStore：作者头像点用户主页、实例主页「发消息」等跨层导航统一经 store
  const view = useNavigationStore((s) => s.view)
  const setView = useNavigationStore((s) => s.setView)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)

  // 根层动态详情/编辑弹窗（跨页面共享：动态流、用户主页、实例主页都经 dynamicStore 打开）
  const detailPostId = useDynamicStore((s) => s.detailPostId)
  const editingPostId = useDynamicStore((s) => s.editingPostId)
  const dynamicLists = useDynamicStore((s) => s.lists)
  const dynamicDetails = useDynamicStore((s) => s.details)
  const editingPost: FeedPost | null = useMemo(() => {
    if (!editingPostId) return null
    const fromDetail = dynamicDetails[editingPostId]?.detail
    if (fromDetail) return fromDetail
    for (const list of Object.values(dynamicLists)) {
      const hit = list.posts.find((post) => post.id === editingPostId)
      if (hit) return hit
    }
    return null
  }, [editingPostId, dynamicDetails, dynamicLists])

  // 主题与语言：应用持久化模式 + 监听系统明暗/语言变化（幂等）
  useEffect(() => {
    initTheme()
    initLocale()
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

  // 无虚拟身份（真实适配器首次启动）时自动弹出向导；mock 世界预置身份
  const identity = useIdentityStore((s) => s.identity)
  const identityLoaded = useIdentityStore((s) => s.loaded)
  const hasIdentity = identity !== null
  useEffect(() => {
    if (identityLoaded && !hasIdentity) setWizardOpen(true)
  }, [identityLoaded, hasIdentity])

  // 顶部头像：已有身份 → 进入用户主页；无身份 → 首次配置向导（不再直接打开资料编辑弹窗）
  const handleOpenProfile = (): void => {
    if (!identity) {
      setWizardOpen(true)
      return
    }
    setView('profile')
  }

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
          <NavRail
            view={view}
            onViewChange={setView}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenProfile={handleOpenProfile}
          />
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
                {view === 'dynamic' ? <DynamicPage /> : null}
                {view === 'contacts' ? (
                  <ContactsPage
                    onGoMessages={() => setView('messages')}
                    onGoInstances={() => setView('instances')}
                  />
                ) : null}
                {view === 'instances' ? (
                  <InstancesPage onGoMessages={() => setView('messages')} />
                ) : null}
                {view === 'profile' ? <ProfilePage /> : null}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <InstanceProfileDialog />
      <FeedDetailDialog
        postId={detailPostId}
        onClose={() => useDynamicStore.getState().closeDetail()}
        onEdit={(postId) => useDynamicStore.getState().openEdit(postId)}
      />
      <FeedEditDialog
        post={editingPost}
        onClose={() => useDynamicStore.getState().closeEdit()}
      />
      <IdentityWizard open={wizardOpen} onOpenChange={setWizardOpen} />
      <UpdateDialogs />
      <ImageViewer />
      <Toaster />
    </MotionConfig>
  )
}

export default App
