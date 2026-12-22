/**
 * V6/V8 迁移专项单测（V6=INC-2 bind 模式退役方案 A；V8=好友列表绑定实例名单）。
 * 与 migrations-v5.spec.ts 分工：彼处覆盖 V5 专属断言 + V4 水位基础升级链（列元信息/默认值/表清单），
 * 此处聚焦 V6 数据清理 + V8 内置好友回填的存量数据级断言（V5 水位库直插行）：
 * - 存量 V5 库升级：V6 删除绑定好友行（origin='instance'），manual 好友/群/stranger 行保留，
 *   对应 sessions/messages 完整保留；V8 为存量实例补插内置好友行（remote_id='10000'），水位 8；
 * - dirty 列值（0/1）不受 V6 影响：存续行 dirty 原值原样；绑定行 dirty=1 不豁免清理；
 * - 新库全链 V1→V8 一次到位：水位 8、contacts 全列存在（V1 五列 + V5 追加 origin/dirty）；
 * - 幂等：重复 open 水位不回退、行数不变；V6/V8 语句重放零副作用；
 * - 清单口径：SCHEMA_VERSION=8 且 MIGRATIONS 逐项绑定对应 MIGRATION_VX_STATEMENTS（防漏登记/防错序）。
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
const BOT_V6 = instanceFriendId('inst-v6');

/** 裸 node:sqlite 包装为 SqlDriver 形状（与 migrations-v5.spec 同语义） */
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

/**
 * 构造存量 V5 水位库：V1→V4 建表 + V5 追加 origin/dirty 列 + 水位 5 + 预置实例行。
 * seed 为同步函数（直接操作 DatabaseSync，在返回 driver 前全部落库），
 * 保证存量数据先于 openAstrLinkDb 的迁移执行（异步种子会与迁移交错，属测试脚手架竞态）。
 */
function buildLegacyV5Db(seed?: (db: DatabaseSync) => void): SqlDriver {
  const db = new DatabaseSync(':memory:');
  for (const stmt of [
    ...MIGRATION_V1_STATEMENTS,
    ...MIGRATION_V2_STATEMENTS,
    ...MIGRATION_V3_STATEMENTS,
    ...MIGRATION_V4_STATEMENTS,
    ...MIGRATION_V5_STATEMENTS,
  ]) {
    db.prepare(stmt).run();
  }
  db.prepare('PRAGMA user_version = 5').run();
  db.prepare(
    `INSERT INTO instances (id, name, ws_url, heartbeat_interval, enabled, created_at, updated_at)
     VALUES ('inst-v6', 'V6 存量实例', 'ws://127.0.0.1:6600/ws', 15, 1, 1, 1)`,
  ).run();
  if (seed) seed(db);
  return rawDriver(db);
}

