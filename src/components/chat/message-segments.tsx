/**
 * 消息段渲染器：M1 仅渲染文本段；其余段类型显示中文占位（与 services/utils.ts 的
 * segmentsToPlainText 预览口径一致）。
 *
 * ══ M2 渲染挂载点（预留约定，占位组件名即 M2 组件名）══
 * - face   → <FaceEmoji id />        表情码映射图（face-map 数据）
 * - image  → <ImageBubble seg />      经 MediaService.resolve(url) 渲染 <img>；失败占位
 * - record → <VoicePlayer seg />      播放/暂停/进度条（silk 解码方案 D8）
 * - reply  → <QuoteBar replySeg />    引用条：按 replyToMessageId/get_msg 回查渲染原文
 * - node   → <ForwardBubble seg />    合并转发气泡（内联 node 直接渲染；forward 经
 *                                      get_forward_msg 展开为多节点气泡）
 * - at     → @文本（M3 群聊接成员名解析）
 * - unknown→ 保持 [originalType] 占位
 * 挂载方式：替换下方 switch 各分支的 <SegmentPlaceholder /> 为对应组件即可，无需改动布局。
 */
import { FileQuestionIcon, ImageIcon, MicIcon, ReplyIcon, ShareIcon, SmileIcon } from 'lucide-react'
import type { Segment } from '@/types'
import { useT } from '@/lib/i18n'
import { revealSegments } from '@/lib/streaming'
import { cn } from '@/lib/utils'

/** 非文本段的内联占位芯片（M2 由具体组件替换） */
function SegmentPlaceholder({
  icon: Icon,
  label,
  tone = 'muted',
}: {
  icon: typeof ImageIcon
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
}

export function MessageSegments({ segments, outgoing, atNames, visibleChars }: MessageSegmentsProps) {
  const t = useT()
  const tone = outgoing ? 'onPrimary' : 'muted'
  const rendered = visibleChars === undefined ? segments : revealSegments(segments, visibleChars)
  return (
    <>
      {rendered.map((seg, i) => {
        switch (seg.type) {
          case 'text':
            // 纯文本：保留换行
            return (
              <span key={i} className="whitespace-pre-wrap break-words">
                {seg.data.text}
              </span>
            )
          case 'face':
            // M2：<FaceEmoji id={seg.data.id} />
            return <SegmentPlaceholder key={i} icon={SmileIcon} label={t('[表情:{id}]', { id: seg.data.id })} tone={tone} />
          case 'image':
            // M2：<ImageBubble seg={seg} />
            return <SegmentPlaceholder key={i} icon={ImageIcon} label={t('[图片]')} tone={tone} />
          case 'record':
            // M2：<VoicePlayer seg={seg} />
            return <SegmentPlaceholder key={i} icon={MicIcon} label={t('[语音]')} tone={tone} />
          case 'at': {
            // M3：@成员名解析（atNames 由聊天窗按群成员映射传入；缺省回退 userId）
            const qq = seg.data.qq
            const name = qq === 'all' ? null : atNames?.get(qq)
            return (
              <span key={i} className={cn('font-medium', outgoing ? 'text-primary-foreground' : 'text-primary')}>
                {qq === 'all' ? t('@全体成员') : `@${name ?? qq}`}
              </span>
            )
          }
          case 'reply':
            // M2：<QuoteBar seg={seg} />（引用条渲染在气泡内容顶部）
            return <SegmentPlaceholder key={i} icon={ReplyIcon} label={t('[引用回复]')} tone={tone} />
          case 'node':
          case 'forward':
            // M2：<ForwardBubble seg={seg} />
            return <SegmentPlaceholder key={i} icon={ShareIcon} label={t('[合并转发]')} tone={tone} />
          case 'unknown':
            return (
              <SegmentPlaceholder
                key={i}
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
