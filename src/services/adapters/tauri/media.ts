/**
 * TauriMediaService：媒体统一解析层占位实现（IMediaService，M2 接入真实实现）。
 * M2 交付 http(s):// / base64:// / file:// 三源解析 + 内容寻址缓存（SPEC §4.4 / D10）；
 * 当前一律返回失败占位，渲染层按失败路径处理。
 */

import type { IMediaService, MediaKind, ResolvedMedia } from '@/services/media';

/** 推断媒体用途（渲染层选择占位样式用） */
function inferKind(source: string): MediaKind {
  if (source.startsWith('http://') || source.startsWith('https://') || source.startsWith('base64://') || source.startsWith('file://')) {
    return 'image';
  }
  return 'other';
}

export class TauriMediaService implements IMediaService {
  async resolve(source: string): Promise<ResolvedMedia> {
    return {
      status: 'failed',
      kind: inferKind(source),
      error: '媒体解析层将在 M2 里程碑实现（http/base64/file 三源 + 内容寻址缓存）',
    };
  }
}
