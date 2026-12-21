/**
 * 联系人列表行（好友/群共用壳）：Motion 入场 + hover 抬升，动效参数对齐 instances-page 卡片。
 * 嵌套按钮规避：行主体（打开会话/群详情）与行尾动作区为兄弟节点；行尾动作（编辑/删除）
 * hover / focus-within 时浮现，未传 actions 即不渲染（persona 置头条目无任何行尾入口）。
 * 来源实例徽标仅在多实例并存时展示（共享 InstanceBadge，固定字符上限截断防溢出）。
 * 内置实例好友（机器人）行副文本仅显示来源实例徽标，不再显示「与 xxx 的会话」；
 * 标题按备注 > 昵称 > 实例名称解析（与聊天列表/聊天窗同源）。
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
import { InstanceBadge } from '@/components/common/instance-badge'
import { isFriendDeletable, isGroupDissolvable } from '@/lib/contact-context-menu'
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
  title,
  subtitleBadge,
  subtitle,
  onOpen,
  actions,
  contextMenu,
}: {
  avatar: ReactNode
  title: string
  /** 副文本行徽标（来源实例；置于副文本行避免挤压标题：徽标不与标题同行） */
  subtitleBadge?: ReactNode
  /** 副文本（可选；与 subtitleBadge 都为空时不渲染副文本行） */
  subtitle?: ReactNode
  onOpen: () => void
  /** 行尾动作（编辑在左、删除在右）；不传或为空则无动作区 */
  actions?: RowAction[]
  /** 右键菜单内容（不传则不挂右键菜单，浏览器/WebView 默认菜单保持原样） */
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
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {avatar}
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
  /** 来源实例名（多实例时展示徽标） */
  instanceName?: string
  /** 是否展示来源实例徽标（instances.length > 1） */
  showInstanceBadge: boolean
  /** 打开会话（父层定位会话并切消息视图；内置实例条目映射主会话） */
  onOpen: (friend: Contact) => void
  /** 编辑（父层打开编辑对话框）；stranger 条目不传/不渲染；内置实例条目可编辑 */
  onEdit?: (friend: Contact) => void
  /** 删除（父层打开确认框）；内置实例条目不传（不可删除） */
  onDelete?: (friend: Contact) => void
}

export function FriendRow({ friend, instanceName, showInstanceBadge, onOpen, onEdit, onDelete }: FriendRowProps) {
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
  const avatar = builtin ? (
    <InitialAvatar
      name={actionObjectName}
      src={friend.avatarPath}
      hueSeed={friend.instanceId}
      variant={friend.avatarPath ? 'letters' : 'solid'}
      className="size-10 shrink-0"
    />
  ) : (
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
  const instanceBadge = showInstanceBadge && instanceName ? <InstanceBadge name={instanceName} /> : null
  return (
    <RowShell
      avatar={avatar}
      title={actionObjectName}
      subtitleBadge={
        strangerBadge || instanceBadge ? (
          <>
            {strangerBadge}
            {instanceBadge}
          </>
        ) : undefined
      }
      // 内置实例好友行昵称下方只显示来源实例徽标（多实例时），不再显示「与 xxx 的会话」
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
  instanceName?: string
  showInstanceBadge: boolean
  /** 打开群详情（父层切换右侧详情栏） */
  onOpen: (group: Group) => void
  onDelete: (group: Group) => void
}

export function GroupRow({ group, instanceName, showInstanceBadge, onOpen, onDelete }: GroupRowProps) {
  const t = useT()
  return (
    <RowShell
      // INC-3 v0.4.0：群头像接 group.avatarPath（有则图片，无则既有首字母占位不动）
      avatar={<InitialAvatar name={group.name} src={group.avatarPath} shape="square" className="size-10 shrink-0" />}
      title={group.name}
      subtitleBadge={showInstanceBadge && instanceName ? <InstanceBadge name={instanceName} /> : null}
      subtitle={t('{count} 名成员', { count: group.memberCount ?? 0 })}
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
