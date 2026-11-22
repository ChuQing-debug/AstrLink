/**
 * 联系人删除确认对话框（好友/群共用）：删除文案注明「会话与聊天记录保留」（决策 #22：
 * 历史消息归属会话而非联系人条目）。persona 置头条目服务层拒绝删除，父层不为其提供入口。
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
import { useContactStore } from '@/stores'

/** 删除目标（父层持有；null = 关闭） */
export type ContactDeleteTarget =
  | { kind: 'friend'; instanceId: string; userId: string; name: string }
  | { kind: 'group'; instanceId: string; groupId: string; name: string }

export interface DeleteContactDialogProps {
  target: ContactDeleteTarget | null
  /** 关闭（确认成功或取消时父层清空目标） */
  onClose: () => void
}

export function DeleteContactDialog({ target, onClose }: DeleteContactDialogProps) {
  const [deleting, setDeleting] = useState(false)

  const confirm = async () => {
    if (!target) return
    setDeleting(true)
    try {
      if (target.kind === 'friend') {
        await useContactStore.getState().deleteFriend(target.instanceId, target.userId)
      } else {
        await useContactStore.getState().deleteGroup(target.instanceId, target.groupId)
      }
      toast('success', `「${target.name}」已删除；会话与聊天记录已保留`)
      onClose()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : '删除失败，请重试')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[380px]">
        <DialogHeader>
          <DialogTitle>{target?.kind === 'friend' ? '删除好友' : '删除群聊'}</DialogTitle>
          <DialogDescription>
            {target?.kind === 'friend'
              ? `将删除好友「${target?.name}」；其会话与聊天记录将保留，仅移除联系人条目。`
              : `将删除群聊「${target?.name}」及其成员列表；会话与聊天记录将保留。`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={deleting}>
            取消
          </Button>
          <Button variant="destructive" onClick={() => void confirm()} disabled={deleting}>
            {deleting ? '删除中…' : '确认删除'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
