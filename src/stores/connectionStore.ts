/**
 * connectionStore：按实例记录连接状态（disconnected/connecting/connected/reconnecting/error）。
 * 状态真源在 IConnectionService（断线重连/退避均在实现层），store 仅镜像用于 UI 渲染。
 */
import { create } from 'zustand';
import { getServices } from '@/services';
import type { ConnectionState } from '@/types';
import { useInstanceStore } from './instanceStore';

/** 连接状态 store 状态 */
interface ConnectionStoreState {
  /** 实例 id → 连接状态 */
  states: Record<string, ConnectionState>;
  /** 连接指定实例（配置取自 instanceStore；失败以异常抛出，状态经订阅镜像） */
  connect: (instanceId: string) => Promise<void>;
  /** 主动断开（不触发自动重连） */
  disconnect: (instanceId: string) => void;
  /** 应用状态广播（initStores 订阅 services 时回填） */
  applyState: (s: ConnectionState) => void;
  /** 清空连接状态镜像（重置应用后调用，配合逐实例 disconnect） */
  clearAllStates: () => void;
}

export const useConnectionStore = create<ConnectionStoreState>()((set) => ({
  states: {},

  connect: async (instanceId) => {
    const cfg = useInstanceStore.getState().instances.find((i) => i.id === instanceId);
    if (!cfg) throw new Error(`实例不存在：${instanceId}`);
    // 失败时服务层广播 error/disconnected 状态后抛出；此处不重复造状态
    await getServices().connection.connect(cfg);
  },

  disconnect: (instanceId) => {
    getServices().connection.disconnect(instanceId);
  },

  applyState: (s) => {
    set((state) => ({ states: { ...state.states, [s.instanceId]: s } }));
  },

  clearAllStates: () => {
    set({ states: {} });
  },
}));
