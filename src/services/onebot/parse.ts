/**
 * OneBot v11 消息解析层（纯函数、无副作用，供单测直接驱动）。
 *
 * 职责（内部规格 §4.3）：
 * - CQ 码字符串 ↔ 数组段双格式输入，统一归一化为契约 Segment（src/types/onebot.ts）；
 * - 契约段数组 → wire JSON（snake_case 键，上报/响应用）与 CQ 码字符串（raw_message 用）；
 * - 对边界输入（空串/畸形 CQ/嵌套转义/缺字段段）不抛异常：产出占位段（纯文本或
 *   UnknownSegment）并在返回值附 warnings。
 *
 * 归一化规则：
 * - 数组段键名兼容 snake_case（wire）与 camelCase（契约）；
 * - 所有 OneBot ID（user_id/group_id/message_id/qq）统一为 string（int64 → string，ARCH §5.1）；
 * - 未识别的段类型归 UnknownSegment（保留 originalType + raw），属契约设计的正常路径。
 */

import type {
  AtSegment,
  FaceSegment,
  ForwardSegment,
  ImageSegment,
  NodeInlineSegment,
  NodeRefSegment,
  RawSegment,
  RecordSegment,
  ReplySegment,
  Segment,
  UnknownSegment,
} from '@/types';

// ---------------------------------------------------------------------------
// 解析结果
// ---------------------------------------------------------------------------

/** 解析结果：warnings 非空表示存在被降级/占位处理的畸形输入 */
export interface ParseResult {
  /** 归一化后的契约段数组（保证无 null/undefined 元素） */
  segments: Segment[];
  /** 降级说明（中文，面向日志与调试） */
  warnings: string[];
}

/** 构造 UnknownSegment 占位段（未识别/畸形段的统一归宿） */
function unknownSegment(originalType: string, raw: Record<string, unknown>): UnknownSegment {
  return { type: 'unknown', data: { originalType, raw } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// CQ 码转义（OneBot v11 规范：文本转义 [ ] &；参数额外转义 ,）
// ---------------------------------------------------------------------------

/** 纯文本 → CQ 码外文本转义 */
export function escapeCQText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/\[/g, '&#91;').replace(/\]/g, '&#93;');
}

/** CQ 码参数值转义（在文本转义基础上追加逗号） */
export function escapeCQParam(value: string): string {
  return escapeCQText(value).replace(/,/g, '&#44;');
}

