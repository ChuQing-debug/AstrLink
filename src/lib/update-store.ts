/**
 * 更新 store：检查 / 下载 / 取消 / 安装的 UI 状态机。
 *
 * 设计口径：
 * - 手动检查发现新版本才弹窗；启动静默检查只点亮设置入口红点，不打断；
 * - 下载完成自动弹「立即重启安装 / 稍后」；选稍后由后端 pending.json 跨重启恢复；
 * - 取消下载进入 cancelling 过渡态，待后端流实际退出后才回到 available，防并发冲突；
 *   若后端迟迟不回结束信号（流已结束/网络挂起），看门狗在 CANCEL_WATCHDOG_MS 后强制回到 available；
 * - 安装前先断开全部 WS 连接并优雅关闭本地 SQLite，再拉起 Inno 并退出应用。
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
  UpdaterErrorPayload,
  UpdateUnsubscribe,
} from '@/services/update';
import { useConnectionStore } from '@/stores/connectionStore';

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'cancelling'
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

/** 取消看门狗：进入 cancelling 后超过该时长仍未收到后端结束信号，强制回到可重试状态 */
export const CANCEL_WATCHDOG_MS = 10_000;

let initPromise: Promise<void> | null = null;
let progressUnsubscribe: UpdateUnsubscribe | null = null;
let cancelWatchdog: ReturnType<typeof setTimeout> | null = null;

function clearCancelWatchdog(): void {
  if (cancelWatchdog !== null) {
    clearTimeout(cancelWatchdog);
    cancelWatchdog = null;
  }
}

function armCancelWatchdog(): void {
  clearCancelWatchdog();
  cancelWatchdog = setTimeout(() => {
    cancelWatchdog = null;
    if (useUpdateStore.getState().phase !== 'cancelling') return;
    // 后端既没抛 CANCELLED 也没回下载结果：UI 不能一直卡在「正在取消下载…」。
    console.warn('[update] 取消下载等待超时，强制回到可用状态');
    useUpdateStore.setState({ phase: 'available', progress: EMPTY_PROGRESS, error: null });
  }, CANCEL_WATCHDOG_MS);
}

function parseUpdaterError(err: unknown): UpdaterErrorPayload | null {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const record = err as Record<string, unknown>;
    if (typeof record.code === 'string' && record.code.length > 0) {
      return {
        code: record.code,
        ...(typeof record.detail === 'string' && record.detail.length > 0 ? { detail: record.detail } : {}),
      };
    }
  }
  return null;
}

