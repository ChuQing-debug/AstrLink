/**
 * 服务层共享小工具（Mock 与 Tauri 双适配器共用；跨域复用须经主智能体批准，ARCH §3）。
 */
import type { InstanceConfig, Segment } from '@/types';

/** 本地自增序号（crypto.randomUUID 不可用时的兜底） */
let localIdSeq = 0;

/** 生成消息/会话/实例等本地主键（uuid，降级为时间戳+序号） */
export function newLocalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  localIdSeq += 1;
  return `local-${Date.now()}-${localIdSeq}`;
}

/** 当前 Unix 秒（领域模型 time 字段统一秒级） */
export function nowUnixSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** 会话预览截断长度 */
const PREVIEW_MAX_LEN = 50;

/**
 * 段数组 → 纯文本预览（会话列表 lastMessagePreview 与日志用；
 * 媒体/引用等非文本段以中文占位标记）。
 */
export function segmentsToPlainText(segments: Segment[]): string {
  const text = segments
    .map((seg) => {
      switch (seg.type) {
        case 'text':
          return seg.data.text;
        case 'face':
          return `[表情]`;
        case 'image':
          return '[图片]';
        case 'record':
          return '[语音]';
        case 'at':
          return seg.data.qq === 'all' ? '@全体成员' : '@成员';
        case 'reply':
          return '';
        case 'node':
        case 'forward':
          return '[合并转发]';
        case 'unknown':
          return `[${seg.data.originalType}]`;
        default:
          return '[未知消息]';
      }
    })
    .join('')
    .trim();
  return text.length > PREVIEW_MAX_LEN ? `${text.slice(0, PREVIEW_MAX_LEN)}…` : text;
}

// ---------------------------------------------------------------------------
// 实例配置校验（Mock 与 Tauri 双适配器共用，SPEC §3.1：远端实例强制 access_token）
// ---------------------------------------------------------------------------

/** 本机地址主机名集合（命中即视为本机实例） */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** aiocqhttp 反向 WS 服务端默认路径（AstrBot 实测口径；M4 拉通时拍板"路径可省略"） */
export const DEFAULT_WS_PATH = '/ws';

/**
 * 实例唯一性键（用户拍板 2026-11-22：同一实例只可存在一个，按连接地址与端口判定）：
 * 协议://主机:端口（路径不计入；端口缺省按 ws=80 / wss=443 补全）。
 * 解析失败或非 ws/wss 返回 null（唯一性检查跳过，交由 validateInstanceConfig 报错）。
 */
export function wsOriginKey(wsUrl: string): string | null {
  const raw = wsUrl.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!/^wss?:$/i.test(url.protocol)) return null;
    const port = url.port || (url.protocol.toLowerCase() === 'wss:' ? '443' : '80');
    return `${url.protocol.toLowerCase()}//${url.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}

/**
 * wsUrl 规范化：无路径（裸 host:port 或仅根路径 "/"）时自动补 /ws（AstrBot aiocqhttp 默认路径），
 * 显式路径保持原样；仅处理 ws:// 与 wss://，其余（含解析失败）原样返回，由 validateInstanceConfig 单独报错。
 * 幂等：规范化结果再次输入不变。
 */
export function normalizeWsUrl(wsUrl: string): string {
  const raw = wsUrl.trim();
  if (!raw) return raw;
  try {
    const url = new URL(raw);
    if (!/^wss?:$/i.test(url.protocol)) return raw;
    if (url.pathname === '' || url.pathname === '/') {
      url.pathname = DEFAULT_WS_PATH;
    }
    return url.toString();
  } catch {
    return raw;
  }
}

/** 解析 wsUrl 的主机名（畸形地址返回 null） */
function parseWsHost(wsUrl: string): string | null {
  try {
    return new URL(wsUrl).hostname;
  } catch {
    return null;
  }
}

/**
 * 实例配置校验：返回 null 表示通过，否则为面向 UI 的中文错误说明。
 * 规则：名称/地址非空、地址必须为 ws:// 或 wss:// 前缀（大小写不敏感，与连接层 connect 前置校验语义一致）、
 * 地址可解析、远端实例（主机非 localhost/127.0.0.1/::1）必须配置 access_token。
 */
export function validateInstanceConfig(cfg: InstanceConfig): string | null {
  if (!cfg.name.trim()) return '实例名称不能为空';
  if (!cfg.wsUrl.trim()) return 'WS 地址不能为空';
  if (!/^wss?:\/\//i.test(cfg.wsUrl.trim())) return `WS 地址必须以 ws:// 或 wss:// 开头：${cfg.wsUrl}`;
  const host = parseWsHost(cfg.wsUrl);
  if (!host) return `WS 地址格式无效：${cfg.wsUrl}`;
  if (!LOCAL_HOSTS.has(host) && !cfg.accessToken) return '远端实例必须配置 access_token（SPEC §3.1）';
  return null;
}

// ---------------------------------------------------------------------------
// OneBot ID 统一校验（协议边界唯一入口，切断外部输入 → SQL 的污点链；Mock/Tauri 统一走此函数）
// ---------------------------------------------------------------------------

/** OneBot ID 合法形态：纯数字字符串，1-20 位（用户/群 ID/message_id 通用；int64 → string，ARCH §5.1） */
const ONEBOT_ID_RE = /^\d{1,20}$/;

/** 校验 OneBot ID（user_id/group_id/message_id）：必须为纯数字字符串（1-20 位） */
export function isValidOneBotId(id: string): boolean {
  return ONEBOT_ID_RE.test(id);
}

/**
 * 解析并校验 wire 参数中的 ID 字段（兼容 string/number 两种 JSON 形态）。
 * 非法（缺失/非数字/超长/小数/负数等）一律返回 null，由调用方按 BAD_PARAM 处置。
 */
export function parseOneBotIdParam(value: unknown): string | null {
  const id =
    typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
  return id !== null && isValidOneBotId(id) ? id : null;
}

// ---------------------------------------------------------------------------
// AstrLink 声明的 message_id ID 空间（ARCH §5.1：int64 → string）
// ---------------------------------------------------------------------------

/** 进程内 message_id 序号（同一毫秒内最多 100 个，循环取用） */
let messageIdSeq = 0;

/**
 * 生成下一个 message_id（AstrLink 自声明 ID 空间，上报给插件生态）。
 * 形如 `Date.now() * 100 + seq`（15 位数字，int64 安全，重启后单调不回退）。
 */
export function newMessageId(): string {
  messageIdSeq = (messageIdSeq + 1) % 100;
  return String(Date.now() * 100 + messageIdSeq);
}
