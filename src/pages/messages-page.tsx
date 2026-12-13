/**
 * 消息页（M1 主视图）：会话列表 | 聊天窗 三栏主区；无选中会话时聊天窗显示空态。
 */
import { MessagesSquareIcon } from 'lucide-react'
import { ChatWindow } from '@/components/chat/chat-window'
import { SessionList } from '@/components/chat/session-list'
import { useT } from '@/lib/i18n'
import { useSessionStore } from '@/stores'
import type { AppView } from '@/components/layout/nav-rail'

export interface MessagesPageProps {
  onGoInstances: () => void
  /** 预留：M2/M3 页面切换回调透传 */
  onViewChange?: (view: AppView) => void
}

export function MessagesPage({ onGoInstances }: MessagesPageProps) {
  const t = useT()
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const activeSession = useSessionStore((s) =>
    s.activeSessionId ? s.sessions.find((item) => item.id === s.activeSessionId) : undefined,
  )

  return (
    <div className="flex h-full min-w-0 flex-1">
      <SessionList className="w-[248px]" onGoInstances={onGoInstances} />
      <section className="flex min-w-0 flex-1 flex-col" aria-label={t('聊天窗')}>
        {activeSession && activeSessionId ? (
          <ChatWindow session={activeSession} />
        ) : (
          <div className="flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
            <MessagesSquareIcon className="size-12 opacity-30" />
            <p className="text-sm">{t('选择一个会话开始聊天')}</p>
            <p className="text-xs opacity-70">{t('多实例会话聚合展示；数据按实例隔离存储')}</p>
          </div>
        )}
      </section>
    </div>
  )
}
