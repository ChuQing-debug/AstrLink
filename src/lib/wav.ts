/**
 * WAV（44 字节头）纯函数工具：PCM s16le 单声道 → 标准 RIFF/WAVE 文件字节，及 WAV 时长读取。
 * 供 silk 解码结果封装与语音渲染层使用（无副作用，可单测）。
 */

function pushU16LE(out: number[], value: number): void {
  out.push(value & 0xff);
  out.push((value >> 8) & 0xff);
}

function pushU32LE(out: number[], value: number): void {
  out.push(value & 0xff);
  out.push((value >> 8) & 0xff);
  out.push((value >> 16) & 0xff);
  out.push((value >> 24) & 0xff);
}

function pushAscii(out: number[], text: string): void {
  for (let i = 0; i < text.length; i += 1) out.push(text.charCodeAt(i));
}

function readU32LE(bytes: number[], offset: number): number {
  if (offset + 4 > bytes.length) return 0;
  return (
    (bytes[offset] & 0xff) |
    ((bytes[offset + 1] & 0xff) << 8) |
    ((bytes[offset + 2] & 0xff) << 16) |
    ((bytes[offset + 3] & 0xff) << 24)
  ) >>> 0;
}

/** 把单声道 pcm_s16le 字节包成 44 字节头 WAV（RIFF+size+WAVE+fmt +data+size） */
export function wrapPcm16leAsWav(pcm: number[] | Uint8Array, sampleRate: number): number[] {
  const len = pcm.length;
  const rate = sampleRate > 0 ? Math.floor(sampleRate) : 8000;
  const out: number[] = [];
  pushAscii(out, 'RIFF');
  pushU32LE(out, 36 + len);
  pushAscii(out, 'WAVE');
  pushAscii(out, 'fmt ');
  pushU32LE(out, 16);
  pushU16LE(out, 1); // PCM
  pushU16LE(out, 1); // mono
  pushU32LE(out, rate);
  pushU32LE(out, rate * 2);
  pushU16LE(out, 2); // block align
  pushU16LE(out, 16); // bits per sample
  pushAscii(out, 'data');
  pushU32LE(out, len);
  for (let i = 0; i < len; i += 1) out.push(pcm[i] & 0xff);
  return out;
}

/** 读取 WAV 时长（毫秒）；非 WAV 或头不完整返回 0 */
export function wavDurationMs(bytes: number[]): number {
  if (bytes.length < 44) return 0;
  if (
    !(
      bytes[0] === 82 &&
      bytes[1] === 73 &&
      bytes[2] === 70 &&
      bytes[3] === 70 &&
      bytes[8] === 87 &&
      bytes[9] === 65 &&
      bytes[10] === 86 &&
      bytes[11] === 69
    )
  ) {
    return 0;
  }
  const rate = readU32LE(bytes, 24);
  if (rate <= 0) return 0;
  let dataLen = bytes.length - 44;
  // 标准 44 字节头：data 块长度在偏移 40；非标准结构时退化为总长减头
  if (bytes[36] === 100 && bytes[37] === 97 && bytes[38] === 116 && bytes[39] === 97) {
    dataLen = readU32LE(bytes, 40);
  }
  const bytesPerSec = rate * 2;
  if (bytesPerSec <= 0) return 0;
  return Math.floor((dataLen * 1000) / bytesPerSec);
}
