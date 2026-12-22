/**
 * 数据管理专项单测（设置页「数据管理」，2026-11-30）：
 * - TauriDataService：统计口径、三类分类清理的互不影响、外键完整性、幂等、重置全表清空与
 *   schema/user_version 保留（node:sqlite 真实 SQL 语义，注入 SqlDriver）；
 * - MockDataService：内存世界同语义（运行缓存空操作、重置回未配置身份/无实例）；
 * - store 编排：deleteLocalData 镜像复位与保留项、resetApplication 的偏好/store 全复位。
 */
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatBytes } from '@/lib/format';
import { LOCALE_STORAGE_KEY, useLocaleStore } from '@/lib/i18n';
import { getServices } from '@/services';
import { MockDataService } from '@/services/adapters/mock/mock-data';
import { createMockWorld, MESSAGE_ID_START } from '@/services/adapters/mock/world';
import { TauriDataService } from '@/services/adapters/tauri/data';
import { openAstrLinkDb, type SqlDriver } from '@/services/adapters/tauri/db';
import { SCHEMA_VERSION } from '@/services/adapters/tauri/migrations';
import type { Contact, InstanceConfig, Session } from '@/types';
import {
  deleteLocalData,
  resetApplication,
  useConnectionStore,
  useContactStore,
  useIdentityStore,
  useInstanceStore,
  useSessionStore,
} from '@/stores';
import { useAppSettingsStore } from '@/lib/settings';
import { useThemeStore } from '@/lib/theme';

/** 裸 node:sqlite 包装为 SqlDriver 形状（与 migrations-v6.spec 同语义） */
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

/** 全部业务表（重置应用后应全部清零且表结构仍存在） */
const DATA_TABLES = [
  'instances',
  'virtual_identity',
  'sessions',
  'messages',
  'message_id_map',
  'forwards',
  'contacts',
  'contact_tombstones',
  'group_members',
  'dynamic_posts',
  'feed_posts',
  'feed_comments',
  'feed_likes',
  'feed_sources',
  'feed_plugin_clients',
  'admin_log',
  'media_cache',
  'app_settings',
] as const;

let db: DatabaseSync;
let driver: SqlDriver;
let service: TauriDataService;