/** 将后端结构化错误码映射为当前界面语言文案 */
export function formatUpdaterError(err: unknown): string {
  const payload = parseUpdaterError(err);
  if (payload) {
    const detail = payload.detail ?? '';
    switch (payload.code) {
      case 'CANCELLED':
        return t('已取消下载');
      case 'ALREADY_DOWNLOADING':
        return t('已有更新包正在下载');
      case 'NO_CANDIDATE':
        return t('没有待下载的更新，请先检查更新');
      case 'RATE_LIMITED':
        return t('GitHub API 请求受限（可能触发限流），请稍后再试，或打开发布页手动下载');
      case 'HTTP_ERROR':
        return detail ? t('远程服务返回错误（HTTP {status}）', { status: detail }) : t('远程服务返回错误');
      case 'NETWORK_ERROR':
        return detail ? t('无法连接 GitHub：{detail}', { detail }) : t('无法连接 GitHub');
      case 'PARSE_ERROR':
        return t('解析 GitHub 版本信息失败');
      case 'INVALID_CHANNEL':
        return t('未知更新渠道');
      case 'INVALID_VERSION':
        return t('版本号无效');
      case 'INVALID_ASSET_NAME':
        return t('更新包文件名不合法');
      case 'INVALID_ASSET_URL':
        return t('更新包下载地址不在允许范围内');
      case 'SIZE_EXCEEDED':
        return t('更新包体积超出安全上限，已中止下载');
      case 'SIZE_MISMATCH':
        return t('更新包大小与发布信息不一致，已删除下载文件');
      case 'HASH_MISMATCH':
        return t('更新包 SHA-256 校验失败，已删除损坏文件，请重新下载');
      case 'DOWNLOAD_ERROR':
      case 'DOWNLOAD_INTERRUPTED':
        return detail ? t('下载更新包中断：{detail}', { detail }) : t('下载更新包中断');
      case 'NO_DOWNLOADED_UPDATE':
        return t('没有已下载的更新包');
      case 'FILE_MISSING':
        return t('更新包路径无效或文件已丢失，请重新下载');
      case 'INSTALL_LAUNCH_FAILED':
        return detail ? t('启动安装程序失败：{message}', { message: detail }) : t('启动安装程序失败');
      case 'IO_ERROR':
      case 'HTTP_CLIENT_INIT':
        return detail ? t('更新器读写失败：{detail}', { detail }) : t('更新器读写失败');
      default:
        return detail ? `${payload.code}: ${detail}` : payload.code;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

/** 判定是否为取消下载导致的拒绝（优先匹配结构化 code='CANCELLED'） */
function isDownloadCancelled(err: unknown): boolean {
  const payload = parseUpdaterError(err);
  if (payload) return payload.code === 'CANCELLED';
  const message = err instanceof Error ? err.message : String(err);
  return message.includes('已取消') || message === t('已取消下载');
}

/** 轻量 SemVer 比较（支持 x.y.z 与 -prerelease），返回 -1 / 0 / 1 */
export function compareSemver(left: string, right: string): number {
  const parse = (raw: string) => {
    const clean = raw.trim().replace(/^v/i, '').split('+')[0] ?? '';
    const [corePart, ...preParts] = clean.split('-');
    const nums = (corePart ?? '').split('.').map((n) => Number.parseInt(n, 10) || 0);
    const pre = preParts.length > 0 ? preParts.join('-').split('.') : [];
    return { major: nums[0] ?? 0, minor: nums[1] ?? 0, patch: nums[2] ?? 0, pre };
  };
  const a = parse(left);
  const b = parse(right);
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const len = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNum = /^\d+$/.test(x) ? Number(x) : null;
    const yNum = /^\d+$/.test(y) ? Number(y) : null;
    if (xNum !== null && yNum !== null) return xNum < yNum ? -1 : 1;
    if (xNum !== null) return -1;
    if (yNum !== null) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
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
          progressUnsubscribe = await service.onProgress((progress) => {
            if (get().phase === 'downloading') {
              set({ progress });
            }
          });
        } catch (err) {
          console.warn('[update] 订阅下载进度失败', err);
        }
      }

      // 重启后恢复「稍后安装」：完全由后端校验自维护的 pending.json + 本地文件 SHA-256。
      const channel = useAppSettingsStore.getState().updateChannel;
      let adopted: DownloadedUpdate | null = null;
      try {
        adopted = await service.adopt(channel);
        if (adopted) {
          set({
            downloaded: adopted,
            phase: 'downloaded',
            progress: { downloaded: adopted.size, total: adopted.size },
          });
        }
      } catch (err) {
        console.warn('[update] 恢复待安装更新失败', err);
      }

      try {
        await service.cleanup(adopted?.version ?? null);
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
    if (
      phase === 'checking' ||
      phase === 'downloading' ||
      phase === 'cancelling' ||
      phase === 'installing'
    ) {
      return null;
    }

    set({ phase: 'checking', error: null });
    try {
      const result = await getServices().update.check(useAppSettingsStore.getState().updateChannel);
      useAppSettingsStore.getState().markUpdateChecked();
      // 安装流程已接管状态：在途检查结果不得覆盖 installing
      if (get().phase === 'installing') return result;

      if (!result.available) {
        const pending = get().downloaded;
        if (pending && compareSemver(pending.version, result.currentVersion) <= 0) {
          void getServices().update.cleanup(null).catch(() => undefined);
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

      if (pending) {
        // 待安装包是旧版本：清理后端 downloaded/文件与前端状态，避免同时展示两个版本
        await getServices().update.cleanup(null).catch((err: unknown) => {
          console.warn('[update] 清理旧版待安装包失败', err);
        });
      }

      set({
        phase: 'available',
        info: result,
        downloaded: null,
        error: null,
        dialog: manual ? 'available' : 'none',
      });
      return result;
    } catch (err) {
      const message = formatUpdaterError(err);
      set({ phase: 'error', info: null, error: message, dialog: 'none' });
      return null;
    }
  },

  download: async () => {
    const info = get().info;
    const phase = get().phase;
    if (!info?.available || phase === 'downloading' || phase === 'cancelling' || phase === 'installing') return;

    set({ phase: 'downloading', progress: EMPTY_PROGRESS, error: null, dialog: 'none' });
    try {
      const downloaded = await getServices().update.download();
      clearCancelWatchdog();
      set({
        phase: 'downloaded',
        downloaded,
        progress: { downloaded: downloaded.size, total: downloaded.size },
        error: null,
        dialog: 'ready',
      });
      toast('success', t('更新包 v{version} 已下载', { version: downloaded.version }));
    } catch (err) {
      clearCancelWatchdog();
      if (isDownloadCancelled(err)) {
        set({ phase: 'available', progress: EMPTY_PROGRESS, error: null });
        return;
      }
      const message = formatUpdaterError(err);
      set({ phase: 'error', progress: EMPTY_PROGRESS, error: message });
      toast('error', t('下载更新失败：{message}', { message }));
    }
  },

  cancel: () => {
    if (get().phase !== 'downloading') return;
    // 进入 cancelling 过渡态，等待后端流退出并由 download() catch 回到 available，防止立刻重试触发并发冲突。
    set({ phase: 'cancelling', error: null });
    getServices().update.cancel();
    armCancelWatchdog();
  },

  installNow: async () => {
    const phaseBefore = get().phase;
    if (
      !get().downloaded ||
      phaseBefore === 'checking' ||
      phaseBefore === 'downloading' ||
      phaseBefore === 'cancelling' ||
      phaseBefore === 'installing'
    ) {
      return;
    }
    set({ phase: 'installing', error: null, dialog: 'none' });
    let dbClosed = false;
    try {
      // 先主动断开全部连接：避免安装器关闭进程时留下半截 WS 会话/未落库事件。
      for (const instanceId of Object.keys(useConnectionStore.getState().states)) {
        useConnectionStore.getState().disconnect(instanceId);
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
      // 退出前优雅关闭本地 SQLite 连接池，确保 WAL 刷盘落定。
      await getServices().data.close().catch((err: unknown) => {
        console.warn('[update] 安装前关闭数据库连接失败（继续安装）', err);
      });
      dbClosed = true;
      await getServices().update.install();
      // 成功时 Rust 侧会退出应用，不会走到这里。
    } catch (err) {
      const payload = parseUpdaterError(err);
      const code = payload?.code;
      const stale = code === 'FILE_MISSING' || code === 'HASH_MISMATCH' || code === 'NO_DOWNLOADED_UPDATE';
      const message = formatUpdaterError(err);
      set({
        phase: stale ? 'available' : 'downloaded',
        downloaded: stale ? null : get().downloaded,
        error: message,
        dialog: stale ? 'none' : 'ready',
      });
      toast('error', t('启动安装程序失败：{message}', { message }));
      if (dbClosed) {
        // 数据库连接已关闭，原进程无法继续正常读写：延迟重启恢复到可用状态
        toast('info', t('应用即将重启以恢复数据连接…'));
        await new Promise((resolve) => setTimeout(resolve, 2500));
        try {
          const { relaunch } = await import('@tauri-apps/plugin-process');
          await relaunch();
        } catch {
          // 非 Tauri 运行时或无重启能力：保持错误提示
        }
      }
    }
  },

  dismissDialog: () => set({ dialog: 'none' }),

  setChannel: (channel) => {
    const settings = useAppSettingsStore.getState();
    if (settings.updateChannel === channel) return;
    // 下载/校验/安装进行中禁止切换渠道：避免清理缓存与在途下载/安装相互踩踏
    const phase = get().phase;
    if (phase === 'checking' || phase === 'downloading' || phase === 'cancelling' || phase === 'installing') {
      return;
    }
    settings.setUpdateChannel(channel);
    // 渠道切换后清零节流时间，并清理旧渠道待安装包，避免切回正式渠道仍残留测试版安装入口。
    settings.markUpdateChecked(0);
    if (get().downloaded !== null) {
      void getServices().update.cleanup(null).catch((err: unknown) => {
        console.warn('[update] 切换渠道清理更新缓存失败', err);
      });
    }
    set({
      phase: 'idle',
      info: null,
      downloaded: null,
      progress: EMPTY_PROGRESS,
      error: null,
      dialog: 'none',
    });
  },
}));

/** 设置导航红点：有可用更新或已下载待安装 */
export const selectUpdateBadge = (state: UpdateStoreState): boolean =>
  state.phase === 'available' || state.downloaded !== null;
