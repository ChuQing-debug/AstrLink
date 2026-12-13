/**
 * IUpdateService：应用内更新（检查 / 下载 / 校验 / 安装）的服务契约。
 *
 * 双适配器同构：
 * - tauri：走 Rust 命令，网络与文件操作全部在后端完成（CSP 不放开前端直连）；
 * - mock：浏览器开发环境模拟检查与下载进度，安装动作明确拒绝（仅桌面版可执行）。
 *
 * 安全口径：前端不接触下载 URL / 安装路径 / GitHub token；恢复待安装状态仅由后端自维护清单校验，
 * 不信任前端传入的哈希或路径。
 */

/** 更新渠道：stable 仅正式版；beta 包含预发布。 */
export type UpdateChannel = 'stable' | 'beta';

/** Rust 更新器返回的结构化错误载荷 */
export interface UpdaterErrorPayload {
  code: string;
  detail?: string;
}

/** 检查更新结果（不可更新时 reason 为稳定原因码） */
export interface UpdateCheckResult {
  available: boolean;
  currentVersion: string;
  latestVersion: string | null;
  notes: string | null;
  prerelease: boolean;
  releaseUrl: string;
  /** up_to_date / no_release / no_asset / no_digest；可更新时为 null */
  reason: string | null;
}

/** 下载进度（total 未知时为 null） */
export interface DownloadProgress {
  downloaded: number;
  total: number | null;
}

/** 已下载并校验通过的更新包 */
export interface DownloadedUpdate {
  version: string;
  fileName: string;
  size: number;
  sha256: string;
}

/** 进度退订函数 */
export type UpdateUnsubscribe = () => void;

/** 更新服务接口 */
export interface IUpdateService {
  /** 检查指定渠道的最新版本（手动/启动静默共用） */
  check(channel: UpdateChannel): Promise<UpdateCheckResult>;
  /** 下载最近一次 check 缓存的候选更新包；取消时以 code='CANCELLED' 拒绝 */
  download(): Promise<DownloadedUpdate>;
  /** 取消在途下载（幂等） */
  cancel(): void;
  /** 拉起安装器并退出应用（成功时进程结束，Promise 不会 resolve） */
  install(): Promise<void>;
  /** 重启后恢复已下载状态：仅由后端读取自维护清单并复核文件与 SHA-256 */
  adopt(channel: UpdateChannel): Promise<DownloadedUpdate | null>;
  /** 当前会话内已下载的更新 */
  status(): Promise<DownloadedUpdate | null>;
  /** 清理更新缓存（keepVersion 为需要保留的待安装版本） */
  cleanup(keepVersion: string | null): Promise<void>;
  /** 订阅下载进度 */
  onProgress(handler: (progress: DownloadProgress) => void): Promise<UpdateUnsubscribe>;
}
