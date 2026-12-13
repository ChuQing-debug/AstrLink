/**
 * 「一键连接」计划（纯函数，实例管理页消费 + 单测直测）：
 * - enabled：已配置且启用（enabled=1）的实例——停用的实例与卡片「连接」按钮同口径，不参与批量连接；
 * - pending：其中尚未处于 connected/connecting/reconnecting 的实例——跳过已连接与进行中的连接，
 *   避免重复发起或打断官方的重连退避。
 * 未配置实例（instances 为空）时两者均为空，调用方据此禁用按钮 / 提示。
 */
import type { InstanceConfig } from '@/types';

/** 视为「无需再连」的连接状态（与连接层状态机一致） */
const SETTLED_OR_BUSY = new Set(['connected', 'connecting', 'reconnecting']);

export interface ConnectAllPlan {
  /** 已启用的实例（批量连接的目标集合，用于结果汇总） */
  enabled: InstanceConfig[];
  /** 仍需发起连接的实例（enabled 中去掉已连接/连接中/重连中） */
  pending: InstanceConfig[];
}

/** 计算一键连接计划（不修改入参） */
export function planConnectAll(
  instances: readonly InstanceConfig[],
  states: Readonly<Record<string, { status?: string } | undefined>>,
): ConnectAllPlan {
  const enabled = instances.filter((cfg) => cfg.enabled);
  const pending = enabled.filter((cfg) => !SETTLED_OR_BUSY.has(states[cfg.id]?.status ?? 'disconnected'));
  return { enabled, pending };
}
