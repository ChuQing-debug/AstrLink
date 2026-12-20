/**
 * 图片文件 → dataURL（虚拟身份向导、实例表单与联系人头像共用的上传逻辑）。
 * 安全校验：仅允许安全位图格式（PNG/JPG/WebP/GIF/AVIF，拒绝 SVG 等可执行矢量格式）；
 * ≤ 2MB；读取结果再次校验 data URL 前缀。
 */
import { t } from '@/lib/i18n';

/** 头像图片大小上限 */
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

/** 允许的位图 MIME 白名单（显式排除 image/svg+xml，防范脚本或外链追踪） */
const ALLOWED_RASTER_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
]);

/** 安全的位图 base64 data URL 前缀正则 */
const SAFE_RASTER_DATA_URL_RE = /^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/;

/** 同源相对静态资源路径（禁止协议相对 // 与路径穿越 ..） */
const SAFE_LOCAL_ASSET_PATH_RE = /^\/(?!\/)[^\s"'<>]+$/;

/** 校验头像 src 是否安全（仅允许位图 base64 data URL 或同源静态资源路径，阻断 SVG/javascript:/外链追踪） */
export function isSafeAvatarSrc(src: string | undefined): src is string {
  if (!src) return false;
  if (SAFE_RASTER_DATA_URL_RE.test(src)) return true;
  if (SAFE_LOCAL_ASSET_PATH_RE.test(src) && !src.includes('..')) return true;
  return false;
}

/** 单张发送图片大小上限（1.5 MiB，内联 base64 wire） */
export const MAX_CHAT_IMAGE_BYTES = 1.5 * 1024 * 1024;

/** data URL 前缀提取（仅位图白名单） */
const RASTER_DATA_URL_PREFFIX_RE = /^data:(image\/(?:png|jpeg|webp|gif|avif));base64,(.*)$/;

/** 读取聊天发送图片为 base64（≤1.5MiB、白名单位图；返回 base64/mime/size） */
export function readImageAsBase64(
  file: File,
  maxBytes: number = MAX_CHAT_IMAGE_BYTES,
): Promise<{ base64: string; mime: string; size: number }> {
  return new Promise((resolve, reject) => {
    if (!ALLOWED_RASTER_MIME.has(file.type)) {
      reject(new Error(t('请选择位图图片（PNG/JPG/WebP/GIF/AVIF）')));
      return;
    }
    if (file.size > maxBytes) {
      reject(new Error(t('图片不能超过 1.5MB')));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string' || !SAFE_RASTER_DATA_URL_RE.test(result)) {
        reject(new Error(t('图片格式校验未通过，请重新选择标准位图文件')));
        return;
      }
      const match = RASTER_DATA_URL_PREFFIX_RE.exec(result);
      if (!match || !ALLOWED_RASTER_MIME.has(match[1])) {
        reject(new Error(t('请选择位图图片（PNG/JPG/WebP/GIF/AVIF）')));
        return;
      }
      resolve({ base64: match[2], mime: match[1], size: file.size });
    };
    reader.onerror = () => reject(new Error(t('读取图片失败，请重试')));
    reader.readAsDataURL(file);
  });
}

export function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!ALLOWED_RASTER_MIME.has(file.type)) {
      reject(new Error(t('仅支持 PNG、JPG、WebP、GIF、AVIF 格式的位图图片（不支持 SVG）')));
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      reject(new Error(t('头像图片不能超过 2MB')));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && SAFE_RASTER_DATA_URL_RE.test(reader.result)) {
        resolve(reader.result);
      } else {
        reject(new Error(t('图片格式校验未通过，请重新选择标准位图文件')));
      }
    };
    reader.onerror = () => reject(new Error(t('读取图片失败，请重试')));
    reader.readAsDataURL(file);
  });
}
