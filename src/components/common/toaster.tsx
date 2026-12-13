/**
 * Toaster：toast 展示层（数据在 src/lib/toast.ts）。顶部居中堆叠，深浅色跟随主题 token。
 * 行根元素为 div（内含真正的关闭 button，避免嵌套 button）；整条点击仍可关闭，
 * 键盘可达性由右侧 × 关闭按钮承担。
 */
import { CircleCheckIcon, CircleXIcon, InfoIcon, XIcon } from 'lucide-react'
import { useT } from '@/lib/i18n'
import { useToastStore, type ToastItem, type ToastType } from '@/lib/toast'
import { cn } from '@/lib/utils'

const TYPE_ICON: Record<ToastType, { icon: typeof InfoIcon; className: string }> = {
  info: { icon: InfoIcon, className: 'text-status-connecting' },
  success: { icon: CircleCheckIcon, className: 'text-status-connected' },
  error: { icon: CircleXIcon, className: 'text-status-error' },
}

function ToastRow({ item }: { item: ToastItem }) {
  const t = useT()
  const dismiss = useToastStore((s) => s.dismiss)
  const { icon: Icon, className } = TYPE_ICON[item.type]
  return (
    <div
      onClick={() => dismiss(item.id)}
      className={cn(
        'flex max-w-md cursor-pointer items-center gap-2 rounded-lg bg-popover px-3 py-2 text-left text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 transition-all',
        'animate-in fade-in-0 slide-in-from-top-2',
      )}
    >
      <Icon className={cn('size-4 shrink-0', className)} />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{item.message}</span>
      <button
        type="button"
        aria-label={t('关闭')}
        onClick={(e) => {
          e.stopPropagation()
          dismiss(item.id)
        }}
        className="-mr-1 shrink-0 rounded p-1 text-popover-foreground/50 transition-colors outline-none hover:bg-foreground/10 hover:text-popover-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  )
}

/** 应用根挂载一次即可 */
export function Toaster() {
  const toasts = useToastStore((s) => s.toasts)
  if (toasts.length === 0) return null
  return (
    <div className="pointer-events-none fixed top-6 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2">
      <div className="pointer-events-auto flex flex-col items-center gap-2">
        {toasts.map((toastItem) => (
          <ToastRow key={toastItem.id} item={toastItem} />
        ))}
      </div>
    </div>
  )
}