/** 预置覆盖全部 12 张表的联调数据（2 实例 / 3 会话 / 3 消息 / 5 联系人 / 3 群成员 / 2 缓存） */
function seedAllTables(database: DatabaseSync): void {
  const now = 1_700_000_000;
  const instanceSql = `INSERT INTO instances (id, name, ws_url, heartbeat_interval, enabled, created_at, updated_at)
    VALUES (?, ?, ?, 15, 1, ?, ?)`;
  database.prepare(instanceSql).run('inst-1', '实例一', 'ws://127.0.0.1:6199/ws', now, now);
  database.prepare(instanceSql).run('inst-2', '实例二', 'ws://127.0.0.1:6200/ws', now, now);
  database
    .prepare('INSERT INTO virtual_identity (id, qq_number, nickname, updated_at) VALUES (1, ?, ?, ?)')
    .run('10001', '测试身份', now);

  const sessionSql = `INSERT INTO sessions (id, instance_id, type, peer_id, title, unread, last_msg_preview, last_msg_time, updated_at)
    VALUES (?, ?, ?, ?, ?, 0, '', 0, ?)`;
  database.prepare(sessionSql).run('sess-1', 'inst-1', 'private', '20001', '星野', now);
  database.prepare(sessionSql).run('sess-2', 'inst-1', 'group', '30001', '测试群', now);
  database.prepare(sessionSql).run('sess-3', 'inst-2', 'private', '20002', '白露', now);

  const messageSql = `INSERT INTO messages
    (id, instance_id, session_id, direction, sender_user_id, sender_nickname, time, content_json, status, message_id, created_at, recalled)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?, 0)`;
  database
    .prepare(messageSql)
    .run('msg-1', 'inst-1', 'sess-1', 'receive', '20001', '星野', now, '[{"type":"text","data":{"text":"hi"}}]', 'mid-1', now);
  database
    .prepare(messageSql)
    .run('msg-2', 'inst-1', 'sess-2', 'send', '10001', '测试身份', now, '[]', 'mid-2', now);
  database
    .prepare(messageSql)
    .run('msg-3', 'inst-2', 'sess-3', 'receive', '20002', '白露', now, '[]', null, now);

  const mapSql = 'INSERT INTO message_id_map (instance_id, message_id, local_message_id, created_at) VALUES (?, ?, ?, ?)';
  database.prepare(mapSql).run('inst-1', 'mid-1', 'msg-1', now);
  database.prepare(mapSql).run('inst-1', 'mid-2', 'msg-2', now);

  database.prepare('INSERT INTO forwards (id, instance_id, nodes_json, created_at) VALUES (?, ?, ?, ?)').run('fwd-1', 'inst-1', '[]', now);

  const contactSql = 'INSERT INTO contacts (instance_id, remote_id, kind, name, updated_at) VALUES (?, ?, ?, ?, ?)';
  database.prepare(contactSql).run('inst-1', '20001', 'friend', '星野', now);
  database.prepare(contactSql).run('inst-1', '20002', 'stranger', '白露', now);
  database.prepare(contactSql).run('inst-1', '30001', 'group', '测试群', now);
  database.prepare(contactSql).run('inst-2', '20003', 'friend', '远山', now);
  database.prepare(contactSql).run('inst-2', '30002', 'group', '二群', now);
  // 操作持久化：预置一条删除好友墓碑 + 一条解散群聊墓碑（覆盖 contact_tombstones 表）
  const tombstoneSql = 'INSERT INTO contact_tombstones (instance_id, kind, remote_id, deleted_at) VALUES (?, ?, ?, ?)';
  database.prepare(tombstoneSql).run('inst-1', 'friend', '20009', now);
  database.prepare(tombstoneSql).run('inst-1', 'group', '30009', now);

  const memberSql = 'INSERT INTO group_members (instance_id, group_id, user_id, nickname, updated_at) VALUES (?, ?, ?, ?, ?)';
  database.prepare(memberSql).run('inst-1', '30001', '20001', '星野', now);
  database.prepare(memberSql).run('inst-1', '30001', '10001', '测试身份', now);
  database.prepare(memberSql).run('inst-2', '30002', '20003', '远山', now);

  database
    .prepare('INSERT INTO dynamic_posts (id, instance_id, content, created_at, posted_at) VALUES (?, ?, ?, ?, ?)')
    .run('dp-1', 'inst-1', '动态内容', now, now);
  database
    .prepare('INSERT INTO admin_log (instance_id, group_id, action, created_at) VALUES (?, ?, ?, ?)')
    .run('inst-1', '30001', 'kick', now);
  database
    .prepare('INSERT INTO media_cache (hash, path, size, mime, source, fetched_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('hash-1', '/cache/a.png', 1024, 'image/png', 'http', now);
  database
    .prepare('INSERT INTO media_cache (hash, path, size, mime, source, fetched_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('hash-2', '/cache/b.png', 2048, null, null, now);
  database.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('theme', '"dark"');
  database.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('stream_mode', '"segment"');
}

/** 表行数 */
function countRows(table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
  return Number(row.count);
}

/** 断言多张表的行数（未列出的表不检查） */
function expectCounts(expected: Partial<Record<(typeof DATA_TABLES)[number], number>>): void {
  for (const [table, count] of Object.entries(expected)) {
    expect(countRows(table), `表 ${table} 行数`).toBe(count);
  }
}

/** 外键一致性检查（应无返回行） */
function foreignKeyViolations(): unknown[] {
  return db.prepare('PRAGMA foreign_key_check').all();
}

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  driver = rawDriver(db);
  await openAstrLinkDb({ driver });
  seedAllTables(db);
  service = new TauriDataService(Promise.resolve(driver));
});

