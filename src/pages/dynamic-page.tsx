/**
 * 公共动态页面（左侧导航「动态」）：
 * - 顶部标题 + 来源筛选（全部 / 本地 / 外部来源）+ 刷新按钮；
 * - 发布区（用户本人，经 FeedComposer → dynamicStore → IDynamicService）；
 * - 时间线：本地动态 + 实例本地动态 + 只读外部来源混合按时间倒序；
 * - 加载中骨架、空态、错误重试、加载更多；
 * - 详情节经根层全局 FeedDetailDialog 承载，本页触发 `dynamicStore.openDetail`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { LoaderCircleIcon, NewspaperIcon, RefreshCwIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { FeedComposer } from '@/components/dynamic/feed-composer'
import { FeedPostCard } from '@/components/dynamic/feed-post-card'
import { friendlyFeedError } from '@/lib/feed-errors'
import { feedScopeKey, publicFeedQuery, type PublicFeedOriginFilter } from '@/lib/feed-query'
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useDynamicStore, useNavigationStore } from '@/stores'

const ORIGIN_FILTERS: Array<{ value: PublicFeedOriginFilter; labelKey: string }> = [
  { value: 'all', labelKey: '全部' },
  { value: 'local', labelKey: '本地' },
  { value: 'qzone', labelKey: 'QQ空间' },
]

/** 时间线加载骨架卡片 */
function FeedSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden>
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
          <div className="flex items-center gap-3">
            <div className="size-10 animate-pulse rounded-full bg-muted" />
            <div className="flex flex-1 flex-col gap-1.5">
              <div className="h-3.5 w-24 animate-pulse rounded bg-muted" />
              <div className="h-3 w-16 animate-pulse rounded bg-muted" />
            </div>
          </div>
          <div className="h-3.5 w-full animate-pulse rounded bg-muted" />
          <div className="h-3.5 w-2/3 animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  )
}

export function DynamicPage() {
  const t = useT()
  const [origin, setOrigin] = useState<PublicFeedOriginFilter>('all')
  const [focusSeq, setFocusSeq] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const pendingFocus = useNavigationStore((s) => s.pendingComposerFocus)
  const query = useMemo(() => publicFeedQuery(origin), [origin])
  const scopeKey = feedScopeKey(query)
  const list = useDynamicStore((s) => s.lists[scopeKey])
  const openDetail = useDynamicStore((s) => s.openDetail)
  const openEdit = useDynamicStore((s) => s.openEdit)
  const loadList = useDynamicStore((s) => s.loadList)
  const loadMore = useDynamicStore((s) => s.loadMore)
  const hasPublicFeedUpdate = useDynamicStore((s) => s.hasPublicFeedUpdate)
  const refreshPublicLists = useDynamicStore((s) => s.refreshPublicLists)
  const listRef = useRef<HTMLDivElement | null>(null)

  // 首次/筛选切换时加载（已缓存且已加载则跳过；force 刷新由按钮触发）
  useEffect(() => {
    void loadList(query)
  }, [query, loadList])

  // 页面可见时每 30 秒轻量检查公共流首条是否变化；变化时刷新当前筛选与已缓存公共流。
  // 不轮询时主动改动列表，避免覆盖用户正在查看的分页位置与草稿状态。
  useEffect(() => {
    const POLL_MS = 30_000
    let disposed = false
    let checking = false
    const timer = window.setInterval(() => {
      if (disposed || checking || document.visibilityState !== 'visible') return
      checking = true
      void (async () => {
        try {
          const changed = await hasPublicFeedUpdate(query)
          if (changed && !disposed) {
            await loadList(query, { force: true })
            await refreshPublicLists(scopeKey)
          }
        } catch {
          // 静默轮询失败不打扰用户；手动刷新按钮仍可用
        } finally {
          checking = false
        }
      })()
    }, POLL_MS)
    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [query, scopeKey, hasPublicFeedUpdate, loadList, refreshPublicLists])

  // 用户主页「写动态」跳转后：聚焦发布输入区并滚动到顶部
  useEffect(() => {
    if (!pendingFocus) return
    setFocusSeq((n) => n + 1)
    listRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    useNavigationStore.getState().consumeComposerFocus()
  }, [pendingFocus])

  const handleRefresh = useCallback(async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      // 当前筛选强刷；其余已缓存的来源筛选一并刷新（跳过当前，避免重复请求）
      await loadList(query, { force: true })
      await refreshPublicLists(scopeKey)
    } catch (err) {
      toast('error', friendlyFeedError(err))
    } finally {
      setRefreshing(false)
    }
  }, [refreshing, query, scopeKey, loadList, refreshPublicLists])

  const posts = list?.posts ?? []
  const loading = list?.loading ?? false
  const loaded = list?.loaded ?? false
  const loadingMore = list?.loadingMore ?? false
  const error = list?.error ?? null
  const hasMore = list?.hasMore ?? false

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-2 px-5">
        <NewspaperIcon className="size-5 text-muted-foreground" aria-hidden />
        <h1 className="text-sm font-semibold">{t('动态')}</h1>
        <div className="ml-auto flex items-center gap-2">
          <div
            role="tablist"
            aria-label={t('来源筛选')}
            className="flex rounded-lg bg-muted p-0.5"
          >
            {ORIGIN_FILTERS.map((item) => {
              const active = origin === item.value
              return (
                <button
                  key={item.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setOrigin(item.value)}
                  className={cn(
                    'relative rounded-md px-2.5 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                    active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {active ? (
                    <motion.span
                      layoutId="feed-origin-filter-pill"
                      transition={{ type: 'spring', stiffness: 480, damping: 38 }}
                      className="absolute inset-0 rounded-md bg-background shadow-xs"
                    />
                  ) : null}
                  <span className="relative z-10">{t(item.labelKey)}</span>
                </button>
              )
            })}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => void handleRefresh()}
            disabled={loading || refreshing}
            aria-label={t('刷新动态')}
            title={t('刷新动态')}
          >
            <RefreshCwIcon className={cn((loading || refreshing) && 'animate-spin')} />
          </Button>
        </div>
      </header>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-5 pt-1 pb-6">
          <FeedComposer focusRequest={focusSeq} />

          {loading && !loaded ? (
            <FeedSkeleton />
          ) : error && posts.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-12 text-center text-muted-foreground">
              <NewspaperIcon className="size-8 opacity-40" aria-hidden />
              <p className="text-sm">{error}</p>
              <Button variant="outline" size="sm" onClick={() => void loadList(query, { force: true })}>
                {t('重试')}
              </Button>
            </div>
          ) : loaded && posts.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-12 text-center text-muted-foreground">
              <NewspaperIcon className="size-8 opacity-40" aria-hidden />
              <p className="text-sm">{t('还没有动态')}</p>
              <p className="text-xs opacity-70">
                {origin === 'qzone' ? t('QQ空间暂无只读快照') : t('发布第一条动态，或等待实例同步')}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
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
                  <Button variant="outline" size="xs" onClick={() => void loadList(query, { force: true })}>
                    {t('重试')}
                  </Button>
                </div>
              ) : null}
              {hasMore ? (
                <Button
                  variant="outline"
                  className="mx-auto"
                  disabled={loadingMore}
                  onClick={() => void loadMore(query)}
                >
                  {loadingMore ? (
                    <LoaderCircleIcon className="animate-spin" data-icon="inline-start" />
                  ) : null}
                  {loadingMore ? t('加载中…') : t('加载更多')}
                </Button>
              ) : loaded && posts.length > 0 ? (
                <p className="py-2 text-center text-xs text-muted-foreground">{t('没有更多动态了')}</p>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
