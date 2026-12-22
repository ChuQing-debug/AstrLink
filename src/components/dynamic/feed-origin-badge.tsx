/**
 * 动态来源徽标：本地（用户/实例发布的本地动态） / 外部来源（只读 QQ 空间快照）。
 */
import { Badge } from '@/components/ui/badge'
import { useT } from '@/lib/i18n'
import { feedOriginLabelKey } from '@/lib/feed-permissions'
import { cn } from '@/lib/utils'
import type { FeedOrigin } from '@/types'

export function FeedOriginBadge({ origin, className }: { origin: FeedOrigin; className?: string }) {
  const t = useT()
  return (
    <Badge
      variant={origin === 'local' ? 'secondary' : 'outline'}
      className={cn('h-4 px-1.5 text-[10px] font-normal', origin === 'qzone' && 'text-muted-foreground', className)}
    >
      {t(feedOriginLabelKey(origin))}
    </Badge>
  )
}
