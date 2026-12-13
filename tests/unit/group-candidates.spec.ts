/**
 * 群「添加成员」候选选择单测（2026-12-03 第二次修订；2026-12-14 V9 放宽）：
 * 候选 = 联系人页同一份聚合联系人数据；
 * - 各实例的内置实例好友（origin='instance'，userId=该实例机器人派生 ID）均保留（可加入群）——
 *   V9 起 id 互不同号，不再有来源实例歧义；该 ID 同时属于「机器人账号」排除集，
 *   必须按 origin 优先放行（V9 回归锚点）；
 * - 机器人账号作为普通好友（派生 ID/旧 botSelfId）、本人、已在群成员排除；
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
  it('各实例内置好友均可加入群（userId 即派生机器人 ID，不受机器人账号排除影响）；其余按口径排除', () => {
    const candidates = selectGroupMemberCandidates(FRIENDS, INSTANCES, {
      selfId: '100001',
      memberIds: new Set(['20003']),
    });
    // 两个实例的内置好友（A、B 机器人）都在候选里（带来源实例徽标），其后为手动好友/陌生人
    expect(candidates.map((c) => c.userId)).toEqual([BOT_A, BOT_B, '20001', '20002', '26001']);
    expect(candidates[0].nickname).toBe('实例A机器人');
    expect(candidates[1].nickname).toBe('实例B机器人');
    // 不修改入参数组
    expect(FRIENDS).toHaveLength(9);
  });

  it('机器人账号作为普通好友（跨实例误加）仍被排除；本人与旧配置值同样排除', () => {
    const candidates = selectGroupMemberCandidates(FRIENDS, INSTANCES, {
      selfId: '100001',
      memberIds: new Set(),
    });
    const manualBotRow = candidates.filter((c) => c.userId === BOT_A && c.origin !== 'instance');
    expect(manualBotRow).toHaveLength(0); // B 实例下把 A 机器人误加为手动好友 → 排除
    expect(candidates.some((c) => c.userId === '30001')).toBe(false);
    expect(candidates.some((c) => c.userId === '100001')).toBe(false);
  });

  it('内置好友已在群内（memberIds 含其派生 ID）时过滤', () => {
    const candidates = selectGroupMemberCandidates(FRIENDS, INSTANCES, {
      selfId: '100001',
      memberIds: new Set([BOT_A]),
    });
    expect(candidates.some((c) => c.userId === BOT_A)).toBe(false);
    expect(candidates.some((c) => c.userId === BOT_B)).toBe(true); // 另一个实例的机器人仍可加
  });

  it('历史手动 persona 行（无 origin 标记的 10000）不进入候选', () => {
    const legacy: Contact[] = [
      { instanceId: 'inst-a', userId: '10000', nickname: '旧 persona', remark: '' },
      { instanceId: 'inst-a', userId: '20001', nickname: '星野', remark: '' },
    ];
    expect(
      selectGroupMemberCandidates(legacy, INSTANCES, {
        memberIds: new Set(),
      }).map((c) => c.userId),
    ).toEqual(['20001']);
  });
});
