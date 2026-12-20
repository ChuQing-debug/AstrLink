/**
 * 媒体嗅探与 base64 小工具（纯函数，无副作用）：
 * 与 Rust `src-tauri/src/media.rs` 的魔数嗅探口径对齐（Mock 适配器 + 渲染层共用）。
 * 支持：PNG/JPG/GIF/WebP/AVIF 位图与 MP3/WAV/silk 音频。
 */

/** MIME 白名单（与 src/lib/image-file.ts 的位图白名单同口径） */
export const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
/** 音频白名单（silk 需在渲染前解码为 WAV） */
export const RECORD_MIMES = new Set(['audio/mp3', 'audio/wav', 'audio/silk']);

/** 单字符 base64 值（非法返回 -1） */
function base64Value(code: number): number {
  if (code >= 65 && code <= 90) return code - 65; // A-Z
  if (code >= 97 && code <= 122) return code - 97 + 26; // a-z
  if (code >= 48 && code <= 57) return code - 48 + 52; // 0-9
  if (code === 43) return 62; // +
  if (code === 47) return 63; // /
  return -1;
}

/** base64 字符（索引 0..63） */
function base64Char(value: number): string {
  const v = ((value % 64) + 64) % 64;
  if (v < 26) return String.fromCharCode(65 + v);
  if (v < 52) return String.fromCharCode(97 + (v - 26));
  if (v < 62) return String.fromCharCode(48 + (v - 52));
  return v === 62 ? '+' : '/';
}

/** 清理 base64 文本（去空白） */
function cleanBase64(base64: string): string {
  return base64.replace(/\s/g, '');
}

/** base64 → 字节数组（容忍缺失 padding；非法字符止步） */
export function base64Decode(base64: string): number[] {
  const clean = cleanBase64(base64);
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    if (code === 61) break; // '='
    const value = base64Value(code);
    if (value < 0) break;
    acc = (acc << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return out;
}

/** 解前 n 字节（容忍缺 padding；纯 JS 循环，避免大串全量解码） */
export function base64DecodeHead(base64: string, n = 32): number[] {
  const clean = cleanBase64(base64);
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < clean.length && out.length < n; i += 1) {
    const code = clean.charCodeAt(i);
    if (code === 61) break;
    const value = base64Value(code);
    if (value < 0) break;
    acc = (acc << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return out;
}

/** 字节数组 → 标准 base64（带 padding，无换行） */
export function base64Encode(bytes: number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] & 0xff;
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] & 0xff : 0;
    const b2 = has2 ? bytes[i + 2] & 0xff : 0;
    out += base64Char(b0 >> 2);
    out += base64Char(((b0 & 0x03) << 4) | (b1 >> 4));
    out += has1 ? base64Char(((b1 & 0x0f) << 2) | (b2 >> 6)) : '=';
    out += has2 ? base64Char(b2 & 0x3f) : '=';
  }
  return out;
}

/** 估算 base64 解码字节数（用于 size 字段） */
export function base64ByteLength(base64: string): number {
  const clean = cleanBase64(base64);
  if (clean.length === 0) return 0;
  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;
  const body = clean.length - padding;
  return Math.max(0, Math.floor((body * 6) / 8));
}

/** 字节数组在 offset 处是否匹配 ASCII 文本 */
function matchAscii(bytes: number[], offset: number, text: string): boolean {
  if (offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/** 嗅探前 32 字节魔数 → MIME/ext（与 Rust media.rs 对齐；未知返回 null） */
export function sniffMime(bytesHead: number[]): { mime: string; ext: string } | null {
  const b = bytesHead;
  if (b.length >= 4 && b[0] === 0x89 && matchAscii(b, 1, 'PNG')) return { mime: 'image/png', ext: 'png' };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b.length >= 4 && matchAscii(b, 0, 'GIF8')) return { mime: 'image/gif', ext: 'gif' };
  if (b.length >= 12 && matchAscii(b, 0, 'RIFF')) {
    if (matchAscii(b, 8, 'WEBP')) return { mime: 'image/webp', ext: 'webp' };
    if (matchAscii(b, 8, 'WAVE')) return { mime: 'audio/wav', ext: 'wav' };
  }
  if (
    b.length >= 12 &&
    matchAscii(b, 4, 'ftyp') &&
    (matchAscii(b, 8, 'avif') || matchAscii(b, 8, 'avis'))
  ) {
    return { mime: 'image/avif', ext: 'avif' };
  }
  if (b.length >= 3 && matchAscii(b, 0, 'ID3')) return { mime: 'audio/mp3', ext: 'mp3' };
  // MP3 帧同步字（11 位全 1）；排除 ADTS AAC（0xFFF1 一类，AstrBot 同样区分口径）
  if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0) {
    if ((b[1] & 0xf6) === 0xf0) return null;
    return { mime: 'audio/mp3', ext: 'mp3' };
  }
  // silk：#!SILK 位于首字节（或可选控制字节 0x02/0x03 之后）
  if (b.length >= 7 && (b[0] === 0x02 || b[0] === 0x03) && matchAscii(b, 1, '#!SILK')) {
    return { mime: 'audio/silk', ext: 'silk' };
  }
  if (b.length >= 6 && matchAscii(b, 0, '#!SILK')) return { mime: 'audio/silk', ext: 'silk' };
  return null;
}

/** 是否位图白名单 MIME */
export function isImageMime(mime: string | undefined | null): boolean {
  return typeof mime === 'string' && IMAGE_MIMES.has(mime);
}

/** 是否音频白名单 MIME */
export function isRecordMime(mime: string | undefined | null): boolean {
  return typeof mime === 'string' && RECORD_MIMES.has(mime);
}

/** MIME + base64 → data URL */
export function base64DataUrl(mime: string, base64: string): string {
  return `data:${mime};base64,${base64}`;
}

/** data URL → base64 payload（非 base64 data URL 返回 null） */
export function payloadFromDataUrl(dataUrl: string | undefined | null): string | null {
  if (typeof dataUrl !== 'string') return null;
  if (!dataUrl.startsWith('data:')) return null;
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const head = dataUrl.slice(0, comma);
  if (!head.includes(';base64')) return null;
  return dataUrl.slice(comma + 1);
}
