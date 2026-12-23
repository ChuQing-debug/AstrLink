/**
 * 拖出保存文件名推导与净化（纯函数，不依赖 Tauri/Rust）：
 * - 优先用户给出的 fileName（去目录、非法字符替换为 _、超长保留扩展名）；
 * - 无 fileName 时按来源 URL/路径尾段取名；base64 源回落 `<kind>-<hash 前 8 位>.<ext>`；
 * - 扩展名缺省时按 MIME 推断（图片 png/jpg/webp/gif/avif；音频 mp3/wav/silk）。
 * 与 Rust `sanitize_export_file_name` 同口径（Rust 侧再兜底净化一次）。
 */

/** MIME → 扩展名（与 media-sniff / Rust ext_for_mime 对齐） */
const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/silk': 'silk',
  'audio/mpeg': 'mp3',
};

/** 导出文件名最大字符数（与 Rust 侧一致） */
const MAX_EXPORT_NAME_CHARS = 120;

/** 按 MIME 推断扩展名（未知回落 bin） */
export function extensionForMime(mime: string | undefined | null): string {
  if (!mime) return 'bin';
  return EXT_BY_MIME[mime.toLowerCase()] ?? 'bin';
}

/** 从文件名/URL 尾段提取扩展名（1-8 位 ASCII 字母数字；否则 null） */
export function extensionFromName(name: string): string | null {
  const base = name.trim().replace(/[/\\]+$/g, '');
  const tail = base.split(/[/\\]/).pop() ?? '';
  const dot = tail.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = tail.slice(dot + 1).trim();
  if (!/^[A-Za-z0-9]{1,8}$/.test(ext)) return null;
  return ext.toLowerCase();
}

/** 净化文件名：去目录、替换 Windows 非法字符/控制字符、去首尾空格与点、超长截断保留扩展名 */
export function sanitizeExportFileName(raw: string): string {
  const base = (raw.split(/[/\\]/).pop() ?? '').trim();
  let cleaned = '';
  for (const ch of base) {
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f<>:"/\\|?*]/.test(ch)) cleaned += '_';
    else cleaned += ch;
  }
  let trimmed = cleaned.replace(/^[ .]+|[ .]+$/g, '');
  if (!trimmed) return 'file';
  if (isWindowsReservedName(trimmed)) trimmed = `_${trimmed}`;
  const chars = Array.from(trimmed);
  if (chars.length <= MAX_EXPORT_NAME_CHARS) return trimmed;
  const dot = trimmed.lastIndexOf('.');
  if (dot > 0) {
    const extChars = Array.from(trimmed.slice(dot)).slice(0, 17);
    const headChars = chars.slice(0, Math.max(1, MAX_EXPORT_NAME_CHARS - extChars.length));
    const head = headChars.join('').replace(/[ .]+$/g, '');
    if (head) return `${head}${extChars.join('')}`;
  }
  return chars.slice(0, MAX_EXPORT_NAME_CHARS).join('');
}

/** Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9；按扩展名前主名判定） */
function isWindowsReservedName(name: string): boolean {
  const stem = (name.split('.')[0] ?? '').trim().toUpperCase();
  if (['CON', 'PRN', 'AUX', 'NUL'].includes(stem)) return true;
  return /^(COM|LPT)[1-9]$/.test(stem);
}

/** 各 MIME 允许保留的既有扩展名（其余扩展名一律改写为真实 MIME 对应的规范扩展名，防伪造 .html/.exe 等） */
const ALLOWED_EXT_BY_MIME: Record<string, readonly string[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'image/avif': ['avif'],
  'audio/mp3': ['mp3'],
  'audio/mpeg': ['mp3'],
  'audio/wav': ['wav'],
  'audio/silk': ['silk'],
};

/** 确保文件名带扩展名（可信来源：已有扩展名保留，缺省按 MIME 补） */
function ensureExtension(name: string, mime: string | undefined): string {
  if (extensionFromName(name)) return name;
  return `${name}.${extensionForMime(mime)}`;
}

/** 消息段 file_name 来自对端不可信输入：MIME 已知时替换为白名单内扩展名（防伪造 .html/.exe） */
function ensureExtensionForHint(name: string, mime: string | undefined): string {
  const existing = extensionFromName(name);
  if (!mime) return ensureExtension(name, mime);
  const normalizedMime = mime.toLowerCase();
  const allowed = ALLOWED_EXT_BY_MIME[normalizedMime];
  const canonical = extensionForMime(normalizedMime);
  if (existing) {
    if (allowed && allowed.includes(existing)) return name;
    const base = name.slice(0, name.length - existing.length - 1).replace(/[ .]+$/g, '');
    return `${base || 'file'}.${canonical}`;
  }
  return `${name}.${canonical}`;
}

export interface ExportNameOptions {
  /** 媒体来源（http(s):// / file:// / base64://） */
  source: string;
  kind: 'image' | 'record';
  /** 消息段携带的展示文件名（可选） */
  fileName?: string;
  /** 内容摘要（base64 源默认名用） */
  hash?: string;
  /** 探测到的 MIME（缺扩展名时推断用） */
  mime?: string;
}

/** 推导拖出保存的目标文件名（净化后） */
export function mediaExportFileName(opts: ExportNameOptions): string {
  const hinted = opts.fileName?.trim();
  if (hinted) {
    return sanitizeExportFileName(ensureExtensionForHint(sanitizeExportFileName(hinted), opts.mime));
  }
  const source = opts.source?.trim() ?? '';
  if (source.startsWith('http://') || source.startsWith('https://')) {
    try {
      const url = new URL(source);
      const base = decodeURIComponent(url.pathname.split('/').pop() ?? '');
      if (base && base !== '.' && base !== '..') {
        return sanitizeExportFileName(ensureExtension(sanitizeExportFileName(base), opts.mime));
      }
    } catch {
      // URL 畸形：走默认名
    }
  } else if (source.startsWith('file://')) {
    const withoutPrefix = source.slice('file://'.length);
    try {
      const base = decodeURIComponent(withoutPrefix.split(/[/\\]/).pop() ?? '');
      if (base) return sanitizeExportFileName(ensureExtension(sanitizeExportFileName(base), opts.mime));
    } catch {
      // 百分号编码畸形：走默认名
    }
  }
  const prefix = opts.kind === 'record' ? 'voice' : 'image';
  const short = (opts.hash ?? '').slice(0, 8) || 'file';
  return `${prefix}-${short}.${extensionForMime(opts.mime)}`;
}
