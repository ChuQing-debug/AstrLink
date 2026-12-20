/**
 * MockMediaService：媒体解析层内存实现（与 Tauri 适配器同构口径，D10）。
 * - base64:// → 共享 JS 嗅探判 MIME（位图/音频白名单）→ data:<mime>;base64,<payload>；
 * - http(s)/file → 失败占位（mock 无网络/本地文件读取能力）；
 * - 同源缓存 Map（clearCache 清空）；
 * - 图片渐进加载 openImage 与 Tauri 适配器同契约（base64 走后台解码，http/file 失败可重试）。
 */
import { t } from '@/lib/i18n';
import { decodeImageFull, decodeImageThumbnail } from '@/lib/image-decode';
import type { DecodedImage } from '@/lib/image-decode';
import { base64ByteLength, base64DecodeHead, base64DataUrl, isImageMime, isRecordMime, sniffMime } from '@/lib/media-sniff';
import { MOCK_DEMO_IMAGE_BASE64, MOCK_FLAKY_IMAGE_URL } from './world';
import type {
  ExportedMedia,
  ExportMediaOptions,
  IMediaService,
  ImageLoadHandle,
  ImageLoadOptions,
  ImageStageEvent,
  LocalDroppedFile,
  MediaBase64,
  MediaKind,
  ResolveMediaOptions,
  ResolvedMedia,
  SaveMediaOptions,
} from '@/services/media';

function failedMedia(kind: MediaKind, error: string): ResolvedMedia {
  return { status: 'failed', kind, error };
}

/** 校验 MIME 与 kind 是否匹配 */
function kindAllowsMime(kind: MediaKind, mime: string): boolean {
  if (kind === 'image' || kind === 'avatar') return isImageMime(mime);
  if (kind === 'record') return isRecordMime(mime);
  return isImageMime(mime) || isRecordMime(mime);
}

const THUMBNAIL_MAX_EDGE = 480;

type MockImageJobPhase = 'idle' | 'loading' | 'decoding' | 'done' | 'failed';

interface MockImageSubscriber {
  full: boolean;
  onStage: (event: ImageStageEvent) => void;
  canceled: boolean;
  sentThumb: boolean;
  sentFull: boolean;
  sentFailed: boolean;
}

interface MockImageJob {
  key: string;
  source: string;
  instanceId?: string;
  phase: MockImageJobPhase;
  thumb?: DecodedImage;
  full?: DecodedImage;
  error?: string;
  retryable?: boolean;
  dataUrl?: string;
  neadsFull: boolean;
  thumInFlight: boolean;
  fullInFlight: boolean;
  /** flaky 演示源：首次失败已发生（true 时下一次重试成功） */
  flakyRetried?: boolean;
  subs: MockImageSubscriber[];
}

export class MockMediaService implements IMediaService {
  private readonly cache = new Map<string, Promise<ResolvedMedia>>();
  private readonly jobs = new Map<string, MockImageJob>();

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

  // -------------------------------------------------------------------------
  // 图片渐进加载
  // -------------------------------------------------------------------------

  openImage(source: string, opts: ImageLoadOptions): ImageLoadHandle {
    const raw = typeof source === 'string' ? source.trim() : '';
    const instanceId = opts?.instanceId;
    const key = `${instanceId ?? ''}|${raw}`;
    let job = this.jobs.get(key);
    if (!job) {
      job = {
        key,
        source: raw,
        ...(instanceId ? { instanceId } : {}),
        phase: 'idle',
        neadsFull: false,
        thumInFlight: false,
        fullInFlight: false,
        subs: [],
      };
      this.jobs.set(key, job);
    }
    const sub: MockImageSubscriber = {
      full: opts?.full === true,
      onStage: opts.onStage,
      canceled: false,
      sentThumb: false,
      sentFull: false,
      sentFailed: false,
    };
    job.subs.push(sub);
    if (sub.full) job.neadsFull = true;

    this.deliverCachedStages(job, sub);
    if (job.phase === 'failed') {
      this.deliverFailedToSub(job, sub);
    } else if (!job.thumb) {
      this.startThumbLoad(job);
    } else if (sub.full && !job.full) {
      this.startFullDecode(job);
    }

    const jobRef = job;
    return {
      retry: () => this.retryImageJob(jobRef),
      cancel: () => {
        if (sub.canceled) return;
        sub.canceled = true;
        const idx = jobRef.subs.indexOf(sub);
        if (idx >= 0) jobRef.subs.splice(idx, 1);
      },
    };
  }

  private invokeStage(sub: MockImageSubscriber, event: ImageStageEvent): void {
    if (sub.canceled) return;
    try {
      sub.onStage(event);
    } catch {
      // 订阅者回调异常不影响其它订阅者/任务
    }
  }

  private deliverCachedStages(job: MockImageJob, sub: MockImageSubscriber): void {
    if (job.thumb) {
      sub.sentThumb = true;
      this.invokeStage(sub, { stage: 'thumb', src: job.thumb.src, width: job.thumb.width, height: job.thumb.height });
    }
    if (sub.full && job.full) {
      sub.sentFull = true;
      this.invokeStage(sub, { stage: 'full', src: job.full.src, width: job.full.width, height: job.full.height });
    }
  }

  private deliverThumbToSubs(job: MockImageJob, thumb: DecodedImage): void {
    for (const sub of job.subs) {
      if (sub.canceled || sub.sentThumb) continue;
      sub.sentThumb = true;
      this.invokeStage(sub, { stage: 'thumb', src: thumb.src, width: thumb.width, height: thumb.height });
    }
  }

