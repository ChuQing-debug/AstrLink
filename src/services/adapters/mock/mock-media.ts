/**
 * MockMediaService：媒体解析占位实现（M2 接入统一解析层：三源 + 内容寻址缓存，SPEC §4.4）。
 */
import type { IMediaService, ResolvedMedia } from '@/services/media';

/** 推断媒体用途（供渲染层选择占位样式） */
function inferKind(source: string): ResolvedMedia['kind'] {
  if (source.startsWith('http') || source.startsWith('base64://') || source.startsWith('file://')) return 'image';
  return 'other';
}

/** Mock 媒体服务：一律返回失败占位，渲染层按失败路径处理 */
export class MockMediaService implements IMediaService {
  async resolve(source: string): Promise<ResolvedMedia> {
    return {
      status: 'failed',
      kind: inferKind(source),
      error: 'mock 占位：媒体解析层在 M2 实现（http/base64/file 三源 + 内容寻址缓存）',
    };
  }
}