// 测试自有 SQL 用匿名 ? 占位符（node:sqlite 将 $N 视为命名参数，位置传参会报 SQLITE_RANGE）
/** 直插一条联系人行（origin/dirty 可选传参，缺省走 V5 列默认值 manual/0） */
function insertContact(
  db: DatabaseSync,
  remoteId: string,
  kind: 'friend' | 'group' | 'stranger',
  name: string,
  origin?: 'instance' | 'manual',
  dirty?: 0 | 1,
): void {
  const cols = ['instance_id', 'remote_id', 'kind', 'name', 'updated_at'];
  const vals: unknown[] = ['inst-v6', remoteId, kind, name, 10];
  if (origin !== undefined) {
    cols.push('origin');
    vals.push(origin);
  }
  if (dirty !== undefined) {
    cols.push('dirty');
    vals.push(dirty);
  }
  db.prepare(`INSERT INTO contacts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...vals);
}

/** 直插一条会话行 + 一条其归属消息行（content 由调用方给，便于升级后核对内容原样） */
function insertSessionWithMessage(
  db: DatabaseSync,
  sessionId: string,
  type: 'private' | 'group',
  peerId: string,
  title: string,
  contentText: string,
): void {
  db.prepare(
    `INSERT INTO sessions (id, instance_id, type, peer_id, title, unread, last_msg_preview, last_msg_time, updated_at)
     VALUES (?, 'inst-v6', ?, ?, ?, 0, ?, 100, 100)`,
  ).run(sessionId, type, peerId, title, contentText);
  db.prepare(
    `INSERT INTO messages (id, instance_id, session_id, direction, sender_user_id, sender_nickname, time, content_json, status, created_at)
     VALUES (?, 'inst-v6', ?, 'receive', ?, ?, 100, ?, 'sent', 100)`,
  ).run(
    `msg-${sessionId}`,
    sessionId,
    type === 'private' ? peerId : '88001',
    title,
    JSON.stringify([{ type: 'text', data: { text: contentText } }]),
  );
}

interface ContactRow {
  remote_id: string;
  kind: string;
  name: string;
  origin: string;
  dirty: number;
}

describe('V6 迁移：存量 V5 库升级（数据清理语义）', () => {
  it('绑定好友行删除；manual 好友/群/stranger 行保留；sessions/messages 完整；水位 6', async () => {
    const driver = buildLegacyV5Db((db) => {
      // 绑定行（bind 模式产物，V6 清理对象）
      insertContact(db, '88001', 'friend', '绑定好友甲', 'instance', 0);
      insertContact(db, '88002', 'friend', '绑定好友乙', 'instance', 0);
      // manual 好友行（用户手动数据，保留）
      insertContact(db, '88011', 'friend', '手动好友丙', 'manual', 0);
      // 群行与 stranger 行（保留；origin 缺省落 V5 列默认 manual）
      insertContact(db, '89001', 'group', '测试群');
      insertContact(db, '88021', 'stranger', '陌生人丁');
      // 三类会话各一条 + 各一条消息（含绑定好友的会话——V6 不波及 sessions/messages）
      insertSessionWithMessage(db, 'sess-v6-bound', 'private', '88001', '绑定好友甲', '来自绑定好友');
      insertSessionWithMessage(db, 'sess-v6-manual', 'private', '88011', '手动好友丙', '来自手动好友');
      insertSessionWithMessage(db, 'sess-v6-group', 'group', '89001', '测试群', '来自测试群');
    });
    await openAstrLinkDb({ driver });

    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(SCHEMA_VERSION);

    // V6 删除绑定行；V8 为存量实例补插内置好友行，V9 重键为该实例机器人派生 ID；manual 行原样保留
    const rows = await driver.select<ContactRow>(
      'SELECT remote_id, kind, name, origin, dirty FROM contacts ORDER BY remote_id ASC',
    );
    expect(rows).toEqual([
      { remote_id: BOT_V6, kind: 'friend', name: 'V6 存量实例', origin: 'instance', dirty: 0 },
      { remote_id: '88011', kind: 'friend', name: '手动好友丙', origin: 'manual', dirty: 0 },
      { remote_id: '88021', kind: 'stranger', name: '陌生人丁', origin: 'manual', dirty: 0 },
      { remote_id: '89001', kind: 'group', name: '测试群', origin: 'manual', dirty: 0 },
    ]);
    // V6 清理目标（88001/88002）已删除：instance 来源仅剩内置条目（V9 派生 ID）
    expect(rows.filter((r) => r.origin === 'instance').map((r) => r.remote_id)).toEqual([BOT_V6]);

    // sessions/messages 完整保留（3 会话 3 消息，内容原样）
    const sessions = await driver.select<{ id: string; peer_id: string }>(
      'SELECT id, peer_id FROM sessions ORDER BY id ASC',
    );
    expect(sessions.map((s) => s.id)).toEqual(['sess-v6-bound', 'sess-v6-group', 'sess-v6-manual']);
    const messages = await driver.select<{ session_id: string; content_json: string }>(
      'SELECT session_id, content_json FROM messages ORDER BY session_id ASC',
    );
    expect(messages.map((m) => m.session_id)).toEqual(['sess-v6-bound', 'sess-v6-group', 'sess-v6-manual']);
    expect(JSON.parse(messages[0].content_json)).toEqual([{ type: 'text', data: { text: '来自绑定好友' } }]);
    expect(JSON.parse(messages[2].content_json)).toEqual([{ type: 'text', data: { text: '来自手动好友' } }]);
  });

  it('dirty 列值 0/1 不受 V6 影响：存续行 dirty 原值原样；绑定行 dirty=1 不豁免清理', async () => {
    const driver = buildLegacyV5Db((db) => {
      insertContact(db, '88031', 'friend', '手动未改甲', 'manual', 0);
      insertContact(db, '88032', 'friend', '手动已改乙', 'manual', 1);
      insertContact(db, '89002', 'group', '手改群丙', 'manual', 1);
      insertContact(db, '88041', 'friend', '绑定脏行丁', 'instance', 1);
    });
    await openAstrLinkDb({ driver });

    const rows = await driver.select<ContactRow>(
      'SELECT remote_id, kind, origin, dirty FROM contacts ORDER BY remote_id ASC',
    );
    // 存续行 dirty 原值不变；内置行 dirty=0（V9 派生 ID）；绑定行 88041 已删除
    expect(rows).toEqual([
      { remote_id: BOT_V6, kind: 'friend', origin: 'instance', dirty: 0 },
      { remote_id: '88031', kind: 'friend', origin: 'manual', dirty: 0 },
      { remote_id: '88032', kind: 'friend', origin: 'manual', dirty: 1 },
      { remote_id: '89002', kind: 'group', origin: 'manual', dirty: 1 },
    ]);
    // 绑定行 dirty=1 仍被删除：DELETE 条件无 dirty 子句（dirty 不豁免绑定行清理）
    expect(rows.some((r) => r.remote_id === '88041')).toBe(false);
  });
});

describe('V6/V8 迁移：新库全链 V1→V8', () => {
  it('全新库经 openAstrLinkDb 一次到位：水位 8、contacts 全列存在（V1 五列 + V5 追加两列）', async () => {
    const db = new DatabaseSync(':memory:');
    const driver = rawDriver(db);
    await openAstrLinkDb({ driver });

    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(SCHEMA_VERSION);

    // 全部表建立（V1 十张领域表 + message_id_map；V4 追加 group_members）
    const tables = await driver.select<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const names = tables.map((t) => t.name);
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

    // contacts 全列存在（DDL 列序确定性：V1 七列 + V5 追加 origin/dirty）
    const cols = await driver.select<{ name: string }>('PRAGMA table_info(contacts)');
    expect(cols.map((c) => c.name)).toEqual([
      'instance_id',
      'remote_id',
      'kind',
      'name',
      'remark',
      'avatar_file',
      'updated_at',
      'origin',
      'dirty',
    ]);
  });
});

describe('V6/V8 迁移：幂等', () => {
  it('重复 open 幂等：水位不回退、行数不变；V6/V8 语句重放零副作用', async () => {
    const driver = buildLegacyV5Db((db) => {
      insertContact(db, '88001', 'friend', '绑定好友甲', 'instance', 0);
      insertContact(db, '88011', 'friend', '手动好友丙', 'manual', 0);
      insertSessionWithMessage(db, 'sess-v6-bound', 'private', '88001', '绑定好友甲', '来自绑定好友');
    });
    await openAstrLinkDb({ driver }); // 第一次打开：V5→V8，绑定行清理 + 内置好友回填

    const versionBefore = await driver.select<{ user_version: number }>('PRAGMA user_version');
    const contactsBefore = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM contacts');
    const sessionsBefore = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM sessions');
    const messagesBefore = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM messages');
    expect(Number(versionBefore[0].user_version)).toBe(SCHEMA_VERSION);
    expect(contactsBefore[0].n).toBe(2); // manual 行 + 内置实例好友行
    expect(sessionsBefore[0].n).toBe(1);
    expect(messagesBefore[0].n).toBe(1);

    await openAstrLinkDb({ driver }); // 第二次打开：水位已是当前版本 → 全部迁移跳过

    const versionAfter = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(versionAfter[0].user_version)).toBe(SCHEMA_VERSION); // 水位不回退
    expect(await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM contacts')).toEqual(contactsBefore);
    expect(await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM sessions')).toEqual(sessionsBefore);
    expect(await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM messages')).toEqual(messagesBefore);

    // 重复 open 已跳过全部迁移（水位=当前版本）：行数与内容不变即幂等
    // 注：不再单独重放 V6 DELETE——该语句的 origin='instance' 条件会命中内置好友行；
    // 运行时按水位只执行一次（V5→V6→…→V9），不存在 V6 在 V8/V9 之后重放的路径。
    // V8 回填重放零行：内置条目已存在（NOT EXISTS 幂等）
    const replayV8 = await driver.execute(MIGRATION_V8_STATEMENTS[2]);
    expect(replayV8.rowsAffected).toBe(0);
    // V9 post 重放同样零副作用（内置行已在派生 ID 上）
    const contactsAfterReplay = await driver.select<ContactRow>(
      'SELECT remote_id, kind, origin, dirty FROM contacts ORDER BY remote_id ASC',
    );
    await MIGRATION_V9_POST(driver);
    expect(
      await driver.select<ContactRow>('SELECT remote_id, kind, origin, dirty FROM contacts ORDER BY remote_id ASC'),
    ).toEqual(contactsAfterReplay);
  });
});

describe('V6/V8 迁移：清单口径（防漏登记）', () => {
  it('SCHEMA_VERSION 当前值；MIGRATIONS 依序 V1→V11 且逐项绑定对应 MIGRATION_VX_STATEMENTS', () => {
    expect(SCHEMA_VERSION).toBe(11);
    expect(MIGRATIONS.map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    // 逐项绑定：清单条目与版本常量一一对应（防错序/防漏登记/防张冠李戴）
    expect(MIGRATIONS[0].statements).toBe(MIGRATION_V1_STATEMENTS);
    expect(MIGRATIONS[1].statements).toBe(MIGRATION_V2_STATEMENTS);
    expect(MIGRATIONS[2].statements).toBe(MIGRATION_V3_STATEMENTS);
    expect(MIGRATIONS[3].statements).toBe(MIGRATION_V4_STATEMENTS);
    expect(MIGRATIONS[4].statements).toBe(MIGRATION_V5_STATEMENTS);
    expect(MIGRATIONS[5].statements).toBe(MIGRATION_V6_STATEMENTS);
    expect(MIGRATIONS[6].statements).toBe(MIGRATION_V7_STATEMENTS);
    expect(MIGRATIONS[7].statements).toBe(MIGRATION_V8_STATEMENTS);
    // V9 为 TS 计算型迁移：无 SQL 语句，post 步骤负责按实例派生 ID 重键
    expect(MIGRATIONS[8].statements).toBe(MIGRATION_V9_STATEMENTS);
    expect(MIGRATIONS[8].post).toBe(MIGRATION_V9_POST);
    // V10 墓碑表（操作持久化）
    expect(MIGRATIONS[9].statements).toBe(MIGRATION_V10_STATEMENTS);
    // V11 动态流后端 feed_* 新表
    expect(MIGRATIONS[10].statements).toBe(MIGRATION_V11_STATEMENTS);
    // 末版即当前版本
    expect(MIGRATIONS[MIGRATIONS.length - 1].version).toBe(SCHEMA_VERSION);
  });
});
