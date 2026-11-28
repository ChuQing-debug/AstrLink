/**
 * 聊天窗（三栏主区）：头部（会话标题/类型/连接态）+ MessageScroller 消息流 + Composer。
 * - MessageScrollerProvider autoScroll + defaultScrollPosition="end"：进入会话锚定底部，
 *   历史-prepend 时 preserveScrollOnPrepend（默认开启）保证不跳动。
 * - 向上滚动近顶触发 loadMore（游标 beforeLocalId，服务层分页）；无更早消息置 exhausted。
 * - 历史为空/未选会话显示空态。
 * - INC-3 v0.4.0：群会话头部头像接群条目 avatarPath（resolveGroupAvatar，无则首字母占位不动）。
 * - 2026-11-26：好友私聊头像统一走 resolveContactAvatar（与联系人页好友行同口径）；
 *   群会话按需拉取群成员供 Composer @ 提及（不进 store；实例/群变化重拉、失败静默为空）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MessageSquareIcon } from 'lucide-react'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import { Marker, MarkerContent } from '@/components/ui/marker'
import { Badge } from '@/components/ui/badge'
import { ConnectionBadge } from '@/components/common/connection-badge'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { MessageRow } from '@/components/chat/message-row'
import { Composer, type ComposerMember } from '@/components/chat/composer'
import { formatChatDivider } from '@/lib/format'
import { resolveContactAvatar, resolveGroupAvatar, resolveSessionDisplay } from '@/lib/session-display'
import { getServices } from '@/services'
import { useConnectionStore, useContactStore, useIdentityStore, useInstanceStore, useSessionStore } from '@/stores'
import type { GroupMember, Message, Segment, Session } from '@/types'

/** 消息流行：时间分隔线（Marker）或消息行 */
type FlowRow =
  | { kind: 'marker'; key: string; label: string }
  | { kind: 'message'; key: string; message: Message }

export interface ChatWindowProps {
  session: Session
}

