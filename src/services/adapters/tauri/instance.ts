/**
 * TauriInstanceService：实例配置 CRUD + 真实连接拨测（IInstanceService 真实实现）。
 *
 * 语义：
 * - list() 对 accessToken 做掩码回传（D7：UI 永不明文回显；'******' 为掩码标记）；
 * - save() 收到掩码 '******' 或留空时保留库中原值（编辑其余字段不误清 token）；
 *   校验走共享实现 validateInstanceConfig（非本机实例强制 token；公网 ws 仅表单提示，内部规格 §3.1）；
 * - V8（好友列表绑定实例名单）：save() 同步该实例的内置好友行（contacts.remote_id='10000',
 *   origin='instance'）——name/avatar 默认取实例 displayName/avatarPath，dirty=1 的条目豁免
 *   （用户在好友编辑入口自定义后停止跟随）；新建实例即产生好友条目，删除实例经 FK 级联清理；
 * - remove() 级联清除依赖 FK ON DELETE CASCADE（V1 外键约定）；
 * - testConnection() 真实一次性 WS 建连 + 上报 lifecycle.connect + 收关（2s 拨测窗口），
 *   不落库、不写入任何状态。
 *
 * 安全铁律：全部 SQL 使用 $N 占位符参数绑定；日志/详情不含任何凭据字面量。
 */

import { invoke } from '@tauri-apps/api/core';

import { t } from '@/lib/i18n';
import type { ConnectionTestResult, IInstanceService } from '@/services/instance';
import type { InstanceConfig } from '@/types';
import { WS_AUTH_HEADER, WS_CLIENT_ROLE_HEADER, WS_CLIENT_ROLE_UNIVERSAL, WS_SELF_ID_HEADER } from '@/types';
import { newLocalId, normalizeWsUrl, nowUnixSec, validateInstanceConfig, wsOriginKey, deriveBotSelfId } from '@/services/utils';
import { buildLifecycleConnectEvent, serializeEvent } from '@/services/onebot';
import { PERSONA_PEER_ID, instanceFriendDefaultName, type IContactService } from '@/services/contacts';
import type { SqlDriver } from './db';
import { KEYRING_SENTINEL, createDefaultSecretStore, resolveStoredToken, type SecretStore } from './secrets';
import type { WSFactory } from './transport';
import { describeWsError } from './transport';

/** accessToken 掩码（与 MockInstanceService.list 回传约定一致） */
const TOKEN_MASK = '******';

/** 拨测窗口（任务书：2s 内连上即 ok） */
const TEST_CONNECT_TIMEOUT_MS = 2000;

/**
 * 内置实例好友同步（V9，固定 SQL 字面量 + $N 参数绑定，无拼接）：
 * - 新建实例：插入 origin='instance'、remote_id=该实例机器人派生 ID 的内置好友行
 *   （V9 前为常量 '10000'，多实例同号无法区分；现按实例轮换，与 wire self_id 同源）；
 * - 编辑实例：dirty=0 时更新 name/avatar_file 为实例默认资料；dirty=1 时保留用户自定义值；
 * - origin 恒落 'instance'（若历史脏数据为 manual，一并接管归一，防内置条目缺失）；
 * - remark 不参与同步（用户备注独立保留）；updated_at 随实例保存刷新。
 * 冲突键为 (instance_id, kind, remote_id)：实例机器人 ID 由连接层同一函数派生，天然稳定。
 */
const UPSERT_INSTANCE_FRIEND_SQL = `
  INSERT INTO contacts (instance_id, remote_id, kind, name, remark, avatar_file, updated_at, origin, dirty)
  VALUES ($1, $2, 'friend', $3, '', $4, $5, 'instance', 0)
  ON CONFLICT(instance_id, kind, remote_id) DO UPDATE SET
    name = CASE WHEN contacts.dirty = 0 THEN excluded.name ELSE contacts.name END,
    avatar_file = CASE WHEN contacts.dirty = 0 THEN excluded.avatar_file ELSE contacts.avatar_file END,
    origin = 'instance',
    dirty = contacts.dirty,
    updated_at = excluded.updated_at`;

