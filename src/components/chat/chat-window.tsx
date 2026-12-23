/**
 * 聊天窗（三栏主区）：头部（会话标题/类型/连接态）+ MessageScroller 消息流 + Composer。
 * - MessageScrollerProvider autoScroll + defaultScrollPosition="end"：进入会话锚定底部，
 *   历史-prepend 时 preserveScrollOnPrepend（默认开启）保证不跳动。
 * - 向上滚动近顶触发 loadMore（游标 beforeLocalId，服务层分页）；无更早消息置 exhausted。
 * - 历史为空/未选会话显示空态。
 * - INC-3 v0.4.0：群会话头部头像接群条目 avatarPath（resolveGroupAvatar，无则首字母占位不动）。
 * - 2026-12-21：群人数显示在头部群名后方（括号格式，如「群名 (3)」），取自群条目 memberCount；
 *   联系人页群聊行不再显示成员数量（改为显示群号 ID:number）。
 * - 2026-11-26：好友私聊头像统一走 resolveContactAvatar（与联系人页好友行同口径）；
 *   群会话按需拉取群成员供 Composer @ 提及（不进 store；实例/群变化重拉、失败静默为空）。
 * - 拖入：桌面端监听 Tauri 原生拖放事件（路径 → MediaService.readLocalFile），浏览器 mock 兜底
 *   HTML5 文件拖放（File → 魔数嗅探）；图片/音频进入待发附件（与选图共用列表），其余类型提示不支持；
 *   拖出进行中（isNativeDragOutActive）忽略事件，避免自身拖出回灌。
 * - 草稿持久化：引用目标与待发附件由 chat-drafts store 按会话保存（文本与 @ 提及由 Composer
 *   经 draftText/onDraftChange 接入同一 store）；切到联系人/实例页再切回，输入内容、@ 提及、
 *   引用条与待发附件仍保留；发送成功后清空，删除会话/重置应用时同步清理。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MessageSquareIcon, UploadIcon } from 'lucide-react'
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
import { useT } from '@/lib/i18n'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { InstanceAvatarButton } from '@/components/common/instance-avatar-button'
import { MessageRow } from '@/components/chat/message-row'
import { Composer, type ComposerMember, type MentionRequest } from '@/components/chat/composer'
import {
  MAX_CHAT_MEDIA_BYTES,
  MAX_PENDING_ATTACHMENTS,
  appendAttachments,
  pendingAttachmentFromBlob,
  pendingAttachmentFromLocalFile,
  type PendingAttachment,
} from '@/lib/chat-attachments'
import {
  draftQuoteFromMessage,
  draftReplyTarget,
  useChatDraftsStore,
  type DraftMention,
} from '@/lib/chat-drafts'
import { formatChatDivider, formatGroupMemberCountLabel } from '@/lib/format'
import { collectChatImages, useImageViewerStore } from '@/lib/image-viewer'
import { isNativeDragOutActive, isTauriRuntime } from '@/lib/media-drag-out'
import { localizePreview, resolveContactAvatar, resolveGroupAvatar, resolveGroupMemberCount, resolveInstanceFriendDisplay, resolveSenderDisplay, resolveSessionDisplay } from '@/lib/session-display'
import { toast } from '@/lib/toast'
import { isValidOneBotId, segmentsToPlainText } from '@/services/utils'
import type { QuotedInfo } from '@/lib/quoted'
import { getServices } from '@/services'
import { useConnectionStore, useContactStore, useIdentityStore, useInstanceStore, useSessionStore } from '@/stores'
import type { GroupMember, Message, Segment, Session } from '@/types'

/** 消息流行：时间分隔线（Marker）或消息行 */
type FlowRow =
  | { kind: 'marker'; key: string; label: string }
  | { kind: 'message'; key: string; message: Message }

