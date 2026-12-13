/**
 * 更新 store：检查 / 下载 / 取消 / 安装的 UI 状态机。
 *
 * 设计口径（2026-12-12 用户拍板）：
 * - 手动检查发现新版本才弹窗；启动静默检查只点亮设置入口红点，不打断；
 * - 下载完成自动弹「立即重启安装 / 稍后」；选稍后由设置页保留重启入口；
 * - 安装前先断开全部 WS 连接，给连接层 350ms 收尾，再拉起 Inno 并退出应用。
 */
import { create } from 'zustand';

import { t } from '@/lib/i18n';
import { STARTUP_CHECK_DELAY_MS, shouldCheckForUpdates, useAppSettingsStore } from '@/lib/settings';
import { toast } from '@/lib/toast';
import { getServices } from '@/services';
import type {
  DownloadedUpdate,
  DownloadProgress,
  UpdateChannel,
  UpdateCheckResult,
  UpdateUnsubscribe,
} from '@/services/update';
import { useConnectionStore } from '@/stores/connectionStore';

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error';

export type UpdateDialog = 'none' | 'available' | 'ready';

interface UpdateStoreState {
  phase: UpdatePhase;
  info: UpdateCheckResult | null;
  downloaded: DownloadedUpdate | null;
  progress: DownloadProgress;
  error: string | null;
  dialog: UpdateDialog;
  /** 启动静默检查 / 恢复待安装包（App 挂载时调用一次，幂等） */
  init: () => Promise<void>;
  /** 检查更新；manual=true 时发现新版本自动弹窗，返回值供 UI 做 toast */
  check: (options?: { manual?: boolean }) => Promise<UpdateCheckResult | null>;
  download: () => Promise<void>;
  cancel: () => void;
  installNow: () => Promise<void>;
  dismissDialog: () => void;
  setChannel: (channel: UpdateChannel) => void;
}

const EMPTY_PROGRESS: DownloadProgress = { downloaded: 0, total: null };

let initPromise: Promise<void> | null = null;
let progressUnsubscribe: UpdateUnsubscribe | null = null;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 下载取消：服务层以「已取消下载」拒绝，比对 zh 原文或当前语言译文 */
function isDownloadCancelled(message: string): boolean {
  return message.includes('已取消') || message === t('已取消下载');
}

