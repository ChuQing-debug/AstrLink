/**
 * IMediaService：媒体统一解析层（SPEC §4.4 / D10）——本阶段仅立接口桩，M2 实现。
 * 三源支持：http(s):// / base64:// / file://（远端 file 经 AstrBot HTTP 代理下载）；
 * 全部落本地内容寻址缓存；非白名单协议来源直接失败占位。
 */

/** 媒体用途分类 */
export type MediaKind = 'image' | 'record' | 'avatar' | 'other';

/** 解析结果：失败时 error 必有值，渲染层按失败占位处理（SPEC §6） */
export interface ResolvedMedia {
  status: 'resolved' | 'failed';
  /** 媒体用途（渲染器选择占位样式用） */
  kind: MediaKind;
  /** 解析后的本地可访问路径/对象 URL（M2 产出） */
  localPath?: string;
  /** MIME 类型（M2 产出） */
  mime?: string;
  /** 失败原因（中文，面向 UI 提示） */
  error?: string;
}

/** 媒体服务接口（M2 实现；Mock 返回失败占位） */
export interface IMediaService {
  /** 解析段中的媒体来源（url/base64/file）为可渲染的本地资源 */
  resolve(source: string): Promise<ResolvedMedia>;
}
