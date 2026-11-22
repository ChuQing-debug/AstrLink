/**
 * 添加/编辑好友对话框（M3a 最小 CRUD；INC-1 v0.3.0 增加实例绑定 bind 模式）：
 * - 新增态：昵称必填；备注可选（显示名口径 remark||nickname）；账号 ID 预填自动分配、可自定义，
 *   非法/保留值行内报错（VirtualIdField，S-1 红线），已占用（好友+群跨类查重）行内拦截；
 * - 编辑态（editTarget 非空）：预填昵称/备注/ID/头像，账号 ID 锁定不可修改；成功后服务层联动
 *   会话标题刷新。契约 upsert 的"静默更新"分支仅经此编辑入口触发（新增态被占用拦截挡住）；
 * - 头像行恒渲染（新增/编辑 × bind/非 bind 全开放，用户拍板 2026-11-22：对话框整体双态开放）。
 *   预填分档：bind 新增=实例 avatarPath；非 bind 新增=空（M3a 语义，用户自选）；编辑态
 *   （bind/非 bind 同分支）=editTarget.avatarPath，可更换/移除。提交 avatarPath 统一三态：
 *   偏差态（设值/移除）传终态（string=设置/null=清除），未动不传（undefined=保留原值）；
 *   唯一例外 bind 新增未动且预填有头像 → 显式传预填路径（主控拍板 INC-1 选项 B：新建即落库
 *   实例头像，消除到下次实例 profile 同步前的展示空窗；显式传预填路径不属于偏差，不影响 dirty）；
 * - bind 模式（bindToInstance=true，聊天列表入口）：新增态昵称预填 instanceProfileNickname(instance)、
 *   origin='instance' 一并传入，dirty 按「用户偏差」计算（trim 后昵称≠预填 或 头像终态≠预填
 *   头像态 → dirty=true，与预填一致不传落库 false）；编辑态不传 dirty（由服务层
 *   computeDirtyOnEdit 计算）。绑定语义提示：bind 新增态描述注明跟随实例资料自动更新；bind
 *   编辑态当好友 origin='instance' 且未 dirty 时注明同一口径。bind 新增成功文案「添加成功」；
 * - 非 bind 模式（bindToInstance 缺省 false，联系人页入口）：新增态昵称预填为空，提交不传
 *   origin/dirty（缺省 manual/false）；编辑态 UI 不传 dirty（服务层单点计算）。描述/成功
 *   文案与历史版本一致（头像行为按上文双态开放口径扩展）；
 *   好友 origin='instance' 且未 dirty 时注明同一口径。bind 新增成功文案「添加成功」；
 * - 成功：contactStore.upsertFriend（服务层自动 ensure 私聊会话/联动标题）+ 按对话框实际
 *   instanceId 刷新聚合会话列表；失败 toast 原始错误信息（决策 #18）。
 */
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { InitialAvatar } from '@/components/common/initial-avatar'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { toast } from '@/lib/toast'
import { readImageAsDataUrl } from '@/lib/image-file'
import { instanceProfileNickname, validateVirtualContactId } from '@/services/contacts'
import { useContactStore, useInstanceStore, useSessionStore } from '@/stores'
import type { Contact } from '@/types'
import {
  OCCUPIED_CONTACT_ID_MESSAGE,
  VirtualIdField,
  allocateContactId,
  occupiedIdsOf,
  reservedContactIds,
} from './virtual-id-field'

/** bind 模式绑定语义提示（新增态描述注明；编辑态 origin='instance' 且未 dirty 时注明同一口径） */
const INSTANCE_FOLLOW_NOTE = '该好友跟随实例资料自动更新，手动修改昵称或头像后停止'

export interface AddFriendDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 目标实例（新增态=活跃实例或首个实例；编辑态=editTarget.instanceId，由父层决定） */
  instanceId: string
  /** 目标实例名（描述文案展示） */
  instanceName: string
  /** 编辑目标；null/缺省 = 新增态 */
  editTarget?: Contact | null
  /**
   * 实例绑定模式（INC-1 v0.3.0，聊天列表入口）：按目标实例派生预填（昵称=instanceProfileNickname、
   * 头像=实例 avatarPath），头像行双态开放；新增态提交 origin='instance' 与按用户偏差计算的
   * dirty，成功文案「添加成功」。缺省 false（联系人页入口），行为与历史版本完全一致。
   */
  bindToInstance?: boolean
}

