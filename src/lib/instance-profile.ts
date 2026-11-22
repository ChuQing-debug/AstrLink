/**
 * 「添加好友」目标实例解析（INC-1 v0.3.0，聊天列表入口专用）。
 *
 * 契约口径（与 AddFriendDialog 的 bindToInstance 模式配套）：
 * - 门控：instances 为空（无任何实例配置）时返回 null——session-list 头部的「添加好友」按钮
 *   据此做隐藏式门控（不渲染），对话框亦不挂载；非 null 即有可归属的目标实例；
 * - 预填归属解析链：当前打开会话的实例 → 活跃实例标记（与联系人页 targetInstanceId 同源，
 *   实例页「活跃」口径）→ 首个实例（instances[0]，列表顺序）。聊天列表入口语义是"在当前
 *   上下文的实例下添加好友"：正在查看某实例的会话时优先该实例（bind 新增态预填昵称
 *   instanceProfileNickname(instance)、头像预填实例 avatarPath 都归属此实例），其次活跃实例，
 *   兜底首个实例；
 * - 链上候选若不在 instances 清单中（陈旧快照，如实例刚被删除而标记尚未清理）视为无效，
 *   继续沿链回落——返回值恒为 instances 清单内的 id 或 null，绝不返回清单外 id；
 * - 纯函数：不 import stores/services，入参由调用方传入快照（渲染时解析，不缓存）。
 */
import type { InstanceConfig } from '@/types'

export function resolveAddFriendTargetInstanceId(
  instances: readonly InstanceConfig[],
  activeInstanceId: string | null,
  activeSessionInstanceId: string | null,
): string | null {
  if (instances.length === 0) return null
  if (activeSessionInstanceId !== null && instances.some((inst) => inst.id === activeSessionInstanceId)) {
    return activeSessionInstanceId
  }
  if (activeInstanceId !== null && instances.some((inst) => inst.id === activeInstanceId)) {
    return activeInstanceId
  }
  return instances[0].id
}
