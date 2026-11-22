/**
 * IConnectionService：连接管理、事件上报订阅、action 收发（frontend-dev 的唯一连接依赖面）。
 *
 * 语义约定：
 * - `connect` 在进入 connected（WS 建立并发出 lifecycle.connect）后 resolve；失败以异常抛出，
 *   同时经 subscribeState 广播 error 状态。
 * - 断线自动指数退避重连由实现层负责；用户主动 `disconnect` 不触发自动重连。
 * - `onEvent` 是"进入 AstrLink 视野的 OneBot 事件"统一出口：对端发来的消息（经 action
 *   send_*_msg 送达后归一化产出）、lifecycle/heartbeat 元事件都从这里流出，store 只消费此出口。
 * - `onAction` 是服务端→AstrLink 的 action 请求观察口（如插件调用 get_xxx / set_group_ban）；
 *   三档分发的默认响应由实现层内置完成，处理器返回 void 仅作观察/副作用。
 */
import type { ActionRequest, ActionResponse, ConnectionState, InstanceConfig, OneBotEvent } from '@/types';

/** 重连退避起始延迟（毫秒；SPEC §2：断线指数退避重连，参数可配，此为默认值） */
export const RECONNECT_INITIAL_DELAY_MS = 1000;

/** 重连退避上限（毫秒，封顶后按固定间隔重试） */
export const RECONNECT_MAX_DELAY_MS = 60000;

/** 重连退避倍率 */
export const RECONNECT_BACKOFF_FACTOR = 2;

/** 事件/action 退订函数 */
export type Unsubscribe = () => void;

/** 事件与 action 的来源上下文（M4 多实例路由用） */
export interface EventContext {
  /** 事件/action 所属实例 id */
  instanceId: string;
}

/** action 请求处理器：返回 ActionResponse 则覆盖默认三档分发结果；返回 void 仅作观察/副作用 */
export type ActionHandler = (
  req: ActionRequest,
  ctx: EventContext,
) => Promise<ActionResponse | void> | ActionResponse | void;

/** callAction 可选项（M4 多实例指定目标） */
export interface CallActionOptions {
  /** 目标实例 id；M1 单实例可省略 */
  instanceId?: string;
}

/** 连接服务接口（Mock 与 Tauri 双适配器实现同一契约，D4） */
export interface IConnectionService {
  /** 建立连接（携带鉴权头/自报身份，发出 lifecycle.connect 元事件并启动心跳） */
  connect(cfg: InstanceConfig): Promise<void>;
  /** 主动断开（不触发自动重连；省略 instanceId 时针对 M1 单实例） */
  disconnect(instanceId?: string): void;
  /** 向对端发起 action 请求（echo 由实现层生成并保证并发在途正确对应） */
  callAction<T = unknown>(action: string, params: Record<string, unknown>, opts?: CallActionOptions): Promise<ActionResponse<T>>;
  /** 订阅进入 AstrLink 视野的 OneBot 事件（增量流，不回放历史） */
  onEvent(cb: (event: OneBotEvent, ctx: EventContext) => void): Unsubscribe;
  /** 订阅服务端→AstrLink 的 action 请求（观察/覆盖默认三档响应，见 ActionHandler） */
  onAction(cb: ActionHandler): Unsubscribe;
  /** 订阅连接状态变化（订阅时立即回放当前已知状态） */
  subscribeState(cb: (state: ConnectionState) => void): Unsubscribe;
}
