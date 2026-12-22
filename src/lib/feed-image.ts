/**
 * 动态图片草稿工具（发布/编辑共用）：
 * - 文件校验复用现有 readImageAsDataUrl（位图白名单 PNG/JPG/WebP/GIF/AVIF + ≤ 2MB）；
 * - 单条动态最多 9 张图片；
 * - 统一转换为 { dataUrl, fileName, size } 供待发缩略图与 FeedPostInput.media 消费。
 */
import { t } from '@/lib/i18n';
import { readImageAsDataUrl } from '@/lib/image-file';

/** 单条动态最多图片数 */
export const MAX_FEED_IMAGES = 9;
/** 单张图片大小上限（2MB） */
export const MAX_FEED_IMAGE_BYTES = 2 * 1024 * 1024;
/** 文件选择器 accept */
export const FEED_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/avif';
/** 允许的位图 MIME 白名单 */
export const FEED_IMAGE_MIMES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
];

/** 待发/编辑图片草稿 */
export interface FeedImageDraft {
  /** 页面内稳定 key（仅前端） */
  key: string;
  /** data:image/...;base64,... */
  dataUrl: string;
  fileName: string;
  size: number;
}

let draftSeq = 0;

function nextDraftKey(): string {
  draftSeq += 1;
  return `feed-img-${draftSeq}`;
}

/** 由 data URL 构造草稿（编辑已有动态时从 resolveMedia 回填） */
export function feedImageDraftFromDataUrl(dataUrl: string, fileName = ''): FeedImageDraft {
  return {
    key: nextDraftKey(),
    dataUrl,
    fileName: fileName || t('图片'),
    size: Math.ceil((dataUrl.length * 3) / 4),
  };
}

/** 校验并读取用户选择的图片文件为草稿（格式/大小错误抛出面向用户的中文文案） */
export async function feedImageDraftFromFile(file: File): Promise<FeedImageDraft> {
  if (!FEED_IMAGE_MIMES.includes(file.type)) {
    throw new Error(t('仅支持 PNG/JPG/WebP/GIF/AVIF 图片'));
  }
  if (file.size > MAX_FEED_IMAGE_BYTES) {
    throw new Error(t('单张图片不能超过 2MB'));
  }
  if (file.size <= 0) {
    throw new Error(t('图片文件为空'));
  }
  const dataUrl = await readImageAsDataUrl(file);
  return {
    key: nextDraftKey(),
    dataUrl,
    fileName: file.name || t('图片'),
    size: file.size,
  };
}

/** 将草稿列表转换为 FeedPostInput.media */
export function feedDraftsToMediaInput(drafts: readonly FeedImageDraft[]): { dataUrl: string }[] {
  return drafts.map((draft) => ({ dataUrl: draft.dataUrl }));
}
