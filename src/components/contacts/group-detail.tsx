/**
 * 群详情（联系人页右栏，群行点击进入）：群资料（群名/群号/成员数）+ 编辑入口（INC-3 v0.4.0，
 * 打开编辑群聊对话框）+ 只读成员列表 + 添加成员入口；返回按钮回联系人列表。
 * - 成员列表按 contactStore 约定不进全局 store（数据量与刷新面大），按需 listGroupMembers 拉取；
 *   2026-12-03：服务层成员列表恒含用户本人（虚拟身份，不在群成员表时合成置顶）——本视图置顶
 *   展示并标「本人」，成员数随之包含本人；添加成员成功后本地重拉刷新（role 取服务层数据）。
 * - 成员展示口径 card||nickname（群名片优先），角色徽标文案「群主/管理员/成员」；
 * - 群条目展示（群名/头像）从 contactStore.groups 镜像按 (instanceId, groupId) 实时解析：
 *   编辑保存后 store 内部 loadContacts 重拉，详情头部/资料区即时跟随（prop 仅为选中时快照）；
 * - M3a 群不建会话（决策 #22）；「进入群聊」为 2026-12-21 新增入口：ensureSession（幂等，
 *   会话已存在则原样返回）→ openSession → 切消息视图——与联系人列表点击好友同一模式，
 *   用于会话被「从当前页面移除显示」后重新拉出。
 */
