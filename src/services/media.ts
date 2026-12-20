/**
 * IMediaService：媒体统一解析层（内部规格 §4.4 / D10）。
 * 三源支持：http(s):// / base64:// / file://（远端 file 经 AstrBot HTTP 代理下载）；
 * 全部落本地内容寻址缓存（应用缓存目录，不写入用户数据根）；非法来源直接失败占位。
 */

/** 媒体用途分类 */
export type MediaKind = 'image' | 'record' | 'avatar' | 'other';

/** 解析选项 */
export interface ResolveMediaOptions {
  /** 用途（缺省 image；avatar 按位图处理） */
  kind?: MediaKind;
  /** 实例 id（file:// 解析实例配置/代理地址/令牌用） */
  instanceId?: string;
}

/** 解析结果：失败时 error 必有值，渲染层按失败占位处理（内部规格 §6） */
export interface ResolvedMedia {
  status: 'resolved' | 'failed';
  /** 媒体用途（渲染器选择占位样式用） */
  kind: MediaKind;
  /** 可渲染 src：data:<mime>;base64,<base64>（tauri/mock 统一走 data URL） */
  localPath?: string;
  /** 探测到的 MIME 类型 */
  mime?: string;
  /** 字节数 */
  size?: number;
  /** 内容摘要（缓存键；mock 可缺省） */
  hash?: string;
  /** 失败原因（中文，面向 UI 提示；不含令牌/原始代理 URL） */
  error?: string;
}

/** 取源字节的 base64 结果（图片发送/引用回查/语音解码共用） */
export interface MediaBase64 {
  base64: string;
  mime?: string;
  size?: number;
}

/** 媒体服务接口（Mock 与 Tauri 双实现） */
export interface IMediaService {
  /** 三源：http(s)://、base64://、file://（file 依赖 opts.instanceId 的实例配置）→ 缓存 + 可渲染 data URL */
  resolve(source: string, opts?: ResolveMediaOptions): Promise<ResolvedMedia>;
  /** 取源字节的 base64（受 1.5MiB/10MiB 限制）；失败抛 Error */
  readBase64(source: string, opts?: ResolveMediaOptions): Promise<MediaBase64>;
  /** 清空内容寻址缓存（文件 + media_cache 表） */
  clearCache(): Promise<void>;
}
