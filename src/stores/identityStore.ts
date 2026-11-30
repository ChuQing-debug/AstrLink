/**
 * identityStore：虚拟身份（向导产出，全局唯一；self_id 与上报身份来源）。
 * 只经 IContactService 读写，不直接触达存储。
 */
import { create } from 'zustand';
import { getServices } from '@/services';
import type { VirtualIdentity } from '@/types';

/** 虚拟身份 store 状态 */
interface IdentityStoreState {
  /** 当前虚拟身份（未配置时为 null，由向导产出后保存） */
  identity: VirtualIdentity | null;
  /** 是否已完成首次加载 */
  loaded: boolean;
  /** 从服务层加载虚拟身份 */
  load: () => Promise<void>;
  /** 保存虚拟身份（向导提交） */
  save: (v: VirtualIdentity) => Promise<void>;
  /** 清空虚拟身份镜像（重置应用后调用；loaded 保持 true 以触发 App 自动弹向导） */
  clearIdentity: () => void;
}

export const useIdentityStore = create<IdentityStoreState>()((set) => ({
  identity: null,
  loaded: false,

  load: async () => {
    const identity = await getServices().contacts.getVirtualIdentity();
    set({ identity, loaded: true });
  },

  save: async (v) => {
    await getServices().contacts.saveVirtualIdentity(v);
    set({ identity: { ...v } });
  },

  clearIdentity: () => {
    set({ identity: null, loaded: true });
  },
}));
