/**
 * 输入区：自适应 textarea（1-5 行）、Enter 发送 / Shift+Enter 换行（中文输入法组词期间不触发）、
 * 发送按钮。发送优先走 onSend(segments)（群聊 @ 提及段数组），未提供时回退 onSendText(纯文本)
 * ——单文本消息两路径行为等价（sessionStore.sendMessage 单 text 段）。
 *
 * 待发附件：选图或从聊天窗拖入图片/音频后不立即发送，先挂在输入区上方（可逐个移除）；
 * 发送/Enter 时把文本段与附件段合成同一条消息（文本在前、图片/音频在后；无文本则仅附件段）。
 * 附件状态由 ChatWindow 持有（拖入在聊天窗层处理），本组件受控读写。
 *
 * 群 @ 提及（groupMembers 传入时启用，仅群会话）：
 * - 光标前检测 `@` 或 `@查询串`，在输入框上方弹出本群成员候选浮层；
 * - 按昵称/群名片包含过滤；候选为空显示「无匹配成员」，浮层打开时 Enter 不发送；
 * - ↑/↓ 移动高亮、Enter/Tab 选中、Esc 关闭；中文输入法（isComposing）期间不拦截；
 * - 选中后把 `@查询串` 替换为 `@成员昵称 `（光标置于其后），记录 名→userId 映射；
 * - 发送时按仍在文本中的提及拆段：文本 → text 段、提及 → at 段（qq=成员 userId），
 *   提及后的空格归属后续文本段；无提及保持单 text 段。删除/退格破坏提及文本后，
 *   拆段时仅保留仍能在文本中匹配的提及（保守实现：按字符串包含判断）。
 *
 * 草稿恢复与持久化：页面切换（消息页 ↔ 联系人/实例页）会卸载本组件；文本与 @ 提及映射
 * 由外部草稿（draftText/draftMentions，首次挂载恢复）与 onDraftChange 回写持久化，
 * 切回后输入内容与提及映射仍在（引用与待发附件由 ChatWindow 草稿承载）。
 *
 * React 18 兼容说明：shadcn base-nova 生成件按 React 19 风格（ref 即普通 prop）编写，
 * 在 React 18 下 ref 会被剥离，故本组件不经 ref 传引用——控件高度经事件 target 与外层
 * 容器 querySelector 获取，避免给 ui/textarea.tsx 添加 forwardRef。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ImageIcon, MicIcon, SendIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { InitialAvatar } from '@/components/common/initial-avatar'
import {
  MAX_PENDING_ATTACHMENTS,
  appendAttachments,
  pendingAttachmentFromImageFile,
  pendingAttachmentsToSegments,
  type PendingAttachment,
} from '@/lib/chat-attachments'
import { restoreDraftInput, type DraftMention } from '@/lib/chat-drafts'
import { formatBytes } from '@/lib/format'
import { toast } from '@/lib/toast'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import type { Segment } from '@/types'

/** 单行高度（px）：text-sm 行高 20px + 上下 padding 16px */
const MIN_HEIGHT_PX = 36
/** 最大 5 行：5 × 20px 行高 + 16px padding */
const MAX_HEIGHT_PX = 116
/** 单条消息内联附件 base64 总上限（WS 单帧 16MiB 上限内留 JSON/文本余量） */
const MAX_OUTBOUND_ATTACHMENT_BASE64_BYTES = 12 * 1024 * 1024

/** 群成员候选（调用方负责排除本人；card 缺省/空串均可） */
export interface ComposerMember {
  userId: string
  nickname: string
  card?: string
}

