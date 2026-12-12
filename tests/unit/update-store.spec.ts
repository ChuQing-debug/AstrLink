/**
 * 更新 store 状态机单测（服务层用 mock 替身，不触网、不写盘）：
 * - 手动检查 → available + 弹窗；
 * - 下载完成 → downloaded + pending 持久化 + ready 弹窗；
 * - 取消 → 回到 available；安装失败 → 保留 downloaded + 错误提示；
 * - 渠道切换 → 复位检查态并清零节流时间。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fakeService } = vi.hoisted(() => ({
  fakeService: {
    check: vi.fn(),
    download: vi.fn(),
    cancel: vi.fn(),
    install: vi.fn(),
    adopt: vi.fn(),
    status: vi.fn(),
    cleanup: vi.fn(),
    onProgress: vi.fn(async () => () => undefined),
  },
}));

vi.mock('@/services', () => ({
  getServices: () => ({ update: fakeService }),
}));

import {
  UPDATE_CHECK_INTERVAL_MS,
  shouldCheckForUpdates,
  useAppSettingsStore,
} from '@/lib/settings';
import { selectUpdateBadge, useUpdateStore } from '@/lib/update-store';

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
  useUpdateStore.setState({
    phase: 'idle',
    info: null,
    downloaded: null,
    progress: { downloaded: 0, total: null },
    error: null,
    dialog: 'none',
  });
  useAppSettingsStore.setState({
    streamMode: 'typewriter',
    updateChannel: 'stable',
    lastCheckedAt: 0,
    pendingUpdate: null,
  });
}

describe('更新 store 状态机', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

  it('下载完成：进入 downloaded、记录待安装包并弹出重启确认', async () => {
    useUpdateStore.setState({ phase: 'available', info: AVAILABLE });
    fakeService.download.mockResolvedValue(DOWNLOADED);

    await useUpdateStore.getState().download();

    const state = useUpdateStore.getState();
    expect(state.phase).toBe('downloaded');
    expect(state.dialog).toBe('ready');
    expect(state.progress).toEqual({ downloaded: DOWNLOADED.size, total: DOWNLOADED.size });
    expect(useAppSettingsStore.getState().pendingUpdate).toEqual({
      version: DOWNLOADED.version,
      fileName: DOWNLOADED.fileName,
      size: DOWNLOADED.size,
      sha256: DOWNLOADED.sha256,
    });
  });

  it('取消下载：回到 available 且清空进度', () => {
    useUpdateStore.setState({
      phase: 'downloading',
      info: AVAILABLE,
      progress: { downloaded: 100, total: 400 },
    });

    useUpdateStore.getState().cancel();

    expect(fakeService.cancel).toHaveBeenCalledOnce();
    expect(useUpdateStore.getState().phase).toBe('available');
    expect(useUpdateStore.getState().progress).toEqual({ downloaded: 0, total: null });
  });

  it('安装失败：保留已下载包，记录错误供重试', async () => {
    useUpdateStore.setState({ phase: 'downloaded', downloaded: DOWNLOADED, info: AVAILABLE });
    fakeService.install.mockRejectedValue(new Error('启动安装程序失败：permission denied'));

    await useUpdateStore.getState().installNow();

    const state = useUpdateStore.getState();
    expect(state.phase).toBe('downloaded');
    expect(state.downloaded).toEqual(DOWNLOADED);
    expect(state.error).toContain('permission denied');
  });

  it('切换渠道：复位检查态并清零 lastCheckedAt，使下次启动立即检查', () => {
    useUpdateStore.setState({ phase: 'available', info: AVAILABLE, dialog: 'available' });
    useAppSettingsStore.setState({ lastCheckedAt: Date.now() });

    useUpdateStore.getState().setChannel('beta');

    expect(useAppSettingsStore.getState().updateChannel).toBe('beta');
    expect(useAppSettingsStore.getState().lastCheckedAt).toBe(0);
    expect(useUpdateStore.getState().phase).toBe('idle');
    expect(useUpdateStore.getState().dialog).toBe('none');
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
