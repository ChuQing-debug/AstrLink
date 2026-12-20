/**
 * 拖出保存文件名推导与净化纯函数单测（与 Rust sanitize_export_file_name 同口径）。
 */
import { describe, expect, it } from 'vitest';

import {
  extensionForMime,
  extensionFromName,
  mediaExportFileName,
  sanitizeExportFileName,
} from '@/lib/media-export';

describe('media-export：扩展名推断与文件名净化', () => {
  it('extensionForMime：图片/音频白名单映射，未知回落 bin', () => {
    expect(extensionForMime('image/png')).toBe('png');
    expect(extensionForMime('image/jpeg')).toBe('jpg');
    expect(extensionForMime('image/webp')).toBe('webp');
    expect(extensionForMime('image/gif')).toBe('gif');
    expect(extensionForMime('image/avif')).toBe('avif');
    expect(extensionForMime('audio/mp3')).toBe('mp3');
    expect(extensionForMime('audio/mpeg')).toBe('mp3');
    expect(extensionForMime('audio/wav')).toBe('wav');
    expect(extensionForMime('audio/silk')).toBe('silk');
    expect(extensionForMime('application/octet-stream')).toBe('bin');
    expect(extensionForMime(undefined)).toBe('bin');
  });

  it('extensionFromName：1-8 位 ASCII 字母数字扩展名，否则 null', () => {
    expect(extensionFromName('a.PNG')).toBe('png');
    expect(extensionFromName('C:/dir/a.tar.gz')).toBe('gz');
    expect(extensionFromName('noext')).toBeNull();
    expect(extensionFromName('.hidden')).toBeNull();
    expect(extensionFromName('a.bad-ext')).toBeNull();
    expect(extensionFromName('a.')).toBeNull();
    expect(extensionFromName('a.verylongext')).toBeNull();
  });

  it('sanitizeExportFileName：去目录、替换 Windows 非法字符、去首尾空格点、超长保留扩展名', () => {
    expect(sanitizeExportFileName('a/b\\c:d*e?.png')).toBe('c_d_e_.png');
    expect(sanitizeExportFileName('  ..  ')).toBe('file');
    expect(sanitizeExportFileName('')).toBe('file');
    expect(sanitizeExportFileName('报告.pdf')).toBe('报告.pdf');
    expect(sanitizeExportFileName('C:\\Users\\me\\photo.jpg')).toBe('photo.jpg');
    expect(sanitizeExportFileName('  name  ')).toBe('name');
    const long = `${'a'.repeat(200)}.png`;
    const sanitized = sanitizeExportFileName(long);
    expect(sanitized.endsWith('.png')).toBe(true);
    expect(sanitized.length).toBeLessThanOrEqual(120);
    // 控制字符替换为 _
    expect(sanitizeExportFileName('a\u0000b\u001fc.png')).toBe('a_b_c.png');
    // Windows 保留设备名避让
    expect(sanitizeExportFileName('CON.png')).toBe('_CON.png');
    expect(sanitizeExportFileName('com1')).toBe('_com1');
    expect(sanitizeExportFileName('console.txt')).toBe('console.txt');
  });

  it('mediaExportFileName：优先 fileName 并补扩展名；其次 URL/file 尾段；base64 源回落 image-<hash>', () => {
    expect(
      mediaExportFileName({ source: 'base64://AAA', kind: 'image', fileName: '我的图', mime: 'image/png' }),
    ).toBe('我的图.png');
    expect(
      mediaExportFileName({ source: 'base64://AAA', kind: 'record', fileName: 'voice.MP3', mime: 'audio/mp3' }),
    ).toBe('voice.MP3');
    expect(
      mediaExportFileName({
        source: 'https://cdn.example.com/a/b%E5%9B%BE.webp?token=x',
        kind: 'image',
        mime: 'image/webp',
      }),
    ).toBe('b图.webp');
    expect(
      mediaExportFileName({ source: 'https://cdn.example.com/download', kind: 'image', mime: 'image/jpeg' }),
    ).toBe('download.jpg');
    expect(
      mediaExportFileName({ source: 'file://C:/tmp/voice%20a.wav', kind: 'record', mime: 'audio/wav' }),
    ).toBe('voice a.wav');
    expect(
      mediaExportFileName({
        source: 'base64://AAA',
        kind: 'record',
        hash: 'deadbeef12345678',
        mime: 'audio/silk',
      }),
    ).toBe('voice-deadbeef.silk');
    expect(mediaExportFileName({ source: 'base64://AAA', kind: 'image' })).toBe('image-file.bin');
  });
});
