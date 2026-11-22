/**
 * 会话列表（第二栏）：全实例聚合视图。按 updatedAt 倒序（store 已排序），头像（首字母占位）+
 * 标题 + 来源实例徽标（多实例时展示）+ 连接状态图标（实例名后，固定尺寸上下对齐）+
 * 最后消息预览 + 相对时间 + 未读徽标。点击 → openSession（拉取消息 + markRead）。
 * 动画：Motion 驱动——行增删/重排用 layout 弹簧（新消息顶起会话平滑滑动），未读徽标 pop。
 * 头部右侧「添加好友」入口（INC-1 v0.3.0）：隐藏式门控（无实例不渲染）；点击按解析链
 * （当前打开会话的实例 → 活跃实例标记 → 首个实例，lib/instance-profile.ts）归属目标实例，
 * 以 bindToInstance 模式挂载 AddFriendDialog（仅新增态，编辑目标恒 null）。
 */
import { useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { UserPlusIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConnectionDot } from '@/components/common/connection-badge'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { AddFriendDialog } from '@/components/contacts/add-friend-dialog'
import { formatRelativeTime } from '@/lib/format'
import { resolveAddFriendTargetInstanceId } from '@/lib/instance-profile'
import { resolveContactAvatarName, resolveSessionDisplay } from '@/lib/session-display'
import { cn } from '@/lib/utils'
import { useConnectionStore, useContactStore, useIdentityStore, useInstanceStore, useSessionStore } from '@/stores'
import type { Session } from '@/types'

export interface SessionListProps {
  className?: string
  /** 空态引导：跳转实例页 */
  onGoInstances: () => void
}

/** 行入场/重排/离场的统一弹簧 */
const ROW_SPRING = { type: 'spring' as const, stiffness: 500, damping: 38 }

export function SessionList({ className, onGoInstances }: SessionListProps) {
  const sessions = useSessionStore((s) => s.sessions)
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const instances = useInstanceStore((s) => s.instances)
  const activeInstanceId = useInstanceStore((s) => s.activeInstanceId)
  const identity = useIdentityStore((s) => s.identity)
  const connectionStates = useConnectionStore((s) => s.states)
  // R1：好友私聊会话头像锚定好友昵称（与气泡冻结昵称同源，备注编辑不漂移）；persona/群会话回落原口径
  const friends = useContactStore((s) => s.friends)

  /** 添加好友对话框开关（bind 模式，仅新增态；目标实例在挂载时按解析链解析） */
  const [addFriendOpen, setAddFriendOpen] = useState(false)

  /** 实例 id → 名称（来源实例徽标用）；多实例时才在会话项上展示 */
  const instanceNameById = new Map(instances.map((inst) => [inst.id, inst.name]))
  const showInstanceBadge = instances.length > 1

  /** 当前打开会话的所属实例（「添加好友」目标解析链第一优先；未打开会话为 null） */
  const activeSessionInstanceId = useMemo(
    () => sessions.find((s) => s.id === activeSessionId)?.instanceId ?? null,
    [sessions, activeSessionId],
  )
  /**
   * 「添加好友」目标实例（lib/instance-profile.ts 契约：当前打开会话的实例 → 活跃实例标记 →
   * 首个实例；无实例 null）。null 时入口按钮与对话框均不渲染（隐藏式门控）。
   */
  const addFriendInstanceId = useMemo(
    () => resolveAddFriendTargetInstanceId(instances, activeInstanceId, activeSessionInstanceId),
    [instances, activeInstanceId, activeSessionInstanceId],
  )

  /**
   * #4a：列表数据派生过滤（UI 层口径，契约注释钉死）：persona 主会话始终显示；其余会话仅在
   * 有聊天历史（updatedAt > 0）时显示——ensureSession 建出的空会话不占列表位，首条消息后进入。
   * 未读/排序逻辑不动（store 已按 updatedAt 倒序）。
   */
  const visibleSessions = useMemo(
    () =>
      sessions.filter(
        (s) => (s.type === 'private' && Boolean(identity?.qqNumber) && s.peerId === identity?.qqNumber) || s.updatedAt > 0,
      ),
    [sessions, identity],
  )

  const handleSelect = (session: Session) => {
    if (session.id === activeSessionId) return
    void useSessionStore.getState().openSession(session.id)
  }

  return (
    <aside className={cn('flex min-w-0 shrink-0 flex-col border-r bg-card', className)}>
      {/* 头部：标题 + 添加好友入口（隐藏式门控：无实例不渲染；按钮规格与联系人页头部一致） */}
      <header className="flex h-14 shrink-0 items-center border-b px-3">
        <span className="text-sm font-medium">消息</span>
        {instances.length > 0 ? (
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              title="添加好友"
              aria-label="添加好友"
              onClick={() => setAddFriendOpen(true)}
            >
              <UserPlusIcon />
            </Button>
          </div>
        ) : null}
      </header>

      {/* 列表 */}
      {instances.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-muted-foreground">
          <UserPlusIcon className="size-8 opacity-40" />
          <p className="text-xs">还没有实例配置</p>
          <Button variant="outline" size="sm" onClick={onGoInstances}>
            前往实例管理
          </Button>
        </div>
      ) : visibleSessions.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground">
          <p className="text-xs">暂无会话</p>
          <p className="text-xs opacity-70">连接实例后即可自动建立与 AstrBot 的对话</p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          <AnimatePresence initial={false}>
            {visibleSessions.map((session) => {
              const active = session.id === activeSessionId
              const instanceName = instanceNameById.get(session.instanceId)
              const display = resolveSessionDisplay(session, instances, identity)
              const contactAvatarName = resolveContactAvatarName(session, friends)
              // 验收改进 #2：persona 会话头像即实例头像——未配置头像时呈纯色色块（无字母），
              // 色相锚实例 id（改名不变色）；联系人/群会话保持首字母模式不动
              const isInstanceAvatar =
                session.type === 'private' && Boolean(identity?.qqNumber) && session.peerId === identity?.qqNumber
              const connState = connectionStates[session.instanceId]
              return (
                <motion.button
                  type="button"
                  key={session.id}
                  layout
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={ROW_SPRING}
                  onClick={() => handleSelect(session)}
                  className={cn(
                    'flex w-full items-center gap-2.5 px-2.5 py-2 text-left outline-none transition-colors duration-150',
                    active ? 'bg-accent' : 'hover:bg-muted/60',
                  )}
                >
                  <InitialAvatar
                    name={contactAvatarName ?? display.title}
                    src={display.avatarSrc}
                    hueSeed={isInstanceAvatar ? session.instanceId : undefined}
                    variant={isInstanceAvatar && !display.avatarSrc ? 'solid' : 'letters'}
                    shape={session.type === 'group' ? 'square' : 'circle'}
                    className="size-10 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate text-sm font-medium">{display.title}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {formatRelativeTime(session.updatedAt)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <span
                        className={cn(
                          'flex min-w-0 flex-1 items-center gap-1.5 text-xs',
                          session.unread > 0 ? 'text-foreground/80' : 'text-muted-foreground',
                        )}
                      >
                        {showInstanceBadge && instanceName ? (
                          <Badge
                            variant="outline"
                            className="h-4 max-w-20 shrink-0 px-1 text-[10px] font-normal text-muted-foreground"
                            title={`来源实例：${instanceName}`}
                          >
                            <span className="max-w-full truncate">{instanceName}</span>
                          </Badge>
                        ) : null}
                        <ConnectionDot state={connState} label={instanceName} />
                        <span className="min-w-0 truncate">{session.lastMessagePreview || '（无消息）'}</span>
                      </span>
                      <AnimatePresence>
                        {session.unread > 0 ? (
                          <motion.span
                            key={session.unread}
                            initial={{ scale: 0.4, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.4, opacity: 0 }}
                            transition={{ type: 'spring', stiffness: 600, damping: 26 }}
                            className="inline-flex shrink-0"
                          >
                            <Badge className="h-4.5 min-w-4.5 px-1.5 text-[11px]" aria-label={`未读 ${session.unread} 条`}>
                              {session.unread > 99 ? '99+' : session.unread}
                            </Badge>
                          </motion.span>
                        ) : null}
                      </AnimatePresence>
                    </div>
                  </div>
                </motion.button>
              )
            })}
          </AnimatePresence>
        </div>
      )}

      {/* 添加好友对话框（bind 模式：按解析链目标实例派生预填；仅新增态，编辑目标恒 null） */}
      {addFriendInstanceId ? (
        <AddFriendDialog
          open={addFriendOpen}
          onOpenChange={setAddFriendOpen}
          instanceId={addFriendInstanceId}
          instanceName={instanceNameById.get(addFriendInstanceId) ?? '当前实例'}
          bindToInstance
        />
      ) : null}
    </aside>
  )
}
