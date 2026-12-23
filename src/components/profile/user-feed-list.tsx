/**
 * 用户主页下方「我的动态」时间线：只显示用户本人本地动态，同时出现在公共动态。
 * 支持加载中/空态/错误重试/加载更多；卡片操作（编辑/删除/点赞/评论）经 dynamicStore。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { LoaderCircleIcon, NewspaperIcon, RefreshCwIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { FeedPostCard } from '@/components/dynamic/feed-post-card'
import { feedScopeKey, userFeedQuery } from '@/lib/feed-query'
import { useT } from '@/lib/i18n'
import { useDynamicStore } from '@/stores'

export interface UserFeedListProps {
  actorId: string
}

export function UserFeedList({ actorId }: UserFeedListProps) {
  const t = useT()
  const query = useMemo(() => userFeedQuery(actorId), [actorId])
  const scopeKey = feedScopeKey(query)
  const list = useDynamicStore((s) => s.lists[scopeKey])
  const loadList = useDynamicStore((s) => s.loadList)
  const loadMore = useDynamicStore((s) => s.loadMore)
  const openDetail = useDynamicStore((s) => s.openDetail)
  const openEdit = useDynamicStore((s) => s.openEdit)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    void loadList(query)
  }, [query, loadList])

  const refresh = useCallback(async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await loadList(query, { force: true })
    } finally {
      setRefreshing(false)
    }
  }, [refreshing, query, loadList])

  const posts = list?.posts ?? []
  const loading = list?.loading ?? false
  const loaded = list?.loaded ?? false
  const loadingMore = list?.loadingMore ?? false
  const error = list?.error ?? null
  const hasMore = list?.hasMore ?? false

  return (
    <section aria-label={t('我的动态')} className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold">{t('我的动态')}</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => void refresh()}
          disabled={loading || refreshing}
          aria-label={t('刷新我的动态')}
          title={t('刷新我的动态')}
          className="ml-auto"
        >
          <RefreshCwIcon className={refreshing || loading ? 'animate-spin' : undefined} />
        </Button>
      </div>

      {loading && !loaded ? (
        <div className="flex flex-col gap-3" aria-hidden>
          {[0, 1].map((i) => (
            <div key={i} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
              <div className="flex items-center gap-3">
                <div className="size-10 animate-pulse rounded-full bg-muted" />
                <div className="flex flex-1 flex-col gap-1.5">
                  <div className="h-3.5 w-24 animate-pulse rounded bg-muted" />
                  <div className="h-3 w-16 animate-pulse rounded bg-muted" />
                </div>
              </div>
              <div className="h-3.5 w-full animate-pulse rounded bg-muted" />
            </div>
          ))}
        </div>
      ) : error && posts.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-10 text-center text-muted-foreground">
          <NewspaperIcon className="size-8 opacity-40" aria-hidden />
          <p className="text-sm">{error}</p>
          <Button variant="outline" size="sm" onClick={() => void loadList(query, { force: true })}>
            {t('重试')}
          </Button>
        </div>
      ) : loaded && posts.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-10 text-center text-muted-foreground">
          <NewspaperIcon className="size-8 opacity-40" aria-hidden />
          <p className="text-sm">{t('还没有发布动态')}</p>
          <p className="text-xs opacity-70">{t('点击「写动态」发布第一条')}</p>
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
              {loadingMore ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : null}
              {loadingMore ? t('加载中…') : t('加载更多')}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  )
}
