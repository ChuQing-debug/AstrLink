/**
 * 消息段渲染器：M1 仅渲染文本段；其余段类型显示中文占位（与 services/utils.ts 的
 * segmentsToPlainText 预览口径一致）。
 *
 * ══ M2 渲染挂载点（预留约定，占位组件名即 M2 组件名）══
 * - face   → <FaceEmoji id />        表情码映射图（face-map 数据）
 * - image  → <ImageBubble seg />      MediaService.openImage 渐进加载略缩图；失败占位 + 重试
 * - record → <VoicePlayer seg />      播放/暂停/进度条（silk 解码方案 D8）
 * - reply  → <QuoteBar replySeg />    引用条：按 replyToMessageId/get_msg 回查渲染原文
 * - node   → <ForwardBubble seg />    合并转发气泡（内联 node 直接渲染；forward 经
 *                                      get_forward_msg 展开为多节点气泡）
 * - at     → @文本（M3 群聊接成员名解析）
 * - unknown→ 保持 [originalType] 占位
 * 挂载方式：替换下方 switch 各分支的 <SegmentPlaceholder /> 为对应组件即可，无需改动布局。
 */
import { FileQuestionIcon, ShareIcon, SmileIcon } from 'lucide-react'
import type { Segment } from '@/types'
import { useT } from '@/lib/i18n'
import { revealSegments } from '@/lib/streaming'
import { cn } from '@/lib/utils'
import { ImageBubble } from '@/components/chat/image-bubble'
import { VoicePlayer } from '@/components/chat/voice-player'
import { QuoteBar } from '@/components/chat/quote-bar'
import type { QuotedResolver } from '@/lib/quoted'

/** 非文本段的内联占位芯片（M2 由具体组件替换） */
function SegmentPlaceholder({
  icon: Icon,
  label,
  tone = 'muted',
}: {
  icon: typeof SmileIcon
  label: string
  /** 在蓝色气泡（发出方向）上用浅色文字 */
  tone?: 'muted' | 'onPrimary'
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs',
        tone === 'muted'
          ? 'bg-muted text-muted-foreground'
          : 'bg-white/20 text-primary-foreground',
      )}
    >
      <Icon className="size-3.5" />
      {label}
    </span>
  )
}

export interface MessageSegmentsProps {
  segments: Segment[]
  /** 消息方向：发出方向气泡为深色底，占位芯片换浅色样式 */
  outgoing: boolean
  /** at 段 userId → 展示名（群成员映射；缺省回退 userId，兼容历史/无成员数据场景） */
  atNames?: ReadonlyMap<string, string>
  /**
   * 流式输出可见文本字符数（可选项）：undefined = 完整显示；非文本段不受限、立即显示。
   */
  visibleChars?: number
  /** 当前消息 message_id（引用/媒体回查上下文） */
  messageId?: string
  /** 是否群聊（引用条样式/透传） */
  isGroup?: boolean
  /** 所属实例 id（媒体 openImage 的 file:// 解析上下文） */
  instanceId?: string
  /** 引用回查解析器（聊天窗注入） */
  resolveQuoted?: QuotedResolver
  /** 图片点击钩子（段下标为消息 segments 中的原始下标） */
  onOpenImage?: (segIndex: number) => void
  /** 透明气泡（纯图片消息）：引用条改用 muted 样式保证无底色上的可读性 */
  transparentBubble?: boolean
}

export function MessageSegments(
  { segments, outgoing, atNames, visibleChars, instanceId, resolveQuoted, onOpenImage, transparentBubble }: MessageSegmentsProps,
) {
  const t = useT()
  const tone = outgoing ? 'onPrimary' : 'muted'
  // 保留段在原始 segments 中的下标（流式截断会略过未显示文本段，不能直接用渲染数组下标）
  const rendered =
    visibleChars === undefined
      ? segments.map((seg, index) => ({ seg, index }))
      : revealSegments(segments, visibleChars).map((seg, index) => {
          const original = segments.findIndex((item) => item === seg)
          return { seg, index: original >= 0 ? original : index }
        })
  return (
    <>
      {rendered.map(({ seg, index: segIndex }) => {
        switch (seg.type) {
          case 'text':
            // 纯文本：保留换行
            return (
              <span key={segIndex} className="whitespace-pre-wrap break-words">
                {seg.data.text}
              </span>
            )
          case 'face':
            // M2：表情映射表接后续批次，仍占位
            return <SegmentPlaceholder key={segIndex} icon={SmileIcon} label={t('[表情:{id}]', { id: seg.data.id })} tone={tone} />
          case 'image':
            return (
              <ImageBubble
                key={segIndex}
                seg={seg}
                instanceId={instanceId}
                onOpen={() => onOpenImage?.(segIndex)}
              />
            )
          case 'record':
            return <VoicePlayer key={segIndex} seg={seg} instanceId={instanceId} />
          case 'at': {
            // M3：@成员名解析（atNames 由聊天窗按群成员映射传入；缺省回退 userId）
            const qq = seg.data.qq
            const name = qq === 'all' ? null : atNames?.get(qq)
            return (
              <span key={segIndex} className={cn('font-medium', outgoing ? 'text-primary-foreground' : 'text-primary')}>
                {qq === 'all' ? t('@全体成员') : `@${name ?? qq}`}
              </span>
            )
          }
          case 'reply':
            return (
              <QuoteBar
                key={segIndex}
                quotedMessageId={seg.data.id}
                resolveQuoted={resolveQuoted}
                outgoing={outgoing && !transparentBubble}
              />
            )
          case 'node':
          case 'forward':
            // M2：<ForwardBubble seg={seg} />
            return <SegmentPlaceholder key={segIndex} icon={ShareIcon} label={t('[合并转发]')} tone={tone} />
          case 'unknown':
            return (
              <SegmentPlaceholder
                key={segIndex}
                icon={FileQuestionIcon}
                label={`[${seg.data.originalType}]`}
                tone={tone}
              />
            )
          default:
            return null
        }
      })}
    </>
  )
}
