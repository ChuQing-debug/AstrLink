/**
 * 反馈渠道（设置 → 关于）：QQ 群入口。
 *
 * 2026-12-14 用户指定：关于页展示「QQ群:1097711732」，点击数字用系统浏览器打开入群分享链接。
 * - 桌面端链接固定在后端 `support::open_support_group` 命令里（前端不持有打开权，也无需放宽
 *   opener 插件作用域，避免把「打开任意 URL」暴露给 WebView）；
 * - 浏览器 mock/开发环境（无 Tauri）退化为 window.open，便于联调；
 * - 两份常量必须一致（单测 `support.spec.ts` 会比对 Rust 源里的 URL，防漂移）。
 */
import { t as translate } from '@/lib/i18n';
import { toast } from '@/lib/toast';

/** 反馈群群号（用户 2026-12-14 指定；仅展示用，链接由后端持有） */
export const SUPPORT_GROUP_ID = '1097711732';

/** 入群分享链接（与 `src-tauri/src/support.rs` 的 SUPPORT_GROUP_URL 必须一致） */
export const SUPPORT_GROUP_URL =
  'https://qun.qq.com/universal-share/share?ac=1&authKey=G%2Fh7hjYjs5vCvUGCXaO2RHaKOB%2BKw0dv9YPw2xOmhknQxZTAOyQB%2BMfPapgKgFSx&busi_data=eyJncm91cENvZGUiOiIxMDk3NzExNzMyIiwidG9rZW4iOiJ4Y2dXRmRPazVSK29TYU0zcU5rWkNaR0VsMXQ2RUZVS3MzRFExRzlFcE1mVW1lcHBoaDYrVm5rZDJjdktuOEVRIiwidWluIjoiMzI1Nzg5NzMyNSJ9&data=-qev1GgQ3voS4qclU_1QZgIZSSlCNPf1nbbFf9Cm2fPu0eF-ommLUt6CYPBZpudbLRJtuxnAJUSFrCmV1BHhIw&svctype=4&tempid=h5_group_info';

/** 系统浏览器打开反馈群入群链接；失败 toast 提示（不静默吞错） */
export async function openSupportGroup(): Promise<void> {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_support_group');
    } catch (err) {
      console.warn('[support] 打开反馈群链接失败', err);
      toast('error', translate('无法打开入群链接，请手动在浏览器访问反馈群'));
    }
    return;
  }
  // 纯浏览器（mock/开发）：无 Tauri 能力，直接新开标签页便于联调
  window.open(SUPPORT_GROUP_URL, '_blank', 'noopener,noreferrer');
}
