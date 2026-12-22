/**
 * V5/V6/V8 迁移单测（node:sqlite 真实 SQL 语义）：
 * - 存量库升级：V4 水位库（预置 instance + contacts 行）经 openAstrLinkDb 升级后
 *   contacts 新列 origin/dirty 存在（TEXT/INTEGER、NOT NULL、常量默认 'manual'/0），
 *   存量行落默认值（旧数据零感知），V8 为存量实例补插内置好友行；全链水位=8；
 * - 新库全链 V1→V8：openAstrLinkDb 一次到位建全 12 张表（10 领域表 + message_id_map +
 *   group_members）、contacts 列齐全、V8 内置好友回填（无实例时零行）；
 * - 幂等：重复 open 水位不回退、迁移重放零副作用（行数不变）；
 * - 清单口径：SCHEMA_VERSION=8 且 MIGRATIONS 依序登记到 V8（防漏登记漂移）；
 *   V5 专属断言（origin/dirty 两列 ADD COLUMN）保留不动。
 * 不修改 src/；仅消费 migrations.ts 声明的语句与 openAstrLinkDb 注入驱动路径。
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

import { openAstrLinkDb, type SqlDriver } from '@/services/adapters/tauri/db';
import {
  MIGRATION_V1_STATEMENTS,
  MIGRATION_V2_STATEMENTS,
  MIGRATION_V3_STATEMENTS,
  MIGRATION_V4_STATEMENTS,
  MIGRATION_V5_STATEMENTS,
  MIGRATION_V6_STATEMENTS,
  MIGRATION_V7_STATEMENTS,
  MIGRATION_V8_STATEMENTS,
  MIGRATION_V9_POST,
  MIGRATION_V9_STATEMENTS,
  MIGRATION_V10_STATEMENTS,
  MIGRATION_V11_STATEMENTS,
  MIGRATIONS,
  SCHEMA_VERSION,
} from '@/services/adapters/tauri/migrations';
import { instanceFriendId } from '@/services/contacts';

/** 存量实例的内置机器人 ID（V9：无虚拟身份配置 → 仅排除 persona 保留值） */
const LEGACY_BOT_ID = instanceFriendId('inst-legacy');

/** 裸 node:sqlite 包装为 SqlDriver 形状（与 helpers/fake-server 的 makeSqliteDriver 同语义） */
function rawDriver(db: DatabaseSync): SqlDriver {
  return {
    async execute(sql: string, params: unknown[] = []) {
      const result = db.prepare(sql).run(...params);
      return { rowsAffected: Number(result.changes) };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      return db.prepare(sql).all(...params) as T[];
    },
  };
}

/** 构造存量 V4 库：V1→V4 依序建表 + 水位 4 + 预置一条 instance 与一条好友行（升级前旧数据） */
function buildLegacyV4Db(): SqlDriver {
  const db = new DatabaseSync(':memory:');
  for (const stmt of [
    ...MIGRATION_V1_STATEMENTS,
    ...MIGRATION_V2_STATEMENTS,
    ...MIGRATION_V3_STATEMENTS,
    ...MIGRATION_V4_STATEMENTS,
  ]) {
    db.prepare(stmt).run();
  }
  db.prepare('PRAGMA user_version = 4').run();
  db.prepare(
    `INSERT INTO instances (id, name, ws_url, heartbeat_interval, enabled, created_at, updated_at)
     VALUES ('inst-legacy', '存量实例', 'ws://127.0.0.1:6500/ws', 15, 1, 1, 1)`,
  ).run();
  db.prepare(
    `INSERT INTO contacts (instance_id, remote_id, kind, name, remark, avatar_file, updated_at)
     VALUES ('inst-legacy', '88001', 'friend', '存量好友', '存量备注', '/tmp/legacy.png', 1)`,
  ).run();
  return rawDriver(db);
}

/** contacts 表列元信息（PRAGMA table_info） */
interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
}

