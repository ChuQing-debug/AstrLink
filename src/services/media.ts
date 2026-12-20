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
  /** 下载进度事件键（图片渐进加载路径传入；旧调用可缺省） */
  progressKey?: string;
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
  /** 内容寻址缓存文件绝对路径（仅 Tauri 适配器；拖出保存复制导出副本用） */
  cachePath?: string;
}

/** 取源字节的 base64 结果（图片发送/引用回查/语音解码共用） */
export interface MediaBase64 {
  base64: string;
  mime?: string;
  size?: number;
}

/** 用户拖入/选择的本地文件读取结果（kind=file 表示图片/音频之外的普通文件） */
export interface LocalDroppedFile {
  kind: 'image' | 'record' | 'file';
  mime: string;
  size: number;
  fileName: string;
  base64: string;
}

/** 拖出保存的导出结果（缓存目录 exports/ 下的副本，绝对路径交给系统拖放） */
export interface ExportedMedia {
  path: string;
  fileName: string;
}

/** 拖出保存选项 */
export interface ExportMediaOptions {
  /** 用途（缺省 image；record 表示音频） */
  kind?: 'image' | 'record';
  /** file:// 解析上下文 */
  instanceId?: string;
  /** 消息段展示文件名（缺省按来源/内容摘要推导） */
  fileName?: string;
}

/** 另存为选项（与拖出保存同源解析，目标路径由系统保存对话框选择） */
export interface SaveMediaOptions extends ExportMediaOptions {
  /** 用户经保存对话框选定的绝对目标路径（含文件名） */
  destPath: string;
}

/** 图片加载阶段：thumb=略缩图就绪；full=原图就绪；failed=失败 */
export type ImageLoadStage = 'thumb' | 'full' | 'failed';

/** 图片阶段事件（failed 时 error/retryable 有值；thumb/full 时 src 必有） */
export interface ImageStageEvent {
  stage: ImageLoadStage;
  /** 可渲染 src（data: 或 blob: URL）；thumb/full 阶段必有 */
  src?: string;
  /** 图片像素尺寸（尽量填；缺省 0/省略） */
  width?: number;
  height?: number;
  /** 失败原因（中文，面向 UI，不含令牌） */
  error?: string;
  /** 是否值得重试（来源非法/实例缺失/不支持前缀 = false；下载/读取/解码失败 = true） */
  retryable?: boolean;
}

/** 图片下载进度（total 未知时 null） */
export interface ImageLoadProgress {
  downloaded: number;
  total: number | null;
}

/** 图片渐进加载选项 */
export interface ImageLoadOptions {
  /** file:// 解析上下文 */
  instanceId?: string;
  /** 是否需要原图：false/缺省=只要略缩图（列表气泡）；true=继续解原图（查看器） */
  full?: boolean;
  /** 阶段回调（可能多次：thumb → full；或 failed 一次） */
  onStage: (event: ImageStageEvent) => void;
  /** 下载进度（可选） */
  onProgress?: (progress: ImageLoadProgress) => void;
}

/** 图片渐进加载句柄 */
export interface ImageLoadHandle {
  /** 失败后重试（非 failed 状态下调用无效果；断点续传由下载层自动完成） */
  retry: () => void;
  /** 取消本订阅（在飞下载/解码可继续完成并进缓存，供他处复用） */
  cancel: () => void;
}

/** 媒体服务接口（Mock 与 Tauri 双实现） */
export interface IMediaService {
  /** 三源：http(s)://、base64://、file://（file 依赖 opts.instanceId 的实例配置）→ 缓存 + 可渲染 data URL */
  resolve(source: string, opts?: ResolveMediaOptions): Promise<ResolvedMedia>;
  /** 取源字节的 base64（受 1.5MiB/10MiB 限制）；失败抛 Error */
  readBase64(source: string, opts?: ResolveMediaOptions): Promise<MediaBase64>;
  /** 清空内容寻址缓存（文件 + media_cache 表） */
  clearCache(): Promise<void>;
  /** 图片渐进加载（单飞/缓存/并发限流/失败重试由适配器实现） */
  openImage(source: string, opts: ImageLoadOptions): ImageLoadHandle;
  /** 读取用户拖入的本地文件（绝对路径；Tauri 走 Rust 命令，Mock 不支持） */
  readLocalFile(path: string, opts?: { maxBytes?: number }): Promise<LocalDroppedFile>;
  /** 拖出保存：把媒体复制为展示文件名的导出副本并返回绝对路径（仅 Tauri 支持） */
  exportMediaCopy(source: string, opts?: ExportMediaOptions): Promise<ExportedMedia>;
  /** 另存为：把媒体复制到用户选定的绝对目标路径并返回落盘信息（仅 Tauri 支持） */
  saveMediaCopy(source: string, opts: SaveMediaOptions): Promise<ExportedMedia>;
}