  private deliverFullToSubs(job: MockImageJob, full: DecodedImage): void {
    for (const sub of job.subs) {
      if (!sub.full || sub.canceled || sub.sentFull) continue;
      sub.sentFull = true;
      this.invokeStage(sub, { stage: 'full', src: full.src, width: full.width, height: full.height });
    }
  }

  private deliverFailedToSub(job: MockImageJob, sub: MockImageSubscriber): void {
    if (sub.canceled || sub.sentFailed) return;
    sub.sentFailed = true;
    this.invokeStage(sub, {
      stage: 'failed',
      error: job.error ?? t('媒体解析失败'),
      retryable: job.retryable === true,
    });
  }

  private failImageJob(job: MockImageJob, error: string, retryable: boolean): void {
    job.phase = 'failed';
    job.error = error;
    job.retryable = retryable;
    job.thumInFlight = false;
    job.fullInFlight = false;
    for (const sub of job.subs) this.deliverFailedToSub(job, sub);
  }

  private startThumbLoad(job: MockImageJob): void {
    if (job.thumInFlight || job.thumb) return;
    job.thumInFlight = true;
    job.error = undefined;
    job.retryable = undefined;
    const run = async (): Promise<void> => {
      job.phase = 'loading';
      let resolved: ResolvedMedia;
      if (job.source.startsWith('http://') || job.source.startsWith('https://') || job.source.startsWith('file://')) {
        // 稍后回调（微任务），避免同步回调造成调用方重入
        await Promise.resolve();
        if (job.source === MOCK_FLAKY_IMAGE_URL && job.flakyRetried === true) {
          // flaky 演示源：首次失败后重试成功返回一张小 PNG（仅该固定 URL，其它 http(s)/file 语义不变）
          resolved = {
            status: 'resolved',
            kind: 'image',
            localPath: `data:image/png;base64,${MOCK_DEMO_IMAGE_BASE64}`,
            mime: 'image/png',
          };
        } else {
          if (job.source === MOCK_FLAKY_IMAGE_URL) job.flakyRetried = true;
          this.failImageJob(job, t('mock 不支持网络/本地文件媒体'), true);
          return;
        }
      } else {
        try {
          resolved = await this.resolve(job.source, {
            kind: 'image',
            ...(job.instanceId ? { instanceId: job.instanceId } : {}),
          });
        } catch (err) {
          const raw = err instanceof Error ? err.message : String(err);
          const message = raw || t('媒体解析失败');
          this.failImageJob(job, message, this.isRetryableMockFailure(job.source, message));
          return;
        }
      }
      if (resolved.status !== 'resolved' || !resolved.localPath) {
        const message = resolved.error ?? t('媒体解析失败');
        this.failImageJob(job, message, this.isRetryableMockFailure(job.source, message));
        return;
      }
      job.dataUrl = resolved.localPath;
      job.phase = 'decoding';
      let decoded: DecodedImage;
      try {
        decoded = await decodeImageThumbnail(resolved.localPath, THUMBNAIL_MAX_EDGE);
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        this.failImageJob(job, raw || t('图片解码失败'), true);
        return;
      }
      job.thumb = decoded;
      job.thumInFlight = false;
      const keepDecoding = job.neadsFull && !job.full;
      job.phase = keepDecoding ? 'decoding' : 'done';
      this.deliverThumbToSubs(job, decoded);
      if (keepDecoding) this.startFullDecode(job);
    };
    void run();
  }

  private startFullDecode(job: MockImageJob): void {
    if (job.full || job.fullInFlight || !job.dataUrl) return;
    job.fullInFlight = true;
    job.phase = 'decoding';
    const dataUrl = job.dataUrl;
    const run = async (): Promise<void> => {
      let decoded: DecodedImage;
      try {
        decoded = await decodeImageFull(dataUrl);
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        this.failImageJob(job, raw || t('图片解码失败'), true);
        return;
      }
      job.full = decoded;
      job.fullInFlight = false;
      job.phase = 'done';
      this.deliverFullToSubs(job, decoded);
    };
    void run();
  }

  private retryImageJob(job: MockImageJob): void {
    if (job.phase !== 'failed') return;
    job.phase = 'idle';
    job.error = undefined;
    job.retryable = undefined;
    for (const sub of job.subs) sub.sentFailed = false;
    if (!job.thumb) {
      this.startThumbLoad(job);
    } else if (job.neadsFull && !job.full) {
      this.startFullDecode(job);
    } else {
      job.phase = 'done';
    }
  }

  private isRetryableMockFailure(source: string, error: string): boolean {
    if (!source) return false;
    if (source.startsWith('http://') || source.startsWith('https://') || source.startsWith('file://')) return true;
    if (!source.startsWith('base64://')) return false;
    if (error === t('媒体数据格式无效') || error === t('不支持的媒体类型')) return false;
    return true;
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

  /** 浏览器 mock 无本地路径读取能力（HTML5 拖放走 File 对象路径，见 chat-attachments） */
  async readLocalFile(_path: string, _opts?: { maxBytes?: number }): Promise<LocalDroppedFile> {
    throw new Error(t('mock 不支持读取本地文件'));
  }

  /** 浏览器 mock 无系统拖放能力 */
  async exportMediaCopy(_source: string, _opts?: ExportMediaOptions): Promise<ExportedMedia> {
    throw new Error(t('仅支持桌面端拖拽保存'));
  }

  /** 浏览器 mock 无系统保存对话框与本地文件写入能力 */
  async saveMediaCopy(_source: string, _opts: SaveMediaOptions): Promise<ExportedMedia> {
    throw new Error(t('仅支持桌面端另存为'));
  }

  async clearCache(): Promise<void> {
    this.cache.clear();
    this.jobs.clear();
  }
}
