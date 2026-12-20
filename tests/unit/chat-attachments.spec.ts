/**
 * 聊天待发附件纯函数单测（拖入/选图共用）：
 * 校验 MIME 白名单与大小上限、Rust 本地文件结果映射、Blob 魔数嗅探分类、上限截断与段转换。
 */
import { describe, expect, it } from 'vitest';

import {
  MAX_CHAT_MEDIA_BYTES,
  MAX_PENDING_ATTACHMENTS,
  appendAttachments,
  buildPendingAttachment,
  pendingAttachmentFromBlob,
  pendingAttachmentFromLocalFile,
  pendingAttachmentsToSegments,
  type PendingAttachment,
} from '@/lib/chat-attachments';
import { base64Encode } from '@/lib/media-sniff';

function asci(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) out.push(text.charCodeAt(i));
  return out;
}

const PNG_BYTES = [0x89, ...asci('PNG'), 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
const PNG_BASE64 = base64Encode(PNG_BYTES);
const WAV_BYTES = [...asci('RIFF'), 36, 0, 0, 0, ...asci('WAVEfmt ')];
const WAV_BASE64 = base64Encode(WAV_BYTES);

describe('chat-attachments：校验与构造', () => {
  it('图片/音频按白名单与 1.5MiB 上限校验；图片带预览 data URL', () => {
    const image = buildPendingAttachment({
      kind: 'image',
      base64: PNG_BASE64,
      mime: 'image/png',
      fileName: ' a.png ',
      size: 16,
    });
    expect(image).toEqual({
      kind: 'image',
      base64: PNG_BASE64,
      mime: 'image/png',
      fileName: 'a.png',
      size: 16,
      previewUrl: `data:image/png;base64,${PNG_BASE64}`,
    });
    const record = buildPendingAttachment({
      kind: 'record',
      base64: WAV_BASE64,
      mime: 'audio/wav',
      fileName: '',
      size: 16,
    });
    expect(record.kind).toBe('record');
    expect(record.previewUrl).toBeUndefined();
    expect(record.fileName).toBe('语音');
    expect(() =>
      buildPendingAttachment({ kind: 'image', base64: PNG_BASE64, mime: 'image/svg+xml', fileName: 'x', size: 1 }),
    ).toThrow('请选择位图图片（PNG/JPG/WebP/GIF/AVIF）');
    expect(() =>
      buildPendingAttachment({ kind: 'record', base64: WAV_BASE64, mime: 'audio/ogg', fileName: 'x', size: 1 }),
    ).toThrow('仅支持 MP3、WAV、SILK 音频');
    expect(() =>
      buildPendingAttachment({ kind: 'image', base64: PNG_BASE64, mime: 'image/png', fileName: 'x', size: MAX_CHAT_MEDIA_BYTES + 1 }),
    ).toThrow('图片不能超过 1.5MB');
    expect(() =>
      buildPendingAttachment({ kind: 'record', base64: WAV_BASE64, mime: 'audio/wav', fileName: 'x', size: MAX_CHAT_MEDIA_BYTES + 1 }),
    ).toThrow('音频不能超过 1.5MB');
    expect(() =>
      buildPendingAttachment({ kind: 'image', base64: '', mime: 'image/png', fileName: 'x', size: 1 }),
    ).toThrow('文件内容为空');
  });

  it('pendingAttachmentFromLocalFile：image/record 映射，file 抛不支持', () => {
    const image = pendingAttachmentFromLocalFile({
      kind: 'image',
      mime: 'image/jpeg',
      size: 100,
      fileName: 'photo.jpg',
      base64: '/9j/4AAQ',
    });
    expect(image.kind).toBe('image');
    expect(image.fileName).toBe('photo.jpg');
    const record = pendingAttachmentFromLocalFile({
      kind: 'record',
      mime: 'audio/mp3',
      size: 100,
      fileName: 'voice.mp3',
      base64: 'SUQz',
    });
    expect(record.kind).toBe('record');
    expect(() =>
      pendingAttachmentFromLocalFile({
        kind: 'file',
        mime: 'application/octet-stream',
        size: 10,
        fileName: 'a.pdf',
        base64: 'JVBERi0=',
      }),
    ).toThrow('仅支持图片或音频文件');
  });

  it('pendingAttachmentFromBlob：按魔数嗅探分类（不信 MIME），空/超限/未知格式拒绝', async () => {
    const png = await pendingAttachmentFromBlob(new Blob([new Uint8Array(PNG_BYTES)], { type: 'text/plain' }));
    // Node Blob 无 name 字段：fileName 缺省回落展示名
    expect(png.kind).toBe('image');
    expect(png.mime).toBe('image/png');
    expect(png.fileName).toBe('图片');
    const wav = await pendingAttachmentFromBlob(new Blob([new Uint8Array(WAV_BYTES)]));
    expect(wav.kind).toBe('record');
    expect(wav.mime).toBe('audio/wav');
    await expect(pendingAttachmentFromBlob(new Blob([]))).rejects.toThrow('文件内容为空');
    await expect(pendingAttachmentFromBlob(new Blob([new Uint8Array(asci('plain text'))]))).rejects.toThrow(
      '仅支持图片或音频文件',
    );
    const huge = new Uint8Array(MAX_CHAT_MEDIA_BYTES + 1);
    huge.set(PNG_BYTES);
    await expect(pendingAttachmentFromBlob(new Blob([huge]))).rejects.toThrow('文件不能超过 1.5MB');
  });

  it('appendAttachments：正常追加与超上限截断并报告 overflow', () => {
    const mk = (name: string): PendingAttachment => ({
      kind: 'image',
      base64: PNG_BASE64,
      mime: 'image/png',
      fileName: name,
      size: 16,
      previewUrl: `data:image/png;base64,${PNG_BASE64}`,
    });
    const first = appendAttachments([], [mk('a'), mk('b')], 3);
    expect(first.next.map((x) => x.fileName)).toEqual(['a', 'b']);
    expect(first.overflow).toBe(0);
    const second = appendAttachments(first.next, [mk('c'), mk('d'), mk('e')], 3);
    expect(second.next.map((x) => x.fileName)).toEqual(['a', 'b', 'c']);
    expect(second.overflow).toBe(2);
    expect(appendAttachments(first.next, [], 3).next).toHaveLength(2);
    expect(MAX_PENDING_ATTACHMENTS).toBe(9);
  });

  it('pendingAttachmentsToSegments：图片→image 段、音频→record 段（base64:// + fileName）', () => {
    const segs = pendingAttachmentsToSegments([
      { kind: 'image', base64: PNG_BASE64, mime: 'image/png', fileName: 'a.png', size: 16 },
      { kind: 'record', base64: WAV_BASE64, mime: 'audio/wav', fileName: 'v.wav', size: 16 },
    ]);
    expect(segs).toEqual([
      { type: 'image', data: { file: `base64://${PNG_BASE64}`, fileName: 'a.png' } },
      { type: 'record', data: { file: `base64://${WAV_BASE64}`, fileName: 'v.wav' } },
    ]);
  });
});
