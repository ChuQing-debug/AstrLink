/**
 * 会话列表（第二栏）：全实例聚合视图。按 updatedAt 倒序（store 已排序），头像（首字母占位）+
 * 标题 + 连接状态图标（固定尺寸上下对齐）+ 最后消息预览 + 相对时间 + 未读徽标。
 * 点击 → openSession（拉取消息 + markRead）。
 * 动画：Motion 驱动——行增删/重排用 layout 弹簧（新消息顶起会话平滑滑动），未读徽标 pop。
 * V8（好友列表绑定实例名单）：每个配置实例的内置好友（origin='instance'）是真实联系人条目——
 * persona 主会话（peer=用户虚拟身份）标题/头像与其完全同源（resolveSessionDisplay 读好友记录），
 * 列表项与联系人页好友行同款占位（色相锚实例 id、无头像纯色）；会话存在即显示（不再要求有历史）。
 * 2026-12-21：会话行不再显示来源实例徽标（多实例时也只在连接状态圆点悬停提示里带实例名），
 * 机器人会话标题按备注 > 昵称 > 实例名称解析（统一经 resolveSessionDisplay）。
 * INC-3 v0.4.0：群会话头像接群条目 avatarPath（resolveGroupAvatar）。
 * E1（真机验收行为变更）：列表不凭空新增条目——persona 主会话须已由连接层/入口 ensure；
 * 其余私聊须「好友表存在该 peer 的 friend 行」或「updatedAt>0（有历史）」；群会话按
 * isGroupSessionVisible（不含本人的成员数 ≥ 1 / 有历史 / 当前选中；2026-12-14 由 >1 放宽）。
 * 机器人账号（botSelfId）会话恒隐藏（V7 身份拆分）。
 * 右键菜单「从当前页面移除显示」：只从列表隐藏该行（不删聊天记录/不动联系人库），隐藏键
 * 持久化在 localStorage；在联系人列表 / 实例管理再次打开该会话时自动恢复显示。
 */
