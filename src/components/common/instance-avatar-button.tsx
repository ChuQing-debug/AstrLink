/**
 * 实例头像按钮：点击弹出实例主页（profileOverlayStore.openInstanceProfile）。
 * 所有展示实例头像的入口统一经此组件，保证按钮语义/aria-label/键盘可达，
 * 且点击事件不冒泡触发外层行的选择/打开动作（e.stopPropagation）。
 */
import type { ReactNode } from 'react'

import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useProfileOverlayStore } from '@/stores'

export interface InstanceAvatarButtonProps {
  instanceId: string
  /** 实例展示名（aria-label 用；缺省回落实例 id） */
  name?: string
  children: ReactNode
  className?: string
}

export function InstanceAvatarButton({
  instanceId,
  name,
  children,
  className,
}: InstanceAvatarButtonProps) {
  const t = useT()
  const labelName = name?.trim() || instanceId
  const label = t('查看实例主页：{name}', { name: labelName })
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation()
        useProfileOverlayStore.getState().openInstanceProfile(instanceId)
      }}
      className={cn('shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50', className)}
    >
      {children}
    </button>
  )
}
