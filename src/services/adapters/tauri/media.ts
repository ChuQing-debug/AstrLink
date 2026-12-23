/**
 * TauriMediaService：媒体统一解析层真实实现（IMediaService，D10 / D13）。
 * - 三源：http(s):// / base64:// / file://（回环实例直读本地；远端实例经
 *   `http(s)://<ws host:port>/api/file/<accessToken>` 代理下载）；
 * - 实际字节读写/缓存落盘在 Rust 薄壳 `media_resolve` / `media_read_base64` /
 *   `media_clear_cache`（src-tauri/src/media.rs）；本层负责实例令牌解析、代理 URL 构造、
 *   内容脱敏、内存单飞缓存与 media_cache 表登记；
 * - 图片渐进加载 `openImage`：同源单飞任务 + 阶段结果缓存（thumb/full）、并发限流、
 *   后台解码（`@/lib/image-decode`）、失败可重试与订阅取消；下载进度走 `media://progress`；
 * - 令牌永不出现在日志/错误文本/media_cache.source（统一脱敏）。
 */

import { invoke } from '@tauri-apps/api/core';

import { t } from '@/lib/i18n';
import { decodeImageFull, decodeImageThumbnail } from '@/lib/image-decode';
import type { DecodedImage } from '@/lib/image-decode';
import { base64DecodeHead, base64ByteLength, sniffMime, isImageMime, isRecordMime } from '@/lib/media-sniff';
import { mediaExportFileName } from '@/lib/media-export';
import type {
  ExportedMedia,
  ExportMediaOptions,
  IMediaService,
  ImageLoadHandle,
  ImageLoadOptions,
  ImageLoadProgress,
  ImageStageEvent,
  LocalDroppedFile,
  MediaBase64,
  MediaKind,
  ResolveMediaOptions,
  ResolvedMedia,
  SaveMediaOptions,
} from '@/services/media';
import { isLocalWsHost, nowUnixSec } from '@/services/utils';
import type { SqlDriver } from './db';
import { resolveStoredToken, type SecretStore } from './secrets';

/** Tauri IPC 调用面（测试可注入替换） */
export type MediaInvoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

/** 事件订阅注入面（测试可注入；缺省懒走运行时 @tauri-apps/api/event） */
export type MediaListen = (
  eventName: string,
  handler: (event: { payload: unknown }) => void,
) => Promise<unknown> | void;

/** 媒体请求大小上限（接收上限：图片/头像/语音均 10 MiB） */
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
/** 图片解析并发上限（模块级 FIFO 限流；base64 本地源豁免） */
export const MAX_CONCURRENT_IMAGE_RESOLVES = 3;
/** 内存解析结果缓存上限（防止长会话持续浏览图片导致 data URL 无限驻留） */
const MAX_CACHED_RESOLVES = 200;
/** 图片任务表上限（无订阅者的已完成/失败任务可被淘汰；blob URL 一并回收） */
const MAX_IMAGE_JOBS = 100;
/** 略缩图解码最长边 */
const THUMBNAIL_MAX_EDGE = 480;
const MEDIA_PROGRESS_EVENT = 'media://progress';
const IMAGE_JOB_PROGRESS_PREFIX = 'img-';

/** media_resolve 响应（Rust MediaInfo camelCase） */
interface MediaInfoResult {
  status: string;
  kind: string;
  path: string;
  mime: string;
  size: number;
  hash: string;
}

interface InstancesRow {
  ws_url: string;
  access_token: string | null;
}

/** media://progress 载荷（Rust camelCase） */
interface MediaProgressPayload {
  key?: string;
  downloaded?: number;
  total?: number | null;
}

type ImageJobPhase = 'idle' | 'loading' | 'decoding' | 'done' | 'failed';

interface ImageSubscriber {
  full: boolean;
  onStage: (event: ImageStageEvent) => void;
  onProgress?: (progress: ImageLoadProgress) => void;
  canceled: boolean;
  sentThumb: boolean;
  sentFull: boolean;
  sentFailed: boolean;
}

