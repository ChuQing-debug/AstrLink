/**
 * 一键连接计划单测（2026-12-14 需求）：批量连接全部「已配置且启用」的实例。
 * 覆盖：未配置 → 空计划（按钮禁用依据）；停用实例不参与；已连接/连接中/重连中跳过；
 * 部分连接 → 只连剩余；不修改入参数组。
 */
import { describe, expect, it } from 'vitest';

import { planConnectAll } from '@/lib/connect-all';
import type { InstanceConfig } from '@/types';

const mk = (id: string, enabled = true): InstanceConfig => ({
  id,
  name: `实例${id}`,
  wsUrl: `ws://127.0.0.1:62${id.slice(-1)}0/ws`,
  heartbeatIntervalSec: 15,
  enabled,
});

describe('planConnectAll', () => {
  it('未配置实例 → enabled/pending 均空（一键连接按钮据此禁用）', () => {
    const plan = planConnectAll([], {});
    expect(plan.enabled).toEqual([]);
    expect(plan.pending).toEqual([]);
  });

  it('停用实例不参与批量连接（与卡片「连接」按钮同口径）', () => {
    const plan = planConnectAll([mk('a'), mk('b', false)], {});
    expect(plan.enabled.map((c) => c.id)).toEqual(['a']);
    expect(plan.pending.map((c) => c.id)).toEqual(['a']);
  });

  it('跳过已连接/连接中/重连中的实例，只连剩余', () => {
    const plan = planConnectAll([mk('a'), mk('b'), mk('c'), mk('d')], {
      a: { status: 'connected' },
      b: { status: 'connecting' },
      c: { status: 'reconnecting' },
      d: { status: 'disconnected' },
    });
    expect(plan.enabled.map((c) => c.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(plan.pending.map((c) => c.id)).toEqual(['d']);
  });

  it('全部已连接 → pending 空（提示「全部实例均已连接」）', () => {
    const plan = planConnectAll([mk('a'), mk('b')], {
      a: { status: 'connected' },
      b: { status: 'connected' },
    });
    expect(plan.pending).toEqual([]);
  });

  it('无状态记录（首次使用）→ 全部待连；不修改入参', () => {
    const list = [mk('a'), mk('b')];
    const plan = planConnectAll(list, {});
    expect(plan.pending).toHaveLength(2);
    expect(list).toHaveLength(2);
  });
});
