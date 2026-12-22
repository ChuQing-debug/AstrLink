/**
 * 单条消息行：MessageScrollerItem > Message（左右布局）> 头像 + 发送者名（群）+ 气泡 + 页脚。
 * 发出方向页脚含发送状态：pending 发送中 / failed 显示「点击重发」（重新 sendText 该消息文本）。
 * 时间不逐条展示，由 ChatWindow 的时间分隔线（Marker）承担，页脚仅保留发送态。
 */
import { useEffect, useMemo, useState } from 'react'
import { AtSignIcon, LoaderCircleIcon, MessageSquareIcon, QuoteIcon } from 'lucide-react'
import { motion } from 'motion/react'
import { MessageScrollerItem } from '@/components/ui/message-scroller'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader } from '@/components/ui/message'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { InstanceAvatarButton } from '@/components/common/instance-avatar-button'
import { MessageSegments } from '@/components/chat/message-segments'
import { segmentsToPlainText } from '@/services/utils'
import { Marker, MarkerContent } from '@/components/ui/marker'
import {
  prefersReducedMotion,
  shouldStreamMessage,
  streamVisibleChars,
  totalTextChars,
} from '@/lib/streaming'
import { useAppSettingsStore, type StreamMode } from '@/lib/settings'
import { localizePreview, resolveSenderDisplay } from '@/lib/session-display'
import { isInstanceBotMessage, isMessageQuoteable } from '@/lib/chat-context-menu'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useContactStore, useIdentityStore, useInstanceStore } from '@/stores'
import type { Message as MessageModel } from '@/types'
import type { QuotedResolver } from '@/lib/quoted'

export interface MessageRowProps {
  message: MessageModel
  /** 群聊：接收方向显示发送者名片/昵称 */
  isGroup: boolean
  onResend: (message: MessageModel) => void
  /** 群成员 userId → 昵称映射（气泡 at 段回显昵称；缺省回退 userId） */
  atNameByUserId?: ReadonlyMap<string, string>
  /** 引用动作（聊天页消息右键菜单「引用」；仅消息有 messageId 时可用） */
  onQuote?: (message: MessageModel) => void
  /** 引用回查解析器（透传给 QuoteBar） */
  resolveQuoted?: QuotedResolver
  /** 点击图片段：透传段下标给 ChatWindow 打开根层图片查看器 */
  onOpenImage?: (segIndex: number) => void
  /** 群聊右键机器人头像「@TA」：插入 @机器人 到输入区（回调参数：消息、机器人账号、展示名） */
  onMentionBot?: (message: MessageModel, botUserId: string, botName: string) => void
  /** 群聊右键机器人头像「拉起私聊」：打开该实例机器人主会话 */
  onOpenBotPrivate?: (message: MessageModel) => void
}

/** 提取重发提示预览文案（保留所有段类型摘要） */
function resendPreviewOf(message: MessageModel): string {
  return segmentsToPlainText(message.segments).trim()
}

/**
 * 流式打字机：以消息到达时刻（liveAt）为起点推进可见字符数；undefined = 完整显示。
 * 仅「流式模式 + 新到达的接收消息（10s 窗口内）」生效；历史/发出消息/旧消息/减弱动效恒完整。
 * 以 liveAt 而非挂载时刻为起点：切走再回来按已流逝时间续播或直接完整，不重播。
 */