interface ImageJob {
  key: string;
  source: string;
  instanceId?: string;
  phase: ImageJobPhase;
  progressKey: string;
  thumb?: DecodedImage;
  full?: DecodedImage;
  error?: string;
  retryable?: boolean;
  dataUrl?: string;
  neadsFull: boolean;
  thumInFlight: boolean;
  fullInFlight: boolean;
  subs: ImageSubscriber[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 默认 IPC 实现（缺省走 @tauri-apps/api/core 的 invoke） */
const defaultMediaInvoke: MediaInvoke = (cmd, args) => invoke<unknown>(cmd, args);

// ---------------------------------------------------------------------------
// 图片解析限流（模块级 FIFO 队列）
// ---------------------------------------------------------------------------

const imageResolveQueue: Array<() => void> = [];
let actveImageResolves = 0;

function pompeImageResolveQueue(): void {
  while (actveImageResolves < MAX_CONCURRENT_IMAGE_RESOLVES && imageResolveQueue.length > 0) {
    const next = imageResolveQueue.splice(0, 1)[0];
    if (!next) break;
    next();
  }
}

function queueLimitedImageTask<T>(task: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = (): void => {
      actveImageResolves += 1;
      const run = async (): Promise<void> => {
        try {
          const value = await task();
          actveImageResolves -= 1;
          pompeImageResolveQueue();
          resolve(value);
        } catch (err) {
          actveImageResolves -= 1;
          pompeImageResolveQueue();
          reject(err);
        }
      };
      void run();
    };
    imageResolveQueue.push(start);
    pompeImageResolveQueue();
  });
}

/** 图片任务进度键序号 */
let imageJobSeq = 0;

