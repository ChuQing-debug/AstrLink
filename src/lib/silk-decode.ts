/**
 * silk 语音解码包装（D8 定案：TS 侧 silk-wasm@3.7.1，不挪回 Rust）。
 * - decode(input, sampleRate) → pcm_s16le + duration；
 * - 把 pcm 包 44 字节 WAV 头 → base64；
 * - 任何失败返回 null，调用方显示「语音无法播放」占位。
 */
import { decode as silkDecode, getDuration, isSilk, isWav } from 'silk-wasm';

import { base64Decode, base64Encode } from './media-sniff';
import { wavDurationMs, wrapPcm16leAsWav } from './wav';

/** silk 常见采样率候选（依次尝试，成功且 duration > 0 即停） */
const SAMPLE_RATES = [24000, 16000, 8000, 12000, 32000, 48000];

/** 解码结果（WAV base64 + 时长毫秒） */
export interface DecodedSilk {
  base64: string;
  durationMs: number;
}

/** base64 silk 是否是 silk 魔数（调试/单测用） */
export function isSilkBase64(base64: string): boolean {
  const bytes = base64Decode(base64);
  if (bytes.length === 0) return false;
  return isSilk(new Uint8Array(bytes));
}

/** base64 silk → WAV base64；失败返回 null（纯函数，供单测） */
export async function decodSilkToWavBase64(silkBase64: string): Promise<DecodedSilk | null> {
  try {
    const raw = base64Decode(silkBase64);
    if (raw.length === 0) return null;
    const candidates: number[][] = [raw];
    if (raw[0] === 0x02 || raw[0] === 0x03) candidates.push(raw.slice(1));
    for (const bytes of candidates) {
      if (bytes.length === 0) continue;
      const probe = new Uint8Array(bytes);
      if (isWav(probe)) continue;
      for (const rate of SAMPLE_RATES) {
        try {
          const input = new Uint8Array(bytes);
          const decoded = await silkDecode(input, rate);
          if (!decoded || !decoded.data || decoded.data.length === 0) continue;
          const duration = Number(decoded.duration ?? 0);
          if (!(duration > 0)) continue;
          const wav = wrapPcm16leAsWav(decoded.data, rate);
          const fallback = getDuration(new Uint8Array(bytes), 20);
          const durationMs = duration > 0 ? duration : fallback > 0 ? fallback : wavDurationMs(wav);
          return { base64: base64Encode(wav), durationMs: Math.floor(durationMs) };
        } catch {
          // 该采样率不匹配：继续下一候选
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}
