/**
 * 反馈渠道（设置 → 关于）：QQ 群入口。
 *
 * - 为避免在源码与构建产物中泄露维护者个人 QQ 号（uin）与分享令牌（authKey/token），
 *   不再硬编码带凭据参数的入群分享 URL；
 * - 展示公开群号，点击后复制群号到剪贴板并提示（或回退到后端固定公开反馈页）。
 */
import { t as translate } from '@/lib/i18n';
import { toast } from '@/lib/toast';

/** 公开反馈群群号（仅展示/复制用） */
export const SUPPORT_GROUP_ID = '1097711732';

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** 复制反馈群号；复制失败时在桌面端回退打开后端固定公开反馈页 */
export async function openSupportGroup(): Promise<void> {
  const copied = await copyText(SUPPORT_GROUP_ID);
  if (copied) {
    toast('success', translate('已复制反馈群号：{id}', { id: SUPPORT_GROUP_ID }));
    return;
  }
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_support_group');
    } catch (err) {
      console.warn('[support] 打开反馈页面失败', err);
      toast('error', translate('无法打开反馈页面，请手动搜索群号：{id}', { id: SUPPORT_GROUP_ID }));
    }
    return;
  }
  toast('info', translate('反馈群号：{id}', { id: SUPPORT_GROUP_ID }));
}
