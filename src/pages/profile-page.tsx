/**
 * 用户主页（点击左侧导航顶部头像进入；无虚拟身份时由 App 层转向首次向导）：
 * - 资料卡头部：大头像、昵称（状态点）、账号副标题「QQ <qqNumber>」、
 *   信息行（账号 ID / 动态数 / 获赞数 / 评论数，来自 FeedStatus.userStats）、操作按钮行；
 * - 「编辑资料」打开原有 ProfileDialog 作为二级弹窗（账号 ID 只读，保存后主页实时更新）；
 * - 「写动态」跳到公共动态流并聚焦发布输入区；
 * - 下方「我的动态」时间线（仅本人本地动态，同时出现在公共动态流）。
 */
import { useEffect, useState } from 'react'
import { PenLineIcon, SquarePenIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ProfileDialog } from '@/components/identity/profile-dialog'
import { ProfileHeaderCard, ProfileInfoItem } from '@/components/profile/profile-header-card'
import { UserFeedList } from '@/components/profile/user-feed-list'
import { useT } from '@/lib/i18n'
import { useDynamicStore, useIdentityStore, useNavigationStore } from '@/stores'

export function ProfilePage() {
  const t = useT()
  const identity = useIdentityStore((s) => s.identity)
  const status = useDynamicStore((s) => s.status)
  const loadStatus = useDynamicStore((s) => s.loadStatus)
  const [editOpen, setEditOpen] = useState(false)

  useEffect(() => {
    void loadStatus(true)
  }, [loadStatus])

  if (!identity) {
    return (
      <div className="flex h-full min-w-0 flex-1 items-center justify-center bg-background text-sm text-muted-foreground">
        {t('请先配置虚拟身份')}
      </div>
    )
  }

  const stats = status?.userStats ?? { posts: 0, likesReceived: 0, commentsReceived: 0 }
  const nickname = identity.nickname || identity.qqNumber

  return (
    <div className="h-full min-w-0 flex-1 overflow-y-auto bg-background">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-5 py-5">
        <ProfileHeaderCard
          name={nickname}
          avatarSrc={identity.avatarPath}
          subtitle={t('QQ {id}', { id: identity.qqNumber })}
          statusDot="online"
          infoRows={
            <div className="grid grid-cols-4 gap-3 rounded-xl border bg-background/70 p-3">
              <ProfileInfoItem label={t('账号 ID')}>
                <span className="font-mono text-xs select-all">{identity.qqNumber}</span>
              </ProfileInfoItem>
              <ProfileInfoItem label={t('动态')}>
                <span className="tabular-nums">{stats.posts}</span>
              </ProfileInfoItem>
              <ProfileInfoItem label={t('获赞')}>
                <span className="tabular-nums">{stats.likesReceived}</span>
              </ProfileInfoItem>
              <ProfileInfoItem label={t('收到评论')}>
                <span className="tabular-nums">{stats.commentsReceived}</span>
              </ProfileInfoItem>
            </div>
          }
          actions={
            <>
              <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
                <PenLineIcon data-icon="inline-start" />
                {t('编辑资料')}
              </Button>
              <Button
                size="sm"
                onClick={() => useNavigationStore.getState().openFeedComposer()}
              >
                <SquarePenIcon data-icon="inline-start" />
                {t('写动态')}
              </Button>
            </>
          }
        />

        <UserFeedList actorId={identity.qqNumber} />
      </div>

      {/* 二级弹窗：仅由用户主页「编辑资料」按钮触发；保存后 identityStore 更新 → 主页头部实时跟随 */}
      <ProfileDialog open={editOpen} onOpenChange={setEditOpen} />
    </div>
  )
}