export const useUpdateStore = create<UpdateStoreState>()((set, get) => ({
  phase: 'idle',
  info: null,
  downloaded: null,
  progress: EMPTY_PROGRESS,
  error: null,
  dialog: 'none',

  init: () => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const service = getServices().update;

      if (!progressUnsubscribe) {
        try {
          progressUnsubscribe = await service.onProgress((progress) => set({ progress }));
        } catch (err) {
          console.warn('[update] 订阅下载进度失败', err);
        }
      }

      // 重启后恢复「稍后安装」：版本目录 + SHA-256 均由后端复核，失败即丢弃。
      const pending = useAppSettingsStore.getState().pendingUpdate;
      if (pending) {
        try {
          const adopted = await service.adopt(pending.version, pending.sha256);
          if (adopted) {
            set({
              downloaded: adopted,
              phase: 'downloaded',
              progress: { downloaded: adopted.size, total: adopted.size },
            });
          } else {
            useAppSettingsStore.getState().setPendingUpdate(null);
          }
        } catch (err) {
          console.warn('[update] 恢复待安装更新失败', err);
          useAppSettingsStore.getState().setPendingUpdate(null);
        }
      }

      const keep = useAppSettingsStore.getState().pendingUpdate?.version ?? null;
      try {
        await service.cleanup(keep);
      } catch (err) {
        console.warn('[update] 清理更新缓存失败', err);
      }

      // 启动静默检查：延迟 5 秒，6 小时内已查过则跳过；失败不打扰用户。
      window.setTimeout(() => {
        if (get().phase !== 'idle') return;
        if (!shouldCheckForUpdates(useAppSettingsStore.getState().lastCheckedAt)) return;
        void get().check({ manual: false });
      }, STARTUP_CHECK_DELAY_MS);
    })();
    return initPromise;
  },

  check: async (options = {}) => {
    const manual = options.manual === true;
    const phase = get().phase;
    if (phase === 'checking' || phase === 'downloading' || phase === 'installing') {
      return null;
    }

    set({ phase: 'checking', error: null });
    try {
      const result = await getServices().update.check(useAppSettingsStore.getState().updateChannel);
      useAppSettingsStore.getState().markUpdateChecked();

      if (!result.available) {
        const pending = get().downloaded;
        if (pending && pending.version === result.currentVersion) {
          useAppSettingsStore.getState().setPendingUpdate(null);
          set({
            phase: 'up-to-date',
            info: result,
            downloaded: null,
            error: null,
            dialog: 'none',
          });
        } else {
          set({ phase: 'up-to-date', info: result, error: null, dialog: 'none' });
        }
        return result;
      }

      const pending = get().downloaded;
      if (pending && pending.version === result.latestVersion) {
        set({ phase: 'downloaded', info: result, error: null, dialog: manual ? 'ready' : 'none' });
        return result;
      }

      // 已下载版本与最新版本不同（例如切换渠道）时保留待安装包：用户仍可从设置页
      // 安装已下载的版本；若选择下载新版本，后端下载前会清理旧缓存。
      set({
        phase: 'available',
        info: result,
        error: null,
        dialog: manual ? 'available' : 'none',
      });
      return result;
    } catch (err) {
      const message = errorMessage(err);
      set({ phase: 'error', info: null, error: message, dialog: 'none' });
      return null;
    }
  },

  download: async () => {
    const info = get().info;
    if (!info?.available || get().phase === 'downloading') return;

    set({ phase: 'downloading', progress: EMPTY_PROGRESS, error: null, dialog: 'none' });
    try {
      const downloaded = await getServices().update.download();
      useAppSettingsStore.getState().setPendingUpdate({
        version: downloaded.version,
        fileName: downloaded.fileName,
        size: downloaded.size,
        sha256: downloaded.sha256,
      });
      set({
        phase: 'downloaded',
        downloaded,
        progress: { downloaded: downloaded.size, total: downloaded.size },
        error: null,
        dialog: 'ready',
      });
      toast('success', t('更新包 v{version} 已下载', { version: downloaded.version }));
    } catch (err) {
      const message = errorMessage(err);
      if (isDownloadCancelled(message)) {
        set({ phase: 'available', progress: EMPTY_PROGRESS, error: null });
        return;
      }
      set({ phase: 'error', progress: EMPTY_PROGRESS, error: message });
      toast('error', t('下载更新失败：{message}', { message }));
    }
  },

  cancel: () => {
    if (get().phase !== 'downloading') return;
    getServices().update.cancel();
    set({ phase: 'available', progress: EMPTY_PROGRESS, error: null });
  },

  installNow: async () => {
    if (!get().downloaded) return;
    set({ phase: 'installing', error: null, dialog: 'none' });
    try {
      // 先主动断开全部连接：避免安装器关闭进程时留下半截 WS 会话/未落库事件。
      for (const instanceId of Object.keys(useConnectionStore.getState().states)) {
        useConnectionStore.getState().disconnect(instanceId);
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
      await getServices().update.install();
      // 成功时 Rust 侧会退出应用，不会走到这里。
    } catch (err) {
      const message = errorMessage(err);
      set({ phase: 'downloaded', error: message, dialog: 'ready' });
      toast('error', t('启动安装程序失败：{message}', { message }));
    }
  },

  dismissDialog: () => set({ dialog: 'none' }),

  setChannel: (channel) => {
    const settings = useAppSettingsStore.getState();
    if (settings.updateChannel === channel) return;
    settings.setUpdateChannel(channel);
    // 渠道切换后下一次启动立即重新检查，不受 6 小时节流影响。
    settings.markUpdateChecked(0);
    set({ phase: 'idle', info: null, error: null, dialog: 'none' });
  },
}));

/** 设置导航红点：有可用更新或已下载待安装 */
export const selectUpdateBadge = (state: UpdateStoreState): boolean =>
  state.phase === 'available' || state.downloaded !== null;
