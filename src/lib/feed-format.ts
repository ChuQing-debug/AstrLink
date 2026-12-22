/**
 * 动态流展示格式化纯函数（无 React / 无 Tauri 依赖，供设置页与主页组件共用）：
 * - maskCredential：令牌/凭据掩码（仅展示首尾少量字符，短值全掩码）；
 * - maskWsUrl：实例 wsUrl 脱敏（去掉路径/查询/凭据，只保留协议与主机端口）；
 * - defaultDashboardBaseUrl：由实例 wsUrl 推导旧 AstrBot Dashboard 基址；
 * - feedSyncStatusLabel：旧来源同步状态文案 key。
 */
import type { FeedLegacySource } from '@/types';

/** 凭据掩码：长值保留前 4 后 4，中间固定掩码；短值（≤ 10）全掩码 */
export function maskCredential(value: string): string {
  const text = value.trim();
  if (!text) return '';
  if (text.length <= 10) return '••••••••';
  return `${text.slice(0, 4)}••••••${text.slice(-4)}`;
}

/**
 * wsUrl 脱敏：只显示 `协议//主机[:端口]`，路径/查询/锚点/用户信息一律隐去；
 * 解析失败时回退固定占位，不展示原始串（可能含查询参数凭据）。
 */
export function maskWsUrl(wsUrl: string): string {
  try {
    const parsed = new URL(wsUrl);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return 'ws://…';
  }
}

/** 由实例 wsUrl 推导旧插件 Dashboard 默认基址（ws→http，wss→https） */
export function defaultDashboardBaseUrl(wsUrl: string): string {
  try {
    const parsed = new URL(wsUrl);
    const protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    return `${protocol}//${parsed.host}`;
  } catch {
    return 'http://127.0.0.1:6185';
  }
}

/** 旧来源同步状态 → i18n 文案 key */
export function feedSyncStatusKey(status: FeedLegacySource['syncStatus']): string {
  switch (status) {
    case 'idle':
      return '待同步';
    case 'syncing':
      return '同步中';
    case 'ok':
      return '同步完成';
    case 'error':
      return '同步失败';
    case 'disabled':
      return '已停用';
  }
}

/** Unix 秒 → 本地日期时间字符串（设置页最近同步时间展示；缺失返回空串） */
export function formatFeedTimestamp(unixSec: number | undefined): string {
  if (unixSec === undefined || !Number.isFinite(unixSec) || unixSec <= 0) return '';
  const date = new Date(unixSec * 1000);
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}
