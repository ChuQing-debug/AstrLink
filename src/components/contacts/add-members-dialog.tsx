/**
 * 添加群成员对话框（M3a 拉人入口）：勾选好友多选 → contactStore.addGroupMembers 批量增。
 * - 已在群内的好友禁勾（服务层幂等刷新昵称，UI 侧直接禁用避免误操作歧义）；
 * - persona 置头条目（'10000'）为系统保留值不可入群，不进候选清单（服务层亦拒绝）；
 * - 成功后由父层（群详情）按需重拉 listGroupMembers 刷新只读成员列表；
 *   失败 toast 原始错误信息（决策 #18）。
 */
import { useEffect, useMemo, useState } from 'react'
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
import { toast } from '@/lib/toast'
import { PERSONA_PEER_ID } from '@/services/contacts'
import { useContactStore } from '@/stores'
import { cn } from '@/lib/utils'
import type { Group } from '@/types'

export interface AddMembersDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  group: Group
  /** 当前已在群内的成员 userId 集合（对应好友禁勾） */
  memberIds: ReadonlySet<string>
  /** 添加成功后回调（父层刷新成员列表） */
  onAdded: () => void
}

export function AddMembersDialog({ open, onOpenChange, group, memberIds, onAdded }: AddMembersDialogProps) {
  /** 该实例的好友候选（排除 persona 置头条目）。
   * zustand v5 选择器必须返回稳定引用（useSyncExternalStore 严格 Object.is 比较）：
   * 直接在 selector 内 filter 会每次快照产出新数组 → React 判定无限循环抛错卸载整树（白屏）。
   * 正确写法 = 选原数组引用，派生过滤放 useMemo。 */
  const friends = useContactStore((s) => s.friends)
  const candidates = useMemo(
    () => friends.filter((f) => f.instanceId === group.instanceId && f.userId !== PERSONA_PEER_ID),
    [friends, group.instanceId],
  )
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)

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
      toast('success', `已向「${group.name}」添加 ${selected.size} 名成员`)
      onAdded()
      onOpenChange(false)
    } catch (err) {
      toast('error', err instanceof Error ? err.message : '添加成员失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden sm:max-w-[380px]">
        <DialogHeader className="px-1 pb-1">
          <DialogTitle>添加成员</DialogTitle>
          <DialogDescription>勾选好友加入「{group.name}」</DialogDescription>
        </DialogHeader>

        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto py-1">
          {candidates.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              该实例暂无可添加的好友，可先在联系人页添加好友
            </p>
          ) : (
            candidates.map((friend) => {
              const displayName = friend.remark || friend.nickname
              const joined = memberIds.has(friend.userId)
              return (
                <label
                  key={friend.userId}
                  className={cn(
                    'flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-muted/60',
                    joined && 'cursor-not-allowed opacity-50 hover:bg-transparent',
                  )}
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    checked={joined || selected.has(friend.userId)}
                    disabled={joined}
                    onChange={(e) => toggle(friend.userId, e.target.checked)}
                    aria-label={`选择好友 ${displayName}`}
                  />
                  <InitialAvatar name={displayName} src={friend.avatarPath} className="size-8 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{displayName}</div>
                    <div className="truncate text-xs text-muted-foreground">ID {friend.userId}</div>
                  </div>
                  {joined ? (
                    <Badge variant="outline" className="shrink-0 text-[10px] text-muted-foreground">
                      已在群内
                    </Badge>
                  ) : null}
                </label>
              )
            })
          )}
        </div>

        <DialogFooter className="mt-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            取消
          </Button>
          <Button onClick={() => void save()} disabled={saving || selected.size === 0}>
            {saving ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : null}
            {saving ? '添加中…' : `添加${selected.size > 0 ? `（${selected.size}）` : ''}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