/** CQ 码外文本反转义 */
export function unescapeCQText(text: string): string {
  return text.replace(/&#91;/g, '[').replace(/&#93;/g, ']').replace(/&amp;/g, '&');
}

/** CQ 码参数值反转义 */
export function unescapeCQParam(value: string): string {
  return value.replace(/&#44;/g, ',').replace(/&#91;/g, '[').replace(/&#93;/g, ']').replace(/&amp;/g, '&');
}

// ---------------------------------------------------------------------------
// CQ 码字符串 → 段数组
// ---------------------------------------------------------------------------

/** 旧式位置参数（首参缺 `k=` 时）映射到的参数键；其余类型的位置参数一律降级留痕 */
const POSITIONAL_PARAM: Record<string, string> = {
  face: 'id',
  at: 'qq',
  image: 'file',
  record: 'file',
  reply: 'id',
  forward: 'id',
  node: 'id',
};

/** 合法 CQ 码类型名（防止把畸形内容误判为类型） */
const CQ_TYPE_RE = /^[A-Za-z0-9_.-]+$/;

/** 防 DoS 解析上限（单条消息最大长度、段数上限、内联合并转发最大递归深度） */
const MAX_CQ_INPUT_LENGTH = 200_000;
const MAX_SEGMENTS = 500;
const MAX_NODE_DEPTH = 8;

/** 禁止作为 CQ 参数键的原型链保留名 */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * CQ 码字符串 → 段数组（容忍畸形：未闭合/未知参数/嵌套转义均降级为文本或占位段并留痕）。
 * 空串产出空段数组 + warning。
 */
export function parseCQString(raw: string, depth = 0): ParseResult {
  const warnings: string[] = [];
  if (raw === '') {
    warnings.push('消息内容为空');
    return { segments: [], warnings };
  }

  let boundedRaw = raw;
  if (raw.length > MAX_CQ_INPUT_LENGTH) {
    warnings.push(`消息文本超过 ${MAX_CQ_INPUT_LENGTH} 字符上限，已安全截断`);
    boundedRaw = raw.slice(0, MAX_CQ_INPUT_LENGTH);
  }

  const segments: Segment[] = [];
  let textBuf = '';
  let pos = 0;

  const flushText = (): void => {
    if (textBuf === '') return;
    if (segments.length < MAX_SEGMENTS) {
      segments.push({ type: 'text', data: { text: unescapeCQText(textBuf) } });
    }
    textBuf = '';
  };

  while (pos < boundedRaw.length) {
    if (segments.length >= MAX_SEGMENTS) {
      warnings.push(`消息段数超过 ${MAX_SEGMENTS} 上限，超出部分已忽略`);
      break;
    }
    const start = boundedRaw.indexOf('[CQ:', pos);
    if (start < 0) {
      textBuf += boundedRaw.slice(pos);
      break;
    }
    const end = boundedRaw.indexOf(']', start);
    if (end < 0) {
      // 未闭合 CQ 码：起点之前的文本照常收集，整个尾巴按纯文本降级
      textBuf += boundedRaw.slice(pos);
      warnings.push(`第 ${start + 1} 个字符起存在未闭合的 CQ 码，已按纯文本处理`);
      break;
    }
    if (start > pos) textBuf += boundedRaw.slice(pos, start);

    const inner = boundedRaw.slice(start + 4, end);
    const segment = parseCQCode(inner, warnings, depth);
    if (segment) {
      flushText();
      if (segments.length < MAX_SEGMENTS) segments.push(segment);
    } else {
      textBuf += boundedRaw.slice(start, end + 1);
      warnings.push(`无法解析的 CQ 码「[CQ:${inner}]」，已按纯文本保留`);
    }
    pos = end + 1;
  }
  flushText();
  return { segments, warnings };
}

/** 解析单个 CQ 码内容（不含 [CQ: 与 ]）；无法解析返回 null 由调用方降级 */
function parseCQCode(inner: string, warnings: string[], depth = 0): Segment | null {
  const sep = inner.indexOf(',');
  const type = (sep < 0 ? inner : inner.slice(0, sep)).trim();
  if (!CQ_TYPE_RE.test(type)) return null;

  const params: Record<string, string> = Object.create(null) as Record<string, string>;
  const paramStr = sep < 0 ? '' : inner.slice(sep + 1);
  if (paramStr !== '') {
    let positionalUsed = false;
    for (const part of paramStr.split(',')) {
      if (part === '') continue;
      const eq = part.indexOf('=');
      if (eq < 0) {
        // 旧式位置参数（如 [CQ:face,1]）：仅首个可映射；其余降级留痕
        const key = POSITIONAL_PARAM[type];
        if (key && !positionalUsed) {
          params[key] = unescapeCQParam(part);
          positionalUsed = true;
        } else {
          warnings.push(`CQ 码 [${type}] 的位置参数「${part}」无法识别，已忽略`);
        }
        continue;
      }
      const key = part.slice(0, eq).trim();
      if (key === '' || FORBIDDEN_KEYS.has(key)) continue;
      const value = unescapeCQParam(part.slice(eq + 1));
      if (value.includes('[CQ:')) {
        warnings.push(`CQ 码 [${type}] 的参数 ${key} 含嵌套 CQ 码（畸形输入），值按原文保留`);
      }
      params[key] = value;
    }
  }
  return normalizeSegmentData(type, params, warnings, depth);
}

// ---------------------------------------------------------------------------
// wire 段（对象形态）/ 统一段数据 → 契约 Segment
// ---------------------------------------------------------------------------

/**
 * 单个 wire 段对象 → 契约 Segment（非对象/缺 type/缺关键字段均降级占位 + 留痕）。
 * 键名兼容 snake_case（wire）与 camelCase（契约）。
 */
export function parseWireSegment(input: unknown, warnings: string[], depth = 0): Segment {
  if (!isRecord(input)) {
    warnings.push('消息段不是对象，已转为占位段');
    return unknownSegment(typeof input === 'string' ? input : '', {});
  }
  const type = typeof input.type === 'string' ? input.type : '';
  const data = isRecord(input.data) ? input.data : {};
  if (type === '') {
    warnings.push('消息段缺少 type 字段，已转为占位段');
    return unknownSegment('', input);
  }
  return normalizeSegmentData(type, data, warnings, depth);
}

/** 段类型 + 数据（wire snake_case / CQ 参数均可）→ 契约 Segment 的统一归一化 */
function normalizeSegmentData(
  type: string,
  data: Record<string, unknown>,
  warnings: string[],
  depth = 0,
): Segment {
  switch (type) {
    case 'text': {
      const text = data.text;
      if (typeof text !== 'string' && typeof text !== 'number') {
        warnings.push('text 段缺少 text 字段，已转为占位段');
        return unknownSegment(type, data);
      }
      return { type: 'text', data: { text: String(text) } };
    }
    case 'face': {
      if (data.id === undefined || data.id === null) {
        warnings.push('face 段缺少 id 字段，已转为占位段');
        return unknownSegment(type, data);
      }
      const seg: FaceSegment = { type: 'face', data: { id: typeof data.id === 'number' ? data.id : String(data.id) } };
      if (typeof data.text === 'string' && data.text !== '') seg.data.text = data.text;
      return seg;
    }
    case 'image': {
      const file = data.file ?? data.url;
      if (typeof file !== 'string' || file === '') {
        warnings.push('image 段缺少 file/url 字段，已转为占位段');
        return unknownSegment(type, data);
      }
      const seg: ImageSegment = { type: 'image', data: { file } };
      if (typeof data.url === 'string' && data.url !== '') seg.data.url = data.url;
      const fileName = data.file_name ?? data.fileName;
      if (typeof fileName === 'string' && fileName !== '') seg.data.fileName = fileName;
      const fileSize = data.file_size ?? data.fileSize;
      if (typeof fileSize === 'number' && Number.isFinite(fileSize)) seg.data.fileSize = fileSize;
      return seg;
    }
    case 'record': {
      const file = data.file ?? data.url;
      if (typeof file !== 'string' || file === '') {
        warnings.push('record 段缺少 file/url 字段，已转为占位段');
        return unknownSegment(type, data);
      }
      const seg: RecordSegment = { type: 'record', data: { file } };
      if (typeof data.url === 'string' && data.url !== '') seg.data.url = data.url;
      const fileName = data.file_name ?? data.fileName;
      if (typeof fileName === 'string' && fileName !== '') seg.data.fileName = fileName;
      return seg;
    }
    case 'at': {
      if (data.qq === undefined || data.qq === null) {
        warnings.push('at 段缺少 qq 字段，已转为占位段');
        return unknownSegment(type, data);
      }
      const seg: AtSegment = { type: 'at', data: { qq: String(data.qq) } };
      return seg;
    }
    case 'reply': {
      if (data.id === undefined || data.id === null) {
        warnings.push('reply 段缺少 id 字段，已转为占位段');
        return unknownSegment(type, data);
      }
      const seg: ReplySegment = { type: 'reply', data: { id: String(data.id) } };
      return seg;
    }
    case 'forward': {
      if (data.id === undefined || data.id === null) {
        warnings.push('forward 段缺少 id 字段，已转为占位段');
        return unknownSegment(type, data);
      }
      const seg: ForwardSegment = { type: 'forward', data: { id: String(data.id) } };
      return seg;
    }
    case 'node': {
      // 引用形态：{ id }；内联形态：{ user_id, nickname, content }
      if (data.id !== undefined && data.id !== null && data.user_id === undefined) {
        const seg: NodeRefSegment = { type: 'node', data: { id: String(data.id) } };
        return seg;
      }
      if (data.user_id !== undefined && data.nickname !== undefined) {
        if (depth >= MAX_NODE_DEPTH) {
          warnings.push(`node 内联嵌套超过最大深度 ${MAX_NODE_DEPTH}，已安全降级为占位段`);
          return unknownSegment(type, { user_id: String(data.user_id), nickname: String(data.nickname) });
        }
        const content = data.content;
        let normalized: Segment[];
        if (typeof content === 'string') {
          const result = parseCQString(content, depth + 1);
          warnings.push(...result.warnings.map((w) => `node 内联 content：${w}`));
          normalized = result.segments;
        } else if (Array.isArray(content)) {
          let slice = content;
          if (content.length > MAX_SEGMENTS) {
            warnings.push(`node 内联段数超过 ${MAX_SEGMENTS} 上限，已截断`);
            slice = content.slice(0, MAX_SEGMENTS);
          }
          normalized = slice.map((item) => parseWireSegment(item, warnings, depth + 1));
        } else {
          warnings.push('node 内联段缺少 content 字段，已按空文本占位');
          normalized = [];
        }
        const seg: NodeInlineSegment = {
          type: 'node',
          data: { userId: String(data.user_id), nickname: String(data.nickname), content: normalized },
        };
        return seg;
      }
      warnings.push('node 段缺少 id 或 user_id/nickname/content 字段，已转为占位段');
      return unknownSegment(type, data);
    }
    default:
      // json/xml/video/markdown 等扩展段：契约设计的 UnknownSegment 归档（保留原始信息）
      return unknownSegment(type, data);
  }
}

/** 统一解析入口：CQ 码字符串或段数组 → 归一化段数组（永不抛异常） */
export function parseMessageInput(input: unknown): ParseResult {
  if (typeof input === 'string') return parseCQString(input);
  const warnings: string[] = [];
  if (Array.isArray(input)) {
    let slice = input;
    if (input.length > MAX_SEGMENTS) {
      warnings.push(`消息段数超过 ${MAX_SEGMENTS} 上限，已截断`);
      slice = input.slice(0, MAX_SEGMENTS);
    }
    return { segments: slice.map((item) => parseWireSegment(item, warnings, 0)), warnings };
  }
  warnings.push('消息内容格式无法识别（预期 CQ 码字符串或段数组），已按空内容处理');
  return { segments: [], warnings };
}

// ---------------------------------------------------------------------------
// 契约 Segment → wire JSON（snake_case 键）
// ---------------------------------------------------------------------------

/** 契约段数组 → wire 段数组（上报事件 / get_msg 响应 / 内联 node content 序列化用） */
export function segmentsToWireSegments(segments: Segment[]): RawSegment[] {
  return segments.map((seg): RawSegment => {
    switch (seg.type) {
      case 'text':
        return { type: 'text', data: { text: seg.data.text } };
      case 'face': {
        const data: Record<string, unknown> = { id: seg.data.id };
        if (seg.data.text !== undefined) data.text = seg.data.text;
        return { type: 'face', data };
      }
      case 'image': {
        const data: Record<string, unknown> = { file: seg.data.file };
        if (seg.data.url !== undefined) data.url = seg.data.url;
        if (seg.data.fileName !== undefined) data.file_name = seg.data.fileName;
        if (seg.data.fileSize !== undefined) data.file_size = seg.data.fileSize;
        return { type: 'image', data };
      }
      case 'record': {
        const data: Record<string, unknown> = { file: seg.data.file };
        if (seg.data.url !== undefined) data.url = seg.data.url;
        if (seg.data.fileName !== undefined) data.file_name = seg.data.fileName;
        return { type: 'record', data };
      }
      case 'at':
        return { type: 'at', data: { qq: seg.data.qq } };
      case 'reply':
        return { type: 'reply', data: { id: seg.data.id } };
      case 'node': {
        if ('id' in seg.data) return { type: 'node', data: { id: seg.data.id } };
        const inline = seg.data as NodeInlineSegment['data'];
        return {
          type: 'node',
          data: {
            user_id: inline.userId,
            nickname: inline.nickname,
            content: typeof inline.content === 'string' ? inline.content : segmentsToWireSegments(inline.content),
          },
        };
      }
      case 'forward':
        return { type: 'forward', data: { id: seg.data.id } };
      case 'unknown':
        return { type: seg.data.originalType, data: { ...seg.data.raw } };
      default:
        return { type: 'text', data: { text: '' } };
    }
  });
}

/** 单段 → CQ 码字符串 */
function segmentToCQString(seg: Segment): string {
  switch (seg.type) {
    case 'text':
      return escapeCQText(seg.data.text);
    case 'face':
      return encodeCQCode('face', { id: String(seg.data.id), ...(seg.data.text !== undefined ? { text: seg.data.text } : {}) });
    case 'image':
      return encodeCQCode('image', {
        file: seg.data.file,
        ...(seg.data.url !== undefined ? { url: seg.data.url } : {}),
      });
    case 'record':
      return encodeCQCode('record', {
        file: seg.data.file,
        ...(seg.data.url !== undefined ? { url: seg.data.url } : {}),
        ...(seg.data.fileName !== undefined ? { file_name: seg.data.fileName } : {}),
      });
    case 'at':
      return encodeCQCode('at', { qq: seg.data.qq });
    case 'reply':
      return encodeCQCode('reply', { id: seg.data.id });
    case 'node':
      return 'id' in seg.data
        ? encodeCQCode('node', { id: seg.data.id })
        : encodeCQCode('node', {
            user_id: (seg.data as NodeInlineSegment['data']).userId,
            nickname: (seg.data as NodeInlineSegment['data']).nickname,
            content:
              typeof (seg.data as NodeInlineSegment['data']).content === 'string'
                ? String((seg.data as NodeInlineSegment['data']).content)
                : segmentsToCQString((seg.data as NodeInlineSegment['data']).content as Segment[]),
          });
    case 'forward':
      return encodeCQCode('forward', { id: seg.data.id });
    case 'unknown': {
      // 原始段按键值回写为 CQ 码（仅基本类型值可无损表达，其余跳过）
      const params: Record<string, string> = {};
      for (const [key, value] of Object.entries(seg.data.raw)) {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          params[key] = String(value);
        }
      }
      return encodeCQCode(seg.data.originalType, params);
    }
    default:
      return '';
  }
}

/** 契约段数组 → CQ 码字符串（raw_message / 日志预览用） */
export function segmentsToCQString(segments: Segment[]): string {
  return segments.map(segmentToCQString).join('');
}

/** 按 k=v,k=v 形态编码 CQ 码（空值参数跳过） */
function encodeCQCode(type: string, params: Record<string, string>): string {
  const body = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}=${escapeCQParam(value)}`)
    .join(',');
  return body === '' ? `[CQ:${type}]` : `[CQ:${type},${body}]`;
}
