/**
 * MockMediaService：媒体解析层内存实现（与 Tauri 适配器同构口径，D10）。
 * - base64:// → 共享 JS 嗅探判 MIME（位图/音频白名单）→ data:<mime>;base64,<payload>；
 * - http(s)/file → 失败占位（mock 无网络/本地文件读取能力）；
 * - 同源缓存 Map（clearCache 清空）。
 */
import { t } from '@/lib/i18n';
import { base64ByteLength, base64DecodeHead, base64DataUrl, isImageMime, isRecordMime, sniffMime } from '@/lib/media-sniff';
import type { IMediaService, MediaBase64, MediaKind, ResolveMediaOptions, ResolvedMedia } from '@/services/media';

function failedMedia(kind: MediaKind, error: string): ResolvedMedia {
  return { status: 'failed', kind, error };
}

/** 校验 MIME 与 kind 是否匹配 */
function kindAllowsMime(kind: MediaKind, mime: string): boolean {
  if (kind === 'image' || kind === 'avatar') return isImageMime(mime);
  if (kind === 'record') return isRecordMime(mime);
  return isImageMime(mime) || isRecordMime(mime);
}

export class MockMediaService implements IMediaService {
  private readonly cache = new Map<string, Promise<ResolvedMedia>>();

  async resolve(source: string, opts?: ResolveMediaOptions): Promise<ResolvedMedia> {
    const kind: MediaKind = opts?.kind ?? 'image';
    const instanceId = opts?.instanceId;
    const raw = typeof source === 'string' ? source.trim() : '';
    if (!raw) return failedMedia(kind, t('不支持的媒体来源'));
    const key = `${instanceId ?? ''}|${raw}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const pending = this.resolveUncached(raw, kind);
    this.cache.set(key, pending);
    const result = await pending;
    if (result.status !== 'resolved' && this.cache.get(key) === pending) this.cache.delete(key);
    return result;
  }

  private async resolveUncached(raw: string, kind: MediaKind): Promise<ResolvedMedia> {
    if (raw.startsWith('base64://')) {
      const payload = raw.slice(9);
      if (payload.replace(/\s/g, '').length === 0) return failedMedia(kind, t('媒体数据格式无效'));
      const sniffer = sniffMime(base64DecodeHead(payload, 32));
      if (!sniffer) return failedMedia(kind, t('无法识别的媒体格式'));
      if (!kindAllowsMime(kind, sniffer.mime)) return failedMedia(kind, t('不支持的媒体类型'));
      return {
        status: 'resolved',
        kind,
        localPath: base64DataUrl(sniffer.mime, payload),
        mime: sniffer.mime,
        size: base64ByteLength(payload),
      };
    }
    if (raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('file://')) {
      return failedMedia(kind, t('mock 不支持网络/本地文件媒体'));
    }
    return failedMedia(kind, t('不支持的媒体来源'));
  }

  async readBase64(source: string, _opts?: ResolveMediaOptions): Promise<MediaBase64> {
    const raw = typeof source === 'string' ? source.trim() : '';
    if (raw.startsWith('base64://')) {
      const payload = raw.slice(9);
      if (payload.replace(/\s/g, '').length === 0) throw new Error(t('媒体数据格式无效'));
      const sniffer = sniffMime(base64DecodeHead(payload, 32));
      return {
        base64: payload,
        ...(sniffer ? { mime: sniffer.mime } : {}),
        size: base64ByteLength(payload),
      };
    }
    if (raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('file://')) {
      throw new Error(t('mock 不支持网络/本地文件媒体'));
    }
    throw new Error(t('不支持的媒体来源'));
  }

  async clearCache(): Promise<void> {
    this.cache.clear();
  }
}
