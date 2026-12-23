/**
 * TauriDataService：本地数据管理真实实现（设置页「数据管理」）。
 *
 * 关键约束（2026-11-30 核查）：
 * - plugin-sql 的 SQLite 连接池默认多连接，跨 `execute` 的 BEGIN/COMMIT 不保证同连接，
 *   故不使用事务；删除语句按「子表 → 父表」顺序逐条执行，且全部幂等（失败重试安全）。
 * - sqlx 对池内每条连接默认 `foreign_keys=ON`（见 db.ts 文件头），显式删除顺序已规避级联依赖。
 * - 只清数据、不删库文件：表结构与 `PRAGMA user_version` 保留，迁移不会重放。
 * - 运行缓存 = media_cache 表 + 媒体缓存文件（应用缓存目录 astrlink-media/，M2 实装）：
 *   clearCache 先经 MediaService 删除缓存目录文件，再清 media_cache 表（幂等）；重置应用同理。
 */
import { invoke } from '@tauri-apps/api/core';

import type { DataStats, IDataService } from '@/services/data';
import type { IMediaService } from '@/services/media';
import type { SqlDriver } from './db';
import { createDefaultSecretStore, type SecretStore } from './secrets';

/** 聊天记录清理语句（子表 → 父表；幂等） */
const CLEAR_CHAT_STATEMENTS = [
  'DELETE FROM message_id_map',
  'DELETE FROM messages',
  'DELETE FROM sessions',
  'DELETE FROM forwards',
  'DELETE FROM admin_log',
] as const;

/** 联系人清理语句（群成员 → 手动联系人；V8：内置实例好友行保留，好友列表恒绑定实例名单） */
const CLEAR_CONTACT_STATEMENTS = [
  'DELETE FROM contact_tombstones',
  'DELETE FROM group_members',
  "DELETE FROM contacts WHERE origin <> 'instance'",
] as const;

/**
 * 重置应用清表语句：聊天 + 联系人 + 其余实例级表 → 实例 → 全局表。
 * 顺序保证任一时刻外键引用方先于被引用方删除（不依赖级联）。
 */
const RESET_STATEMENTS = [
  ...CLEAR_CHAT_STATEMENTS,
  'DELETE FROM dynamic_posts',
  // V11 动态后端表（子表→父表；外部来源配置与插件心跳随实例清理）
  'DELETE FROM feed_likes',
  'DELETE FROM feed_comments',
  'DELETE FROM feed_posts',
  'DELETE FROM feed_plugin_clients',
  'DELETE FROM feed_sources',
  ...CLEAR_CONTACT_STATEMENTS,
  'DELETE FROM instances',
  'DELETE FROM virtual_identity',
  'DELETE FROM media_cache',
  'DELETE FROM app_settings',
] as const;

/** 尽力回收磁盘空间（失败仅告警，不影响删除结果） */
async function vacuumBestEffort(db: SqlDriver): Promise<void> {
  try {
    await db.execute('VACUUM');
  } catch (err) {
    console.warn('[data] VACUUM 失败（磁盘空间暂未回收，数据已清理）', err);
  }
}

/** Tauri 数据管理服务 */
export class TauriDataService implements IDataService {
  private readonly dbPromise: Promise<SqlDriver>;
  private readonly secrets: SecretStore;
  private readonly media: Pick<IMediaService, 'clearCache'> | null;

  constructor(
    dbPromise: Promise<SqlDriver>,
    secrets: SecretStore = createDefaultSecretStore(),
    media?: Pick<IMediaService, 'clearCache'>,
  ) {
    this.dbPromise = dbPromise;
    this.secrets = secrets;
    this.media = media ?? null;
  }

  async getStats(): Promise<DataStats> {
    const db = await this.dbPromise;
    const [cacheRows, messageRows, sessionRows, contactRows, groupRows, memberRows] = await Promise.all([
      db.select<{ count: number; size: number }>(
        'SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS size FROM media_cache',
      ),
      db.select<{ count: number }>('SELECT COUNT(*) AS count FROM messages'),
      db.select<{ count: number }>('SELECT COUNT(*) AS count FROM sessions'),
      // 好友 + 陌生人（V8：内置实例好友 origin='instance' 为实例绑定条目，不计入用户联系人）
      db.select<{ count: number }>(
        "SELECT COUNT(*) AS count FROM contacts WHERE kind IN ('friend', 'stranger') AND origin <> 'instance'",
      ),
      db.select<{ count: number }>("SELECT COUNT(*) AS count FROM contacts WHERE kind = 'group'"),
      db.select<{ count: number }>('SELECT COUNT(*) AS count FROM group_members'),
    ]);
    return {
      cache: {
        entryCount: Number(cacheRows[0]?.count ?? 0),
        sizeBytes: Number(cacheRows[0]?.size ?? 0),
      },
      chat: {
        messageCount: Number(messageRows[0]?.count ?? 0),
        sessionCount: Number(sessionRows[0]?.count ?? 0),
      },
      contacts: {
        contactCount: Number(contactRows[0]?.count ?? 0),
        groupCount: Number(groupRows[0]?.count ?? 0),
        memberCount: Number(memberRows[0]?.count ?? 0),
      },
    };
  }

  async clearCache(): Promise<void> {
    if (this.media) {
      try {
        await this.media.clearCache();
      } catch (err) {
        console.warn('[data] 清空媒体缓存目录失败（继续清 media_cache 表）', err);
      }
    }
    const db = await this.dbPromise;
    await db.execute('DELETE FROM media_cache');
  }

  async clearChatHistory(): Promise<void> {
    const db = await this.dbPromise;
    for (const sql of CLEAR_CHAT_STATEMENTS) await db.execute(sql);
    await vacuumBestEffort(db);
  }

  async clearContacts(): Promise<void> {
    const db = await this.dbPromise;
    for (const sql of CLEAR_CONTACT_STATEMENTS) await db.execute(sql);
    await vacuumBestEffort(db);
  }

  async resetApp(): Promise<void> {
    if (this.media) {
      try {
        await this.media.clearCache();
      } catch (err) {
        console.warn('[data] 清空媒体缓存目录失败（继续重置数据表）', err);
      }
    }
    const db = await this.dbPromise;
    const instanceRows = await db.select<{ id: string }>('SELECT id FROM instances');
    if (instanceRows.length > 0) {
      const ids = instanceRows.map((row) => row.id);
      await this.secrets.clear(ids).catch((err: unknown) => {
        console.warn('[data] 清理系统凭据库中的实例 token 失败', err);
      });
      // 动态模块凭据（实例令牌 / 旧来源访问凭据）同属系统凭据库，重置需一并清除
      await invoke('dynamic_clear_instance_secrets', { instanceIds: ids }).catch((err: unknown) => {
        console.warn('[data] 清理动态模块系统凭据失败', err);
      });
    }
    for (const sql of RESET_STATEMENTS) await db.execute(sql);
    // 动态媒体文件不在 SQLite 内，重置需同步清空 <数据根>/feed-media
    await invoke('dynamic_clear_feed_media').catch((err: unknown) => {
      console.warn('[data] 清理动态媒体目录失败', err);
    });
    // admin_log 自增游标归零（若 sqlite_sequence 不存在则忽略；重置后新日志从 1 开始）
    try {
      await db.execute("DELETE FROM sqlite_sequence WHERE name = 'admin_log'");
    } catch (err) {
      console.warn('[data] 重置 sqlite_sequence 失败（自增游标保留，无数据影响）', err);
    }
    await vacuumBestEffort(db);
  }

  async close(): Promise<void> {
    const db = await this.dbPromise;
    await db.close?.();
  }
}