/** 引用预览截断（40 字） */
function truncateQuotedPrevew(text: string): string {
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

/** 空附件列表常量（store 无条目时避免每次渲染生成新数组） */
const EMPTY_ATTACHMENTS: PendingAttachment[] = []

export interface ChatWindowProps {
  session: Session
}

export function ChatWindow({ session }: ChatWindowProps) {
  const t = useT()
  const activeSessionId = session.id
  // 群聊草稿按群号（聚合视图）共享键：同一群在不同实例主会话/重启后 primary 漂移时不丢草稿
  const draftKey = session.type === 'group' ? `group:${session.peerId}` : activeSessionId
  const messages = useSessionStore((s) => s.messagesBySession[activeSessionId])
  const loadingMore = useSessionStore((s) => s.loadingMore[activeSessionId] ?? false)
  const connectionState = useConnectionStore((s) => s.states[session.instanceId])
  /** 当前会话草稿：仅订阅引用与附件（文本输入由 Composer 内部维护并回写 store，避免每次按键重渲染消息流） */
  const draftQuoted = useChatDraftsStore((s) => s.drafts[draftKey]?.quoted ?? null)
  const draftAttachments = useChatDraftsStore((s) => s.attachmentsBySession[draftKey])
  const attachments = draftAttachments ?? EMPTY_ATTACHMENTS
  // Composer 挂载时恢复用的草稿快照（非订阅读取：会话切换/页面切回时随重挂载读取最新值）
  const draftSnapshot = useChatDraftsStore.getState().drafts[draftKey]

  /** 分页耗尽标记（按会话 ID 隔离，避免切换会话首帧闪烁） */
  const [exhaustedSessionId, setExhaustedSessionId] = useState<string | null>(null)
  /** 外部 @ 提及请求（群聊右键机器人头像「@TA」→ 交给 Composer 追加提及） */
  const [mentionRequest, setMentionRequest] = useState<MentionRequest | null>(null)
  const mentionSeqRef = useRef(0)
  /** 拖入悬停态（显示「松开以添加」遮罩） */
  const [dragOver, setDragOver] = useState(false)

  const updateAttachments = useCallback(
    (next: PendingAttachment[]) => {
      useChatDraftsStore.getState().setAttachments(draftKey, next)
    },
    [draftKey],
  )

  useEffect(() => {
    // 草稿（引用/附件/文本/@提及）按会话存于 chat-drafts store，不随会话切换重置
    setDragOver(false)
    setMentionRequest(null)
  }, [activeSessionId])
  const exhausted = exhaustedSessionId === activeSessionId

  /** 导入结果统一落账：上限截断 + 错误 toast（部分成功也提示未添加原因） */
  const applyImported = useCallback(
    (incoming: PendingAttachment[], errors: string[]) => {
      let overflow = 0
      if (incoming.length > 0) {
        const current = useChatDraftsStore.getState().attachmentsBySession[draftKey] ?? []
        const merged = appendAttachments(current, incoming, MAX_PENDING_ATTACHMENTS)
        overflow = merged.overflow
        updateAttachments(merged.next)
      }
      if (overflow > 0) {
        toast('error', t('最多添加 {max} 个附件', { max: MAX_PENDING_ATTACHMENTS }))
      }
      if (errors.length > 0) {
        const unique = [...new Set(errors)]
        toast('error', unique.length === 1 ? unique[0] : t('部分文件未添加：{message}', { message: unique[0] }))
      }
    },
    [activeSessionId, t, updateAttachments],
  )

  /** 桌面端拖入：绝对路径 → Rust 读文件（大小上限/魔数分类）→ 待发附件 */
  const importDroppedPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return
      const accepted: PendingAttachment[] = []
      const errors: string[] = []
      for (const path of paths) {
        try {
          const info = await getServices().media.readLocalFile(path, { maxBytes: MAX_CHAT_MEDIA_BYTES })
          accepted.push(pendingAttachmentFromLocalFile(info))
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err))
        }
      }
      applyImported(accepted, errors)
    },
    [applyImported],
  )

  /** 浏览器 mock 兜底：HTML5 File 对象 → 魔数嗅探 → 待发附件 */
  const importDroppedBlobs = useCallback(
    async (files: Blob[]) => {
      if (files.length === 0) return
      const accepted: PendingAttachment[] = []
      const errors: string[] = []
      for (const file of files) {
        try {
          accepted.push(await pendingAttachmentFromBlob(file))
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err))
        }
      }
      applyImported(accepted, errors)
    },
    [applyImported],
  )

  /** 桌面端原生拖放事件（Tauri WebView 窗口级；仅 ChatWindow 挂载时监听） */
  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | null = null
    void (async () => {
      try {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview')
        const fn = await getCurrentWebview().onDragDropEvent((event) => {
          if (disposed) return
          if (isNativeDragOutActive()) {
            setDragOver(false)
            return
          }
          const payload = event.payload
          if (payload.type === 'enter') {
            setDragOver(true)
            return
          }
          if (payload.type === 'leave') {
            setDragOver(false)
            return
          }
          if (payload.type === 'drop') {
            setDragOver(false)
            void importDroppedPaths(payload.paths)
          }
        })
        if (disposed) {
          void fn()
          return
        }
        unlisten = fn
      } catch {
        // 事件监听不可用（非 Tauri 运行时/权限缺失）：DOM 拖放兜底仍可用于浏览器 mock
      }
    })()
    return () => {
      disposed = true
      setDragOver(false)
      if (unlisten) void unlisten()
    }
  }, [importDroppedPaths])

  /** 向上滚动近顶 → 加载更早历史（同一会话内防重入） */
  const pendingRef = useRef(false)
  const handleViewportScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (e.currentTarget.scrollTop > 72) return
      if (pendingRef.current || exhausted) return
      const store = useSessionStore.getState()
      if (store.loadingMore[activeSessionId]) return
      const before = store.messagesBySession[activeSessionId]?.length ?? 0
      if (before === 0) return
      pendingRef.current = true
      void store
        .loadMore(activeSessionId)
        .then((ok) => {
          if (!ok) return; // 读取失败不标记耗尽，下次滚顶可重试
          const after = useSessionStore.getState().messagesBySession[activeSessionId]?.length ?? 0
          if (after <= before) setExhaustedSessionId(activeSessionId)
        })
        .finally(() => {
          pendingRef.current = false
        })
    },
    [activeSessionId, exhausted],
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

  /** 当前会话已加载消息中的图片序列（查看器多图浏览数据源） */
  const chatImages = useMemo(() => collectChatImages(messages ?? []), [messages])

  /** 点图片：按来源消息 localId + 原始段下标在序列中定位并打开根层查看器 */
  const handleOpenImage = useCallback(
    (messageLocalId: string, segIndex: number) => {
      const index = chatImages.findIndex(
        (item) => item.messageLocalId === messageLocalId && item.segIndex === segIndex,
      )
      if (index < 0) return
      useImageViewerStore.getState().openAt(chatImages, index)
    },
    [chatImages],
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

  const handleSend = useCallback(
    async (seguments: Segment[]): Promise<boolean> => {
      const replyId = draftReplyTarget(useChatDraftsStore.getState().drafts[draftKey])
      const status = await useSessionStore
        .getState()
        .sendMessage(activeSessionId, seguments, replyId ? { replyToMessageId: replyId } : undefined)
      // 发送失败：保留引用（与 Composer 保留文本/附件一致），由失败消息行重发
      if (status === 'failed') return false
      if (replyId) {
        const drafts = useChatDraftsStore.getState()
        if (drafts.drafts[draftKey]?.quoted?.messageId === replyId) {
          drafts.setQuoted(draftKey, null)
        }
      }
      return true
    },
    [activeSessionId, draftKey],
  )

  const handleQuote = useCallback(
    (message: Message) => {
      const quote = draftQuoteFromMessage(
        message,
        resolveSenderDisplay(message, instances, identity, friends).name,
        truncateQuotedPrevew(localizePreview(segmentsToPlainText(message.segments), t)),
      )
      useChatDraftsStore.getState().setQuoted(draftKey, quote)
    },
    [draftKey, instances, identity, friends, t],
  )

  const handleResend = useCallback(
    (message: Message) => {
      if (message.segments.length === 0) return
      void useSessionStore.getState().resendMessage(activeSessionId, message.localId, message.segments)
    },
    [activeSessionId],
  )

  /** 引用解析：本地已加载消息（含聚合视图）→ 跨实例 findMessageByMessageId */
  const resolveQuoted = useCallback(async (quotedMessageId: string): Promise<QuotedInfo | null> => {
    if (!quotedMessageId || !isValidOneBotId(quotedMessageId)) return { name: '', prevew: '', unavailable: true }
    const loaded = useSessionStore.getState().messagesBySession[activeSessionId] ?? []
    let msg: Message | null = loaded.find((m) => m.messageId === quotedMessageId) ?? null
    if (!msg) {
      try {
        msg = await getServices().session.findMessageByMessageId(quotedMessageId)
      } catch {
        msg = null
      }
    }
    if (!msg) return { name: '', prevew: '', unavailable: true }
    if (msg.recalled) return { name: '', prevew: '', recalled: true }
    const name = resolveSenderDisplay(msg, instances, identity, friends).name
    const prevew = truncateQuotedPrevew(localizePreview(segmentsToPlainText(msg.segments), t))
    return { name, prevew }
  }, [activeSessionId, instances, identity, friends, t, messages])

  const quotedInfo = useMemo<{ name: string; prevew: string } | null>(() => {
    if (!draftQuoted) return null
    return { name: draftQuoted.name, prevew: draftQuoted.prevew }
  }, [draftQuoted])

  /** 草稿文本/@提及回写（Composer 文本变化 → 持久化；引用与附件由本组件直接写 store） */
  const handleDraftChange = useCallback(
    (text: string, mentions: DraftMention[]) => {
      useChatDraftsStore.getState().setTextAndMentions(draftKey, text, mentions)
    },
    [draftKey],
  )
  const display = resolveSessionDisplay(session, instances, identity, friends)
  const contactAvatar = resolveContactAvatar(session, friends)
  // INC-3 v0.4.0：群会话头像接群条目 avatarPath（无则 null 回落既有首字母口径不动；私聊/主会话路径不变）
  const groupAvatarSrc = resolveGroupAvatar(session, groups)
  // 2026-12-21：群人数显示在聊天窗口头部群名后方（括号格式），不再显示在联系人页群聊行
  const groupMemberCount = resolveGroupMemberCount(session, groups)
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

  /** 群聊右键机器人头像「@TA」：向 Composer 发出追加 @机器人 的请求（seq 递增触发一次；带 sessionId 防串会话） */
  const handleMentionBot = useCallback(
    (_message: Message, botUserId: string, botName: string) => {
      mentionSeqRef.current += 1
      setMentionRequest({ seq: mentionSeqRef.current, sessionId: activeSessionId, userId: botUserId, name: botName })
    },
    [activeSessionId],
  )

  /**
   * 群聊右键机器人头像「拉起私聊」：打开该消息所属实例的机器人主会话
   * （语义对齐实例页「聊天」入口：peer=虚拟身份账号，标题取内置实例好友展示名）。
   */
  const handleOpenBotPrivate = useCallback(
    async (message: Message) => {
      const selfId = useIdentityStore.getState().identity?.qqNumber
      if (!selfId) {
        toast('error', t('请先在设置中配置虚拟身份'))
        return
      }
      try {
        const title = resolveInstanceFriendDisplay(message.instanceId, friends, instances).name
        const target = await getServices().session.ensureSession(message.instanceId, 'private', selfId, title)
        await useSessionStore.getState().loadSessions(message.instanceId)
        await useSessionStore.getState().openSession(target.id)
      } catch (err) {
        toast('error', err instanceof Error ? err.message : t('打开 AstrBot 会话失败'))
      }
    },
    [instances, friends, t],
  )

  return (
    <div
      className="relative flex h-full min-w-0 flex-1 flex-col bg-background"
      onDragOver={(e) => {
        if (isTauriRuntime()) return
        if (!e.dataTransfer?.types?.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        if (!dragOver) setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (isTauriRuntime()) return
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setDragOver(false)
      }}
      onDrop={(e) => {
        if (isTauriRuntime()) return
        e.preventDefault()
        setDragOver(false)
        void importDroppedBlobs(Array.from(e.dataTransfer?.files ?? []))
      }}
    >
      {dragOver ? (
        <div
          className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-background/75"
          aria-label={t('松开以添加图片或音频')}
        >
          <div className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-primary/60 bg-background/90 px-8 py-6 text-center text-sm shadow-lg">
            <UploadIcon className="size-8 text-primary" />
            <span>{t('松开以添加图片或音频')}</span>
            <span className="text-xs text-muted-foreground">
              {t('支持 PNG/JPG/WebP/GIF/AVIF 图片与 MP3/WAV/SILK 音频，单个不超过 1.5MB')}
            </span>
          </div>
        </div>
      ) : null}
      {/* 头部 */}
      <header className="flex h-14 shrink-0 items-center gap-2.5 px-4">
        {isInstanceAvatar ? (
          <InstanceAvatarButton instanceId={session.instanceId} name={display.title}>
            <InitialAvatar
              name={contactAvatar?.name ?? display.title}
              src={contactAvatar?.src ?? groupAvatarSrc ?? display.avatarSrc}
              hueSeed={session.instanceId}
              variant={!display.avatarSrc ? 'solid' : 'letters'}
              shape="circle"
              className="size-8 shrink-0"
            />
          </InstanceAvatarButton>
        ) : (
          <InitialAvatar
            name={contactAvatar?.name ?? display.title}
            src={contactAvatar?.src ?? groupAvatarSrc ?? display.avatarSrc}
            shape={session.type === 'group' ? 'square' : 'circle'}
            className="size-8 shrink-0"
          />
        )}
        <h2 className="min-w-0 truncate text-sm font-medium">{display.title}</h2>
        {groupMemberCount !== null ? (
          <span className="shrink-0 text-xs text-muted-foreground" aria-label={t('群人数 {count}', { count: groupMemberCount })}>
            {formatGroupMemberCountLabel(groupMemberCount)}
          </span>
        ) : null}
        <Badge variant={session.type === 'group' ? 'secondary' : 'outline'} className="shrink-0">
          {session.type === 'group' ? t('群聊') : t('私聊')}
        </Badge>
        <div className="ml-auto flex shrink-0 items-center">
          <ConnectionBadge state={connectionState} compact />
        </div>
      </header>

      {/* 消息流 */}
      {empty ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-muted-foreground">
          <MessageSquareIcon className="size-10 opacity-60" />
          <p className="text-sm">{t('还没有消息，打个招呼吧')}</p>
        </div>
      ) : (
        <MessageScrollerProvider autoScroll defaultScrollPosition="end">
          <MessageScroller className="min-h-0 flex-1">
            <MessageScrollerViewport aria-label={t('消息列表')} onScroll={handleViewportScroll}>
              <MessageScrollerContent className="gap-3 px-4 py-4">
                {loadingMore ? (
                  <MessageScrollerItem key="loading-more">
                    <Marker variant="separator" className="text-xs">
                      <MarkerContent>{t('加载历史消息…')}</MarkerContent>
                    </Marker>
                  </MessageScrollerItem>
                ) : exhausted ? (
                  <MessageScrollerItem key="no-more">
                    <Marker variant="separator" className="text-xs">
                      <MarkerContent>{t('没有更早的消息了')}</MarkerContent>
                    </Marker>
                  </MessageScrollerItem>
                ) : null}
                {rows.map((row) =>
                  row.kind === 'marker' ? (
                    <MessageScrollerItem key={row.key}>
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
                      onQuote={handleQuote}
                      resolveQuoted={resolveQuoted}
                      onOpenImage={(segIndex) => handleOpenImage(row.message.localId, segIndex)}
                      onMentionBot={handleMentionBot}
                      onOpenBotPrivate={(m) => void handleOpenBotPrivate(m)}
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
      <Composer
        key={activeSessionId}
        onSend={handleSend}
        connected={connected}
        groupMembers={mentionMembers}
        quoted={quotedInfo}
        onCancelQuote={() => useChatDraftsStore.getState().setQuoted(draftKey, null)}
        attachments={attachments}
        onAttachmentsChange={updateAttachments}
        mentionRequest={
          mentionRequest && mentionRequest.sessionId === activeSessionId ? mentionRequest : null
        }
        draftText={draftSnapshot?.text ?? ''}
        draftMentions={draftSnapshot?.mentions ?? []}
        onDraftChange={handleDraftChange}
      />
    </div>
  )
}
