/**
 * Tauri 持久化底座：SQLite 打开 + 迁移执行 + app_settings 键名落定。
 *
 * 约定：
 * - 库文件 `astrlink.db`：默认落在 App 配置目录（Windows：%APPDATA%/com.astrlink.desktop/），
 *   plugin-sql 将 `sqlite:<name>` 相对名解析到该目录（插件内部自动建目录）；
 *   用户在设置页自定义「数据根目录」后（0.5.7），启动时按指针文件以
 *   `sqlite:<绝对路径>` 打开（见 datadir.ts / datadir.rs）。此处仍用 plugin-fs 做
 *   一次防御性目录确保（幂等）。
 * - 迁移只前进不回退（禁止破坏性重建）；版本水位用 `PRAGMA user_version`，按
 *   migrations.ts 清单依序执行（V1 全量建表 → V2 追加列），半途失败可重放（幂等 IF NOT EXISTS）。
 * - 外键级联：sqlx SqliteConnectOptions 默认 foreign_keys=on（对池内每条连接生效），
 *   打开后再显式执行一次 `PRAGMA foreign_keys = ON` 兜底（安全铁律的冗余保障）。
 * - SQL 一律 `$N` 占位符全参数绑定，禁止任何字符串拼接用户数据（安全铁律）。
 */

import Database from '@tauri-apps/plugin-sql';
import { mkdir } from '@tauri-apps/plugin-fs';
import { appConfigDir } from '@tauri-apps/api/path';
import { MIGRATIONS } from './migrations';
import { getDataDirInfo, resolveDbLoadPath, type DataDirInfo } from './datadir';

/** 语句执行结果（与 plugin-sql QueryResult 对齐，便于假驱动注入） */
export interface SqlExecuteResult {
  rowsAffected: number;
  lastInsertId?: number;
}

/** SQL 驱动最小接口（openAstrLinkDb 产出；测试注入假驱动模拟 SQLite 行为） */
export interface SqlDriver {
  execute(sql: string, params?: unknown[]): Promise<SqlExecuteResult>;
  select<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close?(): Promise<void>;
}

/** 打开参数（默认走 plugin-sql 真实驱动；db 注入后跳过全部 Tauri 依赖，供单测/冒烟） */
export interface OpenDbOptions {
  /** 注入既有驱动（测试用）；注入时 dbFile/ensureDir 均被忽略 */
  driver?: SqlDriver;
  /** 库文件名（默认 astrlink.db；必须是纯文件名——plugin-sql 强制拼接到 App 配置目录） */
  dbFile?: string;
  /** 是否执行 plugin-fs 目录确保（默认 true；纯单测环境可关闭以脱离 Tauri API） */
  ensureDir?: boolean;
}

/** 默认库文件名 */
export const DEFAULT_DB_FILE = 'astrlink.db';

/**
 * 打开 AstrLink 数据库：真实路径 = plugin-sql 驱动 + 目录确保 + PRAGMA + 迁移执行。
 * 失败向上抛出（工厂层缓存 Promise，让服务方法统一以同一错误失败）。
 */