import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { ArrowLeftIcon, MessageSquareIcon, PencilIcon, UserPlusIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { InitialAvatar } from '@/components/common/initial-avatar'
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { getServices } from '@/services'
import { useContactStore, useIdentityStore } from '@/stores'
import type { GroupMember, Group } from '@/types'
import { AddMembersDialog } from './add-members-dialog'
import { EditGroupDialog } from './edit-group-dialog'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** 角色徽标文案与样式（owner/admin/member → 群主/管理员/成员） */
function roleBadge(t: Translate, role: GroupMember['role']): { label: string; variant: 'default' | 'secondary' | 'outline' } {
  if (role === 'owner') return { label: t('群主'), variant: 'default' }
  if (role === 'admin') return { label: t('管理员'), variant: 'secondary' }
  return { label: t('成员'), variant: 'outline' }
}

/** 成员排序：本人置顶，其次群主 → 管理员 → 成员，同级按 userId（列表稳定可预期） */
const ROLE_ORDER: Record<GroupMember['role'], number> = { owner: 0, admin: 1, member: 2 }
function sortMembers(list: GroupMember[], selfId?: string): GroupMember[] {
  return [...list].sort((a, b) => {
    if (selfId && a.userId === selfId) return -1
    if (selfId && b.userId === selfId) return 1
    return ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.userId.localeCompare(b.userId)
  })
}

export interface GroupDetailProps {
  group: Group
  /** 返回联系人列表（父层清除选中群） */
  onBack: () => void
  /** 进入群聊：打开该群会话并切消息视图（可选；未提供时按钮不渲染） */
  onOpenChat?: (group: Group) => void
}

export function GroupDetail({ group, onBack, onOpenChat }: GroupDetailProps) {
  const t = useT()
  const [members, setMembers] = useState<GroupMember[] | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  /** 添加成员成功后递增，触发成员列表重拉 */
  const [refreshSeq, setRefreshSeq] = useState(0)
  const identity = useIdentityStore((s) => s.identity)
  const selfId = identity?.qqNumber

  // 群条目实时展示源：从聚合镜像按 (instanceId, groupId) 解析（编辑保存后 store 内部
  // loadContacts 重拉，群名/头像即时跟随）；镜像未含该群（窗口期/已删除）回落 prop 快照
  const groups = useContactStore((s) => s.groups)
  const liveGroup =
    groups.find((g) => g.instanceId === group.instanceId && g.groupId === group.groupId) ?? group

  // 群成员按需拉取（不进全局 store，见 contactStore 文件头约定）；切换目标群/本人身份变化时重置并重拉
  useEffect(() => {
    let cancelled = false
    setMembers(null)
    getServices()
      .contacts.listGroupMembers(group.instanceId, group.groupId)
      .then((list) => {
        if (!cancelled) setMembers(sortMembers(list, selfId))
      })
      .catch((err) => {
        if (!cancelled) {
          setMembers([])
          toast('error', err instanceof Error ? err.message : t('群成员加载失败'))
        }
      })
    return () => {
      cancelled = true
    }
  }, [group.instanceId, group.groupId, refreshSeq, selfId])

  const memberIds = new Set((members ?? []).map((m) => m.userId))
  // R2：资料区成员数与成员列表同源派生（详情页已持有的 members 状态），添加成员后三处
  // （资料区/成员列表/左侧群行）即时一致；未加载完成时回落群条目快照值，不另发冗余请求
  const memberCount = members ? members.length : (group.memberCount ?? 0)

  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
      aria-label={t('群详情')}
      className="flex h-full min-w-0 flex-1 flex-col bg-background"
    >
      {/* 头部：返回 + 群头像/群名 + 添加成员（头像/群名实时解析自聚合镜像，编辑后即时跟随） */}
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <Button variant="ghost" size="icon-sm" onClick={onBack} aria-label={t('返回联系人列表')} title={t('返回联系人列表')}>
          <ArrowLeftIcon />
        </Button>
        <InitialAvatar name={liveGroup.name} src={liveGroup.avatarPath} shape="square" className="size-9 shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-medium">{liveGroup.name}</h2>
          <p className="truncate text-xs text-muted-foreground">{t('群号 {id}', { id: liveGroup.groupId })}</p>
        </div>
        <div className="flex items-center gap-2">
          {onOpenChat ? (
            <Button variant="default" size="sm" onClick={() => onOpenChat(liveGroup)}>
              <MessageSquareIcon data-icon="inline-start" />
              {t('进入群聊')}
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
            <UserPlusIcon data-icon="inline-start" />
            {t('添加成员')}
          </Button>
        </div>
      </header>

      {/* 群资料（INC-3 v0.4.0：标题行右侧「编辑」入口 → 编辑群聊对话框） */}
      <div className="shrink-0 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">{t('群资料')}</h3>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setEditOpen(true)}
            aria-label={t('编辑 {name} 资料', { name: liveGroup.name })}
            title={t('编辑 {name} 资料', { name: liveGroup.name })}
          >
            <PencilIcon data-icon="inline-start" />
            {t('编辑')}
          </Button>
        </div>
        <dl className="mt-2 flex flex-col gap-1.5 text-sm">
          <div className="flex items-center gap-3">
            <dt className="w-14 shrink-0 text-xs text-muted-foreground">{t('群名称')}</dt>
            <dd className="min-w-0 truncate">{liveGroup.name}</dd>
          </div>
          <div className="flex items-center gap-3">
            <dt className="w-14 shrink-0 text-xs text-muted-foreground">{t('群号')}</dt>
            <dd className="min-w-0 truncate font-mono text-xs">{liveGroup.groupId}</dd>
          </div>
          <div className="flex items-center gap-3">
            <dt className="w-14 shrink-0 text-xs text-muted-foreground">{t('成员数')}</dt>
            <dd className="min-w-0 truncate">{memberCount}</dd>
          </div>
        </dl>
      </div>

      {/* 成员列表（只读；M3b 开放成员管理） */}
      <div className="flex shrink-0 items-center justify-between px-4 pt-3 pb-1">
        <h3 className="text-xs font-medium text-muted-foreground">
          {t('群成员（{count}）', { count: members?.length ?? '…' })}
        </h3>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {members === null ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">{t('正在加载成员…')}</p>
        ) : members.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">
            {t('暂无成员，点击右上角「添加成员」拉人')}
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {members.map((member) => {
              const badge = roleBadge(t, member.role)
              const displayName = member.card || member.nickname
              const isSelf = Boolean(selfId) && member.userId === selfId
              return (
                <li
                  key={member.userId}
                  className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors duration-150 hover:bg-muted/60 motion-reduce:transition-none"
                >
                  <InitialAvatar
                    name={displayName}
                    src={isSelf ? identity?.avatarPath : undefined}
                    className="size-9 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-sm font-medium">{displayName}</span>
                      {isSelf ? (
                        <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[10px] font-normal">
                          {t('本人')}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">ID {member.userId}</div>
                  </div>
                  <Badge variant={badge.variant} className="shrink-0">
                    {badge.label}
                  </Badge>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <AddMembersDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        group={group}
        memberIds={memberIds}
        onAdded={() => setRefreshSeq((n) => n + 1)}
      />
      {/* 编辑群聊（群号/归属实例锁定，只改群名与头像；保存后镜像重拉，本视图即时跟随） */}
      <EditGroupDialog open={editOpen} onOpenChange={setEditOpen} group={liveGroup} />
    </motion.section>
  )
}