export function AddFriendDialog({
  open,
  onOpenChange,
  instanceId,
  instanceName,
  editTarget,
  bindToInstance,
}: AddFriendDialogProps) {
  const editing = editTarget ?? null
  const bind = bindToInstance ?? false
  const [nickname, setNickname] = useState('')
  const [remark, setRemark] = useState('')
  const [userId, setUserId] = useState('')
  /** 头像当前值（头像行恒渲染；null=无头像即首字母占位） */
  const [avatar, setAvatar] = useState<string | null>(null)
  /** 打开时捕获的预填基线（昵称/头像）：bind 新增态 dirty 按「用户偏差」对照此基线计算 */
  const [prefillNickname, setPrefillNickname] = useState('')
  const [prefillAvatar, setPrefillAvatar] = useState<string | null>(null)
  const [nicknameError, setNicknameError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  /**
   * 打开时重置表单：编辑态预填原值（ID 锁定；bind/非 bind 同分支，头像预填 editTarget.avatarPath
   * 可更换/移除）；新增态预填自动分配的账号 ID（好友+群全库查重口径）——bind 按目标实例派生
   * 预填（昵称=instanceProfileNickname、头像=实例 avatarPath），非 bind 昵称/头像预填为空
   * （M3a 语义，用户自选）。实例经 getState() 现读（惯例同本文件的 contactStore 用法），不把
   * 实例对象引入依赖——后台实例列表更新不重置打开中的表单。
   */
  useEffect(() => {
    if (!open) return
    setNicknameError(null)
    if (editing) {
      setNickname(editing.nickname)
      setRemark(editing.remark)
      setUserId(editing.userId)
      // 编辑态（bind/非 bind 同一分支）：头像预填 editTarget.avatarPath，可更换/移除（移除=清除语义）
      const prefillAvatar = editing.avatarPath ?? null
      setAvatar(prefillAvatar)
      setPrefillAvatar(prefillAvatar)
      setPrefillNickname('')
    } else {
      const occupied = occupiedIdsOf(instanceId, useContactStore.getState().friends, useContactStore.getState().groups)
      setUserId(allocateContactId((id) => occupied.has(id)))
      setRemark('')
      if (bind) {
        const inst = useInstanceStore.getState().instances.find((i) => i.id === instanceId)
        const derivedNickname = instanceProfileNickname(inst ?? { name: '' })
        setNickname(derivedNickname)
        setPrefillNickname(derivedNickname)
        const derivedAvatar = inst?.avatarPath ?? null
        setAvatar(derivedAvatar)
        setPrefillAvatar(derivedAvatar)
      } else {
        setNickname('')
        setPrefillNickname('')
        setAvatar(null)
        setPrefillAvatar(null)
      }
    }
  }, [open, instanceId, editing, bind])

  /** 判重注入：好友+群全库口径（重新生成避开已占用 ID；新增态占用拦截亦用同一判据） */
  const isTaken = (id: string): boolean => {
    const { friends, groups } = useContactStore.getState()
    return (
      friends.some((f) => f.instanceId === instanceId && f.userId === id) ||
      groups.some((g) => g.instanceId === instanceId && g.groupId === id)
    )
  }

  /**
   * 行内错误（实时）：validateVirtualContactId（形态 + 保留值）优先；
   * 通过且【新增态】且 isTaken 命中 → 占用拦截（编辑态自身即目标，不做占用检查）。
   */
  const idError = userId
    ? validateVirtualContactId(userId, reservedContactIds()) ??
      (!editing && isTaken(userId) ? OCCUPIED_CONTACT_ID_MESSAGE : null)
    : null

  /** 头像选择（惯例对齐实例表单：仅 image/*、≤ 2MB，失败 toast 原始信息） */
  const handlePickAvatar = (file: File | undefined) => {
    if (!file) return
    readImageAsDataUrl(file)
      .then((dataUrl) => setAvatar(dataUrl))
      .catch((err: unknown) => toast('error', err instanceof Error ? err.message : '读取图片失败，请重试'))
  }

  const save = async () => {
    const name = nickname.trim()
    if (!name) {
      setNicknameError('昵称不能为空')
      return
    }
    // 提交前统一校验（含清空 ID 字段的场景；行内错误仅对非空输入实时提示）
    const invalid = validateVirtualContactId(userId, reservedContactIds())
    if (invalid) {
      toast('error', invalid)
      return
    }
    // save 内二次占用判据兜底（防 render→click 间隙 store 变化的竞态；编辑态自身即目标不检查）
    if (!editing && isTaken(userId)) {
      toast('error', OCCUPIED_CONTACT_ID_MESSAGE)
      return
    }
    setSaving(true)
    try {
      // 头像提交统一三态（双态恒开放，bind/非 bind 一致）：
      // - 偏差态（设值/移除）传终态：string=设置、null=清除（编辑态移除即契约"清空"语义）；
      // - 未动不传（undefined=保留原值 / 新增无头像）；唯一例外：bind 新增未动且预填有头像 →
      //   显式传预填路径（主控拍板 INC-1 选项 B：新建即落库实例头像，消除到下次实例 profile
      //   同步前的展示空窗；显式传预填路径不属于偏差，dirty 计算不受影响）。
      const avatarDeviation = avatar !== prefillAvatar
      const avatarInput: string | null | undefined = avatarDeviation
        ? avatar
        : !editing && bind && prefillAvatar !== null
          ? prefillAvatar // bind 新增未动且预填有头像：显式落库（拍板选项 B）
          : undefined
      const saved = await useContactStore.getState().upsertFriend(instanceId, {
        userId,
        nickname: name,
        remark: remark.trim(),
        ...(avatarInput !== undefined ? { avatarPath: avatarInput } : {}),
        // 绑定新增：origin='instance' 标记实例派生条目；dirty 按「用户偏差」（trim 后昵称≠预填昵称
        // 或 头像终态≠预填头像态），与预填一致则不传（落库 false）；编辑态不传 origin/dirty
        // （origin 创建后不可变，dirty 由服务层 computeDirtyOnEdit 单点计算）。
        ...(bind && !editing ? { origin: 'instance' } : {}),
        ...(bind && !editing && (name !== prefillNickname || avatarDeviation) ? { dirty: true } : {}),
      })
      // 服务层已自动 ensure 私聊会话/联动标题刷新：按对话框实际 instanceId 刷新聚合会话列表
      await useSessionStore.getState().loadSessions(instanceId)
      toast(
        'success',
        editing
          ? `好友「${saved.remark || saved.nickname}」资料已保存`
          : bind
            ? '添加成功'
            : `好友「${saved.remark || saved.nickname}」已添加`,
      )
      onOpenChange(false)
    } catch (err) {
      toast('error', err instanceof Error ? err.message : '保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  const editDisplayName = editing ? editing.remark || editing.nickname : ''
  // 绑定语义提示可见性：bind 新增态恒注明；bind 编辑态仅当好友由实例派生且未手改（dirty 缺省 false）时注明
  const showFollowNote = bind && (!editing || (editing.origin === 'instance' && editing.dirty !== true))
  // 头像行说明文案分档：bind 新增态注明默认取实例头像；编辑态提示移除即清空；其余（非 bind 新增）中性
  const avatarHint = bind && !editing
    ? '默认使用实例头像；可更换或移除（≤ 2MB）'
    : editing
      ? '可更换或移除头像；移除后即清空（≤ 2MB）'
      : '可设置头像（≤ 2MB）'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{editing ? '编辑好友' : '添加好友'}</DialogTitle>
          <DialogDescription>
            {editing
              ? `修改实例「${instanceName}」中好友「${editDisplayName}」的昵称与备注；账号 ID 不可修改${
                  showFollowNote ? `；${INSTANCE_FOLLOW_NOTE}` : ''
                }`
              : `将添加到实例「${instanceName}」；添加后自动建立私聊会话${
                  showFollowNote ? `；${INSTANCE_FOLLOW_NOTE}` : ''
                }`}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="friend-nickname">昵称</Label>
            <Input
              id="friend-nickname"
              placeholder="好友昵称"
              maxLength={30}
              value={nickname}
              onChange={(e) => {
                setNickname(e.target.value)
                setNicknameError(null)
              }}
              aria-invalid={nicknameError !== null}
            />
            {nicknameError ? (
              <p className="text-xs text-status-error" role="alert">
                {nicknameError}
              </p>
            ) : null}
          </div>
          {/* 头像行（恒渲染，新增/编辑 × bind/非 bind 全开放——用户拍板对话框整体双态开放）：
              预览与联系人行同族（InitialAvatar，无头像首字母占位、色相锚账号 ID 与保存后行呈现一致）；
              预填分档见文件头（bind 新增=实例头像 / 非 bind 新增=空 / 编辑态=原头像），可更换或移除 */}
          <div className="flex flex-col gap-1.5">
            <Label>头像</Label>
            <div className="flex items-center gap-3">
              <InitialAvatar
                name={nickname.trim() || '?'}
                src={avatar ?? undefined}
                hueSeed={userId || undefined}
                className="size-10 shrink-0"
              />
              <div className="flex items-center gap-1.5">
                <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                  选择头像
                </Button>
                {avatar ? (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setAvatar(null)}>
                    移除
                  </Button>
                ) : null}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  handlePickAvatar(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
            </div>
            <p className="text-xs text-muted-foreground">{avatarHint}</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="friend-remark">备注（可选）</Label>
            <Input
              id="friend-remark"
              placeholder="备注名（列表与会话优先显示）"
              maxLength={30}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
            />
          </div>
          <VirtualIdField
            htmlId="friend-user-id"
            label="账号 ID"
            value={userId}
            onChange={setUserId}
            isTaken={isTaken}
            error={idError}
            disabled={editing !== null}
            showRegenerate={editing === null}
            hint={editing ? '账号 ID 不可修改' : undefined}
          />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            取消
          </Button>
          {/* 行内错误（非法/保留/占用）时禁用提交：与红框提示一致，避免依赖提交时拦截 */}
          <Button onClick={() => void save()} disabled={saving || idError !== null}>
            {saving ? (editing ? '保存中…' : '添加中…') : editing ? '保存' : '添加'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
