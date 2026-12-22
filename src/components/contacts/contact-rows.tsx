/**
 * 联系人列表行（好友/群共用壳）：Motion 入场 + hover 抬升，动效参数对齐 instances-page 卡片。
 * 嵌套按钮规避：行主体（打开会话/群详情）与行尾动作区为兄弟节点；行尾动作（编辑/删除）
 * hover / focus-within 时浮现，未传 actions 即不渲染（persona 置头条目无任何行尾入口）。
 * 好友行不再显示来源实例徽标（全部好友行统一移除）；内置机器人好友仅显示单行昵称，
 * 昵称与头像垂直居中对齐（同一水平中线）；标题按备注 > 昵称 > 实例名称解析。
 * 群聊行副文本仅显示群号（格式 ID:number），不显示来源实例徽标与成员数量。
 * 右键菜单（shadcn context-menu）：好友行「删除好友」（内置实例条目不可删不挂菜单）；
 * 群行「解散群聊」；与行尾动作同一确认对话框入口。
 */
import type { ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { PencilIcon, Trash2Icon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { InstanceAvatarButton } from '@/components/common/instance-avatar-button'
import { isFriendDeletable, isGroupDissolvable } from '@/lib/contact-context-menu'
import { formatGroupIdLabel } from '@/lib/format'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { instanceFriendDisplayName } from '@/services/contacts'
import type { Contact, Group } from '@/types'

/** 行动效（对齐 instance-card：弹簧入场 + hover 抬升 2px） */
const ROW_MOTION = {
  layout: true,
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
  whileHover: { y: -2 },
  transition: { type: 'spring' as const, stiffness: 420, damping: 32 },
}

/** 行尾动作描述（icon 由调用方渲染，尺寸统一 size-4） */
interface RowAction {
  /** aria-label / title（含操作对象名） */
  label: string
  icon: ReactNode
  onClick: () => void
  /** 危险动作（删除）：hover 变红；缺省为普通动作（编辑） */
  danger?: boolean
}

/** 行尾动作按钮：与行主体同族样式，hover / focus-within 浮现 */
function RowActionButton({ action }: { action: RowAction }) {
  return (
    <button
      type="button"
      aria-label={action.label}
      title={action.label}
      onClick={action.onClick}
      className={cn(
        'flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-150 outline-none hover:bg-muted focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none',
        action.danger ? 'hover:text-status-error' : 'hover:text-foreground',
      )}
    >
      {action.icon}
    </button>
  )
}

/** 行壳：主体按钮 + 可选行尾动作区（编辑/删除等，顺序即渲染顺序） */
function RowShell({
  avatar,
  leading,
  title,
  subtitleBadge,
  subtitle,
  onOpen,
  actions,
  contextMenu,
}: {
  avatar?: ReactNode
  /** 行首独立交互元素（如内置实例好友头像按钮：渲染在主按钮之外，避免按钮嵌套） */
  leading?: ReactNode
  title: string
  /** 副文本行徽标（来源实例；置于副文本行避免挤压标题：徽标不与标题同行） */
  subtitleBadge?: ReactNode
  /** 副文本（可选；与 subtitleBadge 都为空时不渲染副文本行） */
  subtitle?: ReactNode
  onOpen: () => void
  /** 行尾动作（编辑在左、删除在右）；不传或为空则无动作区 */
  actions?: RowAction[]
  /** 右键菜单内容（不传则不挂自定义右键菜单；原生右键菜单已全局屏蔽） */
  contextMenu?: ReactNode
}) {
  const hasSubtitleBadge = subtitleBadge !== undefined && subtitleBadge !== null && subtitleBadge !== false
  const hasSubtitleText = subtitle !== undefined && subtitle !== null && subtitle !== ''
  const hasSubtitle = hasSubtitleBadge || hasSubtitleText
  const row = (
    <motion.div
      {...ROW_MOTION}
      className="group relative flex items-center rounded-lg transition-colors duration-150 hover:bg-muted/60 motion-reduce:transition-none"
    >
      {leading ? <div className="flex shrink-0 items-center pl-2.5">{leading}</div> : null}
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
          leading ? 'pr-2.5 pl-2' : 'px-2.5',
        )}
      >
        {leading ? null : avatar}
        <div className="min-w-0 flex-1">
          {/* 标题独占整行宽度（block+truncate）：不与徽标同行，长名完整可读 */}
          <span className="block truncate text-sm font-medium">{title}</span>
          {hasSubtitle ? (
            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
              {subtitleBadge}
              {hasSubtitleText ? <span className="min-w-0 truncate">{subtitle}</span> : null}
            </div>
          ) : null}
        </div>
      </button>
      {actions && actions.length > 0 ? (
        <div className="mr-1.5 flex shrink-0 items-center">
          {actions.map((action) => (
            <RowActionButton key={action.label} action={action} />
          ))}
        </div>
      ) : null}
    </motion.div>
  )
  if (!contextMenu) return row
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div className="contents" />}>{row}</ContextMenuTrigger>
      <ContextMenuContent>{contextMenu}</ContextMenuContent>
    </ContextMenu>
  )
}