export interface ComposerProps {
  /** 纯文本发送（向后兼容；同时提供 onSend 时以 onSend 为准） */
  onSendText?: (text: string) => void
  /** 段数组发送（群聊 @ 提及）；优先于 onSendText；返回 false 表示投递失败（保留草稿） */
  onSend?: (segments: Segment[]) => void | boolean | Promise<void | boolean>
  /** 连接状态提示（未连接时占位符提示发送将失败） */
  connected: boolean
  disabled?: boolean
  /** 群成员候选（群会话传入；空/缺省不启用 @ 浮层） */
  groupMembers?: ComposerMember[]
  /** 引用条（发送引用时显示输入框上方；缺省/空不显示） */
  quoted?: { name: string; prevew: string } | null
  /** 取消引用 */
  onCancelQuote?: () => void
  /** 待发附件（由 ChatWindow 持有：选图与拖入共用同一列表） */
  attachments: PendingAttachment[]
  /** 更新待发附件 */
  onAttachmentsChange: (next: PendingAttachment[]) => void
  /**
   * 外部插入的 @ 提及请求（群聊右键机器人头像「@TA」）：
   * seq 递增触发一次插入，把 `@昵称 ` 追加到输入内容末尾并登记提及映射。
   */
  mentionRequest?: MentionRequest | null
  /** 草稿文本（首次挂载时恢复；页面切换/会话切换后由 ChatWindow 从草稿 store 传入） */
  draftText?: string
  /** 草稿 @ 提及映射（与 draftText 配套恢复） */
  draftMentions?: readonly DraftMention[]
  /** 草稿回写：文本或提及映射变化时通知外部持久化（页面切换后仍可恢复） */
  onDraftChange?: (text: string, mentions: DraftMention[]) => void
}

/** 外部 @ 提及请求（seq 用于区分多次请求；sessionId 防止切换会话后串入新会话草稿） */
export interface MentionRequest {
  seq: number
  userId: string
  name: string
  sessionId?: string
}

/** 光标前的 @ 触发片段：start=@ 位置，query=@ 后到光标的查询串 */
interface AtToken {
  start: number
  query: string
}

/** 已插入的提及（名→userId；按插入顺序保留，同成员可重复） */
interface Mention {
  name: string
  userId: string
}

/**
 * 光标前是否处于 @ 查询中：取最后一个 @，其后到光标的文本不得含空白/换行/另一个 @。
 * 不要求 @ 前有空格——中文输入习惯「你好@星」同样触发（对齐主流 IM）。
 */
function findAtToken(value: string, caret: number | null): AtToken | null {
  if (caret === null || caret < 0) return null
  const before = value.slice(0, caret)
  const at = before.lastIndexOf('@')
  if (at < 0) return null
  const query = before.slice(at + 1)
  if (/[\s@]/.test(query)) return null
  return { start: at, query }
}

/** 成员展示名（群成员行口径：群名片优先，其次昵称，最后 ID） */
function memberDisplayName(member: ComposerMember): string {
  return member.card || member.nickname || member.userId
}

/** 插入文本使用的提及名（用户可见的昵称优先，避免把群名片写进正文） */
function memberMentionName(member: ComposerMember): string {
  return member.nickname || member.card || member.userId
}

