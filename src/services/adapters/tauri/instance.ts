/**
 * TauriInstanceService：实例配置 CRUD + 真实连接拨测（IInstanceService 真实实现）。
 *
 * 语义：
 * - list() 对 accessToken 做掩码回传（D7：UI 永不明文回显；'******' 为掩码标记）；
 * - save() 收到掩码 '******' 时保留库中原值（编辑其余字段不误清 token）；
 *   校验走共享实现 validateInstanceConfig（远端实例强制 token，SPEC §3.1）；
 * - remove() 级联清除依赖 FK ON DELETE CASCADE（V1 外键约定）；
 * - testConnection() 真实一次性 WS 建连 + 上报 lifecycle.connect + 收关（2s 拨测窗口），
 *   不落库、不写入任何状态。
 *
 * 安全铁律：全部 SQL 使用 $N 占位符参数绑定；日志/详情不含任何凭据字面量。
 */

import type { ConnectionTestResult, IInstanceService } from '@/services/instance';
import type { InstanceConfig } from '@/types';
import { WS_AUTH_HEADER, WS_CLIENT_ROLE_HEADER, WS_CLIENT_ROLE_UNIVERSAL, WS_SELF_ID_HEADER } from '@/types';
import { newLocalId, normalizeWsUrl, nowUnixSec, validateInstanceConfig, wsOriginKey } from '@/services/utils';
import { buildLifecycleConnectEvent, serializeEvent } from '@/services/onebot';
import type { IContactService } from '@/services/contacts';
import type { SqlDriver } from './db';
import type { WSFactory } from './transport';
import { describeWsError } from './transport';

/** accessToken 掩码（与 MockInstanceService.list 回传约定一致） */
const TOKEN_MASK = '******';

/** 拨测窗口（任务书：2s 内连上即 ok） */
const TEST_CONNECT_TIMEOUT_MS = 2000;

/** instances 表行 */
interface InstanceRow {
  id: string;
  name: string;
  ws_url: string;
  access_token: string | null;
  heartbeat_interval: number;
  enabled: number;
  display_name: string | null;
  avatar_path: string | null;
  bot_self_id: string | null;
}

/** 库行 → 领域配置（token 掩码） */
function rowToConfig(row: InstanceRow): InstanceConfig {
  return {
    id: row.id,
    name: row.name,
    wsUrl: row.ws_url,
    ...(row.access_token ? { accessToken: TOKEN_MASK } : {}),
    heartbeatIntervalSec: Number(row.heartbeat_interval ?? 15),
    enabled: Number(row.enabled) === 1,
    ...(row.display_name ? { displayName: row.display_name } : {}),
    ...(row.avatar_path ? { avatarPath: row.avatar_path } : {}),
    ...(row.bot_self_id ? { botSelfId: row.bot_self_id } : {}),
  };
}

