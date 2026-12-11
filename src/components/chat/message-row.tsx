/**
 * 单条消息行：MessageScrollerItem > Message（左右布局）> 头像 + 发送者名（群）+ 气泡 + 页脚。
 * 发出方向页脚含发送状态：pending 发送中 / failed 显示「点击重发」（重新 sendText 该消息文本）。
 * 时间不逐条展示，由 ChatWindow 的时间分隔线（Marker）承担，页脚仅保留发送态。
 */
import { LoaderCircleIcon } from 'lucide-react'
import { motion } from 'motion/react'
import { MessageScrollerItem } from '@/components/ui/message-scroller'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader } from '@/components/ui/message'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { MessageSegments } from '@/components/chat/message-segments'
import { segmentsToPlainText } from '@/services/utils'
import { Marker, MarkerContent } from '@/components/ui/marker'
import { resolveSenderDisplay } from '@/lib/session-display'
import { cn } from '@/lib/utils'
import { useContactStore, useIdentityStore, useInstanceStore } from '@/stores'
import type { Message as MessageModel } from '@/types'

export interface MessageRowProps {
  message: MessageModel
  /** 群聊：接收方向显示发送者名片/昵称 */
  isGroup: boolean
  onResend: (message: MessageModel) => void
  /** 群成员 userId → 昵称映射（气泡 at 段回显昵称；缺省回退 userId） */
  atNameByUserId?: ReadonlyMap<string, string>
}

/** 提取重发提示预览文案（保留所有段类型摘要） */
function resendPreviewOf(message: MessageModel): string {
  return segmentsToPlainText(message.segments).trim()
}

export function MessageRow({ message, isGroup, onResend, atNameByUserId }: MessageRowProps) {
  const identity = useIdentityStore((s) => s.identity)
  const instances = useInstanceStore((s) => s.instances)
  // V8：内置实例好友资料（自定义昵称/头像）与联系人页/会话列表同源，历史气泡即时跟随
  const friends = useContactStore((s) => s.friends)
  if (message.recalled) {
    return (
      <MessageScrollerItem messageId={message.localId}>
        <Marker variant="separator" className="text-xs">
          <MarkerContent>一条消息已撤回</MarkerContent>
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
  const resendPreview = resendPreviewOf(message)

  return (
    <MessageScrollerItem messageId={message.localId}>
      <motion.div
        initial={{ opacity: 0, y: 8, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 460, damping: 34 }}
      >
        <Message align={outgoing ? 'end' : 'start'}>
          <MessageAvatar>
            <InitialAvatar
              name={senderDisplay.name}
              src={senderDisplay.avatarSrc}
              hueSeed={senderDisplay.hueSeed}
              variant={senderDisplay.variant}
              shape={isGroup && !outgoing ? 'square' : 'circle'}
              className="size-8"
            />
          </MessageAvatar>
          <MessageContent className={cn(outgoing && 'items-end', !outgoing && 'items-start')}>
            {showSenderName ? <MessageHeader>{senderDisplay.name}</MessageHeader> : null}
            <Bubble variant={outgoing ? 'default' : 'muted'} align={outgoing ? 'end' : 'start'}>
              <BubbleContent className="px-3 py-2">
                <MessageSegments segments={message.segments} outgoing={outgoing} atNames={atNameByUserId} />
              </BubbleContent>
            </Bubble>
            {outgoing && (message.status === 'pending' || failed) ? (
              <MessageFooter className="gap-1.5">
                {message.status === 'pending' ? (
                  <span className="inline-flex items-center gap-1 text-status-connecting">
                    <LoaderCircleIcon className="size-3 animate-spin" />
                    发送中
                  </span>
                ) : canResend ? (
                  <button
                    type="button"
                    onClick={() => onResend(message)}
                    className="text-status-error underline-offset-2 hover:underline"
                    title={resendPreview ? `重新发送：${resendPreview}` : '重新发送'}
                  >
                    发送失败 · 点击重发
                  </button>
                ) : (
                  <span className="text-status-error">发送失败</span>
                )}
              </MessageFooter>
            ) : null}
          </MessageContent>
        </Message>
      </motion.div>
    </MessageScrollerItem>
  )
}
