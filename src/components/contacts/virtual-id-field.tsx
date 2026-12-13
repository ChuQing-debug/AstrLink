/**
 * 虚拟联系人 ID 字段（添加好友/建群对话框共用）：
 * - 预填 allocateVirtualContactId 自动分配（好友+群全库查重口径，isTaken 由调用方按目标实例注入）；
 * - 自定义值实时校验 validateVirtualContactId（形态 + 保留值，S-1 红线），非法/保留值行内报错；
 * - 「重新生成」重新分配未被占用的 ID；
 * - 编辑态（disabled + showRegenerate=false + hint）锁定 ID 不可修改。
 * 校验/分配器均为 contacts 服务层的共享纯函数（Mock/Tauri 双适配器同源），UI 侧仅做预填与
 * 即时反馈；落库前的最终校验仍在服务层（UI 校验不能替代，只优化体验）。
 */
import { RefreshCwIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useT } from '@/lib/i18n'
import { PERSONA_PEER_ID, allocateVirtualContactId } from '@/services/contacts'
import { deriveBotSelfId } from '@/services/utils'
import { useIdentityStore, useInstanceStore } from '@/stores'
import type { Contact, Group } from '@/types'

/** 新增态占用拦截文案（好友/群对话框共用；isTaken 覆盖 friend+group 双 kind，跨类命中同一文案） */
export function occupiedContactIdMessage(t: (key: string) => string): string {
  return t('该 ID 已被其他联系人占用，请更换或重新生成')
}

/** 当前保留 ID 清单：persona（'10000'）+ 用户虚拟身份 + 各实例机器人 ID（内部 id 派生值 + 旧配置值兼容） */
export function reservedContactIds(): string[] {
  const reserved = new Set<string>([PERSONA_PEER_ID])
  const selfId = useIdentityStore.getState().identity?.qqNumber
  if (selfId) reserved.add(selfId)
  // 2026-12-03：botSelfId 配置已停用，机器人身份恒为实例内部 id 派生值；旧值一并保留
  const exclusions = [selfId, PERSONA_PEER_ID].filter((x): x is string => Boolean(x))
  for (const inst of useInstanceStore.getState().instances) {
    if (inst.botSelfId) reserved.add(inst.botSelfId)
    reserved.add(deriveBotSelfId(inst.id, exclusions))
  }
  return [...reserved]
}

/**
 * 目标实例的已占用 ID 集合（好友+群全库查重口径，与实现层分配器的 isTaken 注入一致）。
 * persona 条目 userId 恒在保留清单内，占用集合是否包含它不影响分配结果。
 */
export function occupiedIdsOf(instanceId: string, friends: Contact[], groups: Group[]): Set<string> {
  const ids = new Set<string>()
  for (const f of friends) if (f.instanceId === instanceId) ids.add(f.userId)
  for (const g of groups) if (g.instanceId === instanceId) ids.add(g.groupId)
  return ids
}

/** 分配一个未被占用的虚拟联系人 ID（对话框预填用；服务层落库前仍会终校） */
export function allocateContactId(isTaken: (id: string) => boolean): string {
  return allocateVirtualContactId(isTaken, reservedContactIds())
}

export interface VirtualIdFieldProps {
  /** html id（label 关联） */
  htmlId: string
  /** 字段文案（"账号 ID" / "群号"） */
  label: string
  /** 输入值（纯数字字符串） */
  value: string
  onChange: (value: string) => void
  /** 判重注入（重新生成时避开已占用 ID） */
  isTaken: (id: string) => boolean
  /** 行内错误文案（validateVirtualContactId / 占用拦截的返回值；null = 合法） */
  error: string | null
  /** 禁用输入（编辑态：账号 ID 不可修改） */
  disabled?: boolean
  /** 是否显示「重新生成」按钮（缺省 true；编辑态隐藏） */
  showRegenerate?: boolean
  /** 底部提示文案（缺省为自动分配提示；编辑态覆盖为锁定说明） */
  hint?: string
}

export function VirtualIdField({ htmlId, label, value, onChange, isTaken, error, disabled, showRegenerate = true, hint }: VirtualIdFieldProps) {
  const t = useT()
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={htmlId}>{label}</Label>
        {showRegenerate ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => onChange(allocateContactId(isTaken))}
            title={t('重新自动分配')}
          >
            <RefreshCwIcon data-icon="inline-start" />
            {t('重新生成')}
          </Button>
        ) : null}
      </div>
      <Input
        id={htmlId}
        inputMode="numeric"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 20))}
        className="font-mono text-xs"
        aria-invalid={error !== null}
      />
      {error ? (
        <p className="text-xs text-status-error" role="alert">
          {error}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{hint ?? t('已自动分配，可自定义（1-20 位纯数字）')}</p>
      )}
    </div>
  )
}
