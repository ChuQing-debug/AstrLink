/**
 * 后台运行前端桥（设置 → 通用 → 允许后台运行）：
 * - 开关变化时同步 Rust（创建/移除系统托盘，菜单文案随界面语言）；
 * - 语言变化时刷新托盘右键菜单文案；
 * - 新消息到达且应用在后台（窗口隐藏/最小化、页面不可见或无焦点）时，经 IPC 发系统 Toast。
 *
 * 浏览器 mock 环境不依赖 Tauri API（import 惰性执行，调用侧统一走 isTauriRuntime 判断）。
 */
import { t } from '@/lib/i18n';
import { useAppSettingsStore } from '@/lib/settings';

export interface BackgroundLabels {
  show: string;
  exit: string;
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** 当前语言的托盘菜单文案 */
export function backgroundLabels(): BackgroundLabels {
  return { show: t('显示主窗口'), exit: t('退出') };
}

/**
 * 同步后台开关到 Rust：开启时创建/更新系统托盘，关闭时移除。
 * 非 Tauri 环境静默跳过（返回 false 表示未同步）。
 */
export async function syncBackgroundMode(enabled: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const labels = backgroundLabels();
    await invoke('background_set_enabled', {
      enabled,
      showLabel: labels.show,
      exitLabel: labels.exit,
    });
    return true;
  } catch (err) {
    console.warn('[background] 同步后台运行设置失败', err);
    return false;
  }
}

/** 语言切换后刷新已存在托盘的菜单文案（关闭态无托盘，设置为空操作） */
export async function refreshBackgroundLabels(): Promise<void> {
  if (!isTauriRuntime()) return;
  if (!useAppSettingsStore.getState().backgroundRun) return;
  await syncBackgroundMode(true);
}

/**
 * 主窗口是否处于「后台」：Tauri 下以窗口可见/最小化状态为准，浏览器下以页面可见/焦点为准。
 * 供新消息到达时决定是否弹系统通知（前台可见时不打扰）。
 */
export async function isAppInBackground(): Promise<boolean> {
  if (isTauriRuntime()) {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      const [visible, minimized] = await Promise.all([win.isVisible(), win.isMinimized()]);
      return !visible || minimized;
    } catch {
      // 权限/运行时异常时回落 DOM 口径
    }
  }
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return true;
  if (typeof document !== 'undefined' && typeof document.hasFocus === 'function' && !document.hasFocus()) {
    return true;
  }
  return false;
}

/** 发送系统 Toast（仅后台开启时生效；Rust 侧再次校验窗口状态） */
export async function notifyBackgroundMessage(title: string, body: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('background_notify', { title, body });
  } catch (err) {
    console.warn('[background] 发送系统通知失败', err);
  }
}