describe('V5/V6 迁移：存量库升级（V4 水位 → 当前）', () => {
  it('升级后 contacts 新列 origin/dirty 存在且带 NOT NULL + 默认 manual/0；旧行落默认值；水位 6', async () => {
    const driver = buildLegacyV4Db();
    await openAstrLinkDb({ driver });

    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(SCHEMA_VERSION);

    const cols = await driver.select<ColumnInfo>('PRAGMA table_info(contacts)');
    const origin = cols.find((c) => c.name === 'origin');
    const dirty = cols.find((c) => c.name === 'dirty');
    expect(origin).toBeDefined();
    expect(origin!.type.toUpperCase()).toBe('TEXT');
    expect(origin!.notnull).toBe(1);
    expect(String(origin!.dflt_value)).toContain('manual');
    expect(dirty).toBeDefined();
    expect(dirty!.type.toUpperCase()).toBe('INTEGER');
    expect(dirty!.notnull).toBe(1);
    expect(Number(dirty!.dflt_value)).toBe(0);

    // 存量行零感知：升级不改写旧数据，默认列值 manual/0；V8 为存量实例补插内置好友行，
    // V9 再把它重键为该实例机器人派生 ID（多实例唯一，不再共用 persona 保留值）
    const rows = await driver.select<{ remote_id: string; origin: string; dirty: number }>(
      'SELECT remote_id, origin, dirty FROM contacts ORDER BY remote_id ASC',
    );
    expect(rows).toEqual([
      { remote_id: LEGACY_BOT_ID, origin: 'instance', dirty: 0 }, // 内置实例好友（inst-legacy）
      { remote_id: '88001', origin: 'manual', dirty: 0 }, // 存量行
    ]);
  });

  it('升级后新写入行缺省落 manual/0（DEFAULT 生效），显式值可写可读', async () => {
    const driver = buildLegacyV4Db();
    await openAstrLinkDb({ driver });

    await driver.execute(
      `INSERT INTO contacts (instance_id, remote_id, kind, name, remark, avatar_file, updated_at)
       VALUES ('inst-legacy', '88002', 'friend', '升级后新行', '', NULL, 2)`,
    );
    await driver.execute(
      `INSERT INTO contacts (instance_id, remote_id, kind, name, remark, avatar_file, updated_at, origin, dirty)
       VALUES ('inst-legacy', '88003', 'friend', '显式绑定行', '', NULL, 3, 'instance', 1)`,
    );
    const rows = await driver.select<{ remote_id: string; origin: string; dirty: number }>(
      'SELECT remote_id, origin, dirty FROM contacts ORDER BY remote_id ASC',
    );
    expect(rows).toEqual([
      { remote_id: LEGACY_BOT_ID, origin: 'instance', dirty: 0 }, // 内置实例好友（inst-legacy）
      { remote_id: '88001', origin: 'manual', dirty: 0 }, // 存量行
      { remote_id: '88002', origin: 'manual', dirty: 0 }, // 新行缺省 DEFAULT
      { remote_id: '88003', origin: 'instance', dirty: 1 }, // 新行显式两列可写可读
    ]);
  });
});

