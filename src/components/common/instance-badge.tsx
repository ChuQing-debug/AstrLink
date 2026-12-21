/**
 * 来源实例徽标（多实例聚合视图区分用，添加群成员候选行使用；联系人好友行已不再显示）：
 * - 文字按固定字符上限截断（含省略号），配合定宽徽标保证各行文字对齐、不撑破布局；
 * - 完整实例名经 title 悬停提示；实例名称上限 20 字符，徽标更短以免挤压同行内容。
 */
import { Badge } from '@/components/ui/badge'
import { truncateChars } from '@/lib/format'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** 来源实例徽标最多显示字符数（含省略号）；与定宽 w-20 配套 */
export const SOURCE_INSTANCE_BADGE_MAX_CHARS = 7

export function InstanceBadge({ name, className }: { name: string; className?: string }) {
  const t = useT()
  const trimmed = name.trim()
  const label = truncateChars(trimmed, SOURCE_INSTANCE_BADGE_MAX_CHARS)
  return (
    <Badge
      variant="outline"
      className={cn(
        'h-4 w-20 shrink-0 justify-start px-1 text-[10px] font-normal text-muted-foreground',
        className,
      )}
      title={t('来源实例：{name}', { name: trimmed })}
    >
      <span className="min-w-0 max-w-full truncate">{label}</span>
    </Badge>
  )
}
