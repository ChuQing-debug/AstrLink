/**
 * 实例主页弹窗（大型 Dialog，可滚动）：点击任意实例头像弹出。
 * - 头部参考资料卡：头像、实例显示名（displayName 优先）、实例 ID / wsUrl 脱敏副标题、
 *   连接状态徽章、信息行（连接状态、启用情况、本地动态数、外部来源绑定状态）；
 * - 操作按钮：「发消息」（切到消息页并打开主会话）与「关闭」；不提供资料编辑入口
 *   （实例资料编辑只存在于实例管理页）；
 * - 两个标签页：「本地动态」（该实例本地动态）与「外部来源动态」（绑定来源只读快照）；
 *   支持刷新、空态、加载/错误态。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import {
  GlobeIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  NewspaperIcon,
  RefreshCwIcon,
} from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ConnectionBadge } from '@/components/common/connection-badge'
import { FeedPostCard } from '@/components/dynamic/feed-post-card'
import { ProfileHeaderCard, ProfileInfoItem } from '@/components/profile/profile-header-card'
import { maskWsUrl } from '@/lib/feed-format'
import { friendlyFeedError } from '@/lib/feed-errors'
import { feedScopeKey, instanceLocalFeedQuery, instanceQzoneFeedQuery } from '@/lib/feed-query'
import { useT } from '@/lib/i18n'
import { openInstanceBotChat } from '@/lib/open-bot-chat'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import {
  useConnectionStore,
  useDynamicStore,
  useInstanceStore,
  useNavigationStore,
  useProfileOverlayStore,
} from '@/stores'

type InstanceTab = 'local' | 'qzone'

/** 实例主页弹窗内容（仅 instanceId 有效且实例存在时渲染） */
function InstanceProfileDialogBody({
  instanceId,
  onClose,
}: {
  instanceId: string
  onClose: () => void
}) {
  const t = useT()
  const instance = useInstanceStore((s) => s.instances.find((item) => item.id === instanceId))
  const connectionState = useConnectionStore((s) => s.states[instanceId])
  const status = useDynamicStore((s) => s.status)
  const loadStatus = useDynamicStore((s) => s.loadStatus)
  const lists = useDynamicStore((s) => s.lists)
  const loadList = useDynamicStore((s) => s.loadList)
  const loadMore = useDynamicStore((s) => s.loadMore)
  const openDetail = useDynamicStore((s) => s.openDetail)
  const openEdit = useDynamicStore((s) => s.openEdit)
  const [tab, setTab] = useState<InstanceTab>('local')
  const [openingChat, setOpeningChat] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const localQuery = useMemo(() => instanceLocalFeedQuery(instanceId), [instanceId])
  const qzoneQuery = useMemo(() => instanceQzoneFeedQuery(instanceId), [instanceId])
  const localKey = feedScopeKey(localQuery)
  const qzoneKey = feedScopeKey(qzoneQuery)
  const activeQuery = tab === 'local' ? localQuery : qzoneQuery
  const activeList = lists[tab === 'local' ? localKey : qzoneKey]

  // 打开/切 tab 时确保列表已加载；状态（旧来源绑定等）同步加载，避免头部误显示“未绑定”
  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  useEffect(() => {
    void loadList(localQuery)
  }, [loadList, localQuery])

  useEffect(() => {
    if (tab === 'qzone') void loadList(qzoneQuery)
  }, [loadList, qzoneQuery, tab])

  const refresh = useCallback(async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await Promise.all([
        loadList(localQuery, { force: true }),
        loadList(qzoneQuery, { force: true }),
        loadStatus(true),
      ])
    } catch (err) {
      toast('error', friendlyFeedError(err))
    } finally {
      setRefreshing(false)
    }
  }, [loadList, loadStatus, localQuery, qzoneQuery, refreshing])

  const sendMessage = async () => {
    if (!instance || openingChat) return
    setOpeningChat(true)
    try {
      const ok = await openInstanceBotChat(instance)
      if (ok) {
        useNavigationStore.getState().setView('messages')
        onClose()
      }
    } catch (err) {
      toast('error', friendlyFeedError(err))
    } finally {
      setOpeningChat(false)
    }
  }

  if (!instance) {
    return (
      <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{t('实例主页')}</DialogTitle>
            <DialogDescription>{t('该实例不存在或已被删除。')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              {t('关闭')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  const displayName = instance.displayName?.trim() || instance.name
  const connectionStatus = connectionState?.status
  const statusDot =
    connectionStatus === 'connected'
      ? 'online'
      : connectionStatus === 'error' || connectionStatus === 'reconnecting'
        ? 'warning'
        : 'offline'
  const source = status?.legacySources.find((item) => item.instanceId === instanceId)
  const localList = lists[localKey]
  const localPostsCount = localList?.loaded
    ? localList.hasMore
      ? `${localList.posts.length}+`
      : String(localList.posts.length)
    : undefined
  const qzoneBound = source?.enabled
    ? source.boundAccountId
      ? t('已绑定（{id}）', { id: source.boundAccountId })
      : t('已启用，待同步')
    : t('未绑定')

  const posts = activeList?.posts ?? []
  const loading = activeList?.loading ?? false
  const loaded = activeList?.loaded ?? false
  const loadingMore = activeList?.loadingMore ?? false
  const error = activeList?.error ?? null
  const hasMore = activeList?.hasMore ?? false

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="flex max-h-[86vh] w-[min(680px,calc(100vw-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[680px]">
        <DialogHeader className="shrink-0 border-b px-5 py-3.5 pr-10">
          <DialogTitle>{t('实例主页')}</DialogTitle>
          <DialogDescription className="sr-only">{t('实例资料与实例动态')}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <ProfileHeaderCard
            name={displayName}
            avatarSrc={instance.avatarPath}
            hueSeed={instance.id}
            solidAvatar={!instance.avatarPath}
            statusDot={statusDot}
            subtitle={
              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-mono">{t('ID：{id}', { id: instance.id })}</span>
                <span className="font-mono">{maskWsUrl(instance.wsUrl)}</span>
              </span>
            }
            infoRows={
              <div className="grid grid-cols-2 gap-3 rounded-xl border bg-background/70 p-3 sm:grid-cols-4">
                <ProfileInfoItem label={t('连接状态')}>
                  <ConnectionBadge state={connectionState} compact />
                </ProfileInfoItem>
                <ProfileInfoItem label={t('启用状态')}>
                  {instance.enabled ? t('已启用') : t('已停用')}
                </ProfileInfoItem>
                <ProfileInfoItem label={t('本地动态')}>
                  <span className="tabular-nums">{localPostsCount ?? '…'}</span>
                </ProfileInfoItem>
                <ProfileInfoItem label={t('外部来源')}>
                  <span className="truncate text-xs">{qzoneBound}</span>
                </ProfileInfoItem>
              </div>
            }
            actions={
              <>
                <Button
                  size="sm"
                  disabled={openingChat}
                  onClick={() => void sendMessage()}
                >
                  {openingChat ? (
                    <LoaderCircleIcon className="animate-spin" data-icon="inline-start" />
                  ) : (
                    <MessageSquareIcon data-icon="inline-start" />
                  )}
                  {t('发消息')}
                </Button>
                <Button variant="outline" size="sm" onClick={onClose}>
                  {t('关闭')}
                </Button>
              </>
            }
          />

          <div className="mt-4 flex items-center gap-2">
            <div role="tablist" aria-label={t('实例动态分类')} className="flex rounded-lg bg-muted p-0.5">
              {(
                [
                  { key: 'local', label: t('本地动态'), icon: NewspaperIcon },
                  { key: 'qzone', label: t('QQ空间动态'), icon: GlobeIcon },
                ] as const
              ).map((item) => {
                const active = tab === item.key
                const Icon = item.icon
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(item.key)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                      active ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden />
                    {item.label}
                  </button>
                )
              })}
            </div>
            <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal text-muted-foreground">
              {tab === 'qzone' ? t('只读') : t('时间线')}
            </Badge>
            <Button
              variant="ghost"
              size="icon-sm"
              className="ml-auto"
              disabled={loading || refreshing}
              onClick={() => void refresh()}
              aria-label={t('刷新实例动态')}
              title={t('刷新实例动态')}
            >
              <RefreshCwIcon className={cn((loading || refreshing) && 'animate-spin')} />
            </Button>
          </div>

          <div className="mt-3 flex flex-col gap-3">
            {loading && !loaded ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
                {t('加载中…')}
              </div>
            ) : error && posts.length === 0 ? (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-8 text-center text-muted-foreground">
                <p className="text-sm">{error}</p>
                <Button variant="outline" size="sm" onClick={() => void loadList(activeQuery, { force: true })}>
                  {t('重试')}
                </Button>
              </div>
            ) : loaded && posts.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-8 text-center text-muted-foreground">
                <NewspaperIcon className="size-7 opacity-40" aria-hidden />
                <p className="text-sm">
                  {tab === 'local' ? t('该实例还没有发布本地动态') : t('该实例暂未绑定QQ空间动态')}
                </p>
                {tab === 'qzone' ? (
                  <p className="text-xs opacity-70">{t('可在设置 → 动态中配置旧外部来源并同步')}</p>
                ) : null}
              </div>
            ) : (
              <>
                <AnimatePresence initial={false}>
                  {posts.map((post) => (
                    <FeedPostCard
                      key={post.id}
                      post={post}
                      onOpenDetail={(postId) => void openDetail(postId)}
                      onEdit={(target) => openEdit(target.id)}
                    />
                  ))}
                </AnimatePresence>
                {error ? (
                  <div className="flex items-center justify-center gap-2 py-2 text-xs text-status-error">
                    <span>{error}</span>
                    <Button variant="outline" size="xs" onClick={() => void loadList(activeQuery, { force: true })}>
                      {t('重试')}
                    </Button>
                  </div>
                ) : null}
                {hasMore ? (
                  <Button
                    variant="outline"
                    className="mx-auto"
                    disabled={loadingMore}
                    onClick={() => void loadMore(activeQuery)}
                  >
                    {loadingMore ? t('加载中…') : t('加载更多')}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** 根层挂载一次：消费 profileOverlayStore.instanceId 展示实例主页 */
export function InstanceProfileDialog() {
  const instanceId = useProfileOverlayStore((s) => s.instanceId)
  const close = useProfileOverlayStore((s) => s.close)
  if (!instanceId) return null
  return <InstanceProfileDialogBody instanceId={instanceId} onClose={close} />
}
