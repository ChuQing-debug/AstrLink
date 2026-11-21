/**
 * 首字母占位圆形头像：无头像图时以名称首字 + 确定性色相渲染。
 * 色相由名称哈希生成（同一名称恒定同色），不散落硬编码色值。
 */
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { initialsOf } from '@/lib/format'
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
  /** 圆形 | 群聊圆角方形（QQ NT：好友圆、群方） */
  shape?: 'circle' | 'square'
  className?: string
}

export function InitialAvatar({ name, src, shape = 'circle', className }: InitialAvatarProps) {
  const hue = hueOf(name)
  return (
    <Avatar
      className={cn(
        shape === 'square' ? 'rounded-xl after:rounded-xl' : 'rounded-full',
        className,
      )}
    >
      {src ? <AvatarImage src={src} alt={name} /> : null}
      <AvatarFallback
        className="text-xs font-medium text-white select-none"
        style={{ backgroundColor: `hsl(${hue} 62% 52%)` }}
      >
        {initialsOf(name)}
      </AvatarFallback>
    </Avatar>
  )
}
