/**
 * 会话列表（第二栏）：按 updatedAt 倒序（store 已排序），头像（首字母占位）+ 标题 +
 * 最后消息预览（服务层已拼接，非文本段为 [图片]/[语音] 占位）+ 相对时间 + 未读徽标。
 * 点击 → openSession（拉取消息 + markRead）。顶部展示当前实例连接状态与手动连接/断开。
 */
import { PlugZapIcon, UnplugIcon, UserPlusIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConnectionBadge } from '@/components/common/connection-badge'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { formatRelativeTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useConnectionStore, useInstanceStore, useSessionStore } from '@/stores'
import type { Session } from '@/types'

export interface SessionListProps {
  className?: string
  /** 空态引导：跳转实例页 */
  onGoInstances: () => void
}

export function SessionList({ className, onGoInstances }: SessionListProps) {
  const sessions = useSessionStore((s) => s.sessions)
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const activeInstanceId = useInstanceStore((s) => s.activeInstanceId)
  const activeInstanceName = useInstanceStore((s) =>
    s.instances.find((i) => i.id === s.activeInstanceId)?.name,
  )
  const connectionState = useConnectionStore((s) =>
    activeInstanceId ? s.states[activeInstanceId] : undefined,
  )

  const handleSelect = (session: Session) => {
    if (session.id === activeSessionId) return
    void useSessionStore.getState().openSession(session.id)
  }

  const handleToggleConnect = () => {
    if (!activeInstanceId) return
    const store = useConnectionStore.getState()
    const status = store.states[activeInstanceId]?.status
    if (status === 'connected' || status === 'connecting' || status === 'reconnecting') {
      store.disconnect(activeInstanceId)
    } else {
      void store.connect(activeInstanceId).catch(() => undefined)
    }
  }

  const status = activeInstanceId ? connectionState?.status : undefined
  const busy = status === 'connected' || status === 'connecting' || status === 'reconnecting'

  return (
    <aside className={cn('flex min-w-0 shrink-0 flex-col border-r bg-card', className)}>
      {/* 头部：标题 + 连接状态 + 连接/断开 */}
      <header className="flex h-14 shrink-0 flex-col justify-center gap-0.5 border-b px-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">{activeInstanceName ?? '消息'}</span>
          {activeInstanceId ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleToggleConnect}
              className="h-7 gap-1 px-2 text-xs"
              aria-label={busy ? '断开连接' : '连接实例'}
            >
              {busy ? <UnplugIcon /> : <PlugZapIcon />}
              {busy ? '断开' : '连接'}
            </Button>
          ) : null}
        </div>
        <ConnectionBadge state={activeInstanceId ? connectionState : undefined} compact />
      </header>

      {/* 列表 */}
      {!activeInstanceId ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-muted-foreground">
          <UserPlusIcon className="size-8 opacity-40" />
          <p className="text-xs">尚未选择实例</p>
          <Button variant="outline" size="sm" onClick={onGoInstances}>
            前往实例管理
          </Button>
        </div>
      ) : sessions.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground">
          <p className="text-xs">该实例下暂无会话</p>
          <p className="text-xs opacity-70">连接实例后即可收发消息</p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {sessions.map((session) => {
            const active = session.id === activeSessionId
            return (
              <button
                type="button"
                key={session.id}
                onClick={() => handleSelect(session)}
                className={cn(
                  'flex w-full items-center gap-2.5 px-2.5 py-2 text-left outline-none transition-colors',
                  active ? 'bg-accent' : 'hover:bg-muted/60',
                )}
              >
                <InitialAvatar name={session.title} shape={session.type === 'group' ? 'square' : 'circle'} className="size-10 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-medium">{session.title}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {formatRelativeTime(session.updatedAt)}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <span className={cn('min-w-0 flex-1 truncate text-xs', session.unread > 0 ? 'text-foreground/80' : 'text-muted-foreground')}>
                      {session.lastMessagePreview || '（无消息）'}
                    </span>
                    {session.unread > 0 ? (
                      <Badge className="h-4.5 min-w-4.5 shrink-0 px-1.5 text-[11px]" aria-label={`未读 ${session.unread} 条`}>
                        {session.unread > 99 ? '99+' : session.unread}
                      </Badge>
                    ) : null}
                  </div>
                </div>
              </button>
            )
          })}
        </div>
      )}
    </aside>
  )
}
