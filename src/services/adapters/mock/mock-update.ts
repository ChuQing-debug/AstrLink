/**
 * Mock 更新服务：浏览器开发/GUI 验收用。
 *
 * 默认返回「已是最新」，避免日常开发被假更新打扰；访问 `?mockUpdate=1` 时模拟
 * 发现新版本与下载进度，用于验收弹窗、进度条与取消流程。安装动作明确拒绝。
 */
import { t } from '@/lib/i18n';
import type {
  DownloadedUpdate,
  DownloadProgress,
  IUpdateService,
  UpdateChannel,
  UpdateCheckResult,
  UpdateUnsubscribe,
} from '@/services/update';

const RELEASE_URL = 'https://github.com/ChuQing-debug/AstrLink/releases';

function mockUpdateEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).has('mockUpdate');
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class MockUpdateService implements IUpdateService {
  private handlers = new Set<(progress: DownloadProgress) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private rejectDownload: ((reason?: unknown) => void) | null = null;
  private cancelled = false;

  async check(channel: UpdateChannel): Promise<UpdateCheckResult> {
    await delay(450);
    if (!mockUpdateEnabled()) {
      return {
        available: false,
        currentVersion: __APP_VERSION__,
        latestVersion: __APP_VERSION__,
        notes: null,
        prerelease: false,
        releaseUrl: RELEASE_URL,
        reason: 'up_to_date',
      };
    }
    const latestVersion = channel === 'beta' ? '9.9.9-beta.1' : '9.9.9';
    return {
      available: true,
      currentVersion: __APP_VERSION__,
      latestVersion,
      notes: [
        t('Mock 更新说明（{channel}）', { channel: t(channel === 'beta' ? '测试版' : '正式版') }),
        '',
        t('· 模拟检查更新与下载进度'),
        t('· 浏览器环境不执行真实安装'),
      ].join('\n'),
      prerelease: channel === 'beta',
      releaseUrl: RELEASE_URL,
      reason: null,
    };
  }

  async download(): Promise<DownloadedUpdate> {
    const size = 4_000_000;
    this.cancelled = false;
    this.emit({ downloaded: 0, total: size });

    await new Promise<void>((resolve, reject) => {
      this.rejectDownload = reject;
      let downloaded = 0;
      this.timer = setInterval(() => {
        if (this.cancelled) {
          this.stopTimer();
          this.rejectDownload = null;
          reject(new Error(t('已取消下载')));
          return;
        }
        downloaded = Math.min(size, downloaded + Math.round(size / 16));
        this.emit({ downloaded, total: size });
        if (downloaded >= size) {
          this.stopTimer();
          this.rejectDownload = null;
          resolve();
        }
      }, 120);
    });

    return {
      version: '9.9.9',
      fileName: 'AstrLink_9.9.9_x64-setup.exe',
      size,
      sha256: '0'.repeat(64),
    };
  }

  cancel(): void {
    this.cancelled = true;
    this.stopTimer();
    this.rejectDownload?.(new Error(t('已取消下载')));
    this.rejectDownload = null;
  }

  async install(): Promise<void> {
    throw new Error(t('浏览器演示环境不支持安装更新，请在桌面版中使用'));
  }

  async adopt(): Promise<DownloadedUpdate | null> {
    return null;
  }

  async status(): Promise<DownloadedUpdate | null> {
    return null;
  }

  async cleanup(): Promise<void> {
    // mock 无本地缓存
  }

  async onProgress(handler: (progress: DownloadProgress) => void): Promise<UpdateUnsubscribe> {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  private emit(progress: DownloadProgress): void {
    for (const handler of this.handlers) handler(progress);
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
