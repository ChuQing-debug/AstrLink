/**
 * 联系人页（M3a）：左栏「好友 | 群聊」双页签 + 本地搜索 + 联系人列表；右栏群详情（群行点击进入）。
 * - 好友点击 → 定位聚合会话（无则按实例补拉一次）→ openSession + 切消息视图；
 *   好友/陌生人条目点击打开对应私聊会话；条目展示（标题/头像/副文本）经 FriendRow 既有口径；
 * - E1（真机验收行为变更）：好友页签不再渲染服务层头部合成的 persona 条目（userId='10000'），
 *   与消息列表「persona 主会话恒隐藏」同口径——配置/连接实例不会自动出现「AstrBot」好友行；
 *   无好友时显示空态（引导添加好友）；
 * - 群点击 → 群详情（资料 + 只读成员列表 + 添加成员）；
 * - 添加好友/建群对话框写入后自动刷新镜像（core-logic 已 ensure 会话，会话列表即时可见）；
 * - N1：实例集合变化/页面挂载时补载聚合联系人（loadContacts 仅启动与写路径调用，启动后新建
 *   实例的联系人靠此进入聚合视图）；persona 条目不落 UI，聚合未就绪窗口期由 loaded 门控兜底。
 */
import { useEffect, useMemo, useState } from 'react'
import { SearchIcon, UserPlusIcon, UsersIcon, UsersRoundIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ContactTabs, type ContactsTab } from '@/components/contacts/contact-tabs'
import { ContactListContainer, FriendRow, GroupRow } from '@/components/contacts/contact-rows'
import { AddFriendDialog } from '@/components/contacts/add-friend-dialog'
import { AddGroupDialog } from '@/components/contacts/add-group-dialog'
import { DeleteContactDialog, type ContactDeleteTarget } from '@/components/contacts/delete-contact-dialog'
import { GroupDetail } from '@/components/contacts/group-detail'
import { toast } from '@/lib/toast'
import { getServices } from '@/services'
import { PERSONA_PEER_ID } from '@/services/contacts'
import { useContactStore, useIdentityStore, useInstanceStore, useSessionStore } from '@/stores'
import type { Contact, Group } from '@/types'

export interface ContactsPageProps {
  /** 打开会话后跳转消息视图（App.view = 'messages'） */
  onGoMessages: () => void
  /** 空态引导：跳转实例页（可选；未提供时不渲染引导按钮） */
  onGoInstances?: () => void
}

