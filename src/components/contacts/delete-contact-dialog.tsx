/**
 * 联系人删除/群解散确认对话框（好友与群共用组件，文案分支）：
 * - 好友：删除仅移除联系人条目，会话与聊天记录保留（决策 #22）；
 * - 群聊：解散（2026-12-14 用户拍板）——移除群与成员、销毁该群号在全部实例的会话与
 *   聊天记录，并向每个已连接实例的 AstrBot 发送 set_group_leave 退群请求
 *   （失败只提示不阻断：本地解散是主操作）。
 * persona 置头条目与内置实例好友服务层拒绝删除，父层不为其提供入口。
 * 失败 toast 原始错误信息（决策 #18）。
 */
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from '@/lib/toast'
import { useT } from '@/lib/i18n'
import { getServices } from '@/services'
import { useConnectionStore, useContactStore } from '@/stores'

/** 删除目标（父层持有；null = 关闭） */
export type ContactDeleteTarget =
  | { kind: 'friend'; instanceId: string; userId: string; name: string }
  | { kind: 'group'; instanceId: string; groupId: string; name: string }

export interface DeleteContactDialogProps {
  target: ContactDeleteTarget | null
  /** 关闭（确认成功或取消时父层清空目标） */
  onClose: () => void
}

/**
 * 向已连接实例请求退群（OneBot set_group_leave）。
 * 逐实例尽力而为：未连接的实例跳过，协议失败只记入返回的错误文案列表——
 * 群本身是应用内虚拟群，本地解散成功后不应因远端拒绝而回滚。
 */
/** 仅在 JS 安全整数范围内转为 number，超出时保留字符串避免精度丢失 */
function toSafeGroupIdParam(groupId: string): number | string {
  const num = Number(groupId)
  return Number.isSafeInteger(num) ? num : groupId
}

async function requestGroupLeave(groupId: string, targetInstanceIds: Set<string>): Promise<string[]> {
  const states = useConnectionStore.getState().states
  const connected = Object.values(states)
    .filter((s) => s.status === 'connected' && targetInstanceIds.has(s.instanceId))
    .map((s) => s.instanceId)
  const groupIdParam = toSafeGroupIdParam(groupId)
  const errors: string[] = []
  for (const instanceId of connected) {
    try {
      const resp = await getServices().connection.callAction(
        'set_group_leave',
        { group_id: groupIdParam },
        { instanceId },
      )
      if (resp.status === 'failed') errors.push(resp.msg ?? resp.wordings ?? String(resp.retcode))
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err))
    }
  }
  return errors
}

export function DeleteContactDialog({ target, onClose }: DeleteContactDialogProps) {
  const t = useT()
  const [deleting, setDeleting] = useState(false)

  const confirm = async () => {
    if (!target) return
    setDeleting(true)
    try {
      if (target.kind === 'friend') {
        await useContactStore.getState().deleteFriend(target.instanceId, target.userId)
        toast('success', t('「{name}」已删除；会话与聊天记录已保留', { name: target.name }))
        onClose()
        return
      }
      // 群聊：解散前先记录归属实例与镜像群实例，仅向这些实例发送退群请求
      const { groupId } = target
      const targetInstanceIds = new Set(
        useContactStore
          .getState()
          .groups.filter((g) => g.groupId === groupId && (g.instanceId === target.instanceId || g.mirror))
          .map((g) => g.instanceId),
      )
      targetInstanceIds.add(target.instanceId)
      await useContactStore.getState().deleteGroup(target.instanceId, groupId)
      const leaveErrors = await requestGroupLeave(groupId, targetInstanceIds)
      if (leaveErrors.length > 0) {
        toast(
          'info',
          t('群聊「{name}」已解散；退群请求未成功：{reason}', {
            name: target.name,
            reason: leaveErrors[0],
          }),
        )
      } else {
        toast('success', t('群聊「{name}」已解散', { name: target.name }))
      }
      onClose()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : t('解散失败，请重试'))
    } finally {
      setDeleting(false)
    }
  }

  const isGroup = target?.kind === 'group'

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[380px]">
        <DialogHeader>
          <DialogTitle>{isGroup ? t('解散群聊') : t('删除好友')}</DialogTitle>
          <DialogDescription>
            {isGroup
              ? t('将解散群聊「{name}」：移除群与成员列表，并删除该群在消息列表中的会话与聊天记录。', {
                  name: target?.name ?? '',
                })
              : t('将删除好友「{name}」；其会话与聊天记录将保留，仅移除联系人条目。', {
                  name: target?.name ?? '',
                })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={deleting}>
            {t('取消')}
          </Button>
          <Button variant="destructive" onClick={() => void confirm()} disabled={deleting}>
            {deleting ? (isGroup ? t('解散中…') : t('删除中…')) : isGroup ? t('确认解散') : t('确认删除')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