import { useMemo } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { EyeOffIcon, UsersIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConnectionDot } from '@/components/common/connection-badge'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { InstanceAvatarButton } from '@/components/common/instance-avatar-button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { formatRelativeTime } from '@/lib/format'
import { useT } from '@/lib/i18n'
import { isSessionHidden, useHiddenSessionsStore } from '@/lib/hidden-sessions'
import { toast } from '@/lib/toast'
import { localizePreview, resolveContactAvatar, resolveGroupAvatar, resolveSessionDisplay } from '@/lib/session-display'
import { isGroupSessionVisible } from '@/lib/session-visibility'
import { mergeGroupConversations } from '@/lib/group-conversations'
import { cn } from '@/lib/utils'
import { PERSONA_PEER_ID } from '@/services/contacts'
import { deriveBotSelfId } from '@/services/utils'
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
  const t = useT()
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
  // 右键「从当前页面移除显示」的隐藏键集合（localStorage 持久化；打开会话时自动恢复）
  const hiddenKeys = useHiddenSessionsStore((s) => s.hiddenKeys)

  /** 实例 id → 名称（连接状态圆点悬停提示用） */
  const instanceNameById = new Map(instances.map((inst) => [inst.id, inst.name]))

  /**
   * #4a + INC-3 v0.4.0 + V8：列表数据派生过滤（UI 层口径，契约注释钉死），三支：
   * 1. persona 主会话（private 且 peer=虚拟身份账号）在该实例存在内置好友条目时显示
   *    （V8：每配置实例恒有一条，会话由连接层/实例卡「聊天」入口 ensure；存在即显示，
   *    不再要求有历史），并保留 updatedAt>0 / 当前选中放行（历史与打开态兼容）；
   * 2. 其余私聊：好友表存在该 peer 的 friend 行（排除内置条目）或 updatedAt > 0 时显示
   *    ——手动添加的好友无消息也可见；未添加的不会凭空出现；有历史的 stranger/已删好友会话
   *    保持既有轻绑定可见口径；
   * 3. 群会话按 contactStore.groups 对应条目派生可见性（isGroupSessionVisible）：不含本人的
   *    成员数 ≥ 1、或已有聊天历史、或当前选中即显示；空群（仅本人/成员表缺失且无历史）不占位。
   *    2026-12-14 修订：原阈值 > 1 会把「本人 + 1 个机器人/好友」这类群整组隐藏，建完群在消息页
   *    看不到、进不去群聊（群成员全部来自本应用联系人库，一人一机器人即可成组对话）。
   * 门控只落本组件派生，禁止下沉 store/服务层。防串扰：好友索引按 (instanceId:userId) 聚合
   * 建 Set（只读镜像，不改写条目），避免每行 O(n) 查找。未读/排序逻辑不动（store 已按倒序）。
   */
  const visibleSessions = useMemo(() => {
    // 群门控索引：(instanceId:groupId) → 群条目（缺条目按「无成员」处理，由历史/选中兜底）
    const groupByKey = new Map(groups.map((g) => [`${g.instanceId}:${g.groupId}`, g]))
    // 好友门控索引：(instanceId:userId) 为 friend 行（stranger 条目与内置实例条目不计入）
    const friendKeys = new Set<string>()
    // 内置实例好友索引：instanceId 集合（persona 主会话显示门控）
    const instanceHasBuiltinFriend = new Set<string>()
    for (const f of friends) {
      if (f.origin === 'instance') {
        instanceHasBuiltinFriend.add(f.instanceId)
        continue
      }
      if (f.userId === PERSONA_PEER_ID || (f.kind ?? 'friend') !== 'friend') continue
      friendKeys.add(`${f.instanceId}:${f.userId}`)
    }
    const selfPeerId = identity?.qqNumber
    // 机器人账号会话（2026-12-03：botSelfId 配置已停用，机器人身份恒为实例 id 派生值；
    // 旧配置值一并隐藏）→ 历史会话一并隐藏，避免把机器人账号当好友
    const botSelfIds = new Set<string>()
    const botExclusions = [selfPeerId, PERSONA_PEER_ID].filter((x): x is string => Boolean(x))
    for (const inst of instances) {
      if (inst.botSelfId) botSelfIds.add(inst.botSelfId)
      botSelfIds.add(deriveBotSelfId(inst.id, botExclusions))
    }
    return sessions.filter((s) => {
      // 右键「从当前页面移除显示」：只隐藏列表行（不删记录/不动联系人库）；群聊按群号整行隐藏
      if (isSessionHidden(hiddenKeys, s)) return false
      if (s.type === 'private') {
        if (botSelfIds.has(s.peerId) && s.peerId !== selfPeerId) return false
        // V8：persona 主会话随内置好友条目显示（每配置实例恒有一条；会话尚不存在时不占位）
        if (selfPeerId && s.peerId === selfPeerId) {
          return instanceHasBuiltinFriend.has(s.instanceId) || s.updatedAt > 0 || s.id === activeSessionId
        }
        // E1-2：手动添加的好友（friend 行）或已有聊天历史
        return friendKeys.has(`${s.instanceId}:${s.peerId}`) || s.updatedAt > 0
      }
      return isGroupSessionVisible(groupByKey.get(`${s.instanceId}:${s.peerId}`), {
        hasHistory: s.updatedAt > 0,
        active: s.id === activeSessionId,
      })
    })
  }, [sessions, identity, friends, groups, instances, activeSessionId, hiddenKeys])

  /**
   * 同群聚合（2026-12-14 多 bot 群聊）：一个群号在多个实例各有一条群会话（扇出后各实例 bot
   * 的回复落在自己的会话），列表按群号合并为一条（主会话=最近活跃者），点开后在聊天窗聚合
   * 展示全部实例的消息（见 sessionStore.openSession 的 relatedSessionIds）。
   */
  const visibleItems = useMemo(() => {
    const privates = visibleSessions.filter((s) => s.type === 'private')
    // 镜像群（跨实例机器人入群时自动建立）不参与主会话选取：用户发送默认落在真实群归属实例
    const mirrorKeys = new Set(
      groups.filter((g) => g.mirror).map((g) => `${g.instanceId}:${g.groupId}`),
    )
    const groupConvs = mergeGroupConversations(visibleSessions.filter((s) => s.type === 'group'), {
      isMirror: (s) => mirrorKeys.has(`${s.instanceId}:${s.peerId}`),
    })
    const items: Array<{ key: string; session: Session; instanceCount: number }> = [
      ...privates.map((s) => ({ key: s.id, session: s, instanceCount: 0 })),
      ...groupConvs.map((conv) => {
        // 聚合行的“当前会话”优先取已打开的那条（避免新消息使 primary 漂移导致高亮丢失/重复水合），
        // 否则取最近活跃会话；未读/预览/时间恒取合并值。
        const rowSession = conv.sessions.find((s) => s.id === activeSessionId) ?? conv.primary
        return {
          key: `grp:${conv.groupId}`,
          session: {
            ...rowSession,
            unread: conv.unread,
            lastMessagePreview: conv.lastMessagePreview,
            updatedAt: conv.updatedAt,
          },
          instanceCount: conv.sessions.length,
        }
      }),
    ]
    return items.sort((a, b) => b.session.updatedAt - a.session.updatedAt)
  }, [visibleSessions, groups, activeSessionId])

  const handleSelect = (session: Session) => {
    if (session.id === activeSessionId) return
    void useSessionStore.getState().openSession(session.id)
  }

  /** 右键「从当前页面移除显示」：只隐藏列表行（持久化），不删聊天记录、不动联系人库 */
  const handleHideSession = (session: Session) => {
    useHiddenSessionsStore.getState().hide(session)
    if (session.id === activeSessionId) useSessionStore.getState().closeSession(session.id)
    toast('success', t('已从当前页面移除显示，可通过联系人或实例管理再次打开'))
  }

  return (
    <aside className={cn('flex min-w-0 shrink-0 flex-col bg-card', className)}>
      {/* 头部：标题（好友新增入口已下线，2026-12-03；联系人页仅保留已有条目编辑） */}
      <header className="flex h-14 shrink-0 items-center px-3">
        <span className="text-sm font-medium">{t('消息')}</span>
      </header>

      {/* 列表 */}
      {instances.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-muted-foreground">
          <UsersIcon className="size-8 opacity-40" />
          <p className="text-xs">{t('还没有实例配置')}</p>
          <Button variant="outline" size="sm" onClick={onGoInstances}>
            {t('前往实例管理')}
          </Button>
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground">
          <p className="text-xs">{t('暂无会话')}</p>
          <p className="text-xs opacity-70">{t('打开已有联系人或加入群聊后开始对话')}</p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          <AnimatePresence initial={false}>
            {visibleItems.map(({ key, session, instanceCount }) => {
              const active = session.id === activeSessionId
              const instanceName = instanceNameById.get(session.instanceId)
              const isPersonaSession =
                session.type === 'private' && Boolean(identity?.qqNumber) && session.peerId === identity?.qqNumber
              const display = resolveSessionDisplay(session, instances, identity, friends)
              const contactAvatar = resolveContactAvatar(session, friends)
              // INC-3 v0.4.0：群会话头像接群条目 avatarPath（无则 null 回落既有首字母口径不动）
              const groupAvatarSrc = resolveGroupAvatar(session, groups)
              const connState = connectionStates[session.instanceId]
              // D3：无消息会话（updatedAt=0，如手动加好友 ensured 出的空会话 / 达标群空会话）
              // 不渲染相对时间（formatRelativeTime(0) 会落绝对日期分支出 1970/1/1）。
              // 保留时间位 span（结构/行高不变），仅内容留空；updatedAt>0 口径完全不动。
              const showTime = session.updatedAt > 0
              return (
                <ContextMenu key={key}>
                  <motion.div
                    layout
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={ROW_SPRING}
                  >
                    <ContextMenuTrigger
                      render={
                        <div
                          className={cn(
                            'flex w-full items-center gap-2.5 px-2.5 py-2 transition-colors duration-150',
                            active ? 'bg-accent' : 'hover:bg-muted/60',
                          )}
                        />
                      }
                    >
                    {isPersonaSession ? (
                      <InstanceAvatarButton instanceId={session.instanceId} name={display.title}>
                        <InitialAvatar
                          name={contactAvatar?.name ?? display.title}
                          src={contactAvatar?.src ?? groupAvatarSrc ?? display.avatarSrc}
                          hueSeed={session.instanceId}
                          variant={!display.avatarSrc ? 'solid' : 'letters'}
                          shape="circle"
                          className="size-10 shrink-0"
                        />
                      </InstanceAvatarButton>
                    ) : (
                      <InitialAvatar
                        name={contactAvatar?.name ?? display.title}
                        src={contactAvatar?.src ?? groupAvatarSrc ?? display.avatarSrc}
                        shape={session.type === 'group' ? 'square' : 'circle'}
                        className="size-10 shrink-0"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => handleSelect(session)}
                      className="flex min-w-0 flex-1 items-center gap-0 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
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
                          {instanceCount > 1 ? (
                            <Badge
                              variant="outline"
                              className="h-4 max-w-24 shrink-0 px-1 text-[10px] font-normal text-muted-foreground"
                              title={t('该群已接入 {count} 个实例的机器人', { count: instanceCount })}
                            >
                              <span className="max-w-full truncate">{t('{count} 个实例', { count: instanceCount })}</span>
                            </Badge>
                          ) : null}
                          <ConnectionDot state={connState} label={instanceName} />
                          <span className="min-w-0 truncate">
                            {localizePreview(session.lastMessagePreview, t) || t('（无消息）')}
                          </span>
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
                              <Badge className="h-4.5 min-w-4.5 px-1.5 text-[11px]" aria-label={t('未读 {count} 条', { count: session.unread })}>
                                {session.unread > 99 ? '99+' : session.unread}
                              </Badge>
                            </motion.span>
                          ) : null}
                        </AnimatePresence>
                      </div>
                    </div>
                    </button>
                    </ContextMenuTrigger>
                  </motion.div>
                  <ContextMenuContent>
                    <ContextMenuItem onClick={() => handleHideSession(session)}>
                      <EyeOffIcon />
                      {t('从当前页面移除显示')}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              )
            })}
          </AnimatePresence>
        </div>
      )}
    </aside>
  )
}
