/**
 * 首字母占位圆形头像：无头像图时以名称首字 + 确定性色相渲染。
 * 色相由名称哈希生成（同一名称恒定同色），不散落硬编码色值。
 */
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { initialsOf } from '@/lib/format'
import { isSafeAvatarSrc } from '@/lib/image-file'
import { cn } from '@/lib/utils'

/** 由名称生成 0-359 确定性色相 */
function hueOf(name: string): number {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0
  }
  return Math.abs(hash) % 360
}

export interface InitialAvatarProps {
  /** 名称（昵称/群名/会话标题） */
  name: string
  /** 头像图（dataURL/本地路径）；缺失或加载失败时回退首字母 */
  src?: string
  /** 圆形 | 群聊圆角方形（好友圆、群方） */
  shape?: 'circle' | 'square'
  /**
   * 展示模式：letters=首字母占位（缺省）；solid=纯色色块无字母——用于实例未配置头像时的
   * 默认呈现（验收改进 #2：实例头像不应有字母，色相锚实例 id，改名不变色）。
   */
  variant?: 'letters' | 'solid'
  /**
   * 颜色哈希种子（缺省 = name）：需要把颜色锚定到稳定标识而字形仍取展示名时传入
   * （如联系人行锚 userId——备注改名不应漂移头像色，R1）。
   */
  hueSeed?: string
  className?: string
}

export function InitialAvatar({ name, src, shape = 'circle', variant = 'letters', hueSeed, className }: InitialAvatarProps) {
  const hue = hueOf(hueSeed ?? name)
  const safeSrc = isSafeAvatarSrc(src) ? src : undefined
  return (
    <Avatar
      className={cn(
        shape === 'square' ? 'rounded-xl after:rounded-xl' : 'rounded-full',
        className,
      )}
    >
      {safeSrc ? <AvatarImage src={safeSrc} alt={name} referrerPolicy="no-referrer" /> : null}
      <AvatarFallback
        className="text-xs font-medium text-white select-none"
        style={{ backgroundColor: `hsl(${hue} 62% 52%)` }}
      >
        {variant === 'solid' ? null : initialsOf(name)}
      </AvatarFallback>
    </Avatar>
  )
}
