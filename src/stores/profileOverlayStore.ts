/**
 * 实例主页全局弹窗开关（纯 UI store）。
 * 任意位置的实例头像点击后调用 `openInstanceProfile(instanceId)`，根层
 * InstanceProfileDialog 消费并展示；关闭时调用 `close()`。
 */
import { create } from 'zustand';

export interface ProfileOverlayState {
  /** 当前展示的实例 id；null = 关闭 */
  instanceId: string | null;
  openInstanceProfile: (instanceId: string) => void;
  close: () => void;
}

export const useProfileOverlayStore = create<ProfileOverlayState>()((set) => ({
  instanceId: null,
  openInstanceProfile: (instanceId) => {
    if (!instanceId) return;
    set({ instanceId });
  },
  close: () => set({ instanceId: null }),
}));
