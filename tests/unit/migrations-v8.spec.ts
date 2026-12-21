/**
 * V8/V9 迁移专项单测（内置好友绑定 → 内置机器人身份按实例轮换）：
 * - V8：存量 V7 库升级为每实例一条内置好友行（kind='friend'、origin='instance'）；
 *   默认昵称 = display_name trim 非空优先，否则实例 name；头像默认 instance.avatar_path；dirty=0；
 *   非内置的 origin='instance' 行归一 manual；非内置的 persona 保留值行删除；
 * - V9：升级完成后内置行 remote_id 由常量 '10000' 重键为该实例机器人派生 ID
 *   （instanceFriendId(instanceId)，与 wire self_id 同源；多实例互不同号）；
 * - 已存在的内置行（含 dirty=1 自定义资料）保留原值，不覆盖；
 * - 幂等：V8 语句重放不新增/不覆盖；
 * - 水位：升级后 user_version=SCHEMA_VERSION（当前 9）。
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
  SCHEMA_VERSION,
} from '@/services/adapters/tauri/migrations';
import { instanceFriendId } from '@/services/contacts';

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

/** 构造存量 V7 库：V1→V7 建表 + 水位 7 + 预置实例与联系人行 */
function buildLegacyV7Db(seed: (db: DatabaseSync) => void): SqlDriver {
  const db = new DatabaseSync(':memory:');
  for (const stmt of [
    ...MIGRATION_V1_STATEMENTS,
    ...MIGRATION_V2_STATEMENTS,
    ...MIGRATION_V3_STATEMENTS,
    ...MIGRATION_V4_STATEMENTS,
    ...MIGRATION_V5_STATEMENTS,
    ...MIGRATION_V6_STATEMENTS,
    ...MIGRATION_V7_STATEMENTS,
  ]) {
    db.prepare(stmt).run();
  }
  db.prepare('PRAGMA user_version = 7').run();
  seed(db);
  return rawDriver(db);
}

function insertInstance(
  db: DatabaseSync,
  id: string,
  name: string,
  displayName: string | null,
  avatarPath: string | null,
): void {
  db.prepare(
    `INSERT INTO instances (id, name, ws_url, heartbeat_interval, enabled, created_at, updated_at, display_name, avatar_path)
     VALUES (?, ?, ?, 15, 1, 1, 1, ?, ?)`,
  ).run(id, name, `ws://127.0.0.1:65${Math.floor(Math.random() * 90)}/ws`, displayName, avatarPath);
}

interface Row {
  instance_id: string;
  remote_id: string;
  kind: string;
  name: string;
  origin: string;
  dirty: number;
  avatar_file: string | null;
}

