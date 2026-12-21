/**
 * 联系人页（M3a）：左栏「好友 | 群聊」双页签 + 本地搜索 + 联系人列表；右栏群详情（群行点击进入）。
 * - 好友点击 → 定位聚合会话（无则按实例补拉一次）→ openSession + 切消息视图；
 *   好友/陌生人条目点击打开对应私聊会话；V8 内置实例好友（origin='instance'）映射该实例主会话
 *   （peer=用户虚拟身份）；
 * - V8（好友列表绑定实例名单）：每个已配置实例在好友页签恒有一条内置条目（包含未连接实例），
 *   标题/头像与聊天列表 persona 会话完全同源（同一 contacts 记录）；条目可编辑昵称/头像
 *   （打开既有好友编辑对话框），不可删除；
 * - 2026-12-03：移除「添加好友」按钮与新增好友入口（手动好友创建功能下线）；已有好友/内置实例
 *   好友仍可编辑/删除。创建群聊入口与流程保持不变；
 * - 群点击 → 群详情（资料 + 只读成员列表 + 添加成员）；
 * - 建群对话框写入后自动刷新镜像（服务层已 ensure 会话，会话列表即时可见）；
 * - N1：实例集合变化/页面挂载时补载聚合联系人（loadContacts 仅启动与写路径调用，启动后新建
 *   实例的联系人靠此进入聚合视图）；聚合未就绪窗口期由 loaded 门控兜底。
 */
import { useEffect, useMemo, useState } from 'react'
import { SearchIcon, UsersIcon, UsersRoundIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ContactTabs, type ContactsTab } from '@/components/contacts/contact-tabs'
import { ContactListContainer, FriendRow, GroupRow } from '@/components/contacts/contact-rows'
import { AddFriendDialog } from '@/components/contacts/add-friend-dialog'
import { AddGroupDialog } from '@/components/contacts/add-group-dialog'
import { DeleteContactDialog, type ContactDeleteTarget } from '@/components/contacts/delete-contact-dialog'
import { GroupDetail } from '@/components/contacts/group-detail'
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { getServices } from '@/services'
import { PERSONA_PEER_ID, instanceFriendDisplayName, isInstanceFriend } from '@/services/contacts'
import { deriveBotSelfId } from '@/services/utils'
import { useContactStore, useIdentityStore, useInstanceStore, useSessionStore } from '@/stores'
import type { Contact, Group } from '@/types'

export interface ContactsPageProps {
  /** 打开会话后跳转消息视图（App.view = 'messages'） */
  onGoMessages: () => void
  /** 空态引导：跳转实例页（可选；未提供时不渲染引导按钮） */
  onGoInstances?: () => void
}

