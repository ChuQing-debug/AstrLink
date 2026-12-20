/**
 * 媒体嗅探/base64 纯函数单测（Mock 与渲染层共用口径，对齐 Rust media.rs）。
 */
import { describe, expect, it } from 'vitest';

import {
  base64ByteLength,
  base64DataUrl,
  base64Decode,
  base64DecodeHead,
  base64Encode,
  isImageMime,
  isRecordMime,
  payloadFromDataUrl,
  sniffMime,
} from '@/lib/media-sniff';

function asci(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) out.push(text.charCodeAt(i));
  return out;
}

const PNG = [0x89, ...asci('PNG'), 0x0d, 0x0a, 0x1a, 0x0a];

describe('media-sniff：base64 编解码与头部嗅探', () => {
  it('base64Encode/base64Decode 往返；缺 padding 与空白容忍；非法字符止步', () => {
    const bytes = [...asci('hello media'), 0x00, 0xff];
    const encoded = base64Encode(bytes);
    expect(base64Decode(encoded)).toEqual(bytes);
    expect(base64Decode('aGVs bG8=')).toEqual(asci('hello'));
    const head = base64DecodeHead('aGVsbG8gbWVkaWE=', 5);
    expect(head).toEqual(asci('hello'));
    expect(base64ByteLength(encoded)).toBe(bytes.length);
    expect(base64Decode('!!!!').length).toBe(0);
  });

  it('sniffMime 识别位图与音频魔数；未知返回 null', () => {
    expect(sniffMime(PNG)).toEqual({ mime: 'image/png', ext: 'png' });
    expect(sniffMime([0xff, 0xd8, 0xff, 0xe0])).toEqual({ mime: 'image/jpeg', ext: 'jpg' });
    expect(sniffMime(asci('GIF89a'))).toEqual({ mime: 'image/gif', ext: 'gif' });
    expect(sniffMime([...asci('RIFF'), 0, 0, 0, 0, ...asci('WEBP')])).toEqual({ mime: 'image/webp', ext: 'webp' });
    expect(sniffMime([0, 0, 0, 0, ...asci('ftypavif')])).toEqual({ mime: 'image/avif', ext: 'avif' });
    expect(sniffMime(asci('ID3\x04'))).toEqual({ mime: 'audio/mp3', ext: 'mp3' });
    expect(sniffMime([0xff, 0xfb, 0x90])).toEqual({ mime: 'audio/mp3', ext: 'mp3' });
    expect(sniffMime([0xff, 0xf3, 0x90])).toEqual({ mime: 'audio/mp3', ext: 'mp3' });
    expect(sniffMime([0xff, 0xfa, 0x90])).toEqual({ mime: 'audio/mp3', ext: 'mp3' });
    // ADTS AAC（0xFFF1）不在白名单：避免误判成 MP3
    expect(sniffMime([0xff, 0xf1, 0x50])).toBeNull();
    expect(sniffMime([...asci('RIFF'), 0, 0, 0, 0, ...asci('WAVE')])).toEqual({ mime: 'audio/wav', ext: 'wav' });
    expect(sniffMime(aschi('#!SILK'))).toEqual({ mime: 'audio/silk', ext: 'silk' });
    expect(sniffMime([0x02, ...asci('#!SILK')])).toEqual({ mime: 'audio/silk', ext: 'silk' });
    expect(sniffMime(aschi('not-media'))).toBeNull();
  });

  it('MIME 白名单与 data URL 拼装/截取', () => {
    expect(isImageMime('image/png')).toBe(true);
    expect(isImageMime('image/gif')).toBe(true);
    expect(isImageMime('audio/wav')).toBe(false);
    expect(isImageMime(undefined)).toBe(false);
    expect(isRecordMime('audio/mp3')).toBe(true);
    expect(isRecordMime('audio/wav')).toBe(true);
    expect(isRecordMime('audio/silk')).toBe(true);
    expect(isRecordMime('image/png')).toBe(false);
    const url = base64DataUrl('image/png', 'AAAA');
    expect(url).toBe('data:image/png;base64,AAAA');
    expect(payloadFromDataUrl(url)).toBe('AAAA');
    expect(payloadFromDataUrl('data:image/png,AAAA')).toBeNull();
    expect(payloadFromDataUrl('https://example.com/a.png')).toBeNull();
  });
});

function aschi(text: string): number[] {
  return asci(text);
}
