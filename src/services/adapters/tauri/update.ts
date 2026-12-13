/**
 * TauriUpdateService：IUpdateService 的桌面端实现，转发到 src-tauri/src/updater.rs。
 * 不接触 URL、路径或校验摘要，所有网络与文件安全校验都在 Rust 侧完成，避免前端被注入后成为任意文件执行入口。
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

  adopt(channel: UpdateChannel): Promise<DownloadedUpdate | null> {
    return invoke<DownloadedUpdate | null>('update_adopt', { channel });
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
