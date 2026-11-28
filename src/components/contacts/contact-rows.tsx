/**
 * 联系人列表行（好友/群共用壳）：Motion 入场 + hover 抬升，动效参数对齐 instances-page 卡片。
 * 嵌套按钮规避：行主体（打开会话/群详情）与行尾动作区为兄弟节点；行尾动作（编辑/删除）
 * hover / focus-within 时浮现，未传 actions 即不渲染（persona 置头条目无任何行尾入口）。
 * 来源实例徽标仅在多实例并存时展示（对齐 session-list 聚合视图口径）。
 */
import type { ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { PencilIcon, Trash2Icon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { cn } from '@/lib/utils'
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
}: {
  avatar: ReactNode
  title: string
  /** 副文本行徽标（来源实例；置于副文本行避免挤压标题——对齐 session-list：徽标不与标题同行） */
  subtitleBadge?: ReactNode
  subtitle: ReactNode
  onOpen: () => void
  /** 行尾动作（编辑在左、删除在右）；不传或为空则无动作区 */
  actions?: RowAction[]
}) {
  return (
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
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            {subtitleBadge}
            <span className="min-w-0 truncate">{subtitle}</span>
          </div>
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
}

/** 来源实例徽标（多实例聚合视图区分用，样式对齐 session-list） */
function InstanceBadge({ name }: { name: string }) {
  return (
    <Badge
      variant="outline"
      className="h-4 max-w-20 shrink-0 px-1 text-[10px] font-normal text-muted-foreground"
      title={`来源实例：${name}`}
    >
      <span className="max-w-full truncate">{name}</span>
    </Badge>
  )
}

export interface FriendRowProps {
  friend: Contact
  /** persona 置头条目（userId='10000'）：展示跟随实例资料（personaDisplay），且无行尾入口 */
  persona: boolean
  /**
   * persona 展示（INC-2）：标题/头像/副文本统一消费此值——必须由父层经
   * resolveInstancePersonaDisplay 共享解析器计算传入，禁止行内本地再派生（防口径漂移）。
   * 缺省时回落原条目口径（防御性；正常路径 persona 行恒传入）。
   */
  personaDisplay?: { name: string; avatarSrc?: string }
  /** 来源实例名（多实例时展示徽标） */
  instanceName?: string
  /** 是否展示来源实例徽标（instances.length > 1） */
  showInstanceBadge: boolean
  /** 打开会话（父层定位会话并切消息视图） */
  onOpen: (friend: Contact) => void
  /** 编辑（父层打开编辑对话框）；persona 与 stranger 条目不传/不渲染 */
  onEdit?: (friend: Contact) => void
  /** 删除（父层打开确认框）；persona 条目不传 */
  onDelete?: (friend: Contact) => void
}

export function FriendRow({ friend, persona, personaDisplay, instanceName, showInstanceBadge, onOpen, onEdit, onDelete }: FriendRowProps) {
  const displayName = friend.remark || friend.nickname
  const actionObjectName = displayName || friend.userId
  // stranger 条目（未知 peer 自动登记）：副文本加「陌生人」徽标、无编辑入口（契约：
  // upsertFriend 不接受与已登记陌生人撞号），删除与会话打开照常（验收改进 #4b）
  const stranger = friend.kind === 'stranger'
  // persona 条目（INC-2）：标题/头像/副文本统一跟随实例 persona 展示（父层经
  // resolveInstancePersonaDisplay 传入）；缺省回落原条目口径（防御性，正常路径恒传入）
  const personaName = personaDisplay?.name ?? actionObjectName
  // 2026-11-26 头像口径统一：好友头像与消息列表行/聊天窗头部完全同源——字形与色相均锚
  // 昵称（默认 hueOf(name)，备注仅影响显示名），有 avatarPath 时显示图片（加载失败回退首字母）。
  // 此前色相锚 userId 导致同一好友三处颜色不一致，已移除。persona 条目与实例卡/聊天列表
  // persona 行同族：无头像 → solid 纯色哈希（色相锚实例 id、无字母，不得字母占位）；
  // 有头像 → 渲染图片（加载失败回退首字母）。
  const avatar = persona ? (
    <InitialAvatar
      name={personaName}
      src={personaDisplay?.avatarSrc}
      hueSeed={friend.instanceId}
      variant={personaDisplay?.avatarSrc ? 'letters' : 'solid'}
      className="size-10 shrink-0"
    />
  ) : (
    <InitialAvatar
      name={friend.nickname || actionObjectName}
      src={friend.avatarPath}
      className="size-10 shrink-0"
    />
  )
  const actions = persona
    ? undefined
    : [
        ...(!stranger && onEdit
          ? [{ label: `编辑 ${actionObjectName}`, icon: <PencilIcon className="size-4" />, onClick: () => onEdit(friend) }]
          : []),
        ...(onDelete
          ? [{ label: `删除 ${actionObjectName}`, icon: <Trash2Icon className="size-4" />, danger: true, onClick: () => onDelete(friend) }]
          : []),
      ]
  return (
    <RowShell
      avatar={avatar}
      title={persona ? personaName : actionObjectName}
      subtitleBadge={
        <>
          {stranger ? (
            <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px] font-normal text-muted-foreground">
              陌生人
            </Badge>
          ) : null}
          {showInstanceBadge && instanceName ? <InstanceBadge name={instanceName} /> : null}
        </>
      }
      subtitle={persona ? `与 ${personaName} 的会话` : `ID ${friend.userId}`}
      onOpen={() => onOpen(friend)}
      actions={actions}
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
  return (
    <RowShell
      // INC-3 v0.4.0：群头像接 group.avatarPath（有则图片，无则既有首字母占位不动）
      avatar={<InitialAvatar name={group.name} src={group.avatarPath} shape="square" className="size-10 shrink-0" />}
      title={group.name}
      subtitleBadge={showInstanceBadge && instanceName ? <InstanceBadge name={instanceName} /> : null}
      subtitle={`${group.memberCount ?? 0} 名成员`}
      onOpen={() => onOpen(group)}
      actions={[{ label: `删除 ${group.name}`, icon: <Trash2Icon className="size-4" />, danger: true, onClick: () => onDelete(group) }]}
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