// 语言偏好用例注入 localStorage 桩；用例失败时也确保还原全局
afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// TauriDataService（SQLite 语义）
// ---------------------------------------------------------------------------
describe('TauriDataService', () => {
  it('getStats 返回各类数据规模（缓存条目/字节、消息/会话、联系人/群/成员）', async () => {
    await expect(service.getStats()).resolves.toEqual({
      cache: { entryCount: 2, sizeBytes: 3072 },
      chat: { messageCount: 3, sessionCount: 3 },
      contacts: { contactCount: 3, groupCount: 2, memberCount: 3 },
    });
  });

  it('clearCache 只清媒体缓存，业务数据完整保留，重复调用幂等', async () => {
    await service.clearCache();
    await service.clearCache();
    expectCounts({
      media_cache: 0,
      messages: 3,
      sessions: 3,
      contacts: 5,
      group_members: 3,
      instances: 2,
      virtual_identity: 1,
      app_settings: 2,
    });
    expect(foreignKeyViolations()).toEqual([]);
  });

  it('clearChatHistory 清消息/会话/映射/转发/群管日志，保留实例、联系人、身份、缓存与设置', async () => {
    await service.clearChatHistory();
    await service.clearChatHistory();
    expectCounts({ messages: 0, sessions: 0, message_id_map: 0, forwards: 0, admin_log: 0 });
    expectCounts({
      instances: 2,
      virtual_identity: 1,
      contacts: 5,
      group_members: 3,
      dynamic_posts: 1,
      media_cache: 2,
      app_settings: 2,
    });
    expect(foreignKeyViolations()).toEqual([]);
  });

  it('clearContacts 清联系人/群成员，会话与历史完整保留', async () => {
    await service.clearContacts();
    await service.clearContacts();
    expectCounts({ contacts: 0, group_members: 0 });
    expectCounts({ messages: 3, sessions: 3, instances: 2, virtual_identity: 1, media_cache: 2 });
    expect(foreignKeyViolations()).toEqual([]);
  });

  it('resetApp 清空全部 12 张表但保留表结构与 user_version，自增游标归零', async () => {
    await service.resetApp();
    for (const table of DATA_TABLES) {
      expect(countRows(table), `表 ${table} 应清空`).toBe(0);
    }

    // 表结构保留 + schema 水位不回退（迁移不重放）
    const placeholders = DATA_TABLES.map(() => '?').join(', ');
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`)
      .all(...DATA_TABLES) as { name: string }[];
    expect(tables).toHaveLength(DATA_TABLES.length);
    const versionRow = db.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(Number(versionRow.user_version)).toBe(SCHEMA_VERSION);

    // 重置后重新 open（迁移执行器）不报错、不重建数据
    await openAstrLinkDb({ driver });
    expect(countRows('instances')).toBe(0);

    // admin_log 自增游标归零：重建实例后插入新日志从 1 开始
    const now = 1_700_000_100;
    db.prepare(
      `INSERT INTO instances (id, name, ws_url, heartbeat_interval, enabled, created_at, updated_at)
       VALUES (?, ?, ?, 15, 1, ?, ?)`,
    ).run('inst-new', '新实例', 'ws://127.0.0.1:6300/ws', now, now);
    db.prepare('INSERT INTO admin_log (instance_id, group_id, action, created_at) VALUES (?, ?, ?, ?)').run(
      'inst-new',
      '30001',
      'kick',
      now,
    );
    const logRow = db.prepare('SELECT id FROM admin_log ORDER BY id DESC LIMIT 1').get() as { id: number };
    expect(Number(logRow.id)).toBe(1);
    expect(foreignKeyViolations()).toEqual([]);
  });

  it('resetApp 幂等：连续重置无异常且保持全空', async () => {
    await service.resetApp();
    await service.resetApp();
    for (const table of DATA_TABLES) {
      expect(countRows(table), `表 ${table} 应保持清空`).toBe(0);
    }
  });
});

// ---------------------------------------------------------------------------
// MockDataService（内存世界同语义）
// ---------------------------------------------------------------------------
describe('MockDataService', () => {
  it('getStats 与种子世界一致，运行缓存恒为空', async () => {
    const world = createMockWorld();
    const mock = new MockDataService(world);
    await expect(mock.getStats()).resolves.toEqual({
      cache: { entryCount: 0, sizeBytes: 0 },
      chat: { messageCount: 11, sessionCount: 4 },
      contacts: { contactCount: 2, groupCount: 2, memberCount: 4 },
    });
    // 运行缓存为空气操作：统计不变
    await mock.clearCache();
    await expect(mock.getStats()).resolves.toEqual({
      cache: { entryCount: 0, sizeBytes: 0 },
      chat: { messageCount: 11, sessionCount: 4 },
      contacts: { contactCount: 2, groupCount: 2, memberCount: 4 },
    });
  });

  it('clearChatHistory / clearContacts 分类互不影响', async () => {
    const world = createMockWorld();
    const mock = new MockDataService(world);
    await mock.clearChatHistory();
    expect(world.sessions.size).toBe(0);
    expect(world.messages.size).toBe(0);
    // 清聊天不动联系人：2 内置实例好友 + 2 手动好友
    expect(world.friends).toHaveLength(4);
    expect(world.groups).toHaveLength(2);
    expect(world.identity?.qqNumber).toBe('10001');

    const world2 = createMockWorld();
    const mock2 = new MockDataService(world2);
    await mock2.clearContacts();
    // V8：内置实例好友行保留（每实例一条，好友列表恒绑定实例名单），手动好友/群/陌生人清空
    expect(world2.friends).toHaveLength(2);
    expect(world2.friends.every((f) => f.origin === 'instance')).toBe(true);
    expect(world2.strangers).toHaveLength(0);
    expect(world2.groups).toHaveLength(0);
    expect(world2.members).toHaveLength(0);
    expect(world2.sessions.size).toBe(4);
    expect(world2.messages.size).toBe(4);
  });

  it('resetApp 回到未配置身份/无实例/无数据的初始态', async () => {
    const world = createMockWorld();
    const mock = new MockDataService(world);
    await mock.resetApp();
    expect(world.instances).toEqual([]);
    expect(world.instance.id).toBe('');
    expect(world.identity).toBeNull();
    expect(world.sessions.size).toBe(0);
    expect(world.messages.size).toBe(0);
    expect(world.friends).toHaveLength(0);
    expect(world.strangers).toHaveLength(0);
    expect(world.groups).toHaveLength(0);
    expect(world.members).toHaveLength(0);
    expect(world.messageIdSeq).toBe(MESSAGE_ID_START);
    expect(world.replyCursor).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// store 编排（singleton mock 适配器；本文件内最后执行，避免污染其他用例）
// ---------------------------------------------------------------------------
describe('store 编排', () => {
  it('deleteLocalData(chat) 清会话镜像、保留联系人镜像；deleteLocalData(contacts) 反向', async () => {
    const services = getServices();
    const session: Session = {
      id: 'sess-orchestrate',
      instanceId: 'inst-mock-1',
      type: 'private',
      peerId: '20001',
      title: '编排会话',
      unread: 0,
      lastMessagePreview: '',
      updatedAt: 1,
    };
    const contact: Contact = { instanceId: 'inst-mock-1', userId: '20001', nickname: '星野' };
    useSessionStore.setState({
      sessions: [session],
      messagesBySession: { [session.id]: [] },
      activeSessionId: session.id,
      loaded: true,
    });
    useContactStore.setState({ friends: [contact], groups: [], loaded: true });

    await deleteLocalData(['chat']);
    expect(useSessionStore.getState().sessions).toEqual([]);
    expect(useSessionStore.getState().activeSessionId).toBeNull();
    expect(useContactStore.getState().friends).toHaveLength(1);
    expect(await services.session.listSessions('inst-mock-1')).toEqual([]);

    // 反向：联系人清理不影响会话镜像（本用例注入的镜像已清空，重新注入后验证）
    useContactStore.setState({ friends: [contact], groups: [], loaded: true });
    useSessionStore.setState({ sessions: [session], messagesBySession: {}, activeSessionId: session.id, loaded: true });
    await deleteLocalData(['contacts']);
    // V8：清联系人后镜像重拉——手动条目清空，内置实例好友行保留（每实例一条）
    expect(useContactStore.getState().friends).toHaveLength(2);
    expect(useContactStore.getState().friends.every((f) => f.origin === 'instance')).toBe(true);
    expect(useSessionStore.getState().sessions).toHaveLength(1);
  });

  it('resetApplication 复位全部 store、本地偏好与服务层数据', async () => {
    // node 环境无 localStorage：注入内存实现，验证语言偏好键被移除
    const localeStorage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      get length() {
        return localeStorage.size;
      },
      clear: () => localeStorage.clear(),
      getItem: (key: string) => localeStorage.get(key) ?? null,
      key: (index: number) => Array.from(localeStorage.keys())[index] ?? null,
      removeItem: (key: string) => {
        localeStorage.delete(key);
      },
      setItem: (key: string, value: string) => {
        localeStorage.set(key, value);
      },
    });
    const services = getServices();
    const instance: InstanceConfig = {
      id: 'inst-mock-1',
      name: '编排实例',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    };
    const session: Session = {
      id: 'sess-reset',
      instanceId: instance.id,
      type: 'private',
      peerId: '20001',
      title: '重置会话',
      unread: 0,
      lastMessagePreview: '',
      updatedAt: 1,
    };
    const contact: Contact = { instanceId: instance.id, userId: '20001', nickname: '星野' };
    useInstanceStore.setState({ instances: [instance], activeInstanceId: instance.id, loaded: true });
    useConnectionStore.setState({ states: { [instance.id]: { instanceId: instance.id, status: 'connected' } } });
    useIdentityStore.setState({ identity: { qqNumber: '10001', nickname: '编排身份' }, loaded: true });
    useSessionStore.setState({
      sessions: [session],
      messagesBySession: { [session.id]: [] },
      activeSessionId: session.id,
      loaded: true,
    });
    useContactStore.setState({ friends: [contact], groups: [], loaded: true });
    useThemeStore.setState({ mode: 'dark' });
    useAppSettingsStore.setState({ streamMode: 'streaming' });
    useLocaleStore.getState().setMode('en');
    expect(localeStorage.get(LOCALE_STORAGE_KEY)).toBe('en');

    await resetApplication();

    expect(useInstanceStore.getState().instances).toEqual([]);
    expect(useInstanceStore.getState().activeInstanceId).toBeNull();
    expect(useIdentityStore.getState().identity).toBeNull();
    expect(useSessionStore.getState().sessions).toEqual([]);
    expect(useContactStore.getState().friends).toEqual([]);
    expect(useConnectionStore.getState().states).toEqual({});
    expect(useThemeStore.getState().mode).toBe('system');
    expect(useAppSettingsStore.getState().streamMode).toBe('default');
    expect(useLocaleStore.getState().mode).toBe('system');
    expect(localeStorage.has(LOCALE_STORAGE_KEY)).toBe(false);

    expect(await services.instance.list()).toEqual([]);
    expect(await services.contacts.getVirtualIdentity()).toBeNull();
    await expect(services.data.getStats()).resolves.toEqual({
      cache: { entryCount: 0, sizeBytes: 0 },
      chat: { messageCount: 0, sessionCount: 0 },
      contacts: { contactCount: 0, groupCount: 0, memberCount: 0 },
    });
  });
});

// ---------------------------------------------------------------------------
// 纯函数
// ---------------------------------------------------------------------------
describe('formatBytes', () => {
  it('按 B/KB/MB 分档并处理非法值', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-1)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024)).toBe('1 MB');
  });
});
