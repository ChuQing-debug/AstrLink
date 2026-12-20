/**
 * TauriMediaService：媒体统一解析层真实实现（IMediaService，D10 / D13）。
 * - 三源：http(s):// / base64:// / file://（回环实例直读本地；远端实例经
 *   `http(s)://<ws host:port>/api/file/<accessToken>` 代理下载）；
 * - 实际字节读写/缓存落盘在 Rust 薄壳 `media_resolve` / `media_read_base64` /
 *   `media_clear_cache`（src-tauri/src/media.rs）；本层负责实例令牌解析、代理 URL 构造、
 *   内容脱敏、内存单飞缓存与 media_cache 表登记；
 * - 令牌永不出现在日志/错误文本/media_cache.source（统一脱敏）。
 */

import { invoke } from '@tauri-apps/api/core';

import { t } from '@/lib/i18n';
import { base64DecodeHead, base64ByteLength, sniffMime, isImageMime, isRecordMime } from '@/lib/media-sniff';
import type { IMediaService, MediaBase64, MediaKind, ResolveMediaOptions, ResolvedMedia } from '@/services/media';
import { isLocalWsHost, nowUnixSec } from '@/services/utils';
import type { SqlDriver } from './db';
import { resolveStoredToken, type SecretStore } from './secrets';

/** Tauri IPC 调用面（测试可注入替换） */
export type MediaInvoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

/** 媒体请求大小上限（接收上限：图片/头像/语音均 10 MiB） */
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 默认 IPC 实现（缺省走 @tauri-apps/api/core 的 invoke） */
const defaultMediaInvoke: MediaInvoke = (cmd, args) => invoke<unknown>(cmd, args);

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
  /** 内存单飞/命中缓存（key = `${instanceId ?? ''}|${source}`） */
  private readonly cache = new Map<string, Promise<ResolvedMedia>>();

  constructor(deps: { db: Promise<SqlDriver>; secrets: SecretStore; invoke?: MediaInvoke }) {
    this.db = deps.db;
    this.secrets = deps.secrets;
    this.invoke = deps.invoke ?? defaultMediaInvoke;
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
    const pending = this.resolveUncached(raw, kind, instanceId);
    this.cache.set(key, pending);
    const result = await pending;
    if (result.status !== 'resolved' && this.cache.get(key) === pending) this.cache.delete(key);
    return result;
  }

  private async resolveUncached(source: string, kind: MediaKind, instanceId?: string): Promise<ResolvedMedia> {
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

      const rawInfo = await this.invoke('media_resolve', {
        source: resolvedSource,
        kind,
        maxBytes: MAX_MEDIA_BYTES,
        allowFilePath,
      });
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

      return { status: 'resolved', kind, localPath, mime, size, hash };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const message = redactMediaText(raw || t('媒体解析失败'), tokenForRedact);
      return failedMedia(kind, message);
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
  }
}