/**
 * V9 重键：把旧的常量内置行（remote_id='10000'）改到实例派生 ID。
 * 仅在目标 ID 尚无内置行时执行（幂等；重复保存实例不产生额外写入）。
 */
const REKEY_INSTANCE_FRIEND_SQL = `
  UPDATE contacts SET remote_id = $2
  WHERE instance_id = $1 AND kind = 'friend' AND origin = 'instance' AND remote_id = $3
    AND NOT EXISTS (
      SELECT 1 FROM contacts c
      WHERE c.instance_id = $1 AND c.kind = 'friend' AND c.remote_id = $2
    )`;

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
  private readonly secrets: SecretStore;

  constructor(
    db: Promise<SqlDriver>,
    wsFactory: WSFactory,
    contacts: IContactService,
    secrets: SecretStore = createDefaultSecretStore(),
  ) {
    this.db = db;
    this.wsFactory = wsFactory;
    this.contacts = contacts;
    this.secrets = secrets;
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
    const id = cfg.id || newLocalId();
    const existing = await db.select<InstanceRow>('SELECT * FROM instances WHERE id = $1', [id]);
    const prev = existing[0];

    // 掩码回写保护：'******' 视为"沿用原 token"；留空同样沿用库中原值（UI 编辑态不回填明文）。
    // 必须在 validate 之前解析：否则编辑远端实例（表单 token 留空）会被误判为"未配置 token"。
    const prevToken = prev ? await resolveStoredToken(db, this.secrets, id, prev.access_token) : null;
    const token =
      cfg.accessToken && cfg.accessToken !== TOKEN_MASK
        ? cfg.accessToken
        : prevToken;

    const error = validateInstanceConfig({ ...cfg, wsUrl, ...(token ? { accessToken: token } : {}) });
    if (error) throw new Error(error);

    // 唯一性校验（用户拍板 2026-11-22）：同一地址+端口只允许一个实例；编辑自身除外
    const origin = wsOriginKey(wsUrl);
    if (origin) {
      const all = await db.select<Pick<InstanceRow, 'id' | 'name' | 'ws_url'>>('SELECT id, name, ws_url FROM instances');
      const dup = all.find((row) => row.id !== id && wsOriginKey(row.ws_url) === origin);
      if (dup) {
        throw new Error(
          t('已存在连接相同地址与端口的实例「{name}」，请直接编辑该实例或更换地址/端口', { name: dup.name }),
        );
      }
    }

    const heartbeat = Math.max(1, Math.floor(cfg.heartbeatIntervalSec || 15));
    const displayName = cfg.displayName?.trim() || null;
    const avatarPath = cfg.avatarPath || null;
    // 2026-12-03：botSelfId 设置已取消（UI 不再提供）；字段仅兼容旧调用方/旧库值。
    // 机器人身份恒由实例内部 id 派生（见下方 cleanup + 连接层 deriveBotSelfId）。
    const botSelfId = cfg.botSelfId?.trim() || null;
    const now = nowUnixSec();
    const identityRows = await db.select<{ qq_number: string }>('SELECT qq_number FROM virtual_identity WHERE id = 1');
    const identityQq = identityRows[0]?.qq_number ?? '';

    // 身份拆分（V7 兼容校验）：若旧调用方仍传 botSelfId，仍要求唯一且 ≠ 虚拟身份
    if (botSelfId) {
      // persona 内置好友标识为保留值，机器人账号不得占用（否则内置条目与机器人身份冲突）
      if (botSelfId === PERSONA_PEER_ID) {
        throw new Error(t('机器人账号 ID 不能使用系统保留值 {id}', { id: PERSONA_PEER_ID }));
      }
      if (identityQq === botSelfId) {
        throw new Error(t('机器人账号 ID 不能与虚拟身份（用户账号）相同'));
      }
      const dupBot = await db.select<{ id: string; name: string }>(
        'SELECT id, name FROM instances WHERE bot_self_id = $1 AND id <> $2',
        [botSelfId, id],
      );
      if (dupBot[0]) {
        throw new Error(t('机器人账号 ID {id} 已被实例「{name}」使用', { id: botSelfId, name: dupBot[0].name }));
      }
    }

    // 凭据托管至系统凭据库；SQLite 仅保存占位哨兵，绝不落盘明文 access_token
    if (token) {
      await this.secrets.set(id, token);
    } else {
      await this.secrets.delete(id);
    }
    const dbTokenMarker = token ? KEYRING_SENTINEL : null;

    if (prev) {
      await db.execute(
        `UPDATE instances SET name = $2, ws_url = $3, access_token = $4, heartbeat_interval = $5,
           enabled = $6, updated_at = $7, display_name = $8, avatar_path = $9, bot_self_id = $10 WHERE id = $1`,
        [id, cfg.name, wsUrl, dbTokenMarker, heartbeat, cfg.enabled ? 1 : 0, now, displayName, avatarPath, botSelfId],
      );
    } else {
      await db.execute(
        `INSERT INTO instances (id, name, ws_url, access_token, heartbeat_interval, enabled, created_at, updated_at, display_name, avatar_path, bot_self_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, cfg.name, wsUrl, dbTokenMarker, heartbeat, cfg.enabled ? 1 : 0, now, now, displayName, avatarPath, botSelfId],
      );
    }

    // V9：内置实例好友（每实例一条，origin='instance'）的账号 ID = 本实例机器人派生 ID
    // （与连接层 wire self_id 同源）。多实例各自一个 ID，联系人/群成员可区分。
    const instanceBotId = deriveBotSelfId(id, [identityQq, PERSONA_PEER_ID].filter((x): x is string => Boolean(x)));

    // 机器人账号不是好友：清理同 ID 的 friend/stranger 条目（2026-12-03：恒清理实例派生 ID；
    // 同时兼容旧配置值与旧库值——用户可能曾把机器人账号加成好友，导致 AstrBot 认错人）。
    // 内置条目（origin='instance'）永不清理：它的 remote_id 正是该派生 ID。
    const cleanupIds = new Set<string>([instanceBotId]);
    if (botSelfId) cleanupIds.add(botSelfId);
    if (prev?.bot_self_id) cleanupIds.add(prev.bot_self_id);
    cleanupIds.delete(PERSONA_PEER_ID);
    for (const botId of cleanupIds) {
      await db.execute(
        `DELETE FROM contacts WHERE instance_id = $1 AND remote_id = $2 AND kind IN ('friend', 'stranger')
         AND COALESCE(origin, 'manual') <> 'instance'`,
        [id, botId],
      );
    }

    // V9 兼容：把 V8 遗留的常量内置行（remote_id='10000'）重键到实例派生 ID（幂等；冲突则跳过）
    await db.execute(REKEY_INSTANCE_FRIEND_SQL, [id, instanceBotId, PERSONA_PEER_ID]);

    // 同步内置实例好友默认资料。默认资料 = 实例 displayName/avatarPath（displayName 空则实例
    // name）；dirty=1 时保留用户在好友编辑入口自定义的昵称/头像（SQL CASE 内判定，零 TS 拼接）。
    await db.execute(UPSERT_INSTANCE_FRIEND_SQL, [
      id,
      instanceBotId,
      instanceFriendDefaultName({ name: cfg.name, displayName }),
      avatarPath,
      now,
    ]);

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
    await this.secrets.delete(id).catch((err: unknown) => {
      console.warn(`[instance] 删除系统凭据库中的实例 token 失败（instanceId=${id}）`, err);
    });
    // 清理动态模块的实例令牌与旧来源凭据（feed:* 账号不在 instance:<id> 命名空间）
    await invoke('dynamic_clear_instance_secrets', { instanceIds: [id] }).catch((err: unknown) => {
      console.warn(`[instance] 清理动态凭据失败（instanceId=${id}）`, err);
    });
  }

  async testConnection(cfg: InstanceConfig): Promise<ConnectionTestResult> {
    // wsUrl 规范化（路径可省略自动补 /ws），与 save/connect 同口径
    const wsUrl = normalizeWsUrl(cfg.wsUrl);
    // token 解析（必须在 validate 之前）：表单明文优先；掩码或留空且已有实例 id 时回填库中原值
    // （编辑态拨测不因 UI 不回显而失败）
    let token = cfg.accessToken && cfg.accessToken !== TOKEN_MASK ? cfg.accessToken : null;
    if (!token && cfg.id) {
      try {
        const db = await this.db;
        const rows = await db.select<Pick<InstanceRow, 'access_token'>>(
          'SELECT access_token FROM instances WHERE id = $1',
          [cfg.id],
        );
        token = await resolveStoredToken(db, this.secrets, cfg.id, rows[0]?.access_token);
      } catch (err) {
        console.warn(`[instance] 拨测回填库中 token 失败（instanceId=${cfg.id}），按无 token 拨测`, err);
      }
    }
    const error = validateInstanceConfig({ ...cfg, wsUrl, ...(token ? { accessToken: token } : {}) });
    if (error) return { ok: false, detail: error };

    const identity = await this.contacts.getVirtualIdentity();
    if (!identity?.qqNumber) {
      return { ok: false, detail: t('尚未配置虚拟身份（账号 ID），请先完成虚拟身份向导再拨测') };
    }

    // 拨测身份：2026-12-03 起机器人身份恒为实例内部 id 派生值（旧 botSelfId 配置忽略）；
    // 新建实例尚无 id 时回退虚拟身份（仅握手探针，保存后实际连接会用派生值）
    const probeSelfId = cfg.id
      ? deriveBotSelfId(cfg.id, [identity.qqNumber, PERSONA_PEER_ID].filter((x): x is string => Boolean(x)))
      : identity.qqNumber;
    const headers: Record<string, string> = {
      [WS_SELF_ID_HEADER]: probeSelfId,
      [WS_CLIENT_ROLE_HEADER]: WS_CLIENT_ROLE_UNIVERSAL,
      ...(token ? { [WS_AUTH_HEADER]: `Bearer ${token}` } : {}),
    };

    const started = Date.now();
    let timedOut = false;
    try {
      const connectPromise = this.wsFactory(wsUrl, headers).then((ws) => {
        // 拨测超时后才建连成功：立即关闭迟到 socket，避免泄漏悬挂连接
        if (timedOut) {
          void ws.close().catch(() => undefined);
        }
        return ws;
      });
      const ws = await withTimeout(
        connectPromise,
        TEST_CONNECT_TIMEOUT_MS,
        t('连接超时（{seconds}s 内未完成握手）', { seconds: TEST_CONNECT_TIMEOUT_MS / 1000 }),
      );
      // 上报 lifecycle.connect 后立即收关（一次性拨测，不进入重连/心跳循环）
      await ws
        .send(JSON.stringify(serializeEvent(buildLifecycleConnectEvent(probeSelfId))))
        .catch(() => undefined);
      await ws.close().catch(() => undefined);
      return { ok: true, detail: t('握手成功（耗时 {ms}ms），lifecycle.connect 已上报', { ms: Date.now() - started }) };
    } catch (err) {
      timedOut = true;
      const reason = describeWsError(err).message;
      return {
        ok: false,
        detail: t('连接失败（耗时 {ms}ms）：{message}', { ms: Date.now() - started, message: reason }),
      };
    }
  }
}
