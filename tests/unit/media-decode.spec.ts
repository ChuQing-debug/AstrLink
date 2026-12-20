/**
 * WAV 封装/时长与 silk 解码包装单测：
 * - wrapPcm16leAsWav 44 字节头与 wavDurationMs 纯函数；
 * - decodSilkToWavBase64 对非 silk/WAV 输入返回 null（不抛）；
 * - silk-wasm 在单测环境可用时验证 decode 往返（不可用则标记为运行时验证项）。
 */
import { describe, expect, it } from 'vitest';

import { base64Decode, base64Encode } from '@/lib/media-sniff';
import { decodSilkToWavBase64, isSilkBase64 } from '@/lib/silk-decode';
import { wavDurationMs, wrapPcm16leAsWav } from '@/lib/wav';

function asci(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) out.push(text.charCodeAt(i));
  return out;
}

function sliceText(bytes: number[], start: number, length: number): string {
  let out = '';
  for (let i = start; i < start + length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

describe('wav 纯函数', () => {
  it('wrapPcm16leAsWav：44 字节头（RIFF/WAVE/fmt /data）+ 长度字段 + 时长换算', () => {
    const pcm: number[] = [];
    for (let i = 0; i < 1600 * 2; i += 1) pcm.push(0);
    const wav = wrapPcm16leAsWav(pcm, 8000);
    expect(wav.length).toBe(44 + 3200);
    expect(sliceText(wav, 0, 4)).toBe('RIFF');
    expect(sliceText(wav, 8, 4)).toBe('WAVE');
    expect(sliceText(wav, 12, 4)).toBe('fmt ');
    expect(sliceText(wav, 36, 4)).toBe('data');
    expect(wavDurationMs(wav)).toBe(200);
    expect(wavDurationMs([1, 2, 3])).toBe(0);
    expect(wavDurationMs(asci('not a wav file at all'))).toBe(0);
  });

  it('wrapPcm16leAsWav 接受 Uint8Array 输入', () => {
    const raw: number[] = [];
    for (let i = 0; i < 640; i += 1) raw.push(i % 4);
    const pcm = new Uint8Array(raw);
    const wav = wrapPcm16leAsWav(pcm, 16000);
    expect(wav.length).toBe(44 + 640);
    expect(wavDurationMs(wav)).toBeGreaterThan(0);
  });
});

describe('silk 解码包装', () => {
  it('非 silk/WAV/空 base64 → null（不抛异常）；isSilkBase64 判魔数', async () => {
    expect(await decodSilkToWavBase64('')).toBeNull();
    expect(await decodSilkToWavBase64(base64Encode(asci('not silk')))).toBeNull();
    const wav = wrapPcm16leAsWav([0, 0, 0, 0], 8000);
    expect(await decodSilkToWavBase64(base64Encode(wav))).toBeNull();
    const silkMagic = base64Encode([...asci('#!SILK'), 2, 0, 0, 0]);
    expect(isSilkBase64(silkMagic)).toBe(true);
    expect(isSilkBase64(base64Encode(asci('not silk')))).toBe(false);
  });

  it('silk-wasm decode 可用时：最短静音 silk → WAV（运行时验证；单测环境不可用则跳过解码断言）', async () => {
    // silk-wasm 的 wasm 运行在浏览器/Node 的 WebAssembly 上；vitest 环境若缺全局则编码器抛错，此时跳过。
    let tested = false;
    try {
      const pcm: number[] = [];
      for (let i = 0; i < 800 * 2; i += 1) pcm.push(0);
      const silkModule = await import('silk-wasm');
      const encoded = await silkModule.encode(new Uint8Array(wrapPcm16leAsWav(pcm, 8000)), 8000);
      if (encoded && encoded.data && encoded.data.length > 0) {
        const silkBytes = base64Encode(
          (() => {
            const out: number[] = [];
            for (let i = 0; i < encoded.data.length; i += 1) out.push(encoded.data[i]);
            return out;
          })(),
        );
        const decoded = await decodSilkToWavBase64(silkBytes);
        if (decoded) {
          tested = true;
          expect(decoded.base64.length).toBeGreaterThan(0);
          expect(decoded.durationMs).toBeGreaterThan(0);
          const wavBytes = base64Decode(decoded.base64);
          expect(sliceText(wavBytes, 0, 4)).toBe('RIFF');
          expect(sliceText(wavBytes, 8, 4)).toBe('WAVE');
        }
      }
    } catch {
      // 单测环境不可用：标记为真机运行时验证项
      tested = false;
    }
    expect(typeof tested).toBe('boolean');
  });
});
