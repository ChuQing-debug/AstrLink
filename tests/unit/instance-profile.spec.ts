/**
 * INC-1 v0.3.0 前端纯函数单测（core-logic，test-qa 所有）：
 * - resolveAddFriendTargetInstanceId（聊天列表「添加好友」目标实例解析链，src/lib/instance-profile.ts）：
 *   无实例 null 门控 → 当前会话实例 → 活跃实例标记 → 首个实例（instances[0]）；
 *   链上候选不在 instances 清单（陈旧快照）时视为无效继续回落，返回值恒为清单内 id 或 null；
 * - instanceProfileNickname（实例 profile 昵称共享派生，src/services/contacts.ts）：
 *   displayName trim 非空优先，否则回落实例名 name（两段均 trim）；可能为空串（调用方自行校验）。
 * 纯函数直测，不依赖 store/服务/定时器。
 */
import { describe, expect, it } from 'vitest';

import { resolveAddFriendTargetInstanceId } from '@/lib/instance-profile';
import { instanceProfileNickname } from '@/services/contacts';
import type { InstanceConfig } from '@/types';

/** 构造实例配置（仅解析链所需字段；地址为示例占位，非真实凭据） */
function inst(id: string, name: string, port: number): InstanceConfig {
  return { id, name, wsUrl: `ws://127.0.0.1:${port}/ws`, heartbeatIntervalSec: 15, enabled: true };
}

const A = inst('inst-a', '实例A', 6601);
const B = inst('inst-b', '实例B', 6602);
const C = inst('inst-c', '实例C', 6603);

describe('resolveAddFriendTargetInstanceId：解析链三段回落', () => {
  it('当前会话实例在清单 → 最高优先立即命中', () => {
    expect(resolveAddFriendTargetInstanceId([A, B, C], B.id, C.id)).toBe(C.id);
    expect(resolveAddFriendTargetInstanceId([A, B, C], null, C.id)).toBe(C.id);
  });

  it('会话实例不在清单（陈旧快照，如实例刚删而标记未清理）→ 回落活跃实例', () => {
    expect(resolveAddFriendTargetInstanceId([A, B, C], B.id, 'inst-gone')).toBe(B.id);
  });

  it('会话与活跃实例均不在清单 → 回落首个实例（列表顺序，而非任意）', () => {
    expect(resolveAddFriendTargetInstanceId([A, B, C], 'inst-gone', 'inst-gone-2')).toBe(A.id);
    expect(resolveAddFriendTargetInstanceId([C, A, B], 'inst-gone', 'inst-gone-2')).toBe(C.id); // "首个" = instances[0]
  });

  it('无会话标记 → 活跃实例命中', () => {
    expect(resolveAddFriendTargetInstanceId([A, B, C], B.id, null)).toBe(B.id);
  });

  it('无会话标记且活跃实例不在清单 → 首个实例', () => {
    expect(resolveAddFriendTargetInstanceId([A, B, C], 'inst-gone', null)).toBe(A.id);
  });

  it('会话与活跃均未标记 → 首个实例', () => {
    expect(resolveAddFriendTargetInstanceId([A, B, C], null, null)).toBe(A.id);
    expect(resolveAddFriendTargetInstanceId([B, A], null, null)).toBe(B.id); // 顺序敏感
  });

  it('无任何实例（空清单）→ null 门控（即使链上有陈旧标记）', () => {
    expect(resolveAddFriendTargetInstanceId([], B.id, C.id)).toBeNull();
    expect(resolveAddFriendTargetInstanceId([], 'inst-gone', null)).toBeNull();
    expect(resolveAddFriendTargetInstanceId([], null, null)).toBeNull();
  });

  it('返回值恒为清单内 id：单实例时各候选路径收敛到它', () => {
    expect(resolveAddFriendTargetInstanceId([B], B.id, B.id)).toBe(B.id);
    expect(resolveAddFriendTargetInstanceId([B], null, 'inst-gone')).toBe(B.id);
    expect(resolveAddFriendTargetInstanceId([B], 'inst-gone', null)).toBe(B.id);
    expect(resolveAddFriendTargetInstanceId([B], null, null)).toBe(B.id);
  });
});

describe('instanceProfileNickname：displayName 优先与 name 回落', () => {
  it('displayName trim 非空优先（两侧空白收敛后返回）', () => {
    expect(instanceProfileNickname({ displayName: '  显示名  ', name: '实例名' })).toBe('显示名');
    expect(instanceProfileNickname({ displayName: 'Bot 名', name: 'config 名' })).toBe('Bot 名');
  });

  it('displayName 空串/纯空白/缺省 → 回落 name', () => {
    expect(instanceProfileNickname({ displayName: '', name: '实例名' })).toBe('实例名');
    expect(instanceProfileNickname({ displayName: '   ', name: '实例名' })).toBe('实例名');
    expect(instanceProfileNickname({ name: '实例名' })).toBe('实例名');
  });

  it('name 两侧空白同样 trim（实例名落库前未强制 trim，派生侧统一收敛）', () => {
    expect(instanceProfileNickname({ displayName: '', name: '  实例名  ' })).toBe('实例名');
  });

  it('两者皆空白 → 空串（契约允许，调用方自行校验）', () => {
    expect(instanceProfileNickname({ displayName: '  ', name: '  ' })).toBe('');
    expect(instanceProfileNickname({ displayName: '', name: '' })).toBe('');
  });
});
