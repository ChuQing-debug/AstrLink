/**
 * Tauri 更新服务：全部逻辑在 Rust（src-tauri/src/updater.rs），前端只发命令、收进度事件。
 * 不向 WebView 暴露下载 URL / 安装路径，避免前端被注入后成为任意文件执行入口。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import type {
  DownloadedUpdate,
  DownloadProgress,
  IUpdateService,
  UpdateChannel,
  UpdateCheckResult,
  UpdateUnsubscribe,
} from '@/services/update';

const PROGRESS_EVENT = 'update://progress';

export class TauriUpdateService implements IUpdateService {
  check(channel: UpdateChannel): Promise<UpdateCheckResult> {
    return invoke<UpdateCheckResult>('update_check', { channel });
  }

  download(): Promise<DownloadedUpdate> {
    return invoke<DownloadedUpdate>('update_download');
  }

  cancel(): void {
    void invoke('update_cancel');
  }

  install(): Promise<void> {
    return invoke('update_install');
  }

  adopt(version: string, sha256: string): Promise<DownloadedUpdate | null> {
    return invoke<DownloadedUpdate | null>('update_adopt', { version, sha256 });
  }

  status(): Promise<DownloadedUpdate | null> {
    return invoke<DownloadedUpdate | null>('update_status');
  }

  cleanup(keepVersion: string | null): Promise<void> {
    return invoke('update_cleanup', { keepVersion });
  }

  async onProgress(handler: (progress: DownloadProgress) => void): Promise<UpdateUnsubscribe> {
    return listen<DownloadProgress>(PROGRESS_EVENT, (event) => handler(event.payload));
  }
}
