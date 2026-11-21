/**
 * 输入区：自适应 textarea（1-5 行）、Enter 发送 / Shift+Enter 换行（中文输入法组词期间不触发）、
 * 发送按钮。发送统一走 sessionStore.sendText（乐观 pending → sent/failed 由 store 内置）。
 *
 * React 18 兼容说明：shadcn base-nova 生成件按 React 19 风格（ref 即普通 prop）编写，
 * 在 React 18 下 ref 会被剥离，故本组件不经 ref 传引用——控件高度经事件 target 与外层
 * 容器 querySelector 获取，避免给 ui/textarea.tsx 添加 forwardRef。
 */
import { useCallback, useRef, useState } from 'react'
import { SendIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

/** 单行高度（px）：text-sm 行高 20px + 上下 padding 16px */
const MIN_HEIGHT_PX = 36
/** 最大 5 行：5 × 20px 行高 + 16px padding */
const MAX_HEIGHT_PX = 116

export interface ComposerProps {
  onSendText: (text: string) => void
  /** 连接状态提示（未连接时占位符提示发送将失败） */
  connected: boolean
  disabled?: boolean
}

export function Composer({ onSendText, connected, disabled = false }: ComposerProps) {
  const [text, setText] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)

  /** 取 textarea DOM（外层容器内唯一） */
  const taOf = () => boxRef.current?.querySelector('textarea')

  /** 控高：scrollHeight 夹在 1-5 行 */
  const autosize = useCallback((el: HTMLTextAreaElement | null | undefined) => {
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, MIN_HEIGHT_PX), MAX_HEIGHT_PX)}px`
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT_PX ? 'auto' : 'hidden'
  }, [])

  const send = useCallback(() => {
    const trimmed = text.trim()
    if (!trimmed || disabled) return
    onSendText(trimmed)
    setText('')
    requestAnimationFrame(() => {
      autosize(taOf())
      taOf()?.focus()
    })
  }, [text, disabled, onSendText, autosize])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 中文输入法组词（isComposing）期间 Enter 不发送
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  return (
    <div className="shrink-0 border-t bg-card px-4 py-3">
      <div ref={boxRef} className="flex items-end gap-2">
        <Textarea
          value={text}
          rows={1}
          placeholder={connected ? '输入消息…（Enter 发送，Shift+Enter 换行）' : '未连接实例，发送将失败（连接后可重发）'}
          disabled={disabled}
          className="field-sizing-fixed max-h-[7.25rem] min-h-9 resize-none overflow-hidden bg-transparent dark:bg-transparent"
          onChange={(e) => {
            setText(e.target.value)
            autosize(e.target)
          }}
          onKeyDown={handleKeyDown}
        />
        <Button size="icon" className="size-9 shrink-0" onClick={send} disabled={disabled || !text.trim()} aria-label="发送">
          <SendIcon />
        </Button>
      </div>
    </div>
  )
}