export function Composer({
  onSendText,
  onSend,
  connected,
  disabled = false,
  groupMembers,
  quoted,
  onCancelQuote,
  attachments,
  onAttachmentsChange,
  mentionRequest,
  draftText = '',
  draftMentions,
  onDraftChange,
}: ComposerProps) {
  const t = useT()
  // 仅首次挂载恢复草稿（组件由 ChatWindow key=activeSessionId 控制，会话切换即重挂载）
  const restored = restoreDraftInput({ text: draftText, mentions: [...(draftMentions ?? [])], quoted: null })
  const [text, setText] = useState(restored.text)
  const [atToken, setAtToken] = useState<AtToken | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  /** 已插入提及（ref：发送时读最新值，不触发渲染）；初始值来自草稿恢复 */
  const mentionsRef = useRef<Mention[]>(restored.mentions)
  /** 输入文本镜像（ref：回调内读最新值并同步回写草稿，避免闭包旧值） */
  const textRef = useRef(restored.text)
  const boxRef = useRef<HTMLDivElement>(null)
  /** 候选列表滚动容器（键盘高亮行滚动可见） */
  const listRef = useRef<HTMLDivElement>(null)

  /** 取 textarea DOM（外层容器内唯一） */
  const taOf = () => boxRef.current?.querySelector('textarea')

  /** 控高：scrollHeight 夹在 1-5 行 */
  const autosize = useCallback((el: HTMLTextAreaElement | null | undefined) => {
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, MIN_HEIGHT_PX), MAX_HEIGHT_PX)}px`
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT_PX ? 'auto' : 'hidden'
  }, [])

  /** 提交文本与提及映射：更新本地状态并同步回写草稿（页面切换/会话切换后可恢复） */
  const commitDraft = useCallback(
    (nextText: string, nextMentions: Mention[] = mentionsRef.current) => {
      textRef.current = nextText
      mentionsRef.current = nextMentions
      setText(nextText)
      onDraftChange?.(nextText, nextMentions)
    },
    [onDraftChange],
  )

  // 首次挂载按恢复文本调整输入框高度（草稿可能多行）
  useEffect(() => {
    autosize(taOf())
    // 仅在挂载时执行一次（autosize 为稳定 callback）
  }, [autosize])

  /** @ 触发状态更新（同一 token 不触发多余渲染，避免光标事件反复重置高亮） */
  const applyToken = useCallback((next: AtToken | null) => {
    setAtToken((prev) => {
      if (prev === null && next === null) return prev
      if (prev && next && prev.start === next.start && prev.query === next.query) return prev
      return next
    })
  }, [])

  /** 查询串变化时高亮复位到首项 */
  useEffect(() => {
    setActiveIndex(0)
  }, [atToken?.start, atToken?.query])

  /** 候选：本群成员按昵称/群名片包含过滤；无成员或未触发时为空 */
  const candidates = useMemo(() => {
    if (!atToken || !groupMembers || groupMembers.length === 0) return []
    const query = atToken.query.trim().toLowerCase()
    if (!query) return groupMembers
    return groupMembers.filter(
      (member) =>
        member.nickname.toLowerCase().includes(query) || (member.card ?? '').toLowerCase().includes(query),
    )
  }, [atToken, groupMembers])

  const hasMemberData = Boolean(groupMembers && groupMembers.length > 0)
  /** 浮层开关：群会话有成员数据且处于 @ 查询中（空候选也显示「无匹配成员」） */
  const popupOpen = atToken !== null && hasMemberData
  const highlightedIndex = candidates.length > 0 ? Math.min(activeIndex, candidates.length - 1) : -1

  /** 高亮行滚入可视区（列表定高内滚动） */
  useEffect(() => {
    if (!popupOpen || highlightedIndex < 0) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-at-index="${highlightedIndex}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [popupOpen, highlightedIndex])

  /**
   * 外部 @ 提及请求（群聊右键机器人头像「@TA」）：追加 `@昵称 ` 到输入内容末尾，
   * 登记提及映射并把光标/焦点移到末尾；同一 seq 只处理一次。
   */
  const handledMentionSeqRef = useRef(0)
  useEffect(() => {
    if (!mentionRequest || mentionRequest.seq === handledMentionSeqRef.current) return
    handledMentionSeqRef.current = mentionRequest.seq
    const name = mentionRequest.name.trim() || mentionRequest.userId
    const insertion = `@${name} `
    const prev = textRef.current
    const needsSpace = prev.length > 0 && !/\s$/.test(prev)
    const next = `${prev}${needsSpace ? ' ' : ''}${insertion}`
    const nextCaret = next.length
    commitDraft(next, [...mentionsRef.current, { name, userId: mentionRequest.userId }])
    setAtToken(null)
    requestAnimationFrame(() => {
      const el = taOf()
      if (!el) return
      el.focus()
      el.setSelectionRange(nextCaret, nextCaret)
      autosize(el)
    })
  }, [mentionRequest, autosize, commitDraft])

  /** 选中候选：替换 `@查询串` 为 `@昵称 `，光标置于其后并记录提及映射 */
  const selectMember = useCallback(
    (member: ComposerMember) => {
      if (!atToken) return
      const name = memberMentionName(member)
      const insertion = `@${name} `
      const caret = atToken.start + 1 + atToken.query.length
      const nextCaret = atToken.start + insertion.length
      const prev = textRef.current
      const next = prev.slice(0, atToken.start) + insertion + prev.slice(caret)
      commitDraft(next, [...mentionsRef.current, { name, userId: member.userId }])
      setAtToken(null)
      requestAnimationFrame(() => {
        const el = taOf()
        if (!el) return
        el.focus()
        el.setSelectionRange(nextCaret, nextCaret)
        autosize(el)
      })
    },
    [atToken, autosize, commitDraft],
  )

  /**
   * 文本 → 段数组：仍出现在文本中的已插入提及转 at 段（长名优先，避免前缀吞并）；
   * 其余为 text 段。无提及（或提及已被删改）时退化为单 text 段。
   */
  const buildSegments = useCallback((value: string): Segment[] => {
    // 同名成员按插入顺序保留多个 userId：第 N 次出现 @name 映射到第 N 个被选成员（避免后者覆盖前者）
    const userIdsByName = new Map<string, string[]>()
    for (const mention of mentionsRef.current) {
      if (!mention.name) continue;
      const list = userIdsByName.get(mention.name);
      if (list) list.push(mention.userId);
      else userIdsByName.set(mention.name, [mention.userId]);
    }
    const names = [...userIdsByName.keys()]
      .filter((name) => name.length > 0 && value.includes(`@${name}`))
      .sort((a, b) => b.length - a.length)
    if (names.length === 0) return [{ type: 'text', data: { text: value } }]

    const segments: Segment[] = []
    let rest = value
    while (rest.length > 0) {
      let earliest = -1
      let matched = ''
      for (const name of names) {
        const index = rest.indexOf(`@${name}`)
        if (index < 0) continue
        if (earliest < 0 || index < earliest || (index === earliest && name.length > matched.length)) {
          earliest = index
          matched = name
        }
      }
      if (earliest < 0) break
      if (earliest > 0) segments.push({ type: 'text', data: { text: rest.slice(0, earliest) } })
      const queue = userIdsByName.get(matched)
      const userId = queue && queue.length > 0 ? queue.shift() : undefined
      if (userId) segments.push({ type: 'at', data: { qq: userId } })
      rest = rest.slice(earliest + matched.length + 1)
    }
    if (rest.length > 0) segments.push({ type: 'text', data: { text: rest } })
    return segments.length > 0 ? segments : [{ type: 'text', data: { text: value } }]
  }, [])

  const [sending, setSending] = useState(false)

  const send = useCallback(() => {
    const trimmed = text.trim()
    if (disabled || sending) return
    if (!trimmed && attachments.length === 0) return
    if (attachments.length > 0) {
      const totalBase64Bytes = attachments.reduce((sum, att) => sum + att.base64.length, 0)
      if (totalBase64Bytes > MAX_OUTBOUND_ATTACHMENT_BASE64_BYTES) {
        toast('error', t('单条消息附件总大小过大，请减少附件后重试'))
        return
      }
    }
    const segList: Segment[] = trimmed.length > 0 ? buildSegments(trimmed) : []
    if (attachments.length > 0) segList.push(...pendingAttachmentsToSegments(attachments))
    if (segList.length === 0) return
    const clearInput = () => {
      setAtToken(null)
      commitDraft('', [])
      onAttachmentsChange([])
      requestAnimationFrame(() => {
        autosize(taOf())
        taOf()?.focus()
      })
    }
    if (onSend) {
      setSending(true)
      Promise.resolve(onSend(segList))
        .then((result) => {
          if (result !== false) clearInput()
        })
        .catch(() => {
          // 发送异常：保留草稿
        })
        .finally(() => setSending(false))
      return
    }
    if (onSendText && attachments.length === 0) {
      onSendText(trimmed)
      clearInput()
    }
  }, [text, disabled, sending, attachments, onSend, onSendText, buildSegments, autosize, onAttachmentsChange, commitDraft])

  /** 选图 → 读取校验 → 追加到待发附件（以最新附件为准追加，并发选择不丢图、不超上限） */
  const attachmentsRef = useRef(attachments)
  attachmentsRef.current = attachments
  const handlePickImage = useCallback((file: File) => {
    pendingAttachmentFromImageFile(file)
      .then((att) => {
        const prev = attachmentsRef.current
        if (prev.length >= MAX_PENDING_ATTACHMENTS) {
          toast('error', t('最多添加 {max} 个附件', { max: MAX_PENDING_ATTACHMENTS }))
          return
        }
        const { next, overflow } = appendAttachments(prev, [att], MAX_PENDING_ATTACHMENTS)
        if (overflow > 0) {
          toast('error', t('最多添加 {max} 个附件', { max: MAX_PENDING_ATTACHMENTS }))
          return
        }
        attachmentsRef.current = next
        onAttachmentsChange(next)
      })
      .catch((err: unknown) => {
        toast('error', err instanceof Error ? err.message : t('图片无法加载'))
      })
  }, [onAttachmentsChange, t])

  const removeAttachment = useCallback((index: number) => {
    onAttachmentsChange(attachments.filter((_, i) => i !== index))
  }, [attachments, onAttachmentsChange])

  const canSend = !disabled && !sending && (text.trim().length > 0 || attachments.length > 0)

  /** 文本/光标变化后同步 @ 触发状态（onSelect/onClick/onKeyUp 共用） */
  const handleCaretSync = (el: HTMLTextAreaElement) => {
    applyToken(findAtToken(el.value, el.selectionStart))
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 中文输入法组词期间不拦截任何键（Enter 不得发送/选中，方向键交给 IME）
    const composing = e.nativeEvent.isComposing
    if (popupOpen && !composing) {
      if (e.key === 'Escape') {
        e.preventDefault()
        setAtToken(null)
        return
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        if (candidates.length > 0) setActiveIndex((i) => (i + 1) % candidates.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (candidates.length > 0) setActiveIndex((i) => (i - 1 + candidates.length) % candidates.length)
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        // 浮层打开时 Enter/Tab 只做选中，绝不发送；空候选时仅吞掉按键
        e.preventDefault()
        const member = candidates[highlightedIndex]
        if (member) selectMember(member)
        return
      }
    }
    // Enter 发送（Shift+Enter 换行）
    if (e.key === 'Enter' && !e.shiftKey && !composing) {
      e.preventDefault()
      send()
    }
  }

  return (
    <div className="shrink-0 bg-background px-4 py-3">
      {quoted ? (
        <div className="mb-2 inline-flex max-w-full items-center gap-2 rounded-md bg-muted/60 px-2 py-1 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">
            {t('引用 {name}：{preview}', { name: quoted.name, preview: quoted.prevew })}
          </span>
          <button
            type="button"
            className="shrink-0 cursor-pointer rounded-md bg-transparent px-1 py-0.5"
            aria-label={t('取消引用')}
            title={t('取消引用')}
            onClick={() => onCancelQuote?.()}
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}
      {attachments.length > 0 ? (
        <div className="mb-2 flex max-w-full flex-wrap gap-2" aria-label={t('待发附件')}>
          {attachments.map((att, index) => (
            <div
              key={`${att.kind}-${index}-${att.fileName}`}
              className="inline-flex max-w-full items-center gap-2 rounded-md bg-muted/60 px-2 py-1 text-xs text-muted-foreground"
            >
              {att.kind === 'image' && att.previewUrl ? (
                <img
                  src={att.previewUrl}
                  className="h-12 w-12 shrink-0 rounded-md object-cover"
                  alt={t('图片')}
                />
              ) : (
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-muted">
                  <MicIcon className="size-5" />
                </span>
              )}
              <span className="min-w-0 max-w-40 flex-1">
                <span className="block truncate text-xs text-muted-foreground">
                  {att.fileName || (att.kind === 'record' ? t('语音') : t('图片'))}
                </span>
                <span className="block text-[10px] opacity-70">{formatBytes(att.size)}</span>
              </span>
              <button
                type="button"
                className="shrink-0 cursor-pointer rounded-md bg-transparent px-1 py-0.5"
                aria-label={t('移除附件')}
                title={t('移除附件')}
                onClick={() => removeAttachment(index)}
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div ref={boxRef} className="relative flex items-end gap-2">
        {popupOpen ? (
          <div
            role="listbox"
            aria-label={t('群成员提及')}
            className="absolute bottom-full left-0 z-20 mb-2 w-72 max-w-[calc(100%-2.5rem)] overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-md"
          >
            <div ref={listRef} className="max-h-64 overflow-y-auto py-1 [scrollbar-gutter:stable]">
              {candidates.length === 0 ? (
                <p className="px-3 py-3 text-center text-xs text-muted-foreground">{t('无匹配成员')}</p>
              ) : (
                candidates.map((member, index) => {
                  const displayName = memberDisplayName(member)
                  const active = index === highlightedIndex
                  return (
                    <button
                      key={member.userId}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-at-index={index}
                      // mousedown preventDefault：保持 textarea 焦点，选中后光标可直接定位
                      onMouseDown={(e) => {
                        e.preventDefault()
                        selectMember(member)
                      }}
                      onMouseEnter={() => setActiveIndex(index)}
                      className={cn(
                        'flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left outline-none transition-colors',
                        active ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/60',
                      )}
                    >
                      <InitialAvatar name={displayName} className="size-7 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">
                          {member.nickname || member.card || member.userId}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {member.card ? `${member.card} · ID ${member.userId}` : `ID ${member.userId}`}
                        </span>
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        ) : null}
        <Textarea
          value={text}
          rows={1}
          placeholder={
            connected
              ? t('输入消息…（Enter 发送，Shift+Enter 换行）')
              : t('未连接实例，发送将失败（连接后可重发）')
          }
          disabled={disabled || sending}
          className="field-sizing-fixed max-h-[7.25rem] min-h-9 resize-none overflow-hidden bg-transparent dark:bg-transparent"
          onChange={(e) => {
            commitDraft(e.target.value)
            handleCaretSync(e.target)
            autosize(e.target)
          }}
          onSelect={(e) => handleCaretSync(e.currentTarget)}
          onClick={(e) => handleCaretSync(e.currentTarget)}
          onKeyUp={(e) => {
            // Esc 关闭浮层后不得被 keyup 的同步重新打开；IME 组词期间不干预
            if (e.key === 'Escape' || e.nativeEvent.isComposing) return
            handleCaretSync(e.currentTarget)
          }}
          onKeyDown={handleKeyDown}
        />
        {disabled ? null : (
          <label
            className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-muted/60"
            title={t('添加图片')}
            aria-label={t('添加图片')}
          >
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
              className="hidden"
              onChange={(e) => {
                const target = e.target as unknown as { files?: File[]; value?: string }
                const file = target.files?.[0]
                if (file) handlePickImage(file)
                if (typeof target.value === 'string') target.value = ''
              }}
            />
            <ImageIcon className="size-4.5" />
          </label>
        )}
        <Button size="icon" className="size-9 shrink-0" onClick={() => void send()} disabled={disabled || !canSend} aria-label={t('发送')}>
          <SendIcon />
        </Button>
      </div>
    </div>
  )
}