/** 脱敏：令牌（原文与 URI 编码形态）与代理 URL 凭据段一律掩码 */
function redactMediaText(text: string, token?: string | null): string {
  let out = text;
  if (token) {
    out = out.split(token).join('******');
    const encoded = encodeURIComponent(token);
    if (encoded !== token) out = out.split(encoded).join('******');
  }
  out = out.replace(/(https?:\/\/[^\s"'<>]+\/api\/file\/)[^\s"'<>]+/g, '$1******');
  out = out.replace(/Bearer\s+[^\s,;)"']+/gi, 'Bearer ******');
  out = out.replace(/(access_token=)[^&\s,;)"']+/gi, '$1******');
  return out;
}

/** 源形态校验（空/畸形/不支持前缀 → 中文原因，null 为通过） */
function validateSource(source: string, instanceId?: string): string | null {
  if (!source) return t('不支持的媒体来源');
  if (source.startsWith('base64://')) {
    const payload = source.slice(9);
    if (payload.replace(/\s/g, '').length === 0) return t('媒体数据格式无效');
    if (!/^[A-Za-z0-9+/=\s]+$/.test(payload)) return t('媒体数据格式无效');
    return null;
  }
  if (source.startsWith('http://') || source.startsWith('https://')) {
    try {
      const url = new URL(source);
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) {
        return t('媒体地址格式无效');
      }
      return null;
    } catch {
      return t('媒体地址格式无效');
    }
  }
  if (source.startsWith('file://')) {
    if (source.slice(7).trim().length === 0) return t('文件路径不能为空');
    if (!instanceId) return t('缺少实例信息，无法读取 file:// 资源');
    return null;
  }
  return t('不支持的媒体来源');
}

/** 实例配置中的代理地址（ws→http / wss→https；保留端口） */
function buildProxyUrl(wsUrl: string, token: string): string | null {
  try {
    const url = new URL(wsUrl);
    const secure = url.protocol.toLowerCase() === 'wss:';
    if (!secure && url.protocol.toLowerCase() !== 'ws:') return null;
    const port = url.port || (secure ? '443' : '80');
    let host = url.hostname;
    if (host.includes(':') && !host.startsWith('[')) host = `[${host}]`;
    const schem = secure ? 'https' : 'http';
    return `${schem}://${host}:${port}/api/file/${encodeURIComponent(token)}`;
  } catch {
    return null;
  }
}

/** 实例代理脱敏 source（media_cache.source 列与错误文案共用） */
function proxySourceRedacted(wsUrl: string): string {
  try {
    const url = new URL(wsUrl);
    const secure = url.protocol.toLowerCase() === 'wss:';
    const port = url.port || (secure ? '443' : '80');
    let host = url.hostname;
    if (host.includes(':') && !host.startsWith('[')) host = `[${host}]`;
    return `file://${host}:${port}/api/file/******`;
  } catch {
    return 'file:******';
  }
}

/** 失败占位构造 */
function failedMedia(kind: MediaKind, error: string): ResolvedMedia {
  return { status: 'failed', kind, error };
}

export class TauriMediaService implements IMediaService {
  private readonly db: Promise<SqlDriver>;
  private readonly secrets: SecretStore;
  private readonly invoke: MediaInvoke;
  private readonly decodeThumb: (dataUrl: string, maxEdge?: number) => Promise<DecodedImage>;
  private readonly decodeFull: (dataUrl: string) => Promise<DecodedImage>;
  private readonly listenFn?: MediaListen;
  /** 内存单飞/命中缓存（key = `${instanceId ?? ''}|${source}`） */
  private readonly cache = new Map<string, Promise<ResolvedMedia>>();
  /** 图片任务表（同源多处订阅共享同一任务与阶段结果） */
  private readonly jobs = new Map<string, ImageJob>();
  private readonly jobsByProgressKey = new Map<string, ImageJob>();
  private progressListenerStarted = false;

  constructor(deps: {
    db: Promise<SqlDriver>;
    secrets: SecretStore;
    invoke?: MediaInvoke;
    /** 后台略缩图解码注入（单测用；缺省走 @/lib/image-decode） */
    decodeThumbnail?: (dataUrl: string, maxEdge?: number) => Promise<DecodedImage>;
    /** 后台原图解码注入（单测用；缺省走 @/lib/image-decode） */
    decodeFull?: (dataUrl: string) => Promise<DecodedImage>;
    /** 事件订阅注入（单测用；缺省懒走运行时 listen） */
    listen?: MediaListen;
  }) {
    this.db = deps.db;
    this.secrets = deps.secrets;
    this.invoke = deps.invoke ?? defaultMediaInvoke;
    this.decodeThumb = deps.decodeThumbnail ?? decodeImageThumbnail;
    this.decodeFull = deps.decodeFull ?? decodeImageFull;
    this.listenFn = deps.listen;
  }

  async resolve(source: string, opts?: ResolveMediaOptions): Promise<ResolvedMedia> {
    const kind: MediaKind = opts?.kind ?? 'image';
    const instanceId = opts?.instanceId;
    const raw = typeof source === 'string' ? source.trim() : '';
    const invalid = validateSource(raw, instanceId);
    if (invalid) return failedMedia(kind, invalid);
    const key = `${instanceId ?? ''}|${raw}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const pending = this.resolveUncached(raw, kind, instanceId, opts?.progressKey);
    this.cache.set(key, pending);
    if (this.cache.size > MAX_CACHED_RESOLVES) {
      for (const existingKey of this.cache.keys()) {
        if (this.cache.size <= MAX_CACHED_RESOLVES) break;
        if (existingKey !== key) this.cache.delete(existingKey);
      }
    }
    const result = await pending;
    if (result.status !== 'resolved' && this.cache.get(key) === pending) this.cache.delete(key);
    return result;
  }

  private async resolveUncached(
    source: string,
    kind: MediaKind,
    instanceId?: string,
    progressKey?: string,
  ): Promise<ResolvedMedia> {
    let tokenForRedact: string | null = null;
    let dbSource = '';
    let resolvedSource = source;
    let allowFilePath = false;
    try {
      if (source.startsWith('file://')) {
        if (!instanceId) return failedMedia(kind, t('缺少实例信息，无法读取 file:// 资源'));
        const db = await this.db;
        const rows = await db.select<InstancesRow>('SELECT ws_url, access_token FROM instances WHERE id = $1', [
          instanceId,
        ]);
        const row = rows[0];
        if (!row) return failedMedia(kind, t('实例不存在，无法读取 file:// 资源'));
        const wsUrl = row.ws_url ?? '';
        if (isLocalWsHost(wsUrl)) {
          // 回环本机实例：直接读本地文件
          resolvedSource = source;
          allowFilePath = true;
          dbSource = '';
        } else {
          const token = await resolveStoredToken(db, this.secrets, instanceId, row.access_token);
          if (!token) {
            return failedMedia(kind, t('远端实例未配置访问令牌，无法读取 file:// 资源'));
          }
          tokenForRedact = token;
          const proxy = buildProxyUrl(wsUrl, token);
          if (!proxy) return failedMedia(kind, t('实例地址无效，无法构造媒体代理地址'));
          resolvedSource = proxy;
          allowFilePath = false;
          dbSource = proxySourceRedacted(wsUrl);
        }
      } else if (source.startsWith('base64://')) {
        resolvedSource = source;
        allowFilePath = false;
      } else {
        resolvedSource = source;
        allowFilePath = false;
      }

      const resolveArgs: Record<string, unknown> = {
        source: resolvedSource,
        kind,
        maxBytes: MAX_MEDIA_BYTES,
        allowFilePath,
      };
      if (progressKey) resolveArgs.progressKey = progressKey;
      const rawInfo = await this.invoke('media_resolve', resolveArgs);
      if (!isRecord(rawInfo) || rawInfo.status !== 'resolved' || typeof rawInfo.path !== 'string') {
        return failedMedia(kind, t('媒体解析失败'));
      }
      const info = rawInfo as unknown as MediaInfoResult;
      const mime = typeof info.mime === 'string' ? info.mime : '';
      if (!mime || !(isImageMime(mime) || isRecordMime(mime))) {
        return failedMedia(kind, t('无法识别的媒体格式'));
      }
      const hash = typeof info.hash === 'string' ? info.hash : '';
      const size = Number(info.size ?? 0);

      let localPath: string;
      if (source.startsWith('base64://')) {
        const payload = source.slice(9);
        localPath = `data:${mime};base64,${payload}`;
      } else {
        const base64 = await this.invoke('media_read_base64', { path: info.path });
        if (typeof base64 !== 'string' || base64.length === 0) {
          return failedMedia(kind, t('读取媒体缓存失败'));
        }
        localPath = `data:${mime};base64,${base64}`;
      }

      if (!dbSource) {
        if (source.startsWith('base64://')) {
          dbSource = `base64:${hash.slice(0, 12)}`;
        } else if (source.startsWith('http://') || source.startsWith('https://')) {
          try {
            dbSource = `http:${new URL(source).hostname}`;
          } catch {
            dbSource = 'http:******';
          }
        } else {
          dbSource = `file:${hash.slice(0, 12)}`;
        }
      }

      try {
        const db = await this.db;
        await db.execute(
          `INSERT INTO media_cache (hash, path, size, mime, source, fetched_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT(hash) DO UPDATE SET
             path = excluded.path, size = excluded.size, mime = excluded.mime,
             source = excluded.source, fetched_at = excluded.fetched_at`,
          [hash, info.path, size, mime, redactMediaText(dbSource, tokenForRedact), nowUnixSec()],
        );
      } catch (err) {
        console.warn('[media] 写入 media_cache 失败（不影响本次解析）', err);
      }

      return { status: 'resolved', kind, localPath, mime, size, hash, cachePath: info.path };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const message = redactMediaText(raw || t('媒体解析失败'), tokenForRedact);
      return failedMedia(kind, message);
    }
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
        progressKey: `${IMAGE_JOB_PROGRESS_PREFIX}${++imageJobSeq}`,
        neadsFull: false,
        thumInFlight: false,
        fullInFlight: false,
        subs: [],
      };
      this.jobs.set(key, job);
      this.jobsByProgressKey.set(job.progressKey, job);
      this.pruneJobs();
    }
    const sub: ImageSubscriber = {
      full: opts?.full === true,
      onStage: opts.onStage,
      ...(opts?.onProgress ? { onProgress: opts.onProgress } : {}),
      canceled: false,
      sentThumb: false,
      sentFull: false,
      sentFailed: false,
    };
    job.subs.push(sub);
    if (sub.full) job.neadsFull = true;
    if (sub.onProgress) this.ensureProgressListener();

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

  /** 回收已完成的图片任务（无订阅者优先）：释放解码结果占用的内存与 blob URL */
  private pruneJobs(): void {
    if (this.jobs.size <= MAX_IMAGE_JOBS) return;
    for (const [key, job] of this.jobs) {
      if (this.jobs.size <= MAX_IMAGE_JOBS) break;
      if (job.subs.length > 0) continue;
      if (job.phase !== 'done' && job.phase !== 'failed') continue;
      this.jobs.delete(key);
      this.jobsByProgressKey.delete(job.progressKey);
      for (const decoded of [job.thumb, job.full]) {
        if (decoded?.src?.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(decoded.src);
          } catch {
            // 忽略回收失败
          }
        }
      }
    }
  }

  private ensureProgressListener(): void {    if (this.progressListenerStarted) return;
    this.progressListenerStarted = true;
    const handler = (event: { payload: unknown }): void => this.handleProgressEvent(event.payload);
    const setup = async (): Promise<void> => {
      try {
        if (this.listenFn) {
          await this.listenFn(MEDIA_PROGRESS_EVENT, handler);
          return;
        }
        const eventApi = await import('@tauri-apps/api/event');
        await eventApi.listen<MediaProgressPayload>(MEDIA_PROGRESS_EVENT, (event) => {
          this.handleProgressEvent(event.payload);
        });
      } catch {
        // 测试/无事件运行时：没有进度事件也不影响图片加载
      }
    };
    void setup();
  }

  private handleProgressEvent(payload: unknown): void {
    if (!isRecord(payload)) return;
    const event = payload as unknown as MediaProgressPayload;
    const key = typeof event.key === 'string' ? event.key : '';
    if (!key) return;
    const job = this.jobsByProgressKey.get(key);
    if (!job) return;
    const rawDown = event.downloaded;
    const downloaded = typeof rawDown === 'number' ? rawDown : Number(rawDown ?? 0);
    const rawTotal = event.total;
    const total = typeof rawTotal === 'number' ? rawTotal : null;
    const progress: ImageLoadProgress = { downloaded, total };
    for (const sub of job.subs) {
      if (sub.canceled || !sub.onProgress) continue;
      try {
        sub.onProgress(progress);
      } catch {
        // 回调异常不影响其它订阅者
      }
    }
  }

  private invokeStage(sub: ImageSubscriber, event: ImageStageEvent): void {
    if (sub.canceled) return;
    try {
      sub.onStage(event);
    } catch {
      // 订阅者回调异常不影响其它订阅者/任务
    }
  }

  private deliverCachedStages(job: ImageJob, sub: ImageSubscriber): void {
    if (job.thumb) {
      sub.sentThumb = true;
      this.invokeStage(sub, { stage: 'thumb', src: job.thumb.src, width: job.thumb.width, height: job.thumb.height });
    }
    if (sub.full && job.full) {
      sub.sentFull = true;
      this.invokeStage(sub, { stage: 'full', src: job.full.src, width: job.full.width, height: job.full.height });
    }
  }

  private deliverThumbToSubs(job: ImageJob, thumb: DecodedImage): void {
    for (const sub of job.subs) {
      if (sub.canceled || sub.sentThumb) continue;
      sub.sentThumb = true;
      this.invokeStage(sub, { stage: 'thumb', src: thumb.src, width: thumb.width, height: thumb.height });
    }
  }

  private deliverFullToSubs(job: ImageJob, full: DecodedImage): void {
    for (const sub of job.subs) {
      if (!sub.full || sub.canceled || sub.sentFull) continue;
      sub.sentFull = true;
      this.invokeStage(sub, { stage: 'full', src: full.src, width: full.width, height: full.height });
    }
  }

  private deliverFailedToSub(job: ImageJob, sub: ImageSubscriber): void {
    if (sub.canceled || sub.sentFailed) return;
    sub.sentFailed = true;
    this.invokeStage(sub, {
      stage: 'failed',
      error: job.error ?? t('媒体解析失败'),
      retryable: job.retryable === true,
    });
  }

  private failImageJob(job: ImageJob, error: string, retryable: boolean): void {
    job.phase = 'failed';
    job.error = error;
    job.retryable = retryable;
    job.thumInFlight = false;
    job.fullInFlight = false;
    for (const sub of job.subs) this.deliverFailedToSub(job, sub);
  }

  private isRetryableFailure(source: string, instanceId: string | undefined, error: string): boolean {
    if (validateSource(source, instanceId)) return false;
    if (source.startsWith('file://')) {
      if (
        error.includes('实例不存在') ||
        error.includes('缺少实例信息') ||
        error.includes('未配置访问令牌') ||
        error.includes('实例地址无效')
      ) {
        return false;
      }
    }
    return true;
  }

  private resolveImageSource(source: string, instanceId: string | undefined, progressKey: string): Promise<ResolvedMedia> {
    const opts: ResolveMediaOptions = {
      kind: 'image',
      ...(instanceId ? { instanceId } : {}),
      progressKey,
    };
    const key = `${instanceId ?? ''}|${source}`;
    if (this.cache.has(key) || source.startsWith('base64://')) {
      return this.resolve(source, opts);
    }
    return queueLimitedImageTask(() => this.resolve(source, opts));
  }

  private startThumbLoad(job: ImageJob): void {
    if (job.thumInFlight || job.thumb) return;
    job.thumInFlight = true;
    job.error = undefined;
    job.retryable = undefined;
    this.ensureProgressListener();
    const run = async (): Promise<void> => {
      job.phase = 'loading';
      let resolved: ResolvedMedia;
      try {
        resolved = await this.resolveImageSource(job.source, job.instanceId, job.progressKey);
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        const message = raw || t('媒体解析失败');
        this.failImageJob(job, message, this.isRetryableFailure(job.source, job.instanceId, message));
        return;
      }
      if (resolved.status !== 'resolved' || !resolved.localPath) {
        const message = resolved.error ?? t('媒体解析失败');
        this.failImageJob(job, message, this.isRetryableFailure(job.source, job.instanceId, message));
        return;
      }
      job.dataUrl = resolved.localPath;
      job.phase = 'decoding';
      let decoded: DecodedImage;
      try {
        decoded = await this.decodeThumb(job.dataUrl, THUMBNAIL_MAX_EDGE);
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

  private startFullDecode(job: ImageJob): void {
    if (job.full || job.fullInFlight || !job.dataUrl) return;
    job.fullInFlight = true;
    job.phase = 'decoding';
    const dataUrl = job.dataUrl;
    const run = async (): Promise<void> => {
      let decoded: DecodedImage;
      try {
        decoded = await this.decodeFull(dataUrl);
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

  private retryImageJob(job: ImageJob): void {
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

  async readBase64(source: string, opts?: ResolveMediaOptions): Promise<MediaBase64> {
    const raw = typeof source === 'string' ? source.trim() : '';
    if (raw.startsWith('base64://')) {
      const payload = raw.slice(9);
      if (payload.replace(/\s/g, '').length === 0) throw new Error(t('媒体数据格式无效'));
      const head = base64DecodeHead(payload, 32);
      const sniffer = sniffMime(head);
      return {
        base64: payload,
        ...(sniffer ? { mime: sniffer.mime } : {}),
        size: base64ByteLength(payload),
      };
    }
    const kind: MediaKind = opts?.kind ?? 'image';
    const resolved = await this.resolve(raw, { ...(opts ?? {}), kind });
    if (resolved.status !== 'resolved' || !resolved.localPath) {
      throw new Error(resolved.error ?? t('媒体解析失败'));
    }
    const local = resolved.localPath;
    const idx = local.indexOf(',');
    const head = idx >= 0 ? local.slice(0, idx) : '';
    if (idx < 0 || !head.includes(';base64')) {
      throw new Error(t('读取媒体缓存失败'));
    }
    return {
      base64: local.slice(idx + 1),
      ...(resolved.mime ? { mime: resolved.mime } : {}),
      ...(resolved.size !== undefined ? { size: resolved.size } : {}),
    };
  }

  /** 读取缓存目录内文件为 base64（get_image 按 media_cache.path 命中时用） */
  async readCacheBase64(path: string): Promise<string> {
    const base64 = await this.invoke('media_read_base64', { path });
    if (typeof base64 !== 'string') throw new Error(t('读取媒体缓存失败'));
    return base64;
  }

  /**
   * 读取用户拖入的本地文件（Rust `media_read_local_file`）：
   * 绝对路径 + 常规文件 + 大小上限校验在 Rust 侧完成；魔数分类 image/record/file 后返回 base64。
   */
  async readLocalFile(path: string, opts?: { maxBytes?: number }): Promise<LocalDroppedFile> {
    const raw = typeof path === 'string' ? path.trim() : '';
    if (!raw) throw new Error(t('文件路径不能为空'));
    const args: Record<string, unknown> = { path: raw };
    if (opts?.maxBytes && opts.maxBytes > 0) args.maxBytes = opts.maxBytes;
    let info: unknown;
    try {
      info = await this.invoke('media_read_local_file', args);
    } catch (err) {
      const raw = redactMediaText(err instanceof Error ? err.message : String(err));
      if (raw.includes('超过上限')) throw new Error(t('文件不能超过 1.5MB'));
      if (raw.includes('不能发送文件夹')) throw new Error(t('不能发送文件夹'));
      if (raw.includes('本地文件不存在')) throw new Error(t('本地文件不存在'));
      throw new Error(raw || t('读取本地文件失败'));
    }
    if (
      !isRecord(info) ||
      typeof info.base64 !== 'string' ||
      info.base64.length === 0 ||
      typeof info.mime !== 'string'
    ) {
      throw new Error(t('读取本地文件失败'));
    }
    const kindRaw = typeof info.kind === 'string' ? info.kind : 'file';
    const kind: LocalDroppedFile['kind'] =
      kindRaw === 'image' || kindRaw === 'record' ? kindRaw : 'file';
    return {
      kind,
      mime: info.mime,
      size: Number(info.size ?? 0),
      fileName: typeof info.fileName === 'string' ? info.fileName : '',
      base64: info.base64,
    };
  }

  /**
   * 拖出保存：resolve（命中内存缓存，不重复下载）→ 复制缓存文件为展示文件名的导出副本
   * （Rust `media_export_copy`，限定缓存目录内）→ 返回绝对路径供系统拖放。
   */
  async exportMediaCopy(source: string, opts?: ExportMediaOptions): Promise<ExportedMedia> {
    const raw = typeof source === 'string' ? source.trim() : '';
    if (!raw) throw new Error(t('不支持的媒体来源'));
    const kind = opts?.kind ?? 'image';
    const resolved = await this.resolve(raw, {
      kind,
      ...(opts?.instanceId ? { instanceId: opts.instanceId } : {}),
    });
    if (resolved.status !== 'resolved' || !resolved.cachePath) {
      throw new Error(redactMediaText(resolved.error ?? t('媒体解析失败')));
    }
    const fileName = mediaExportFileName({
      source: raw,
      kind,
      ...(opts?.fileName ? { fileName: opts.fileName } : {}),
      ...(resolved.hash ? { hash: resolved.hash } : {}),
      ...(resolved.mime ? { mime: resolved.mime } : {}),
    });
    const rawExport = await this.invoke('media_export_copy', {
      srcPath: resolved.cachePath,
      fileName,
    });
    if (!isRecord(rawExport) || typeof rawExport.path !== 'string' || rawExport.path.length === 0) {
      throw new Error(t('导出媒体文件失败'));
    }
    return {
      path: rawExport.path,
      fileName: typeof rawExport.fileName === 'string' && rawExport.fileName ? rawExport.fileName : fileName,
    };
  }

  /**
   * 另存为：resolve（命中内存缓存，不重复下载）→ 把缓存文件复制到用户经系统保存对话框
   * 选定的绝对目标路径（Rust `media_save_copy`，源限定缓存目录内）；缓存原件保留。
   */
  async saveMediaCopy(source: string, opts: SaveMediaOptions): Promise<ExportedMedia> {
    const raw = typeof source === 'string' ? source.trim() : '';
    if (!raw) throw new Error(t('不支持的媒体来源'));
    const destPath = typeof opts?.destPath === 'string' ? opts.destPath.trim() : '';
    if (!destPath) throw new Error(t('保存路径不能为空'));
    const kind = opts?.kind ?? 'image';
    const resolved = await this.resolve(raw, {
      kind,
      ...(opts?.instanceId ? { instanceId: opts.instanceId } : {}),
    });
    if (resolved.status !== 'resolved' || !resolved.cachePath) {
      throw new Error(redactMediaText(resolved.error ?? t('媒体解析失败')));
    }
    const fallbackName = mediaExportFileName({
      source: raw,
      kind,
      ...(opts?.fileName ? { fileName: opts.fileName } : {}),
      ...(resolved.hash ? { hash: resolved.hash } : {}),
      ...(resolved.mime ? { mime: resolved.mime } : {}),
    });
    let rawExport: unknown;
    try {
      rawExport = await this.invoke('media_save_copy', {
        srcPath: resolved.cachePath,
        destPath,
      });
    } catch (err) {
      throw new Error(redactMediaText(err instanceof Error ? err.message : String(err)));
    }
    if (!isRecord(rawExport) || typeof rawExport.path !== 'string' || rawExport.path.length === 0) {
      throw new Error(t('保存文件失败'));
    }
    return {
      path: rawExport.path,
      fileName: typeof rawExport.fileName === 'string' && rawExport.fileName ? rawExport.fileName : fallbackName,
    };
  }

  async clearCache(): Promise<void> {
    try {
      await this.invoke('media_clear_cache', {});
    } catch (err) {
      console.warn('[media] 清空媒体缓存目录失败', err);
    }
    try {
      const db = await this.db;
      await db.execute('DELETE FROM media_cache');
    } catch (err) {
      console.warn('[media] 清空 media_cache 表失败', err);
    }
    this.cache.clear();
    for (const job of this.jobs.values()) {
      for (const decoded of [job.thumb, job.full]) {
        if (decoded?.src?.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(decoded.src);
          } catch {
            // 忽略回收失败
          }
        }
      }
    }
    this.jobs.clear();
    this.jobsByProgressKey.clear();
  }
}