/** 带超时的竞速（拨测窗口内未建连即失败） */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export class TauriInstanceService implements IInstanceService {
  private readonly db: Promise<SqlDriver>;
  private readonly wsFactory: WSFactory;
  private readonly contacts: IContactService;

  constructor(db: Promise<SqlDriver>, wsFactory: WSFactory, contacts: IContactService) {
    this.db = db;
    this.wsFactory = wsFactory;
    this.contacts = contacts;
  }

  async list(): Promise<InstanceConfig[]> {
    const db = await this.db;
    const rows = await db.select<InstanceRow>('SELECT * FROM instances ORDER BY created_at ASC, id ASC');
    return rows.map(rowToConfig);
  }

  async save(cfg: InstanceConfig): Promise<InstanceConfig> {
    const db = await this.db;
    // wsUrl 规范化先行（路径可省略，自动补 /ws）；校验针对规范化后的地址
    const wsUrl = normalizeWsUrl(cfg.wsUrl);
    const error = validateInstanceConfig({ ...cfg, wsUrl });
    if (error) throw new Error(error);

    const id = cfg.id || newLocalId();

    // 唯一性校验（用户拍板 2026-11-22）：同一地址+端口只允许一个实例；编辑自身除外
    const origin = wsOriginKey(wsUrl);
    if (origin) {
      const all = await db.select<Pick<InstanceRow, 'id' | 'name' | 'ws_url'>>('SELECT id, name, ws_url FROM instances');
      const dup = all.find((row) => row.id !== id && wsOriginKey(row.ws_url) === origin);
      if (dup) {
        throw new Error(`已存在连接相同地址与端口的实例「${dup.name}」，请直接编辑该实例或更换地址/端口`);
      }
    }
    const existing = await db.select<InstanceRow>('SELECT * FROM instances WHERE id = $1', [id]);
    const prev = existing[0];

    // 掩码回写保护：'******' 视为"沿用原 token"；本机实例允许为空
    const token =
      cfg.accessToken && cfg.accessToken !== TOKEN_MASK
        ? cfg.accessToken
        : (prev?.access_token ?? null);

    const heartbeat = Math.max(1, Math.floor(cfg.heartbeatIntervalSec || 15));
    const displayName = cfg.displayName?.trim() || null;
    const avatarPath = cfg.avatarPath || null;
    const botSelfId = cfg.botSelfId?.trim() || null;
    const now = nowUnixSec();

    // 身份拆分（V7）：机器人账号 ID 必须全局唯一且 ≠ 虚拟身份（用户账号）
    if (botSelfId) {
      const identityRows = await db.select<{ qq_number: string }>('SELECT qq_number FROM virtual_identity WHERE id = 1');
      if (identityRows[0]?.qq_number === botSelfId) {
        throw new Error('机器人账号 ID 不能与虚拟身份（用户账号）相同');
      }
      const dupBot = await db.select<{ id: string; name: string }>(
        'SELECT id, name FROM instances WHERE bot_self_id = $1 AND id <> $2',
        [botSelfId, id],
      );
      if (dupBot[0]) {
        throw new Error(`机器人账号 ID ${botSelfId} 已被实例「${dupBot[0].name}」使用`);
      }
    }

    if (prev) {
      await db.execute(
        `UPDATE instances SET name = $2, ws_url = $3, access_token = $4, heartbeat_interval = $5,
           enabled = $6, updated_at = $7, display_name = $8, avatar_path = $9, bot_self_id = $10 WHERE id = $1`,
        [id, cfg.name, wsUrl, token, heartbeat, cfg.enabled ? 1 : 0, now, displayName, avatarPath, botSelfId],
      );
    } else {
      await db.execute(
        `INSERT INTO instances (id, name, ws_url, access_token, heartbeat_interval, enabled, created_at, updated_at, display_name, avatar_path, bot_self_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, cfg.name, wsUrl, token, heartbeat, cfg.enabled ? 1 : 0, now, now, displayName, avatarPath, botSelfId],
      );
    }

    // 机器人账号不是好友：配置 botSelfId 后清理同 ID 的 friend/stranger 条目
    //（历史上用户可能把机器人账号加成好友来聊天，导致以其身份发言 → AstrBot 认错人）
    if (botSelfId) {
      await db.execute(
        `DELETE FROM contacts WHERE instance_id = $1 AND remote_id = $2 AND kind IN ('friend', 'stranger')`,
        [id, botSelfId],
      );
    }

    // 回传掩码形态（UI 永不明文回显，D7）
    return {
      id,
      name: cfg.name,
      wsUrl,
      ...(token ? { accessToken: TOKEN_MASK } : {}),
      heartbeatIntervalSec: heartbeat,
      enabled: cfg.enabled,
      ...(displayName ? { displayName } : {}),
      ...(avatarPath ? { avatarPath } : {}),
      ...(botSelfId ? { botSelfId } : {}),
    };
  }

  async remove(id: string): Promise<void> {
    const db = await this.db;
    await db.execute('DELETE FROM instances WHERE id = $1', [id]);
  }

  async testConnection(cfg: InstanceConfig): Promise<ConnectionTestResult> {
    // wsUrl 规范化（路径可省略自动补 /ws），与 save/connect 同口径
    const wsUrl = normalizeWsUrl(cfg.wsUrl);
    const error = validateInstanceConfig({ ...cfg, wsUrl });
    if (error) return { ok: false, detail: error };

    const identity = await this.contacts.getVirtualIdentity();
    if (!identity?.qqNumber) {
      return { ok: false, detail: '尚未配置虚拟身份（账号 ID），请先完成虚拟身份向导再拨测' };
    }

    // token 解析：表单明文优先；掩码或留空且已有实例 id 时回填库中原值（编辑态拨测不因 UI 不回显而失败）
    let token = cfg.accessToken && cfg.accessToken !== TOKEN_MASK ? cfg.accessToken : null;
    if (!token && cfg.id) {
      try {
        const db = await this.db;
        const rows = await db.select<Pick<InstanceRow, 'access_token'>>(
          'SELECT access_token FROM instances WHERE id = $1',
          [cfg.id],
        );
        token = rows[0]?.access_token ?? null;
      } catch (err) {
        console.warn(`[instance] 拨测回填库中 token 失败（instanceId=${cfg.id}），按无 token 拨测`, err);
      }
    }

    const headers: Record<string, string> = {
      [WS_SELF_ID_HEADER]: identity.qqNumber,
      [WS_CLIENT_ROLE_HEADER]: WS_CLIENT_ROLE_UNIVERSAL,
      ...(token ? { [WS_AUTH_HEADER]: `Bearer ${token}` } : {}),
    };

    const started = Date.now();
    try {
      const ws = await withTimeout(
        this.wsFactory(wsUrl, headers),
        TEST_CONNECT_TIMEOUT_MS,
        `连接超时（${TEST_CONNECT_TIMEOUT_MS / 1000}s 内未完成握手）`,
      );
      // 上报 lifecycle.connect 后立即收关（一次性拨测，不进入重连/心跳循环）
      await ws
        .send(JSON.stringify(serializeEvent(buildLifecycleConnectEvent(identity.qqNumber))))
        .catch(() => undefined);
      await ws.close().catch(() => undefined);
      return { ok: true, detail: `握手成功（耗时 ${Date.now() - started}ms），lifecycle.connect 已上报` };
    } catch (err) {
      const reason = describeWsError(err).message;
      return { ok: false, detail: `连接失败（耗时 ${Date.now() - started}ms）：${reason}` };
    }
  }
}
