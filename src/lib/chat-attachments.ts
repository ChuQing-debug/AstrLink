/**
 * 聊天待发附件（拖入/选图暂存）类型与纯函数：
 * - 支持图片（位图白名单）与音频（MP3/WAV/SILK）两类，发送时分别转 image / record 段（base64:// 内联）；
 * - 与 Rust `media_read_local_file`（拖入路径）和浏览器 File 对象（HTML5 拖放兜底）两条入口共用同一校验；
 * - 待发上限、大小上限与 i18n 文案集中在此，便于单测与 UI 复用。
 */
import { t } from '@/lib/i18n';
import { MAX_CHAT_IMAGE_BYTES, readImageAsBase64 } from '@/lib/image-file';
import { IMAGE_MIMES, RECORD_MIMES, base64Encode, sniffMime } from '@/lib/media-sniff';
import type { LocalDroppedFile } from '@/services/media';
import type { Segment } from '@/types';

/** 单个聊天附件大小上限（内联 base64 wire；与图片一致 1.5 MiB） */
export const MAX_CHAT_MEDIA_BYTES = MAX_CHAT_IMAGE_BYTES;

/** 单条消息最多携带的待发附件数量 */
export const MAX_PENDING_ATTACHMENTS = 9;

/** 待发附件（图片预览用 data URL；音频不需要预览图） */
export interface PendingAttachment {
  kind: 'image' | 'record';
  base64: string;
  mime: string;
  fileName: string;
  size: number;
  /** 仅图片：data:<mime>;base64,<payload> */
  previewUrl?: string;
}

/** 追加结果（overflow 为超过上限被丢弃的数量） */
export interface AppendAttachmentsResult {
  next: PendingAttachment[];
  overflow: number;
}

/** 校验并构造待发附件（kind 仅 image/record；MIME 白名单 + 大小上限） */
export function buildPendingAttachment(input: {
  kind: 'image' | 'record';
  base64: string;
  mime: string;
  fileName: string;
  size: number;
}): PendingAttachment {
  if (input.kind === 'image') {
    if (!IMAGE_MIMES.has(input.mime)) throw new Error(t('请选择位图图片（PNG/JPG/WebP/GIF/AVIF）'));
    if (input.size > MAX_CHAT_MEDIA_BYTES) throw new Error(t('图片不能超过 1.5MB'));
  } else {
    if (!RECORD_MIMES.has(input.mime)) throw new Error(t('仅支持 MP3、WAV、SILK 音频'));
    if (input.size > MAX_CHAT_MEDIA_BYTES) throw new Error(t('音频不能超过 1.5MB'));
  }
  if (!input.base64) throw new Error(t('文件内容为空'));
  const fileName = input.fileName.trim() || (input.kind === 'record' ? t('语音') : t('图片'));
  return {
    kind: input.kind,
    base64: input.base64,
    mime: input.mime,
    fileName,
    size: input.size,
    ...(input.kind === 'image' ? { previewUrl: `data:${input.mime};base64,${input.base64}` } : {}),
  };
}

/** Rust media_read_local_file 返回 → 待发附件（不支持的普通文件明确报错） */
export function pendingAttachmentFromLocalFile(info: LocalDroppedFile): PendingAttachment {
  if (info.kind !== 'image' && info.kind !== 'record') throw new Error(t('仅支持图片或音频文件'));
  return buildPendingAttachment({
    kind: info.kind,
    base64: info.base64,
    mime: info.mime,
    fileName: info.fileName,
    size: info.size,
  });
}

/** 浏览器 File/Blob（HTML5 拖放兜底）→ 待发附件（按魔数嗅探分类，不信 file.type） */
export async function pendingAttachmentFromBlob(file: Blob & { name?: string }): Promise<PendingAttachment> {
  if (file.size === 0) throw new Error(t('文件内容为空'));
  if (file.size > MAX_CHAT_MEDIA_BYTES) throw new Error(t('文件不能超过 1.5MB'));
  const buffer = new Uint8Array(await file.arrayBuffer());
  const head = Array.from(buffer.slice(0, 32));
  const sniffed = sniffMime(head);
  if (!sniffed) throw new Error(t('仅支持图片或音频文件'));
  const kind = sniffed.mime.startsWith('image/') ? 'image' : sniffed.mime.startsWith('audio/') ? 'record' : null;
  if (!kind) throw new Error(t('仅支持图片或音频文件'));
  const base64 = base64Encode(Array.from(buffer));
  return buildPendingAttachment({
    kind,
    base64,
    mime: sniffed.mime,
    fileName: file.name ?? '',
    size: file.size,
  });
}

/** 选图入口（文件选择器）：复用 readImageAsBase64 校验 → 待发附件 */
export async function pendingAttachmentFromImageFile(file: File): Promise<PendingAttachment> {
  const { base64, mime, size } = await readImageAsBase64(file, MAX_CHAT_MEDIA_BYTES);
  return buildPendingAttachment({ kind: 'image', base64, mime, fileName: file.name, size });
}

/** 追加附件（超出上限时截断并报告 overflow） */
export function appendAttachments(
  existing: readonly PendingAttachment[],
  incoming: readonly PendingAttachment[],
  max: number = MAX_PENDING_ATTACHMENTS,
): AppendAttachmentsResult {
  const room = Math.max(0, max - existing.length);
  const accepted = incoming.slice(0, room);
  return {
    next: [...existing, ...accepted],
    overflow: incoming.length - accepted.length,
  };
}

/** 待发附件 → 发送段（image/record 段，base64:// 内联 + fileName） */
export function pendingAttachmentsToSegments(attachments: readonly PendingAttachment[]): Segment[] {
  return attachments.map((att): Segment =>
    att.kind === 'image'
      ? { type: 'image', data: { file: `base64://${att.base64}`, fileName: att.fileName } }
      : { type: 'record', data: { file: `base64://${att.base64}`, fileName: att.fileName } },
  );
}
