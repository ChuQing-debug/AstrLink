/**
 * 会话列表（第二栏）：全实例聚合视图。按 updatedAt 倒序（store 已排序），头像（首字母占位）+
 * 标题 + 来源实例徽标（多实例时展示）+ 连接状态图标（实例名后，固定尺寸上下对齐）+
 * 最后消息预览 + 相对时间 + 未读徽标。点击 → openSession（拉取消息 + markRead）。
 * 动画：Motion 驱动——行增删/重排用 layout 弹簧（新消息顶起会话平滑滑动），未读徽标 pop。
 * INC-2（方案 A 实例条目一体化）：bind 机制退役——persona 主会话展示直接跟随实例资料
 * （resolveSessionDisplay），头部不再设「添加好友」入口，联系人添加统一走联系人页。
 * INC-3 v0.4.0：群会话头像接群条目 avatarPath（resolveGroupAvatar）。
 * E1（真机验收行为变更）：列表不再自动出现实例 persona 主会话——persona 会话（private 且
 * peer=虚拟身份账号）恒隐藏（即使有历史）；其余私聊须「好友表存在该 peer 的 friend 行」或
 * 「updatedAt>0（有历史）」；群会话仍按 nonSelfMemberCount>1。即配置/连接实例不会凭空新增
 * 列表项，用户手动添加好友后该会话才出现；有历史的 stranger / 已删好友会话保持既有轻绑定可见。
 */
import { useMemo } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { UserPlusIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConnectionDot } from '@/components/common/connection-badge'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { formatRelativeTime } from '@/lib/format'
import { resolveContactAvatar, resolveGroupAvatar, resolveSessionDisplay } from '@/lib/session-display'
import { cn } from '@/lib/utils'
import { PERSONA_PEER_ID } from '@/services/contacts'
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
  const identity = useIdentityStore((s) => s.identity)
  const connectionStates = useConnectionStore((s) => s.states)
  // R1/2026-11-26：好友私聊头像解析与联系人页好友行同源（昵称锚字形/色相、接 avatarPath）；
  // persona/群会话回落原口径
  // E1：同一聚合镜像另作私聊显示门控（手动添加的好友即使无消息也显示）
  const friends = useContactStore((s) => s.friends)
  // INC-3 v0.4.0：群会话显示门控消费群镜像（contactStore 启动即载、写路径自动重拉，直接订阅即可）
  const groups = useContactStore((s) => s.groups)

  /** 实例 id → 名称（来源实例徽标用）；多实例时才在会话项上展示 */
  const instanceNameById = new Map(instances.map((inst) => [inst.id, inst.name]))
  const showInstanceBadge = instances.length > 1

  /**
   * #4a + INC-3 v0.4.0 + E1：列表数据派生过滤（UI 层口径，契约注释钉死），三支：
   * 1. persona 主会话（private 且 peer=虚拟身份账号）恒隐藏——配置/连接实例不再自动占列表位；
   * 2. 其余私聊：好友表存在该 peer 的 friend 行（排除 persona 合成条目）或 updatedAt > 0 时显示
   *    ——手动添加的好友无消息也可见；未添加的不会凭空出现；有历史的 stranger/已删好友会话
   *    保持既有轻绑定可见口径；
   * 3. 群会话按 contactStore.groups 对应条目 nonSelfMemberCount > 1 显示（不含本人的成员数，
   *    缺数据按 0 不显示）——门控独立于 updatedAt（ensure 群会话 updatedAt=0 无消息也须可见）。
   * 门控只落本组件派生，禁止下沉 store/服务层。防串扰：好友索引按 (instanceId:userId) 聚合
   * 建 Set（只读镜像，不改写条目），避免每行 O(n) 查找。未读/排序逻辑不动（store 已按倒序）。
   */
  const visibleSessions = useMemo(() => {
    // 群门控索引：(instanceId:groupId) → 不含本人的成员数（缺数据按 0）
    const nonSelfCountByKey = new Map(groups.map((g) => [`${g.instanceId}:${g.groupId}`, g.nonSelfMemberCount ?? 0]))
    // 好友门控索引：(instanceId:userId) 为 friend 行（stranger 条目与 persona 合成条目不计入）
    const friendKeys = new Set<string>()
    for (const f of friends) {
      if (f.userId === PERSONA_PEER_ID || (f.kind ?? 'friend') !== 'friend') continue
      friendKeys.add(`${f.instanceId}:${f.userId}`)
    }
    const selfPeerId = identity?.qqNumber
    // 机器人账号会话（V7 身份拆分）：机器人账号不可作为虚拟好友出现，历史会话一并隐藏
    const botSelfIds = new Set(
      instances.map((inst) => inst.botSelfId).filter((id): id is string => Boolean(id)),
    )
    return sessions.filter((s) => {
      if (s.type === 'private') {
        if (botSelfIds.has(s.peerId) && s.peerId !== selfPeerId) return false
        // E1-1：persona 主会话无历史且未主动打开时隐藏（避免配置实例就占列表位）；
        // 有历史或当前选中时显示（AstrBot 聊天入口需要可达）
        if (selfPeerId && s.peerId === selfPeerId) return s.updatedAt > 0 || s.id === activeSessionId
        // E1-2：手动添加的好友（friend 行）或已有聊天历史
        return friendKeys.has(`${s.instanceId}:${s.peerId}`) || s.updatedAt > 0
      }
      return (nonSelfCountByKey.get(`${s.instanceId}:${s.peerId}`) ?? 0) > 1
    })
  }, [sessions, identity, friends, groups, instances, activeSessionId])

  const handleSelect = (session: Session) => {
    if (session.id === activeSessionId) return
    void useSessionStore.getState().openSession(session.id)
  }

  return (
    <aside className={cn('flex min-w-0 shrink-0 flex-col border-r bg-card', className)}>
      {/* 头部：标题（INC-2：bind 退役后无「添加好友」入口，联系人添加统一走联系人页） */}
      <header className="flex h-14 shrink-0 items-center border-b px-3">
        <span className="text-sm font-medium">消息</span>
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
          <p className="text-xs opacity-70">添加好友或加入群聊后开始对话</p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          <AnimatePresence initial={false}>
            {visibleSessions.map((session) => {
              const active = session.id === activeSessionId
              const instanceName = instanceNameById.get(session.instanceId)
              const display = resolveSessionDisplay(session, instances, identity)
              const contactAvatar = resolveContactAvatar(session, friends)
              // INC-3 v0.4.0：群会话头像接群条目 avatarPath（无则 null 回落既有首字母口径不动）
              const groupAvatarSrc = resolveGroupAvatar(session, groups)
              const connState = connectionStates[session.instanceId]
              // D3：无消息会话（updatedAt=0，如手动加好友 ensured 出的空会话 / 达标群空会话）
              // 不渲染相对时间（formatRelativeTime(0) 会落绝对日期分支出 1970/1/1）。
              // 保留时间位 span（结构/行高不变），仅内容留空；updatedAt>0 口径完全不动。
              const showTime = session.updatedAt > 0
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
                    name={contactAvatar?.name ?? display.title}
                    src={contactAvatar?.src ?? groupAvatarSrc ?? display.avatarSrc}
                    shape={session.type === 'group' ? 'square' : 'circle'}
                    className="size-10 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate text-sm font-medium">{display.title}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {showTime ? formatRelativeTime(session.updatedAt) : null}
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
    </aside>
  )
}