describe('V8/V9 迁移：存量 V7 库升级', () => {
  it('为全部实例补插内置好友（V9 重键到实例派生 ID）；清理非内置 instance 行与占用保留值的手动行；保留既有内置行', async () => {
    const driver = buildLegacyV7Db((db) => {
      insertInstance(db, 'inst-a', '实例A', '  机器人甲  ', '/tmp/a.png');
      insertInstance(db, 'inst-b', '实例B', null, null);
      insertInstance(db, 'inst-c', '实例C', '   ', null);
      // 既有内置行（V8 之前手工存在/未来重跑场景）：dirty=1 自定义资料，应保留
      db.prepare(
        `INSERT INTO contacts (instance_id, remote_id, kind, name, remark, updated_at, origin, dirty)
         VALUES ('inst-a', '10000', 'friend', '自定义甲', '备注', 1, 'instance', 1)`,
      ).run();
      // 非内置的 origin='instance' 行（bind 残留）应归一 manual
      db.prepare(
        `INSERT INTO contacts (instance_id, remote_id, kind, name, updated_at, origin, dirty)
         VALUES ('inst-a', '88001', 'friend', '绑定残留', 1, 'instance', 1)`,
      ).run();
      // 非内置的 remote_id='10000' 手动行（异常数据）应删除，避免与内置行冲突
      db.prepare(
        `INSERT INTO contacts (instance_id, remote_id, kind, name, updated_at, origin, dirty)
         VALUES ('inst-b', '10000', 'friend', '手动占位', 1, 'manual', 0)`,
      ).run();
      // 普通手动好友（不受影响）
      db.prepare(
        `INSERT INTO contacts (instance_id, remote_id, kind, name, updated_at)
         VALUES ('inst-b', '88002', 'friend', '手动好友', 1)`,
      ).run();
    });
    await openAstrLinkDb({ driver });

    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(10);

    // V9：无虚拟身份配置 → 派生 ID 仅排除 persona 保留值；每实例一个唯一机器人 ID
    const BOT_A = instanceFriendId('inst-a');
    const BOT_B = instanceFriendId('inst-b');
    const BOT_C = instanceFriendId('inst-c');
    expect(new Set([BOT_A, BOT_B, BOT_C]).size).toBe(3);

    const rows = await driver.select<Row>(
      'SELECT instance_id, remote_id, kind, name, origin, dirty, avatar_file FROM contacts ORDER BY instance_id, remote_id',
    );
    expect(rows).toEqual([
      // inst-a：既有内置行保留自定义值（dirty=1），ID 由 10000 重键为派生 ID；bind 残留归一 manual
      {
        instance_id: 'inst-a',
        remote_id: BOT_A,
        kind: 'friend',
        name: '自定义甲',
        origin: 'instance',
        dirty: 1,
        avatar_file: null,
      },
      {
        instance_id: 'inst-a',
        remote_id: '88001',
        kind: 'friend',
        name: '绑定残留',
        origin: 'manual',
        dirty: 0,
        avatar_file: null,
      },
      // inst-b：异常手动占用行被删除，补插默认内置行（displayName 空 → 实例 name）并重键
      {
        instance_id: 'inst-b',
        remote_id: BOT_B,
        kind: 'friend',
        name: '实例B',
        origin: 'instance',
        dirty: 0,
        avatar_file: null,
      },
      {
        instance_id: 'inst-b',
        remote_id: '88002',
        kind: 'friend',
        name: '手动好友',
        origin: 'manual',
        dirty: 0,
        avatar_file: null,
      },
      // inst-c：displayName 纯空白 → 实例 name
      {
        instance_id: 'inst-c',
        remote_id: BOT_C,
        kind: 'friend',
        name: '实例C',
        origin: 'instance',
        dirty: 0,
        avatar_file: null,
      },
    ]);
    // 默认头像透传（inst-a 的既有行保留原值 null，新建行按 avatar_path）
    // 用单独实例验证 avatar 默认值
  });

  it('内置行默认头像取实例 avatar_path；displayName trim 后生效', async () => {
    const driver = buildLegacyV7Db((db) => {
      insertInstance(db, 'inst-x', '实例X', '  机器人X  ', '/tmp/x.png');
    });
    await openAstrLinkDb({ driver });
    const rows = await driver.select<Row>(
      "SELECT instance_id, remote_id, kind, name, origin, dirty, avatar_file FROM contacts WHERE origin = 'instance'",
    );
    expect(rows).toEqual([
      {
        instance_id: 'inst-x',
        remote_id: instanceFriendId('inst-x'),
        kind: 'friend',
        name: '机器人X',
        origin: 'instance',
        dirty: 0,
        avatar_file: '/tmp/x.png',
      },
    ]);
  });

  it('幂等：V9 post 重放不新增/不覆盖内置行（升级水位不前进时重放安全）', async () => {
    const driver = buildLegacyV7Db((db) => {
      insertInstance(db, 'inst-y', '实例Y', '机器人Y', null);
      db.prepare(
        `INSERT INTO contacts (instance_id, remote_id, kind, name, updated_at, origin, dirty)
         VALUES ('inst-y', '10000', 'friend', '已自定义', 1, 'instance', 1)`,
      ).run();
    });
    await openAstrLinkDb({ driver });
    const before = await driver.select<Row>(
      'SELECT instance_id, remote_id, kind, name, origin, dirty, avatar_file FROM contacts ORDER BY remote_id',
    );
    // V9 post 幂等：重复执行不重键、不删除、不覆盖自定义资料（半途失败重放的保障）
    await MIGRATION_V9_POST(driver);
    await MIGRATION_V9_POST(driver);
    const after = await driver.select<Row>(
      'SELECT instance_id, remote_id, kind, name, origin, dirty, avatar_file FROM contacts ORDER BY remote_id',
    );
    expect(after).toEqual(before);
    expect(after[0]).toMatchObject({ name: '已自定义', origin: 'instance', dirty: 1 });
    // V9 已把常量内置行重键为实例派生 ID（重放不会复活 10000 行）
    expect(after[0].remote_id).toBe(instanceFriendId('inst-y'));
  });
});