export function ContactsPage({ onGoMessages, onGoInstances }: ContactsPageProps) {
  const t = useT()
  const friends = useContactStore((s) => s.friends)
  const groups = useContactStore((s) => s.groups)
  const contactsLoaded = useContactStore((s) => s.loaded)
  const instances = useInstanceStore((s) => s.instances)
  const identity = useIdentityStore((s) => s.identity)

  const [tab, setTab] = useState<ContactsTab>('friends')
  const [search, setSearch] = useState('')
  const [selectedGroup, setSelectedGroup] = useState<Group | null>(null)
  const [addGroupOpen, setAddGroupOpen] = useState(false)
  /** 编辑中的好友（好友行编辑入口写入；关闭对话框时清空；新增好友入口已下线） */
  const [editFriend, setEditFriend] = useState<Contact | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ContactDeleteTarget | null>(null)

  /** 新增联系人归属实例：活跃实例优先，缺省落首个实例（与实例页「活跃」标记同一口径） */
  const targetInstanceId = useInstanceStore((s) => s.activeInstanceId) ?? instances[0]?.id ?? null
  const instanceNameById = useMemo(() => new Map(instances.map((inst) => [inst.id, inst.name])), [instances])
  const showInstanceBadge = instances.length > 1

  // 本地搜索过滤：好友按 昵称/备注/账号 ID，群按 群名/群号（不区分大小写）
  // V8：内置实例好友条目（origin='instance'）参与展示与搜索；机器人账号（V7）仍不可作为
  // 虚拟好友展示——历史残留 manual 行过滤（服务层保存时已清理），内置条目不受影响。
  const keyword = search.trim().toLowerCase()
  /** 机器人账号（2026-12-03：botSelfId 配置已停用，恒为实例 id 派生 ID；旧值兼容）不可作为虚拟好友展示 */
  const botSelfIds = useMemo(() => {
    const ids = new Set<string>()
    const exclusions = [identity?.qqNumber, PERSONA_PEER_ID].filter((x): x is string => Boolean(x))
    for (const inst of instances) {
      if (inst.botSelfId) ids.add(inst.botSelfId)
      ids.add(deriveBotSelfId(inst.id, exclusions))
    }
    return ids
  }, [instances, identity?.qqNumber])
  const filteredFriends = useMemo(
    () =>
      friends.filter(
        (f) =>
          (f.origin === 'instance' || !botSelfIds.has(f.userId)) &&
          (!keyword ||
            f.nickname.toLowerCase().includes(keyword) ||
            f.remark.toLowerCase().includes(keyword) ||
            f.userId.includes(keyword)),
      ),
    [friends, keyword, botSelfIds],
  )
  const filteredGroups = useMemo(
    () =>
      // 镜像群（跨实例机器人入群时自动建立）只用于群消息扇出，不在联系人页当真实群展示
      groups.filter(
        (g) =>
          !g.mirror &&
          (!keyword || g.name.toLowerCase().includes(keyword) || g.groupId.includes(keyword)),
      ),
    [groups, keyword],
  )

  // 选中群被删除（或实例级联清理）后清除右栏详情，避免展示已不存在的条目
  useEffect(() => {
    if (
      selectedGroup &&
      !groups.some((g) => g.instanceId === selectedGroup.instanceId && g.groupId === selectedGroup.groupId)
    ) {
      setSelectedGroup(null)
    }
  }, [groups, selectedGroup])

  /**
   * N1：启动后新建的实例不会触发聚合联系人加载（loadContacts 仅在启动与联系人写路径被调用），
   * 其 persona 置头条目因此缺失、好友空态被误判。按实例集合指纹（id 串）补载全量聚合——
   * loadContacts 按当前实例列表重建并逐实例合并，防串扰语义不破；挂载时也执行一次自愈。
   * 无实例时不加载（空态引导分支负责）。
   */
  const instanceIdKey = useMemo(() => instances.map((inst) => inst.id).join('|'), [instances])
  useEffect(() => {
    if (!instanceIdKey) return
    void useContactStore.getState().loadContacts()
  }, [instanceIdKey])

  /**
   * 好友/陌生人/内置条目点击 → 打开会话（完整链路）：
   * 1. 内置实例条目映射为主会话 peer（= 用户虚拟身份；V9 起其 userId 为该实例机器人派生 ID，
   *    仅是展示条目）；
   * 2. 跨实例打开前同步切换活跃实例（会话上下文一致）；
   * 3. 聚合列表定位 (instanceId, 'private', peerId)；缺失（未连接/删除后重进等）时不再提示，
   *    改为 ensureSession 直开（用户拍板 2026-11-22：直接打开，首条消息建会话）。ensureSession
   *    已升契约面且幂等不覆盖标题——若会话已在库未在镜像，ensure 原样返回 + 补拉即同步，
   *    E-2 不变量不受影响（连接成功仍自动建主会话）；随后 loadSessions 补拉镜像；
   * 4. openSession（拉取消息 + markRead）→ 切消息视图。
   */
  const openFriendSession = async (friend: Contact) => {
    const selfId = useIdentityStore.getState().identity?.qqNumber
    // 内置实例好友（V9：userId 即本实例机器人派生 ID）→ 映射主会话 peer（用户虚拟身份）
    const peerId = isInstanceFriend(friend) ? selfId : friend.userId
    if (!peerId) {
      toast('info', t('尚未配置虚拟身份，无法打开会话'))
      return
    }
    try {
      useInstanceStore.getState().setActive(friend.instanceId)
      const findSession = () =>
        useSessionStore
          .getState()
          .sessions.find((s) => s.instanceId === friend.instanceId && s.type === 'private' && s.peerId === peerId)
      let session = findSession()
      if (!session) {
        // 会话标题：内置实例好友=其展示名（备注 > 昵称 > 实例名称，与聊天列表同源）；联系人=显示名
        // （缺省 用户{userId}）。ensureSession 幂等不覆盖标题，已有会话场景传值无副作用。
        const instanceName = instanceNameById.get(friend.instanceId)
        const title = isInstanceFriend(friend)
          ? instanceFriendDisplayName(friend, instanceName)
          : friend.remark || friend.nickname || t('用户{id}', { id: friend.userId })
        session = await getServices().session.ensureSession(friend.instanceId, 'private', peerId, title)
        // 聚合镜像补拉（ensureSession 落库后 store 侧尚无该条）
        await useSessionStore.getState().loadSessions(friend.instanceId)
      }
      await useSessionStore.getState().openSession(session.id)
      onGoMessages()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('打开会话失败'))
    }
  }

  const groupClick = (group: Group) => {
    setSelectedGroup(group)
  }

  /**
   * 群详情「进入群聊」：ensureSession（幂等）→ 补拉会话镜像 → openSession → 切消息视图。
   * 与好友点击同一模式；用于会话被「从当前页面移除显示」后重新拉出（openSession 自动恢复显示）。
   */
  const openGroupSession = async (group: Group) => {
    try {
      useInstanceStore.getState().setActive(group.instanceId)
      const session = await getServices().session.ensureSession(
        group.instanceId,
        'group',
        group.groupId,
        group.name,
      )
      await useSessionStore.getState().loadSessions(group.instanceId)
      await useSessionStore.getState().openSession(session.id)
      onGoMessages()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('打开会话失败'))
    }
  }

  const friendDelete = (friend: Contact) => {
    setDeleteTarget({
      kind: 'friend',
      instanceId: friend.instanceId,
      userId: friend.userId,
      name: friend.remark || friend.nickname,
    })
  }

  const groupDelete = (group: Group) => {
    setDeleteTarget({ kind: 'group', instanceId: group.instanceId, groupId: group.groupId, name: group.name })
  }

  const targetInstanceName = targetInstanceId ? (instanceNameById.get(targetInstanceId) ?? t('当前实例')) : ''

  /**
   * 好友编辑对话框归属实例 = 被编辑好友所在实例（双实例下编辑非活跃实例好友不串扰）。
   * 新增好友入口已下线，对话框仅在 editFriend 非空时渲染。
   */
  const friendDialogInstanceName = editFriend
    ? (instanceNameById.get(editFriend.instanceId) ?? t('当前实例'))
    : ''

  return (
    <div className="flex h-full min-w-0 flex-1">
      {/* 左栏：页签 + 搜索 + 联系人列表（布局对齐消息页会话列表栏） */}
      <aside aria-label={t('联系人列表')} className="flex w-[248px] shrink-0 flex-col bg-card">
        <header className="flex h-14 shrink-0 items-center px-3">
          <span className="text-sm font-medium">{t('联系人')}</span>
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              title={t('创建群聊')}
              aria-label={t('创建群聊')}
              disabled={targetInstanceId === null}
              onClick={() => setAddGroupOpen(true)}
            >
              <UsersRoundIcon />
            </Button>
          </div>
        </header>

        <div className="flex shrink-0 flex-col gap-2 px-3 py-2.5">
          <ContactTabs value={tab} onChange={setTab} />
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder={tab === 'friends' ? t('搜索昵称 / 备注 / ID') : t('搜索群名 / 群号')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8"
              aria-label={tab === 'friends' ? t('搜索好友') : t('搜索群聊')}
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1">
          {instances.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-4 py-8 text-center text-muted-foreground">
              <UsersIcon className="size-8 opacity-40" />
              <p className="text-xs">{t('还没有实例配置')}</p>
              {onGoInstances ? (
                <Button variant="outline" size="sm" onClick={onGoInstances}>
                  {t('前往实例管理')}
                </Button>
              ) : null}
            </div>
          ) : !contactsLoaded ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">{t('正在加载联系人…')}</p>
          ) : tab === 'friends' ? (
            filteredFriends.length === 0 ? (
              /* 2026-12-03：新增好友入口已下线——无匹配/无好友时仅呈现空态，不再给「添加好友」动作 */
              <EmptyHint text={keyword ? t('无匹配好友') : t('暂无好友')} />
            ) : (
              <ContactListContainer>
                {filteredFriends.map((friend) => (
                  <FriendRow
                    key={`${friend.instanceId}:${friend.userId}`}
                    friend={friend}
                    instanceName={instanceNameById.get(friend.instanceId)}
                    showInstanceBadge={showInstanceBadge}
                    onOpen={(f) => void openFriendSession(f)}
                    onEdit={(f) => setEditFriend(f)}
                    // 内置实例好友不可删除（每实例恒一条；删除实例即移除绑定）
                    onDelete={friend.origin === 'instance' ? undefined : friendDelete}
                  />
                ))}
              </ContactListContainer>
            )
          ) : filteredGroups.length === 0 ? (
            <EmptyHint
              text={keyword ? t('无匹配群聊') : t('暂无群聊')}
              actionLabel={keyword ? undefined : t('创建群聊')}
              onAction={keyword ? undefined : () => setAddGroupOpen(true)}
            />
          ) : (
            <ContactListContainer>
              {filteredGroups.map((group) => (
                <GroupRow
                  key={`${group.instanceId}:${group.groupId}`}
                  group={group}
                  instanceName={instanceNameById.get(group.instanceId)}
                  showInstanceBadge={showInstanceBadge}
                  onOpen={groupClick}
                  onDelete={groupDelete}
                />
              ))}
            </ContactListContainer>
          )}
        </div>
      </aside>

      {/* 右栏：群详情 / 空态占位（文案按页签区分；好友点击直接切消息视图，不经右栏） */}
      {selectedGroup ? (
        <GroupDetail
          group={selectedGroup}
          onBack={() => setSelectedGroup(null)}
          onOpenChat={(group) => void openGroupSession(group)}
        />
      ) : (
        <div className="flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
          <UsersIcon className="size-12 opacity-30" />
          {tab === 'friends' ? (
            <>
              <p className="text-sm">{t('选择一个好友开始聊天')}</p>
              <p className="text-xs opacity-70">{t('点击好友行直接打开聊天会话')}</p>
            </>
          ) : groups.length === 0 ? (
            <>
              <p className="text-sm">{t('暂无群聊')}</p>
              <p className="text-xs opacity-70">{t('点击右上角创建群聊')}</p>
            </>
          ) : (
            <>
              <p className="text-sm">{t('选择一个群查看资料与成员')}</p>
              <p className="text-xs opacity-70">{t('点击群行打开群资料与成员列表')}</p>
            </>
          )}
        </div>
      )}

      {/* 对话框族：好友编辑（归属被编辑好友的实例）/ 建群（归属活跃实例）/ 删除确认（会话与聊天记录保留） */}
      {editFriend ? (
        <AddFriendDialog
          open
          onOpenChange={(open) => {
            if (!open) setEditFriend(null)
          }}
          instanceId={editFriend.instanceId}
          instanceName={friendDialogInstanceName}
          editTarget={editFriend}
        />
      ) : null}
      {targetInstanceId !== null ? (
        <AddGroupDialog
          open={addGroupOpen}
          onOpenChange={setAddGroupOpen}
          instanceId={targetInstanceId}
          instanceName={targetInstanceName}
        />
      ) : null}
      <DeleteContactDialog target={deleteTarget} onClose={() => setDeleteTarget(null)} />
    </div>
  )
}

/** 列表空态：引导文案 + 可选动作按钮（无匹配时不给动作） */
function EmptyHint({ text, actionLabel, onAction }: { text: string; actionLabel?: string; onAction?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-8 text-center text-muted-foreground">
      <UsersIcon className="size-8 opacity-40" />
      <p className="text-xs">{text}</p>
      {actionLabel && onAction ? (
        <Button variant="outline" size="sm" onClick={onAction}>
          {actionLabel}
        </Button>
      ) : null}
    </div>
  )
}
