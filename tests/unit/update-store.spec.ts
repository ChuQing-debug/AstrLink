/**
 * 更新 store 状态机单测（服务层用 mock 替身，不触网、不写盘）：
 * - 手动检查 → available + 弹窗；
 * - 下载完成 → downloaded + ready 弹窗（不再依赖前端 localStorage 存哈希）；
 * - 取消 → 先进入 cancelling 过渡态，后端 CANCELLED 拒绝后再回 available；
 * - 安装前关闭本地 SQLite；安装失败 → 保留 downloaded + 结构化错误本地化提示；
 * - 渠道切换 → 复位检查态、清零节流时间并清理旧渠道待安装包；
 * - 检查到当前版本已高于待安装包 → 清理过期待安装包。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fakeService, fakeDataService } = vi.hoisted(() => ({
  fakeService: {
    check: vi.fn(),
    download: vi.fn(),
    cancel: vi.fn(),
    install: vi.fn(),
    adopt: vi.fn(),
    status: vi.fn(),
    cleanup: vi.fn(async () => undefined),
    onProgress: vi.fn(async () => () => undefined),
  },
  fakeDataService: {
    close: vi.fn(async () => undefined),
  },
}));

vi.mock('@/services', () => ({
  getServices: () => ({ update: fakeService, data: fakeDataService }),
}));

import { useLocaleStore } from '@/lib/i18n';
import {
  UPDATE_CHECK_INTERVAL_MS,
  shouldCheckForUpdates,
  useAppSettingsStore,
} from '@/lib/settings';
import {
  CANCEL_WATCHDOG_MS,
  compareSemver,
  formatUpdaterError,
  selectUpdateBadge,
  useUpdateStore,
} from '@/lib/update-store';

const AVAILABLE = {
  available: true,
  currentVersion: '0.4.2',
  latestVersion: '0.5.0',
  notes: 'release notes',
  prerelease: false,
  releaseUrl: 'https://github.com/ChuQing-debug/AstrLink/releases',
  reason: null,
};

const DOWNLOADED = {
  version: '0.5.0',
  fileName: 'AstrLink_0.5.0_x64-setup.exe',
  size: 4_000_000,
  sha256: 'a'.repeat(64),
};

function resetStores(): void {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
  useUpdateStore.setState({
    phase: 'idle',
    info: null,
    downloaded: null,
    progress: { downloaded: 0, total: null },
    error: null,
    dialog: 'none',
  });
  useAppSettingsStore.setState({
    streamMode: 'default',
    updateChannel: 'stable',
    lastCheckedAt: 0,
  });
}

describe('更新 store 状态机', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fakeService.cleanup.mockResolvedValue(undefined);
    fakeDataService.close.mockResolvedValue(undefined);
    resetStores();
  });

  it('手动检查发现新版本：进入 available 并弹出下载确认', async () => {
    fakeService.check.mockResolvedValue(AVAILABLE);

    const result = await useUpdateStore.getState().check({ manual: true });

    expect(result).toEqual(AVAILABLE);
    const state = useUpdateStore.getState();
    expect(state.phase).toBe('available');
    expect(state.dialog).toBe('available');
    expect(useAppSettingsStore.getState().lastCheckedAt).toBeGreaterThan(0);
    expect(selectUpdateBadge(state)).toBe(true);
  });

  it('启动静默检查发现新版本：只亮红点，不弹窗', async () => {
    fakeService.check.mockResolvedValue(AVAILABLE);

    await useUpdateStore.getState().check({ manual: false });

    const state = useUpdateStore.getState();
    expect(state.phase).toBe('available');
    expect(state.dialog).toBe('none');
  });

  it('下载完成：进入 downloaded 并弹出重启确认', async () => {
    useUpdateStore.setState({ phase: 'available', info: AVAILABLE });
    fakeService.download.mockResolvedValue(DOWNLOADED);

    await useUpdateStore.getState().download();

    const state = useUpdateStore.getState();
    expect(state.phase).toBe('downloaded');
    expect(state.dialog).toBe('ready');
    expect(state.progress).toEqual({ downloaded: DOWNLOADED.size, total: DOWNLOADED.size });
    expect(state.downloaded).toEqual(DOWNLOADED);
  });

  it('取消下载：先进入 cancelling 阻塞并发重下，待后端以 CANCELLED 拒绝后回 available', async () => {
    let rejectDownload!: (reason: unknown) => void;
    useUpdateStore.setState({ phase: 'available', info: AVAILABLE });
    fakeService.download.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectDownload = reject;
        }),
    );

    const downloadTask = useUpdateStore.getState().download();
    expect(useUpdateStore.getState().phase).toBe('downloading');

    useUpdateStore.getState().cancel();
    expect(fakeService.cancel).toHaveBeenCalledOnce();
    expect(useUpdateStore.getState().phase).toBe('cancelling');

    // cancelling 期间再次点击下载不会触发第二次后端调用
    await useUpdateStore.getState().download();
    expect(fakeService.download).toHaveBeenCalledTimes(1);

    rejectDownload({ code: 'CANCELLED' });
    await downloadTask;
    expect(useUpdateStore.getState().phase).toBe('available');
    expect(useUpdateStore.getState().progress).toEqual({ downloaded: 0, total: null });
  });

  it('取消后后端迟迟不结束：看门狗超时强制回到 available，不卡在正在取消', async () => {
    vi.useFakeTimers();
    let rejectDownload!: (reason: unknown) => void;
    try {
      useUpdateStore.setState({ phase: 'available', info: AVAILABLE, progress: { downloaded: 100, total: 400 } });
      fakeService.download.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectDownload = reject;
          }),
      );

      const downloadTask = useUpdateStore.getState().download();
      useUpdateStore.getState().cancel();
      expect(useUpdateStore.getState().phase).toBe('cancelling');

      vi.advanceTimersByTime(CANCEL_WATCHDOG_MS - 1);
      expect(useUpdateStore.getState().phase).toBe('cancelling');

      vi.advanceTimersByTime(1);
      expect(useUpdateStore.getState().phase).toBe('available');
      expect(useUpdateStore.getState().progress).toEqual({ downloaded: 0, total: null });

      // 后端随后才补发 CANCELLED：不应把状态从 available 再打回其他相位
      rejectDownload({ code: 'CANCELLED' });
      await downloadTask;
      expect(useUpdateStore.getState().phase).toBe('available');
    } finally {
      vi.useRealTimers();
    }
  });

  it('安装前关闭 SQLite；安装失败时保留已下载包并映射结构化错误', async () => {
    useUpdateStore.setState({ phase: 'downloaded', downloaded: DOWNLOADED, info: AVAILABLE });
    fakeService.install.mockRejectedValue({ code: 'INSTALL_LAUNCH_FAILED', detail: 'permission denied' });

    await useUpdateStore.getState().installNow();

    expect(fakeDataService.close).toHaveBeenCalledOnce();
    const state = useUpdateStore.getState();
    expect(state.phase).toBe('downloaded');
    expect(state.downloaded).toEqual(DOWNLOADED);
    expect(state.error).toContain('permission denied');
  });

  it('切换渠道：复位检查态、清零 lastCheckedAt，并清理旧渠道待安装包', () => {
    useUpdateStore.setState({
      phase: 'downloaded',
      info: AVAILABLE,
      downloaded: DOWNLOADED,
      dialog: 'ready',
    });
    useAppSettingsStore.setState({ lastCheckedAt: Date.now() });

    useUpdateStore.getState().setChannel('beta');

    expect(useAppSettingsStore.getState().updateChannel).toBe('beta');
    expect(useAppSettingsStore.getState().lastCheckedAt).toBe(0);
    expect(fakeService.cleanup).toHaveBeenCalledWith(null);
    expect(useUpdateStore.getState().phase).toBe('idle');
    expect(useUpdateStore.getState().downloaded).toBeNull();
    expect(useUpdateStore.getState().dialog).toBe('none');
  });

  it('检查结果为最新且当前版本已高于待安装包时清理旧待安装包', async () => {
    useUpdateStore.setState({ phase: 'downloaded', downloaded: DOWNLOADED });
    fakeService.check.mockResolvedValue({
      available: false,
      currentVersion: '0.6.0',
      latestVersion: '0.6.0',
      notes: null,
      prerelease: false,
      releaseUrl: 'https://github.com/ChuQing-debug/AstrLink/releases',
      reason: 'up_to_date',
    });

    await useUpdateStore.getState().check({ manual: true });

    expect(fakeService.cleanup).toHaveBeenCalledWith(null);
    expect(useUpdateStore.getState().downloaded).toBeNull();
    expect(useUpdateStore.getState().phase).toBe('up-to-date');
  });
});

describe('结构化错误本地化与 SemVer 比较', () => {
  it('按当前界面语言映射 Rust 更新器错误码', () => {
    useLocaleStore.setState({ mode: 'en', locale: 'en' });
    expect(formatUpdaterError({ code: 'RATE_LIMITED' })).toContain('rate limit');
    expect(formatUpdaterError({ code: 'SIZE_EXCEEDED' })).toContain('maximum allowed size');

    useLocaleStore.setState({ mode: 'zh-TW', locale: 'zh-TW' });
    expect(formatUpdaterError({ code: 'HASH_MISMATCH' })).toContain('校驗失敗');
  });

  it('SemVer 比较支持正式版与预发布版', () => {
    expect(compareSemver('0.5.0', '0.5.0')).toBe(0);
    expect(compareSemver('0.5.0-beta.1', '0.5.0')).toBe(-1);
    expect(compareSemver('0.5.0', '0.6.0')).toBe(-1);
    expect(compareSemver('0.6.0', '0.5.0')).toBe(1);
  });
});

describe('启动静默检查节流', () => {
  const now = 10 * UPDATE_CHECK_INTERVAL_MS;

  it('从未检查 / 时间回拨时允许检查', () => {
    expect(shouldCheckForUpdates(0, now)).toBe(true);
    expect(shouldCheckForUpdates(now + 1000, now)).toBe(true);
    expect(shouldCheckForUpdates(Number.NaN, now)).toBe(true);
  });

  it('6 小时内不重复检查，达到阈值后恢复', () => {
    expect(shouldCheckForUpdates(now - UPDATE_CHECK_INTERVAL_MS + 1, now)).toBe(false);
    expect(shouldCheckForUpdates(now - UPDATE_CHECK_INTERVAL_MS, now)).toBe(true);
  });
});
