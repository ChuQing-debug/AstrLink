/**
 * stores barrel：统一出口 + initStores（服务层事件到 store 的接线，应用启动时调用一次）。
 *
 * frontend-dev 使用要点：
 * 1. 应用入口（main.tsx 或 App 挂载前）调用 `initStores()`；
 * 2. `activateInstance(id)` 组合"设活跃 + 加载会话列表"；
 * 3. 会话数据读 useSessionStore，发消息走 sendText/sendMessage（勿绕过 services 直写）。
 */
import { getServices } from '@/services';
import { useConnectionStore } from './connectionStore';
import { useIdentityStore } from './identityStore';
import { useInstanceStore } from './instanceStore';
import { useSessionStore } from './sessionStore';

/** 是否已完成接线（幂等） */
let initialized = false;

/** E-3：在途会话刷新的实例集合（重连抖动/状态回放不叠加重复查询） */
const refreshingInstances = new Set<string>();

/**
 * E-3：连接成功（connected 转换）后刷新活跃实例的会话列表。
 * 背景：连接服务在 lifecycle.connect 上报后自动 ensure AstrBot 私聊会话（E-2），
 * 但 connected 状态广播早于会话补建落库——故首查为空且实例仍连接/活跃时，
 * 做一次有界延迟复查（200ms，单次），确保重连后立即可见。
 * 仅处理当前活跃实例（非活跃实例由 activateInstance 在切换时加载）。
 */
async function refreshSessionsOnConnected(instanceId: string): Promise<void> {
  if (useInstanceStore.getState().activeInstanceId !== instanceId) return;
  if (refreshingInstances.has(instanceId)) return;
  refreshingInstances.add(instanceId);
  try {
    await useSessionStore.getState().loadSessions(instanceId);
    const shouldRecheck = (): boolean =>
      useInstanceStore.getState().activeInstanceId === instanceId &&
      useConnectionStore.getState().states[instanceId]?.status === 'connected' &&
      useSessionStore.getState().sessionsInstanceId === instanceId &&
      useSessionStore.getState().sessions.length === 0;
    if (shouldRecheck()) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (shouldRecheck()) await useSessionStore.getState().loadSessions(instanceId);
    }
  } catch (err) {
    console.warn(`[stores] 连接后会话列表刷新失败（instanceId=${instanceId}）`, err);
  } finally {
    refreshingInstances.delete(instanceId);
  }
}

/**
 * 初始化接线：连接状态镜像、消息事件接入、身份与实例列表预加载。
 * 不自动连接实例（连接时机属 UI 决策，由页面调用 connectionStore.connect）。
 */
export function initStores(): void {
  if (initialized) return;
  initialized = true;

  const services = getServices();
  services.connection.subscribeState((s) => {
    const prev = useConnectionStore.getState().states[s.instanceId]?.status;
    useConnectionStore.getState().applyState(s);
    // E-3：状态流转到 connected（首连/重连成功）时刷新活跃实例的会话列表
    if (s.status === 'connected' && prev !== 'connected') {
      void refreshSessionsOnConnected(s.instanceId);
    }
  });
  services.connection.onEvent((event, ctx) => useSessionStore.getState().ingestEvent(event, ctx));

  void useIdentityStore.getState().load();
  void useInstanceStore.getState().load();
}

/** 激活实例并加载其会话列表（组合编排，避免 store 间模块环依赖） */
export async function activateInstance(instanceId: string): Promise<void> {
  useInstanceStore.getState().setActive(instanceId);
  await useSessionStore.getState().loadSessions(instanceId);
}

export { useSessionStore, useConnectionStore, useInstanceStore, useIdentityStore };
