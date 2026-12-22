/**
 * 动态媒体 data URL 解析缓存（仅经 `getServices().dynamic.resolveMedia`）。
 * - 同一 mediaId 并发/重复渲染只发一次解析请求（Promise 缓存）；
 * - 失败时移除缓存，允许重试；
 * - 重置应用时调用 clearFeedMediaCache 清理。
 */
import { getServices } from '@/services';

const cache = new Map<string, Promise<string>>();

export function loadFeedMediaDataUrl(mediaId: string): Promise<string> {
  const existing = cache.get(mediaId);
  if (existing) return existing;
  const pending = getServices()
    .dynamic
    .resolveMedia(mediaId)
    .then((res) => res.dataUrl)
    .catch((err: unknown) => {
      cache.delete(mediaId);
      throw err;
    });
  cache.set(mediaId, pending);
  return pending;
}

export function clearFeedMediaCache(): void {
  cache.clear();
}
