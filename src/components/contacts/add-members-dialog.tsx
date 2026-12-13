/**
 * 添加群成员对话框（M3a 拉人入口）：勾选联系人多选 → contactStore.addGroupMembers 批量增。
 * - 候选数据源与联系人页同一份：contactStore.friends 全量聚合（跨实例、含 stranger 条目）；
 *   打开时主动 loadContacts 刷新，避免镜像陈旧导致「已有联系人不显示」；
 * - 2026-12-03 用户拍板（第二次修订）：本群所属实例的内置实例好友（机器人，V9 起 userId 为
 *   该实例派生 ID）出现在可勾选列表并可加入群；其它实例的内置好友不显示；机器人账号
 *   （其它实例派生 ID/旧配置值）、本人虚拟身份与已在群内的成员排除。
 * - 每个候选行标注来源实例徽标（多实例并存时展示，口径对齐 session-list）；
 * - 成功后由父层（群详情）按需重拉 listGroupMembers 刷新只读成员列表；
 *   失败 toast 原始错误信息（决策 #18）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LoaderCircleIcon } from 'lucide-react'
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
import { InitialAvatar } from '@/components/common/initial-avatar'
import { selectGroupMemberCandidates } from '@/lib/group-candidates'
import { useT } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useContactStore, useIdentityStore, useInstanceStore } from '@/stores'
import type { Group } from '@/types'

export interface AddMembersDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  group: Group
  /** 当前已在群内的成员 userId 集合（对应候选直接过滤） */
  memberIds: ReadonlySet<string>
  /** 添加成功后回调（父层刷新成员列表） */
  onAdded: () => void
}

export function AddMembersDialog({ open, onOpenChange, group, memberIds, onAdded }: AddMembersDialogProps) {
  const t = useT()
  const friends = useContactStore((s) => s.friends)
  const instances = useInstanceStore((s) => s.instances)
  const selfId = useIdentityStore((s) => s.identity?.qqNumber)
  const instanceNameById = useMemo(() => new Map(instances.map((inst) => [inst.id, inst.name])), [instances])
  const showInstanceBadge = instances.length > 1

  /**
   * 候选 = 联系人页同一份聚合数据（selectGroupMemberCandidates 单点过滤）：
   * 排除内置实例好友（机器人自己）/ 机器人账号 / 本人 / 已在群内；跨实例、含 stranger。
   */
  const candidates = useMemo(
    () =>
      selectGroupMemberCandidates(friends, instances, {
        groupInstanceId: group.instanceId,
        selfId,
        memberIds,
      }),
    [friends, instances, group.instanceId, selfId, memberIds],
  )
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)

  /** 打开时刷新联系人镜像（与联系人页同一数据库/同一聚合源，避免陈旧镜像导致候选缺失） */
  useEffect(() => {
    if (!open) return
    void useContactStore.getState().loadContacts()
  }, [open])

  /** 列表滚动容器 ref 与上下淡出遮罩可见性（方案 A 滑动模组） */
  const listRef = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState({ top: false, bottom: false })

  /** 依据滚动位置计算遮罩可见性：顶=已下滚（scrollTop>0）；底=未滚到底（1px 容差防浮点抖动） */
  const syncFade = useCallback(() => {
    const el = listRef.current
    if (!el) return
    setFade({
      top: el.scrollTop > 0,
      bottom: el.scrollTop + el.clientHeight < el.scrollHeight - 1,
    })
  }, [])

  /** 打开/候选数量变化后等一帧布局完成再初算（否则 scrollHeight 未含候选行、遮罩误判） */
  useEffect(() => {
    if (!open) return
    const raf = requestAnimationFrame(syncFade)
    return () => cancelAnimationFrame(raf)
  }, [open, candidates.length, syncFade])

  /** 打开时清空勾选（Base UI 弹层默认卸载复用两态皆可，这里显式重置保证语义） */
  useEffect(() => {
    if (open) setSelected(new Set())
  }, [open, group.groupId])

  const toggle = (userId: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (checked) next.add(userId)
      else next.delete(userId)
      return next
    })
  }

  const save = async () => {
    if (selected.size === 0) return
    setSaving(true)
    try {
      await useContactStore.getState().addGroupMembers(group.instanceId, group.groupId, [...selected])
      toast('success', t('已向「{name}」添加 {count} 名成员', { name: group.name, count: selected.size }))
      onAdded()
      onOpenChange(false)
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('添加成员失败，请重试'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden sm:max-w-[380px]">
        <DialogHeader className="px-1 pb-1">
          <DialogTitle>{t('添加成员')}</DialogTitle>
          <DialogDescription>{t('勾选联系人加入「{name}」', { name: group.name })}</DialogDescription>
        </DialogHeader>

        {/* 方案 A：列表定高封顶 max-h-72（≈6 行）成为独立滚动区，对话框总高稳定；
            scrollbar-gutter: stable 恒留滚动条槽位，滚动条出现/消失行宽不跳动 */}
        <div className="relative">
          <div
            ref={listRef}
            onScroll={syncFade}
            className="max-h-72 overflow-y-auto py-1 [scrollbar-gutter:stable]"
          >
            {candidates.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">{t('暂无可添加的联系人')}</p>
            ) : (
              candidates.map((friend) => {
              const displayName = friend.remark || friend.nickname
              const instanceName = instanceNameById.get(friend.instanceId)
              return (
                <label
                  key={`${friend.instanceId}:${friend.userId}`}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-muted/60"
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    checked={selected.has(friend.userId)}
                    onChange={(e) => toggle(friend.userId, e.target.checked)}
                    aria-label={t('选择联系人 {name}', { name: displayName })}
                  />
                  <InitialAvatar name={displayName} src={friend.avatarPath} className="size-8 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-sm font-medium">{displayName}</span>
                      {friend.origin === 'instance' ? (
                        <Badge
                          variant="secondary"
                          className="h-4 shrink-0 px-1 text-[10px] font-normal"
                        >
                          {t('实例好友')}
                        </Badge>
                      ) : null}
                      {friend.kind === 'stranger' ? (
                        <Badge
                          variant="outline"
                          className="h-4 shrink-0 px-1 text-[10px] font-normal text-muted-foreground"
                        >
                          {t('陌生人')}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">ID {friend.userId}</div>
                  </div>
                  {showInstanceBadge && instanceName ? (
                    <Badge
                      variant="outline"
                      className="h-4 max-w-20 shrink-0 px-1 text-[10px] font-normal text-muted-foreground"
                      title={t('来源实例：{name}', { name: instanceName })}
                    >
                      <span className="max-w-full truncate">{instanceName}</span>
                    </Badge>
                  ) : null}
                </label>
              )
            })
          )}
          </div>
          {/* 渐变淡出遮罩：绝对定位悬浮（sticky 的等价手段，不占布局无跳动）；条件渲染——
              内容不足一屏时两者皆隐不压内容，滚到顶/底时对应遮罩隐藏；颜色走 background
              token，深浅色自动跟随；pointer-events-none 不挡滚动条拖拽与行点击 */}
          {fade.top ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 z-10 h-4 bg-linear-to-b from-background to-transparent"
            />
          ) : null}
          {fade.bottom ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-4 bg-linear-to-t from-background to-transparent"
            />
          ) : null}
        </div>

        <DialogFooter className="mt-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('取消')}
          </Button>
          <Button onClick={() => void save()} disabled={saving || selected.size === 0}>
            {saving ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : null}
            {saving
              ? t('添加中…')
              : selected.size > 0
                ? t('添加（{count}）', { count: selected.size })
                : t('添加')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