export async function openAstrLinkDb(options: OpenDbOptions = {}): Promise<SqlDriver> {
  if (options.driver) {
    // 注入驱动同样启用外键级联（与真实 sqlx 语义对齐，测试即运行时行为）
    await options.driver.execute('PRAGMA foreign_keys = ON').catch(() => undefined);
    await runMigrations(options.driver);
    return options.driver;
  }

  const dbFile = options.dbFile ?? DEFAULT_DB_FILE;
  if (dbFile.includes('/') || dbFile.includes('\\') || dbFile.includes(':')) {
    throw new Error(`库文件名必须是纯文件名（plugin-sql 强制拼接到 App 配置目录）：${dbFile}`);
  }

  if (options.ensureDir !== false) {
    // plugin-fs 防御性目录确保（插件内部 autoCreate 也会建，幂等无害）
    await mkdir(await appConfigDir(), { recursive: true }).catch(() => undefined);
  }

  // 数据根目录解析（0.5.7）：自定义覆盖时用绝对路径打开，否则保持相对名（行为不变）。
  // 命令失败不阻断启动——退回默认目录，与历史版本一致
  let dirInfo: DataDirInfo | null = null;
  if (options.ensureDir !== false) {
    // 数据目录解析失败时必须失败关闭：退回默认库会与 Rust 动态后端（按指针打开）
    // 分裂到两个数据库，静默写错文件。
    try {
      dirInfo = await getDataDirInfo();
    } catch (err) {
      console.warn('[db] 读取数据目录配置失败，拒绝以默认目录兜底启动', err);
      throw new Error(`读取数据目录配置失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const db = await Database.load(resolveDbLoadPath(dirInfo, dbFile));
  const driver: SqlDriver = {
    execute: async (sql, params = []) => {
      const result = await db.execute(sql, params);
      return { rowsAffected: result.rowsAffected, ...(result.lastInsertId !== undefined ? { lastInsertId: result.lastInsertId } : {}) };
    },
    select: <T,>(sql: string, params: unknown[] = []): Promise<T[]> =>
      db.select<T[]>(sql, params) as Promise<T[]>,
    close: async () => {
      await db.close();
    },
  };

  // 外键级联兜底（sqlx 默认已开启，见文件头约定）；再跑迁移
  await driver.execute('PRAGMA foreign_keys = ON');
  await driver.execute('PRAGMA secure_delete = ON');
  await runMigrations(driver);
  return driver;
}

/** 按版本水位执行迁移清单（只前进不回退；语句幂等，可重放） */
async function runMigrations(driver: SqlDriver): Promise<void> {
  let current = 0;
  try {
    const rows = await driver.select<{ user_version: number }>('PRAGMA user_version');
    current = Number(rows[0]?.user_version ?? 0);
  } catch (err) {
    // 水位读取失败视为 0（全新库/驱动不支持 PRAGMA select）；迁移语句自身幂等保证安全
    console.warn('[db] 读取 schema 版本水位失败，按全新库执行迁移', err);
    current = 0;
  }
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    // plugin-sql 连接池跨 execute 不保证同连接（见 data.ts 头注释），此处不使用事务：
    // 迁移语句按幂等口径设计，V2/V3/V5/V7 的 ALTER TABLE ADD COLUMN 在中断重放时
    // 可能遇到 duplicate column name（SQLite 不支持 ADD COLUMN IF NOT EXISTS）——该错误
    // 表示列已落位，视为已应用并继续；水位在 post 之后写，半途失败则下次启动重放。
    for (const statement of migration.statements) {
      try {
        await driver.execute(statement);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/duplicate column name/i.test(message)) continue;
        throw err;
      }
    }
    if (migration.post) {
      await migration.post(driver);
    }
    // 版本水位写入（字面量为模块内常量数字，非用户数据）
    await driver.execute(`PRAGMA user_version = ${migration.version}`);
  }
}

// ---------------------------------------------------------------------------
// app_settings 键名落定（值统一 JSON 编码存储，见 migrations.ts V1 注释）
// ---------------------------------------------------------------------------

/** app_settings 键名清单（前端设置页与服务层共用；新增键必须在此登记） */
export const APP_SETTING_KEYS = {
  /** 输出模式：'default'（直接完整显示，默认）| 'streaming'（新接收消息逐条打字机），内部规格 §4.8 */
  STREAM_MODE: 'stream_mode',
  /** 历史遗留：分段聚合窗口（毫秒）。当前逐条打字机方案不使用；保留键位仅为口径一致 */
  AGGREGATE_WINDOW_MS: 'aggregate_window_ms',
  /** 主题：'light' | 'dark' | 'system'（跟随系统，默认），M6 深浅色打磨用 */
  THEME: 'theme',
  /** 动态本地 HTTP 服务端口（默认 18765；仅监听 127.0.0.1，冲突时状态可见） */
  FEED_SERVICE_PORT: 'feed_service_port',
  /** 旧外部来源后台同步间隔（秒，默认 300；应用启动后先同步一次） */
  FEED_LEGACY_SYNC_INTERVAL_SEC: 'feed_legacy_sync_interval_sec',
} as const;

/** app_settings 默认值（键名 → JSON 反序列化后的值） */
export const APP_SETTING_DEFAULTS: Record<(typeof APP_SETTING_KEYS)[keyof typeof APP_SETTING_KEYS], unknown> = {
  [APP_SETTING_KEYS.STREAM_MODE]: 'default',
  [APP_SETTING_KEYS.AGGREGATE_WINDOW_MS]: 2000,
  [APP_SETTING_KEYS.THEME]: 'system',
  [APP_SETTING_KEYS.FEED_SERVICE_PORT]: 18765,
  [APP_SETTING_KEYS.FEED_LEGACY_SYNC_INTERVAL_SEC]: 300,
};

/** 读取设置项（JSON 解码；不存在或损坏时返回缺省值） */
export async function getAppSetting<T>(db: SqlDriver, key: string): Promise<T | null> {
  const rows = await db.select<{ value: string }>('SELECT value FROM app_settings WHERE key = $1', [key]);
  const raw = rows[0]?.value;
  if (raw === undefined) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    console.warn(`[db] 设置项 ${key} 的值不是合法 JSON，已返回缺省`);
    return null;
  }
}

/** 写入设置项（JSON 编码；upsert） */
export async function setAppSetting(db: SqlDriver, key: string, value: unknown): Promise<void> {
  await db.execute(
    `INSERT INTO app_settings (key, value) VALUES ($1, $2)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, JSON.stringify(value)],
  );
}
