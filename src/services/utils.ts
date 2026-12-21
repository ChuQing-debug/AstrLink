/**
 * 服务层共享小工具（Mock 与 Tauri 双适配器共用；跨域复用须经评审，ARCH §3）。
 */
import { t } from '@/lib/i18n';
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
// 实例配置校验（Mock 与 Tauri 双适配器共用，内部规格 §3.1：远端实例强制 access_token）
// ---------------------------------------------------------------------------

/** 本机地址主机名集合（命中即视为本机实例；兼容 WHATWG URL 对 IPv6 的 [::1] 形态） */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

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

/** 解析 wsUrl 的规范化小写主机名（畸形地址返回 null） */
function parseWsHost(wsUrl: string): string | null {
  try {
    return new URL(wsUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** 判断 wsUrl 是否指向本机回环地址 */
export function isLocalWsHost(wsUrl: string): boolean {
  const host = parseWsHost(wsUrl);
  return host !== null && LOCAL_HOSTS.has(host);
}

/** 私有/非公网 IPv4 段（RFC1918 + 环回 + 链路本地 + CGNAT + 0.0.0.0/8） */
function isPrivateIPv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((part) => Number(part));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = nums;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/** 私有/非公网 IPv6 段（ULA fc00::/7、链路本地 fe80::/10） */
function isPrivateIPv6(host: string): boolean {
  return host.startsWith('fc') || host.startsWith('fd') || /^fe[89ab]/.test(host);
}

/**
 * 主机名（已规范化小写）是否属于本机/局域网私有地址：
 * - 回环：localhost / 127.0.0.0/8 / [::1]；
 * - IPv4 私有：RFC1918、链路本地 169.254/16、CGNAT 100.64/10（含 Tailscale）、0.0.0.0/8；
 * - IPv6 私有：ULA fc00::/7、链路本地 fe80::/10；
 * - mDNS/保留域名 .local / .localhost（解析目标仅限本机链路）。
 * 普通域名与单标签主机名无法静态判定归属，按公网处理（公网 ws:// 会触发风险提示）。
 */
function isPrivateHost(host: string): boolean {
  if (LOCAL_HOSTS.has(host)) return true;
  if (host.endsWith('.local') || host.endsWith('.localhost')) return true;
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) return isPrivateIPv4(bare);
  return bare.includes(':') && isPrivateIPv6(bare);
}

/** 判断 wsUrl 是否指向本机或局域网私有地址（判定规则见 isPrivateHost） */
export function isPrivateWsHost(wsUrl: string): boolean {
  const host = parseWsHost(wsUrl);
  return host !== null && isPrivateHost(host);
}

/**
 * 公网明文 ws:// 风险判定（仅用于 UI 非阻塞提示，不参与配置校验）：
 * 主机为公网地址且协议为 ws:// 时返回 true；wss://、本机/局域网私有地址、畸形地址返回 false。
 * 2026-12-12 策略调整：公网不再强制 wss://，由本函数驱动表单内风险提示，用户确认后可继续连接。
 */
export function isInsecurePublicWs(wsUrl: string): boolean {
  const raw = wsUrl.trim();
  if (!/^ws:\/\//i.test(raw)) return false;
  const host = parseWsHost(raw);
  return host !== null && !isPrivateHost(host);
}

/** 实例名称最大字符数（与机器人昵称同上限，避免名称过长在列表中溢出） */
export const MAX_INSTANCE_NAME_CHARS = 20;

/**
 * 实例配置校验：返回 null 表示通过，否则为面向 UI 的中文错误说明。
 * 规则：名称/地址非空、名称最长 20 字符、机器人昵称最长 20 字符、
 * 地址必须为 ws:// 或 wss:// 前缀（大小写不敏感，与连接层 connect 前置校验语义一致）、
 * 地址可解析、非本机实例（含局域网）必须配置 access_token。
 * 2026-12-12 策略调整：取消「公网必须 wss://」硬校验；公网 ws:// 仅由 UI 非阻塞提示风险
 * （判定见 isInsecurePublicWs），用户确认风险后仍可保存/连接。
 */
export function validateInstanceConfig(cfg: InstanceConfig): string | null {
  const name = cfg.name.trim();
  if (!name) return t('实例名称不能为空');
  if (name.length > MAX_INSTANCE_NAME_CHARS) return t('实例名称最长 20 个字符');
  const displayName = cfg.displayName?.trim();
  if (displayName && displayName.length > 20) return t('昵称最长 20 个字符');
  const trimmedUrl = cfg.wsUrl.trim();
  if (!trimmedUrl) return t('WS 地址不能为空');
  if (!/^wss?:\/\//i.test(trimmedUrl)) return t('WS 地址必须以 ws:// 或 wss:// 开头：{url}', { url: cfg.wsUrl });
  const host = parseWsHost(trimmedUrl);
  if (!host) return t('WS 地址格式无效：{url}', { url: cfg.wsUrl });
  const isLocal = LOCAL_HOSTS.has(host);
  if (!isLocal && !cfg.accessToken) return t('远端实例必须配置 access_token');
  // 身份拆分（V7）：机器人账号 ID 可选；配置时必须为 5-20 位数字（与用户账号同形态）
  const botSelfId = cfg.botSelfId?.trim();
  if (botSelfId && !/^\d{5,20}$/.test(botSelfId)) return t('机器人账号 ID 必须为 5-20 位数字');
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

// ---------------------------------------------------------------------------
// 身份拆分（2026-11-30 用户拍板）：虚拟身份 = 用户；实例 = 机器人
// ---------------------------------------------------------------------------

/** FNV-1a 32 位哈希（稳定、无依赖；仅用于派生 bot ID，不做安全用途） */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 从实例内部 id 稳定派生机器人账号 ID（9 位数字，重启/重连/改名均不变）。
 *
 * 背景：AstrBot 把反向 WS 的 `X-Self-ID`/lifecycle self_id 当作机器人账号；此前该值与
 * 虚拟身份相同，导致 AstrBot 将「机器人账号」与「用户发送者」认成同一人。身份拆分后：
 * - 虚拟身份（qqNumber/nickname）= 用户（消息发送者、主会话 peer）；
 * - 实例 = 机器人，wire self_id 由本函数派生（实例显示昵称作机器人昵称）。
 *
 * `exclude` 用于避开虚拟身份/保留 ID（命中则加盐重算）；不遍历联系人——9 位随机范围
 * （1e8-9e8）与好友 ID 碰撞概率可忽略，且碰撞仅影响该 friend 的寻址（群/私聊均可手改）。
 */
export function deriveBotSelfId(instanceId: string, exclude: readonly string[] = []): string {
  const excluded = new Set(exclude);
  let candidate = '';
  for (let salt = 0; salt < 100; salt += 1) {
    candidate = String(100_000_000 + (fnv1a32(`${instanceId}#${salt}`) % 900_000_000));
    if (!excluded.has(candidate)) return candidate;
  }
  // 理论不可达（排除集极小）；返回最后一轮回退值保证确定性
  return candidate;
}