export function ChatWindow({ session }: ChatWindowProps) {
  const activeSessionId = session.id
  const messages = useSessionStore((s) => s.messagesBySession[activeSessionId])
  const loadingMore = useSessionStore((s) => s.loadingMore[activeSessionId] ?? false)
  const connectionState = useConnectionStore((s) => s.states[session.instanceId])

  /** 分页耗尽标记（会话切换时重置） */
  const exhaustedRef = useRef(false)
  useEffect(() => {
    exhaustedRef.current = false
  }, [activeSessionId])

  /** 向上滚动近顶 → 加载更早历史（同一会话内防重入） */
  const pendingRef = useRef(false)
  const handleViewportScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (e.currentTarget.scrollTop > 72) return
      if (pendingRef.current || exhaustedRef.current) return
      const store = useSessionStore.getState()
      if (store.loadingMore[activeSessionId]) return
      const before = store.messagesBySession[activeSessionId]?.length ?? 0
      if (before === 0) return
      pendingRef.current = true
      void store
        .loadMore(activeSessionId)
        .then(() => {
          const after = useSessionStore.getState().messagesBySession[activeSessionId]?.length ?? 0
          if (after <= before) exhaustedRef.current = true
        })
        .finally(() => {
          pendingRef.current = false
        })
    },
    [activeSessionId],
  )

  /** 组装时间分隔线 + 消息行 */
  const rows = useMemo<FlowRow[]>(() => {
    const list = messages ?? []
    const out: FlowRow[] = []
    let prevTime: number | null = null
    for (const m of list) {
      const divider = formatChatDivider(m.time, prevTime)
      if (divider) out.push({ kind: 'marker', key: `marker-${m.localId}`, label: divider })
      out.push({ kind: 'message', key: m.localId, message: m })
      prevTime = m.time
    }
    return out
  }, [messages])

  const handleSend = useCallback(
    (segments: Segment[]) => {
      void useSessionStore.getState().sendMessage(activeSessionId, segments)
    },
    [activeSessionId],
  )

  const handleResend = useCallback(
    (message: Message) => {
      const text = message.segments
        .map((s) => (s.type === 'text' ? s.data.text : ''))
        .join('')
        .trim()
      if (!text) return
      void useSessionStore.getState().sendText(activeSessionId, text)
    },
    [activeSessionId],
  )

  const empty = rows.length === 0
  const connected = connectionState?.status === 'connected'
  const instances = useInstanceStore((s) => s.instances)
  const identity = useIdentityStore((s) => s.identity)
  // R1/2026-11-26：好友私聊头像与联系人页好友行同源（昵称锚字形/色相、接 avatarPath）；
  // persona/群会话回落原口径
  const friends = useContactStore((s) => s.friends)
  // INC-3 v0.4.0：群会话头部头像消费群镜像（contactStore 启动即载、写路径自动重拉，直接订阅即可）
  const groups = useContactStore((s) => s.groups)
  const display = resolveSessionDisplay(session, instances, identity)
  const contactAvatar = resolveContactAvatar(session, friends)
  // INC-3 v0.4.0：群会话头像接群条目 avatarPath（无则 null 回落既有首字母口径不动；私聊/主会话路径不变）
  const groupAvatarSrc = resolveGroupAvatar(session, groups)
  // 验收改进 #2：persona 会话头像即实例头像——未配置头像时呈纯色色块（无字母），色相锚实例 id
  const isInstanceAvatar =
    session.type === 'private' && Boolean(identity?.qqNumber) && session.peerId === identity?.qqNumber

  /**
   * 群成员按需拉取（@ 提及候选，不进全局 store——口径同群详情）：
   * 仅群会话拉取；实例/群/本人身份变化时重拉，失败静默为空（不打扰聊天主流程）。
   * 候选口径：排除虚拟身份自己（selfId 行，若本人也是群成员）；
   * 同时保留全量成员名映射供气泡 at 段把 userId 回显为昵称。
   */
  const [groupMembers, setGroupMembers] = useState<GroupMember[]>([])
  useEffect(() => {
    if (session.type !== 'group') {
      setGroupMembers([])
      return
    }
    let cancelled = false
    setGroupMembers([])
    getServices()
      .contacts.listGroupMembers(session.instanceId, session.peerId)
      .then((list) => {
        if (!cancelled) setGroupMembers(list)
      })
      .catch(() => {
        if (!cancelled) setGroupMembers([])
      })
    return () => {
      cancelled = true
    }
  }, [session.type, session.instanceId, session.peerId, identity?.qqNumber])

  /** Composer @ 候选：排除本人（群成员列表可能含 selfId 行） */
  const mentionMembers = useMemo<ComposerMember[]>(
    () =>
      groupMembers
        .filter((m) => m.userId !== identity?.qqNumber)
        .map((m) => ({ userId: m.userId, nickname: m.nickname, card: m.card })),
    [groupMembers, identity?.qqNumber],
  )

  /** 气泡 at 段：userId → 昵称（与 Composer 插入名同口径；缺省回落 userId） */
  const atNameByUserId = useMemo(() => {
    const map = new Map<string, string>()
    for (const m of groupMembers) {
      map.set(m.userId, m.nickname || m.card || m.userId)
    }
    return map
  }, [groupMembers])

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-background">
      {/* 头部 */}
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b px-4">
        <InitialAvatar
          name={contactAvatar?.name ?? display.title}
          src={contactAvatar?.src ?? groupAvatarSrc ?? display.avatarSrc}
          hueSeed={isInstanceAvatar ? session.instanceId : undefined}
          variant={isInstanceAvatar && !display.avatarSrc ? 'solid' : 'letters'}
          shape={session.type === 'group' ? 'square' : 'circle'}
          className="size-8 shrink-0"
        />
        <h2 className="min-w-0 truncate text-sm font-medium">{display.title}</h2>
        <Badge variant={session.type === 'group' ? 'secondary' : 'outline'} className="shrink-0">
          {session.type === 'group' ? '群聊' : '私聊'}
        </Badge>
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {session.type === 'group' ? `群 ${session.peerId}` : `ID ${session.peerId}`}
        </span>
        <div className="ml-auto flex shrink-0 items-center">
          <ConnectionBadge state={connectionState} compact />
        </div>
      </header>

      {/* 消息流 */}
      {empty ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-muted-foreground">
          <MessageSquareIcon className="size-10 opacity-40" />
          <p className="text-sm">还没有消息，打个招呼吧</p>
        </div>
      ) : (
        <MessageScrollerProvider autoScroll defaultScrollPosition="end">
          <MessageScroller className="min-h-0 flex-1">
            <MessageScrollerViewport aria-label="消息列表" onScroll={handleViewportScroll}>
              <MessageScrollerContent className="gap-3 px-4 py-4">
                {loadingMore ? (
                  <MessageScrollerItem key="loading-more" className="[contain-intrinsic-size:auto_28px]">
                    <Marker variant="separator" className="text-xs">
                      <MarkerContent>加载历史消息…</MarkerContent>
                    </Marker>
                  </MessageScrollerItem>
                ) : exhaustedRef.current ? (
                  <MessageScrollerItem key="no-more" className="[contain-intrinsic-size:auto_28px]">
                    <Marker variant="separator" className="text-xs">
                      <MarkerContent>没有更早的消息了</MarkerContent>
                    </Marker>
                  </MessageScrollerItem>
                ) : null}
                {rows.map((row) =>
                  row.kind === 'marker' ? (
                    // 时间分隔线离屏占位从官方默认 10rem(160px) 覆盖为真实量级 28px：
                    // content-visibility:auto 的条目离屏后按占位值计高，160px 估算 vs 实际 ~28px
                    // 的差值会在滚到底时表现为最后一条消息下方的"幽灵空白"（实测两条约 270px）。
                    <MessageScrollerItem key={row.key} className="[contain-intrinsic-size:auto_28px]">
                      <Marker variant="separator" className="text-xs">
                        <MarkerContent>{row.label}</MarkerContent>
                      </Marker>
                    </MessageScrollerItem>
                  ) : (
                    <MessageRow
                      key={row.key}
                      message={row.message}
                      isGroup={session.type === 'group'}
                      onResend={handleResend}
                      atNameByUserId={atNameByUserId}
                    />
                  ),
                )}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton direction="start" />
            <MessageScrollerButton direction="end" />
          </MessageScroller>
        </MessageScrollerProvider>
      )}

      {/* 输入区：onSend 段数组路径（群聊 @ 提及），纯文本时等价旧 sendText */}
      <Composer onSend={handleSend} connected={connected} groupMembers={mentionMembers} />
    </div>
  )
}
