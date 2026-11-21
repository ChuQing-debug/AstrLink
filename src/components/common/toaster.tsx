/**
 * Toaster：toast 展示层（数据在 src/lib/toast.ts）。底部居中堆叠，深浅色跟随主题 token。
 */
import { CircleCheckIcon, CircleXIcon, InfoIcon } from 'lucide-react'
import { useToastStore, type ToastItem, type ToastType } from '@/lib/toast'
import { cn } from '@/lib/utils'

const TYPE_ICON: Record<ToastType, { icon: typeof InfoIcon; className: string }> = {
  info: { icon: InfoIcon, className: 'text-status-connecting' },
  success: { icon: CircleCheckIcon, className: 'text-status-connected' },
  error: { icon: CircleXIcon, className: 'text-status-error' },
}

function ToastRow({ item }: { item: ToastItem }) {
  const dismiss = useToastStore((s) => s.dismiss)
  const { icon: Icon, className } = TYPE_ICON[item.type]
  return (
    <button
      type="button"
      onClick={() => dismiss(item.id)}
      className={cn(
        'flex max-w-md items-center gap-2 rounded-lg bg-popover px-3 py-2 text-left text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 transition-all',
        'animate-in fade-in-0 slide-in-from-bottom-2',
      )}
    >
      <Icon className={cn('size-4 shrink-0', className)} />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{item.message}</span>
    </button>
  )
}

/** 应用根挂载一次即可 */
export function Toaster() {
  const toasts = useToastStore((s) => s.toasts)
  if (toasts.length === 0) return null
  return (
    <div className="pointer-events-none fixed bottom-6 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2">
      <div className="pointer-events-auto flex flex-col items-center gap-2">
        {toasts.map((t) => (
          <ToastRow key={t.id} item={t} />
        ))}
      </div>
    </div>
  )
}