export function ContactsPage({ onGoMessages, onGoInstances }: ContactsPageProps) {
  const friends = useContactStore((s) => s.friends)
  const groups = useContactStore((s) => s.groups)
  const contactsLoaded = useContactStore((s) => s.loaded)
  const instances = useInstanceStore((s) => s.instances)

  const [tab, setTab] = useState<ContactsTab>('friends')
  const [search, setSearch] = useState('')
  const [selectedGroup, setSelectedGroup] = useState<Group | null>(null)
  const [addFriendOpen, setAddFriendOpen] = useState(false)
  const [addGroupOpen, setAddGroupOpen] = useState(false)
  /** 编辑中的好友（好友行编辑入口写入；关闭对话框时清空） */
  const [editFriend, setEditFriend] = useState<Contact | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ContactDeleteTarget | null>(null)

  /** 新增联系人归属实例：活跃实例优先，缺省落首个实例（与实例页「活跃」标记同一口径） */
  const targetInstanceId = useInstanceStore((s) => s.activeInstanceId) ?? instances[0]?.id ?? null
  const instanceNameById = useMemo(() => new Map(instances.map((inst) => [inst.id, inst.name])), [instances])
  const showInstanceBadge = instances.length > 1

  // 本地搜索过滤：好友按 昵称/备注/账号 ID，群按 群名/群号（不区分大小写）
  // E1：好友页签不渲染 persona 合成条目（userId='10000'，服务层每实例头部合成）——
  // persona 主会话与会话列表同步恒隐藏，配置/连接实例不再自动出现「AstrBot」好友行
  const keyword = search.trim().toLowerCase()
  // 机器人账号（V7）：不可作为虚拟好友/联系人展示（历史残留行过滤；服务层保存时已清理）
  const botSelfIds = useMemo(
    () => new Set(instances.map((inst) => inst.botSelfId).filter((id): id is string => Boolean(id))),
    [instances],
  )
  const filteredFriends = useMemo(
    () =>
      friends.filter(
        (f) =>
          f.userId !== PERSONA_PEER_ID &&
          !botSelfIds.has(f.userId) &&
          (!keyword ||
            f.nickname.toLowerCase().includes(keyword) ||
            f.remark.toLowerCase().includes(keyword) ||
            f.userId.includes(keyword)),
      ),
    [friends, keyword, botSelfIds],
  )
  const filteredGroups = useMemo(
    () => groups.filter((g) => !keyword || g.name.toLowerCase().includes(keyword) || g.groupId.includes(keyword)),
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
   * 好友/陌生人/persona 条目点击 → 打开会话（完整链路）：
   * 1. persona 条目映射为主会话 peer（= 用户虚拟身份；persona '10000' 仅是展示条目）；
   * 2. 跨实例打开前同步切换活跃实例（会话上下文一致）；
   * 3. 聚合列表定位 (instanceId, 'private', peerId)；缺失（未连接/删除后重进等）时不再提示，
   *    改为 ensureSession 直开（用户拍板 2026-11-22：直接打开，首条消息建会话）。ensureSession
   *    已升契约面且幂等不覆盖标题——若会话已在库未在镜像，ensure 原样返回 + 补拉即同步，
   *    E-2 不变量不受影响（连接成功仍自动建主会话）；随后 loadSessions 补拉镜像；
   * 4. openSession（拉取消息 + markRead）→ 切消息视图。
   */
  const openFriendSession = async (friend: Contact) => {
    const selfId = useIdentityStore.getState().identity?.qqNumber
    const peerId = friend.userId === PERSONA_PEER_ID ? selfId : friend.userId
    if (!peerId) {
      toast('info', '尚未配置虚拟身份，无法打开会话')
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
        // 会话标题：persona=实例显示名（缺省 未命名实例）；联系人=显示名（缺省 用户{userId}）。
        // ensureSession 幂等不覆盖标题，已有会话场景传入值无副作用。
        const title =
          friend.userId === PERSONA_PEER_ID
            ? (useInstanceStore.getState().instances.find((inst) => inst.id === friend.instanceId)?.displayName?.trim() ||
                '未命名实例')
            : (friend.remark || friend.nickname || `用户${friend.userId}`)
        session = await getServices().session.ensureSession(friend.instanceId, 'private', peerId, title)
        // 聚合镜像补拉（ensureSession 落库后 store 侧尚无该条）
        await useSessionStore.getState().loadSessions(friend.instanceId)
      }
      await useSessionStore.getState().openSession(session.id)
      onGoMessages()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : '打开会话失败')
    }
  }

  const groupClick = (group: Group) => {
    setSelectedGroup(group)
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

  const targetInstanceName = targetInstanceId ? (instanceNameById.get(targetInstanceId) ?? '当前实例') : ''

  /**
   * 好友对话框归属实例：编辑态=被编辑好友所在实例（双实例下编辑非活跃实例好友不串扰），
   * 新增态=活跃实例（缺省首个）。对话框渲染条件为二者其一非空。
   */
  const friendDialogInstanceId = editFriend ? editFriend.instanceId : targetInstanceId
  const friendDialogInstanceName = friendDialogInstanceId
    ? (instanceNameById.get(friendDialogInstanceId) ?? '当前实例')
    : ''

  return (
    <div className="flex h-full min-w-0 flex-1">
      {/* 左栏：页签 + 搜索 + 联系人列表（布局对齐消息页会话列表栏） */}
      <aside aria-label="联系人列表" className="flex w-[248px] shrink-0 flex-col border-r bg-card">
        <header className="flex h-14 shrink-0 items-center border-b px-3">
          <span className="text-sm font-medium">联系人</span>
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              title="添加好友"
              aria-label="添加好友"
              disabled={targetInstanceId === null}
              onClick={() => {
                setEditFriend(null)
                setAddFriendOpen(true)
              }}
            >
              <UserPlusIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              title="创建群聊"
              aria-label="创建群聊"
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
              placeholder={tab === 'friends' ? '搜索昵称 / 备注 / ID' : '搜索群名 / 群号'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8"
              aria-label={tab === 'friends' ? '搜索好友' : '搜索群聊'}
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1">
          {instances.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-4 py-8 text-center text-muted-foreground">
              <UsersIcon className="size-8 opacity-40" />
              <p className="text-xs">还没有实例配置</p>
              {onGoInstances ? (
                <Button variant="outline" size="sm" onClick={onGoInstances}>
                  前往实例管理
                </Button>
              ) : null}
            </div>
          ) : !contactsLoaded ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">正在加载联系人…</p>
          ) : tab === 'friends' ? (
            filteredFriends.length === 0 ? (
              /* E1：persona 合成条目已从好友页签移除——无好友时呈现空态（与群页签同构），
                 不再假设「persona 恒在」而渲染加载占位 */
              <EmptyHint
                text={keyword ? '无匹配好友' : '暂无好友'}
                actionLabel={keyword ? undefined : '添加好友'}
                onAction={
                  keyword
                    ? undefined
                    : () => {
                        setEditFriend(null)
                        setAddFriendOpen(true)
                      }
                }
              />
            ) : (
              <ContactListContainer>
                {filteredFriends.map((friend) => (
                  <FriendRow
                    key={`${friend.instanceId}:${friend.userId}`}
                    friend={friend}
                    // persona 条目不渲染：friend 行不可能是 persona（E1 过滤），此处恒 false
                    persona={false}
                    instanceName={instanceNameById.get(friend.instanceId)}
                    showInstanceBadge={showInstanceBadge}
                    onOpen={(f) => void openFriendSession(f)}
                    onEdit={(f) => {
                      // 编辑打开 = 写入编辑目标 + 置对话框 open（open 绑定 addFriendOpen，漏置则对话框不出现）
                      setEditFriend(f)
                      setAddFriendOpen(true)
                    }}
                    onDelete={friendDelete}
                  />
                ))}
              </ContactListContainer>
            )
          ) : filteredGroups.length === 0 ? (
            <EmptyHint
              text={keyword ? '无匹配群聊' : '暂无群聊'}
              actionLabel={keyword ? undefined : '创建群聊'}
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
        <GroupDetail group={selectedGroup} onBack={() => setSelectedGroup(null)} />
      ) : (
        <div className="flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
          <UsersIcon className="size-12 opacity-30" />
          {tab === 'friends' ? (
            <>
              <p className="text-sm">选择一个好友开始聊天</p>
              <p className="text-xs opacity-70">点击好友行直接打开聊天会话</p>
            </>
          ) : groups.length === 0 ? (
            <>
              <p className="text-sm">暂无群聊</p>
              <p className="text-xs opacity-70">点击右上角创建群聊</p>
            </>
          ) : (
            <>
              <p className="text-sm">选择一个群查看资料与成员</p>
              <p className="text-xs opacity-70">点击群行打开群资料与成员列表</p>
            </>
          )}
        </div>
      )}

      {/* 对话框族：好友新增（归属活跃实例）/ 好友编辑（归属被编辑好友的实例）/ 建群（归属活跃实例）/ 删除确认（会话与聊天记录保留） */}
      {targetInstanceId !== null || editFriend !== null ? (
        <AddFriendDialog
          open={addFriendOpen}
          onOpenChange={(open) => {
            setAddFriendOpen(open)
            if (!open) setEditFriend(null)
          }}
          instanceId={editFriend ? editFriend.instanceId : (targetInstanceId ?? '')}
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
