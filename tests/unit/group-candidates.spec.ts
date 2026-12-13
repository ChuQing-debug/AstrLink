/**
 * 群「添加成员」候选选择单测（2026-12-03 用户拍板，第二次修订；2026-12-14 V9 口径）：
 * 候选 = 联系人页同一份聚合联系人数据；
 * - 本群所属实例的内置实例好友（origin='instance'，userId=该实例机器人派生 ID）保留（可加入群）——
 *   该 ID 同时属于「机器人账号」排除集，必须按 origin 优先放行（V9 回归锚点）；
 * - 其它实例的内置好友、机器人账号（派生 ID/旧 botSelfId）、本人、已在群成员排除；
 * - 手动好友与 stranger 保留（跨实例）。
 */
import { describe, expect, it } from 'vitest';

import { selectGroupMemberCandidates } from '@/lib/group-candidates';
import { deriveBotSelfId } from '@/services/utils';
import type { Contact, InstanceConfig } from '@/types';

const INSTANCES: InstanceConfig[] = [
  { id: 'inst-a', name: '实例A', wsUrl: 'ws://127.0.0.1:6199/ws', heartbeatIntervalSec: 15, enabled: true, botSelfId: '30001' },
  { id: 'inst-b', name: '实例B', wsUrl: 'ws://127.0.0.1:6200/ws', heartbeatIntervalSec: 15, enabled: true },
];

/** 各实例机器人派生 ID（= 内置好友 userId = wire self_id） */
const BOT_A = deriveBotSelfId('inst-a', ['100001', '10000']);
const BOT_B = deriveBotSelfId('inst-b', ['100001', '10000']);

const BUILTIN_A: Contact = {
  instanceId: 'inst-a',
  userId: BOT_A,
  nickname: '实例A机器人',
  remark: '',
  kind: 'friend',
  origin: 'instance',
};

const BUILTIN_B: Contact = {
  instanceId: 'inst-b',
  userId: BOT_B,
  nickname: '实例B机器人',
  remark: '',
  kind: 'friend',
  origin: 'instance',
};

const FRIENDS: Contact[] = [
  BUILTIN_A,
  BUILTIN_B,
  // 普通手动好友——保留
  { instanceId: 'inst-a', userId: '20001', nickname: '星野', remark: '' },
  // 陌生人——保留（联系人页同样可见）
  { instanceId: 'inst-a', userId: '20002', nickname: '路人', remark: '', kind: 'stranger' },
  // 旧 botSelfId 配置值历史残留——排除
  { instanceId: 'inst-a', userId: '30001', nickname: '旧机器人账号', remark: '' },
  // 跨实例：B 实例下把 A 的机器人账号误加为手友好——排除（机器人账号不可作为虚拟好友）
  { instanceId: 'inst-b', userId: BOT_A, nickname: '派生机器人账号', remark: '' },
  // 脏数据：用户本人 ID 误入好友表——排除
  { instanceId: 'inst-a', userId: '100001', nickname: '我自己', remark: '' },
  // 已在群内——排除
  { instanceId: 'inst-a', userId: '20003', nickname: '已入群', remark: '' },
  // 跨实例好友——保留
  { instanceId: 'inst-b', userId: '26001', nickname: 'B实例好友', remark: 'B备注' },
];

describe('selectGroupMemberCandidates', () => {
  it('本群所属实例的内置好友保留（userId 即派生机器人 ID，不受机器人账号排除影响）；其余按口径排除', () => {
    const candidates = selectGroupMemberCandidates(FRIENDS, INSTANCES, {
      groupInstanceId: 'inst-a',
      selfId: '100001',
      memberIds: new Set(['20003']),
    });
    expect(candidates.map((c) => c.userId)).toEqual([BOT_A, '20001', '20002', '26001']);
    expect(candidates[0].nickname).toBe('实例A机器人'); // 只保留本群实例的内置好友
    // 不修改入参数组
    expect(FRIENDS).toHaveLength(9);
  });

  it('群归属另一实例时：保留该实例的内置好友，A 实例内置好友排除', () => {
    const candidates = selectGroupMemberCandidates(FRIENDS, INSTANCES, {
      groupInstanceId: 'inst-b',
      selfId: '100001',
      memberIds: new Set(),
    });
    const builtin = candidates.find((c) => c.origin === 'instance');
    expect(builtin?.userId).toBe(BOT_B);
    expect(builtin?.instanceId).toBe('inst-b');
    expect(builtin?.nickname).toBe('实例B机器人');
    expect(candidates.some((c) => c.userId === BOT_A)).toBe(false);
    expect(candidates.some((c) => c.userId === '30001')).toBe(false);
  });

  it('内置好友已在群内（memberIds 含其派生 ID）时过滤', () => {
    const candidates = selectGroupMemberCandidates(FRIENDS, INSTANCES, {
      groupInstanceId: 'inst-a',
      selfId: '100001',
      memberIds: new Set([BOT_A]),
    });
    expect(candidates.some((c) => c.userId === BOT_A)).toBe(false);
  });

  it('历史手动 persona 行（无 origin 标记的 10000）不进入候选', () => {
    const legacy: Contact[] = [
      { instanceId: 'inst-a', userId: '10000', nickname: '旧 persona', remark: '' },
      { instanceId: 'inst-a', userId: '20001', nickname: '星野', remark: '' },
    ];
    expect(
      selectGroupMemberCandidates(legacy, INSTANCES, {
        groupInstanceId: 'inst-a',
        memberIds: new Set(),
      }).map((c) => c.userId),
    ).toEqual(['20001']);
  });
});