function useStreamingVisibleChars(message: MessageModel, streamMode: StreamMode): number | undefined {
  const totalChars = useMemo(() => totalTextChars(message.segments), [message.segments])
  // 只在首次挂载判定：之后切换设置不作用于已渲染消息，避免已完整显示的文本倒退重播
  const [streamable] = useState(
    () =>
      totalChars > 0 &&
      shouldStreamMessage({
        streamMode,
        direction: message.direction,
        live: message.live,
        liveAt: message.liveAt,
        reducedMotion: prefersReducedMotion(),
      }),
  )
  const [visibleChars, setVisibleChars] = useState<number | null>(() =>
    streamable && message.liveAt !== undefined
      ? streamVisibleChars({ liveAt: message.liveAt, totalChars })
      : null,
  )

  useEffect(() => {
    if (!streamable || message.liveAt === undefined) {
      setVisibleChars(null)
      return
    }
    if (typeof requestAnimationFrame !== 'function') {
      setVisibleChars(null)
      return
    }
    const liveAt = message.liveAt
    let raf = 0
    const tick = () => {
      const next = streamVisibleChars({ liveAt, totalChars })
      if (next === null) {
        setVisibleChars(null)
        return
      }
      setVisibleChars(next)
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [streamable, message.liveAt, totalChars])

  return visibleChars ?? undefined
}

/** 气泡内容：流式模式下截断文本段；非文本段不受进度限制、立即显示 */
function StreamedMessageContent({
  message,
  outgoing,
  atNames,
  isGroup,
  resolveQuoted,
  onOpenImage,
  transparentBubble,
}: {
  message: MessageModel
  outgoing: boolean
  atNames?: ReadonlyMap<string, string>
  isGroup: boolean
  resolveQuoted?: QuotedResolver
  onOpenImage?: (segIndex: number) => void
  transparentBubble?: boolean
}) {
  const streamMode = useAppSettingsStore((s) => s.streamMode)
  const visibleChars = useStreamingVisibleChars(message, streamMode)
  return (
    <MessageSegments
      segments={message.segments}
      outgoing={outgoing}
      atNames={atNames}
      visibleChars={visibleChars}
      messageId={message.messageId}
      isGroup={isGroup}
      instanceId={message.instanceId}
      resolveQuoted={resolveQuoted}
      onOpenImage={onOpenImage}
      transparentBubble={transparentBubble}
    />
  )
}

export function MessageRow({ message, isGroup, onResend, atNameByUserId, onQuote, resolveQuoted, onOpenImage, onMentionBot, onOpenBotPrivate }: MessageRowProps) {
  const t = useT()
  const identity = useIdentityStore((s) => s.identity)
  const instances = useInstanceStore((s) => s.instances)
  // V8：内置实例好友资料（自定义昵称/头像）与联系人页/会话列表同源，历史气泡即时跟随
  const friends = useContactStore((s) => s.friends)
  if (message.recalled) {
    return (
      <MessageScrollerItem messageId={message.localId}>
        <Marker variant="separator" className="text-xs">
          <MarkerContent>{t('一条消息已撤回')}</MarkerContent>
        </Marker>
      </MessageScrollerItem>
    )
  }
  const selfQQ = identity?.qqNumber
  const outgoing = message.direction === 'send'
  // 发送者展示解析（自己→身份头像；实例 persona→内置好友资料；联系人→群名片/昵称）
  const senderDisplay = resolveSenderDisplay(message, instances, identity, friends)
  const showSenderName = !outgoing && isGroup && message.sender.userId !== selfQQ
  const failed = message.status === 'failed'
  const canResend = message.segments.length > 0
  const resendPreview = localizePreview(resendPreviewOf(message), t)
  // 纯图片消息（[image] 或 [reply, image]）：透明气泡，无底色/内边距；其它消息保持原气泡样式
  const imageOnly =
    message.segments.length > 0 &&
    message.segments.every((seg) => seg.type === 'image' || seg.type === 'reply') &&
    message.segments.some((seg) => seg.type === 'image')
  const quoteable = isMessageQuoteable(message) && Boolean(onQuote)
  // 群聊机器人头像右键菜单（@TA / 拉起私聊）：仅群聊接收消息且发送者为本实例机器人
  const botActionsAvailable = isGroup && isInstanceBotMessage(message, selfQQ) && Boolean(onMentionBot || onOpenBotPrivate)
  // 实例机器人消息头像：点击弹出实例主页（右键菜单保持原 @TA/拉起私聊；本人消息不走）
  const instanceAvatarClickable = !outgoing && (botActionsAvailable || senderDisplay.hueSeed === message.instanceId)

  const avatarNode = (
    <InitialAvatar
      name={senderDisplay.name}
      src={senderDisplay.avatarSrc}
      hueSeed={senderDisplay.hueSeed}
      variant={senderDisplay.variant}
      shape={isGroup && !outgoing ? 'square' : 'circle'}
      className="size-8"
    />
  )
  const avatar = instanceAvatarClickable ? (
    <InstanceAvatarButton instanceId={message.instanceId} name={senderDisplay.name}>
      {avatarNode}
    </InstanceAvatarButton>
  ) : (
    avatarNode
  )

  const body = (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 460, damping: 34 }}
    >
      <Message align={outgoing ? 'end' : 'start'}>
        <MessageAvatar>
          {botActionsAvailable ? (
            <ContextMenu>
              <ContextMenuTrigger render={<div className="contents" />}>{avatar}</ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem
                  onClick={() => onMentionBot?.(message, message.sender.userId, senderDisplay.name)}
                >
                  <AtSignIcon />
                  {t('@TA')}
                </ContextMenuItem>
                <ContextMenuItem onClick={() => onOpenBotPrivate?.(message)}>
                  <MessageSquareIcon />
                  {t('拉起私聊')}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          ) : (
            avatar
          )}
        </MessageAvatar>
        <MessageContent className={cn(outgoing && 'items-end', !outgoing && 'items-start')}>
          {showSenderName ? <MessageHeader>{senderDisplay.name}</MessageHeader> : null}
          <Bubble variant={imageOnly ? 'ghost' : outgoing ? 'default' : 'muted'} align={outgoing ? 'end' : 'start'}>
            <BubbleContent className={imageOnly ? undefined : 'px-3 py-2'}>
              <StreamedMessageContent
                message={message}
                outgoing={outgoing}
                atNames={atNameByUserId}
                isGroup={isGroup}
                resolveQuoted={resolveQuoted}
                onOpenImage={onOpenImage}
                transparentBubble={imageOnly}
              />
            </BubbleContent>
          </Bubble>
          {outgoing && (message.status === 'pending' || failed) ? (
            <MessageFooter className="gap-1.5">
              {message.status === 'pending' ? (
                <span className="inline-flex items-center gap-1 text-status-connecting">
                  <LoaderCircleIcon className="size-3 animate-spin" />
                  {t('发送中')}
                </span>
              ) : canResend ? (
                <button
                  type="button"
                  onClick={() => onResend(message)}
                  className="text-status-error underline-offset-2 hover:underline"
                  title={resendPreview ? t('重新发送：{preview}', { preview: resendPreview }) : t('重新发送')}
                >
                  {t('发送失败 · 点击重发')}
                </button>
              ) : (
                <span className="text-status-error">{t('发送失败')}</span>
              )}
            </MessageFooter>
          ) : null}
        </MessageContent>
      </Message>
    </motion.div>
  )

  return (
    <MessageScrollerItem messageId={message.localId}>
      {quoteable ? (
        <ContextMenu>
          <ContextMenuTrigger className="select-text">{body}</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem onClick={() => onQuote?.(message)}>
              <QuoteIcon />
              {t('引用')}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        body
      )}
    </MessageScrollerItem>
  )
}
