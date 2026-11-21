/**
 * 轻量 toast（UI 层自实现，无第三方依赖）：命令式 `toast(type, message)` + `<Toaster />` 挂载一次。
 * 说明：stores/ 目录为 core-logic 契约面，UI 级 toast 状态放在本文件（src/lib）。
 */
import { create } from 'zustand';

/** toast 类型 */
export type ToastType = 'info' | 'success' | 'error';

/** 单条 toast */
export interface ToastItem {
  id: number;
  type: ToastType;
  message: string;
}

/** 常规展示时长（毫秒） */
const TOAST_DURATION_MS = 3000;
/** 错误展示时长（毫秒） */
const TOAST_ERROR_DURATION_MS = 4200;

interface ToastStoreState {
  toasts: ToastItem[];
  push: (type: ToastType, message: string) => void;
  dismiss: (id: number) => void;
}

let seq = 0;

export const useToastStore = create<ToastStoreState>()((set) => ({
  toasts: [],
  push: (type, message) => {
    seq += 1;
    const id = seq;
    set((state) => ({ toasts: [...state.toasts.slice(-4), { id, type, message }] }));
    setTimeout(() => {
      set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
    }, type === 'error' ? TOAST_ERROR_DURATION_MS : TOAST_DURATION_MS);
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
}));

/** 命令式入口：toast('error', '…') */
export function toast(type: ToastType, message: string): void {
  useToastStore.getState().push(type, message);
}
