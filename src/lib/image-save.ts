/**
 * 图片另存为（右键菜单入口）：系统保存对话框选路径 → 媒体服务复制缓存原图到目标路径。
 * 仅桌面端可用（浏览器 mock 无系统对话框与本地写入能力）；默认文件名与拖出保存同口径，
 * 先经媒体解析拿 MIME 以补全缺省扩展名（命中内存缓存，不重复下载）。
 */
import { t } from '@/lib/i18n';
import { mediaExportFileName } from '@/lib/media-export';
import { isTauriRuntime } from '@/lib/media-drag-out';
import { getServices } from '@/services';

/** 另存为选项 */
export interface SaveImageAsOptions {
  /** 图片源：base64:// / http(s):// / file:// */
  source: string;
  /** file:// 解析上下文 */
  instanceId?: string;
  /** 消息段展示文件名（缺省按来源/内容摘要推导） */
  fileName?: string;
}

/** 另存为结果：canceled=true 表示用户在保存对话框取消 */
export interface SaveImageAsResult {
  saved: boolean;
  path?: string;
  fileName?: string;
  canceled?: boolean;
}

/**
 * 弹系统保存对话框并把图片另存为到用户选定路径。
 * 用户取消返回 `{ saved: false, canceled: true }`；失败抛 Error（面向 UI 的提示文案）。
 */
export async function saveImageAs(opts: SaveImageAsOptions): Promise<SaveImageAsResult> {
  if (!isTauriRuntime()) throw new Error(t('仅支持桌面端另存为'));
  const source = typeof opts.source === 'string' ? opts.source.trim() : '';
  if (!source) throw new Error(t('不支持的媒体来源'));

  const resolved = await getServices().media.resolve(source, {
    kind: 'image',
    ...(opts.instanceId ? { instanceId: opts.instanceId } : {}),
  });
  if (resolved.status !== 'resolved') {
    throw new Error(resolved.error || t('媒体解析失败'));
  }
  const suggested = mediaExportFileName({
    source,
    kind: 'image',
    ...(opts.fileName ? { fileName: opts.fileName } : {}),
    ...(resolved.hash ? { hash: resolved.hash } : {}),
    ...(resolved.mime ? { mime: resolved.mime } : {}),
  });

  let defaultPath: string | undefined = suggested;
  try {
    const pathApi = await import('@tauri-apps/api/path');
    defaultPath = await pathApi.join(await pathApi.pictureDir(), suggested);
  } catch {
    // 无法取图片目录时回退裸文件名（保存对话框按默认目录打开）
  }

  const { save } = await import('@tauri-apps/plugin-dialog');
  const extension = suggested.includes('.') ? suggested.slice(suggested.lastIndexOf('.') + 1).toLowerCase() : 'png';
  const destPath = await save({
    title: t('图片另存为…'),
    defaultPath,
    filters: [{ name: t('图片'), extensions: [extension] }],
  });
  if (!destPath) return { saved: false, canceled: true };

  const exported = await getServices().media.saveMediaCopy(source, {
    kind: 'image',
    destPath,
    ...(opts.instanceId ? { instanceId: opts.instanceId } : {}),
    ...(opts.fileName ? { fileName: opts.fileName } : {}),
  });
  return { saved: true, path: exported.path, fileName: exported.fileName };
}