describe('V5/V6/V8 迁移：新库全链 V1→V8', () => {
  it('全新库经 openAstrLinkDb 一次到位：全部表建立、contacts 带 origin/dirty、水位 8', async () => {
    const db = new DatabaseSync(':memory:');
    const driver = rawDriver(db);
    await openAstrLinkDb({ driver });

    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(SCHEMA_VERSION);

    const tables = await driver.select<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const names = tables.map((t) => t.name);
    // V1 十张领域表 + message_id_map；V4 追加 group_members
    for (const t of [
      'instances',
      'virtual_identity',
      'sessions',
      'messages',
      'message_id_map',
      'forwards',
      'contacts',
      'dynamic_posts',
      'admin_log',
      'media_cache',
      'app_settings',
      'group_members',
    ]) {
      expect(names).toContain(t);
    }

    const cols = await driver.select<ColumnInfo>('PRAGMA table_info(contacts)');
    expect(cols.map((c) => c.name)).toEqual(expect.arrayContaining(['origin', 'dirty']));
  });

  it('重复 open 幂等：水位不回退、迁移重放零副作用（行数不变）', async () => {
    const driver = buildLegacyV4Db();
    await openAstrLinkDb({ driver });
    const before = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM contacts');
    await openAstrLinkDb({ driver }); // 第二次打开：水位已是 8 → 全部迁移跳过
    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(SCHEMA_VERSION);
    const after = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM contacts');
    expect(after).toEqual(before);
  });

  it('清单口径：SCHEMA_VERSION 当前值，MIGRATIONS 依序登记 V1→V11 且末版为 V11 迁移（防漏登记）', () => {
    expect(SCHEMA_VERSION).toBe(11);
    expect(MIGRATIONS.map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    // V11 动态流后端 feed_* 新表（旧 dynamic_posts 保留不动）
    expect(MIGRATIONS[MIGRATIONS.length - 1].statements).toBe(MIGRATION_V11_STATEMENTS);
    expect(MIGRATION_V11_STATEMENTS.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS feed_posts'))).toBe(true);
    expect(MIGRATION_V11_STATEMENTS.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS feed_comments'))).toBe(true);
    expect(MIGRATION_V11_STATEMENTS.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS feed_likes'))).toBe(true);
    expect(MIGRATION_V11_STATEMENTS.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS feed_sources'))).toBe(true);
    expect(MIGRATION_V11_STATEMENTS.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS feed_plugin_clients'))).toBe(true);
    // V10 删除/解散墓碑表（操作持久化）
    expect(MIGRATIONS[9].statements).toBe(MIGRATION_V10_STATEMENTS);
    expect(MIGRATION_V10_STATEMENTS).toHaveLength(1);
    expect(MIGRATION_V10_STATEMENTS[0]).toContain('CREATE TABLE IF NOT EXISTS contact_tombstones');
    // V9 为 TS 计算型迁移（无 SQL 语句，post 步骤按实例派生 ID 重键），防止漏登记 post
    expect(MIGRATIONS[8].statements).toBe(MIGRATION_V9_STATEMENTS);
    expect(MIGRATIONS[8].post).toBe(MIGRATION_V9_POST);
    expect(MIGRATION_V9_STATEMENTS).toHaveLength(0);
    // V8 内置好友回填：三种语句（归一化 / 清理占用 / 按实例补插）
    expect(MIGRATIONS[7].statements).toBe(MIGRATION_V8_STATEMENTS);
    expect(MIGRATION_V8_STATEMENTS).toHaveLength(3);
    expect(MIGRATION_V8_STATEMENTS[2]).toContain('INSERT INTO contacts');
    expect(MIGRATION_V8_STATEMENTS[2]).toContain("'10000'");
    // V7 机器人账号列保留断言
    expect(MIGRATION_V7_STATEMENTS[0]).toContain('ADD COLUMN bot_self_id');
    // V5 专属断言保留不动（已应用迁移不可变）：origin/dirty 两列 ADD COLUMN
    expect(MIGRATION_V5_STATEMENTS).toHaveLength(2);
    expect(MIGRATION_V5_STATEMENTS[0]).toContain("ADD COLUMN origin");
    expect(MIGRATION_V5_STATEMENTS[1]).toContain('ADD COLUMN dirty');
    // V6 数据清理：存量实例派生好友行删除（bind 模式退役，INC-2 方案 A）
    expect(MIGRATION_V6_STATEMENTS).toHaveLength(1);
    expect(MIGRATION_V6_STATEMENTS[0]).toContain("DELETE FROM contacts WHERE kind = 'friend' AND origin = 'instance'");
  });
});