export interface FriendRowProps {
  friend: Contact
  /** 实例名（内置实例好友昵称兜底：备注/昵称均为空时取实例名称） */
  instanceName?: string
  /** 打开会话（父层定位会话并切消息视图；内置实例条目映射主会话） */
  onOpen: (friend: Contact) => void
  /** 编辑（父层打开编辑对话框）；stranger 条目不传/不渲染；内置实例条目可编辑 */
  onEdit?: (friend: Contact) => void
  /** 删除（父层打开确认框）；内置实例条目不传（不可删除） */
  onDelete?: (friend: Contact) => void
}

export function FriendRow({ friend, instanceName, onOpen, onEdit, onDelete }: FriendRowProps) {
  const t = useT()
  // V8：内置实例好友（每实例一条 origin='instance'）——展示与聊天列表/聊天窗同源：
  // 标题按 备注 > 昵称 > 实例名称 解析，头像色相锚实例 id、无头像图时纯色无字母（与 persona 会话行同款）。
  const builtin = friend.origin === 'instance'
  const displayName = builtin
    ? instanceFriendDisplayName(friend, instanceName)
    : friend.remark || friend.nickname
  const actionObjectName = displayName || friend.userId
  // stranger 条目（未知 peer 自动登记）：副文本加「陌生人」徽标、无编辑入口（契约：
  // upsertFriend 不接受与已登记陌生人撞号），删除与会话打开照常（验收改进 #4b）
  const stranger = friend.kind === 'stranger'
  // 内置实例好友：头像按钮独立于行主体按钮（打开实例主页；行主体仍按原行为打开主会话）
  const leadingAvatar = builtin ? (
    <InstanceAvatarButton instanceId={friend.instanceId} name={actionObjectName}>
      <InitialAvatar
        name={actionObjectName}
        src={friend.avatarPath}
        hueSeed={friend.instanceId}
        variant={friend.avatarPath ? 'letters' : 'solid'}
        className="size-10 shrink-0"
      />
    </InstanceAvatarButton>
  ) : undefined
  const avatar = builtin ? undefined : (
    <InitialAvatar
      name={friend.nickname || actionObjectName}
      src={friend.avatarPath}
      className="size-10 shrink-0"
    />
  )
  const actions = [
    ...(!stranger && onEdit
      ? [{ label: t('编辑 {name}', { name: actionObjectName }), icon: <PencilIcon className="size-4" />, onClick: () => onEdit(friend) }]
      : []),
    ...(!builtin && onDelete
      ? [{ label: t('删除 {name}', { name: actionObjectName }), icon: <Trash2Icon className="size-4" />, danger: true, onClick: () => onDelete(friend) }]
      : []),
  ]
  const strangerBadge = stranger ? (
    <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px] font-normal text-muted-foreground">
      {t('陌生人')}
    </Badge>
  ) : null
  return (
    <RowShell
      avatar={avatar}
      leading={leadingAvatar}
      title={actionObjectName}
      subtitleBadge={strangerBadge ?? undefined}
      // 内置实例好友：单行昵称与头像垂直居中；不再显示来源实例徽标与「与 xxx 的会话」
      subtitle={builtin ? undefined : `ID ${friend.userId}`}
      onOpen={() => onOpen(friend)}
      actions={actions}
      contextMenu={
        // 内置实例好友不可删除（不挂右键菜单）；其余好友/陌生人右键「删除好友」走同一确认框
        isFriendDeletable(friend) && onDelete ? (
          <ContextMenuItem variant="destructive" onClick={() => onDelete(friend)}>
            <Trash2Icon />
            {t('删除好友')}
          </ContextMenuItem>
        ) : undefined
      }
    />
  )
}

export interface GroupRowProps {
  group: Group
  /** 打开群详情（父层切换右侧详情栏） */
  onOpen: (group: Group) => void
  onDelete: (group: Group) => void
}

export function GroupRow({ group, onOpen, onDelete }: GroupRowProps) {
  const t = useT()
  return (
    <RowShell
      // INC-3 v0.4.0：群头像接 group.avatarPath（有则图片，无则既有首字母占位不动）
      avatar={<InitialAvatar name={group.name} src={group.avatarPath} shape="square" className="size-10 shrink-0" />}
      title={group.name}
      // 群聊行副文本只显示群号（ID:number）；来源实例徽标与成员数量已移至聊天窗口头部
      subtitle={formatGroupIdLabel(group.groupId)}
      onOpen={() => onOpen(group)}
      actions={[{ label: t('解散 {name}', { name: group.name }), icon: <Trash2Icon className="size-4" />, danger: true, onClick: () => onDelete(group) }]}
      contextMenu={
        isGroupDissolvable(group) ? (
          <ContextMenuItem variant="destructive" onClick={() => onDelete(group)}>
            <Trash2Icon />
            {t('解散群聊')}
          </ContextMenuItem>
        ) : undefined
      }
    />
  )
}

/** 列表容器：交错入场编排（对齐 instances-page 的 stagger + AnimatePresence 模式） */
export function ContactListContainer({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <motion.div
      className={cn('flex flex-col gap-0.5', className)}
      initial="hidden"
      animate="show"
      variants={{ show: { transition: { staggerChildren: 0.04 } } }}
    >
      <AnimatePresence initial={false}>{children}</AnimatePresence>
    </motion.div>
  )
}
