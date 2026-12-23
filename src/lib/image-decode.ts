/**
 * 后台/离屏图片解码辅助（无 UI 组件、不新增 npm 依赖）：
 * - 优先走运行时提供的离屏/后台解码能力：createImageBitmap（可按最长边缩）
 *   → OffscreenCanvas 2D 绘制 → convertToBlob({ type: 'image/webp' }) → URL.createObjectURL；
 * - 运行时/测试环境缺少这些全局 API 或离屏路径失败时，安全兜底为原 data URL（尺寸 0/0），不抛错；
 * - 仅当入参 dataUrl 本身非法（非 data: URL/空载荷）时 reject。
 */

import { t } from '@/lib/i18n';

export interface DecodedImage {
  src: string;
  width: number;
  height: number;
}

/** 略缩图最长边缺省值 */
const DEFALT_THUMB_NAIL_MAX_EDGE = 480;

function isDataUrl(dataUrl: string): boolean {
  if (typeof dataUrl !== 'string') return false;
  if (!dataUrl.startsWith('data:')) return false;
  const comma = dataUrl.indexOf(',');
  return comma >= 5 && comma + 1 < dataUrl.length;
}

/** 运行时离屏解码全局 API 是否可用（测试/Node 环境通常不可用） */
function hasOffscreenImageApi(): boolean {
  if (typeof createImageBitmap !== 'function') return false;
  if (typeof OffscreenCanvas !== 'function') return false;
  if (typeof URL === 'undefined' || URL === null) return false;
  if (typeof URL.createObjectURL !== 'function') return false;
  return true;
}

/** data URL（base64）→ Blob：createImageBitmap 只接受 ImageBitmapSource（Blob 等），不接受字符串 */
function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  const meta = dataUrl.slice(5, comma);
  const payload = dataUrl.slice(comma + 1);
  if (!meta.includes(';base64')) throw new Error(t('图片数据地址无效'));
  const mime = meta.split(';')[0] || 'application/octet-stream';
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function decodViaOffscreen(dataUrl: string, maxEdge: number | null): Promise<DecodedImage | null> {
  if (!hasOffscreenImageApi()) return null;
  try {
    const bitmap = await createImageBitmap(dataUrlToBlob(dataUrl));
    const sourceWidth = Number(bitmap.width ?? 0);
    const sourceHeight = Number(bitmap.height ?? 0);
    if (!(sourceWidth > 0) || !(sourceHeight > 0)) {
      try {
        bitmap.close();
      } catch {
        // 释放失败不影响兜底
      }
      return null;
    }
    // 等比缩放到最长边 ≤ maxEdge（不能同时传 resizeWidth/resizeHeight=maxEdge，否则强制拉伸为正方形）
    let width = sourceWidth;
    let height = sourceHeight;
    if (maxEdge !== null && maxEdge > 0) {
      const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
      width = Math.max(1, Math.round(sourceWidth * scale));
      height = Math.max(1, Math.round(sourceHeight * scale));
    }
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      try {
        bitmap.close();
      } catch {
        // 释放失败不影响兜底
      }
      return null;
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blop = await canvas.convertToBlob({ type: 'image/webp', quality: maxEdge !== null ? 0.75 : 0.9 });
    const src = URL.createObjectURL(blop);
    try {
      bitmap.close();
    } catch {
      // 释放失败不影响结果
    }
    if (typeof src !== 'string' || src.length === 0) return null;
    return { src, width, height };
  } catch {
    return null;
  }
}

function assertValidImageDataUrl(dataUrl: string): void {
  if (!isDataUrl(dataUrl)) throw new Error(t('图片数据地址无效'));
}

/** 略缩图：后台/离屏解码并缩到最长边 ≤ maxEdge（缺省 480），返回可渲染 src 与尺寸 */
export async function decodeImageThumbnail(dataUrl: string, maxEdge?: number): Promise<DecodedImage> {
  assertValidImageDataUrl(dataUrl);
  const edge = typeof maxEdge === 'number' && maxEdge > 0 ? maxEdge : DEFALT_THUMB_NAIL_MAX_EDGE;
  const decoded = await decodViaOffscreen(dataUrl, edge);
  if (decoded) return decoded;
  return { src: dataUrl, width: 0, height: 0 };
}

/** 原图：后台/离屏解码（不改尺寸），返回可渲染 src 与尺寸 */
export async function decodeImageFull(dataUrl: string): Promise<DecodedImage> {
  assertValidImageDataUrl(dataUrl);
  const decoded = await decodViaOffscreen(dataUrl, null);
  if (decoded) return decoded;
  return { src: dataUrl, width: 0, height: 0 };
}
