/**
 * instanceStore：实例配置列表与活跃实例标记。
 * 只经 IInstanceService / IConnectionService 读写；跨 store 编排（删除清理、连接后合并）
 * 由 stores/index.ts 组合完成（避免 store 间模块环依赖）。
 */
import { create } from 'zustand';
import { getServices } from '@/services';
import type { InstanceConfig } from '@/types';

/** 实例 store 状态 */
interface InstanceStoreState {
  /** 全部实例配置（accessToken 为掩码，不回传明文，D7） */
  instances: InstanceConfig[];
  /** 最近操作的实例 id（实例页「活跃」徽标展示用；会话列表为聚合视图，不依赖此值） */
  activeInstanceId: string | null;
  /** 是否已完成首次加载 */
  loaded: boolean;
  /** 加载实例列表 */
  load: () => Promise<void>;
  /** 新建/更新实例（校验失败抛中文错误，UI 直接提示） */
  save: (cfg: InstanceConfig) => Promise<InstanceConfig>;
  /** 删除实例（同时断开其连接；级联清除由实现层负责） */
  remove: (id: string) => Promise<void>;
  /** 设置活跃实例（纯标记） */
  setActive: (id: string) => void;
  /** 清空实例列表与活跃标记（重置应用后调用） */
  clearAllInstances: () => void;
}

export const useInstanceStore = create<InstanceStoreState>()((set) => ({
  instances: [],
  activeInstanceId: null,
  loaded: false,

  load: async () => {
    const instances = await getServices().instance.list();
    set({ instances, loaded: true });
  },

  save: async (cfg) => {
    const saved = await getServices().instance.save(cfg);
    // 保存后重拉列表，保证与实现层状态一致（掩码等）
    const instances = await getServices().instance.list();
    set({ instances });
    return saved;
  },

  remove: async (id) => {
    // 主动断开该实例连接（服务层幂等）；连接状态的残留条目无害，下次 connect 覆盖
    getServices().connection.disconnect(id);
    await getServices().instance.remove(id);
    const instances = await getServices().instance.list();
    set((state) => ({
      instances,
      activeInstanceId: state.activeInstanceId === id ? null : state.activeInstanceId,
    }));
  },

  setActive: (id) => set({ activeInstanceId: id }),

  clearAllInstances: () => {
    set({ instances: [], activeInstanceId: null, loaded: true });
  },
}));
