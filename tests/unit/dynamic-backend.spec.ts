/**
 * 动态流后端 TS 侧单测（契约/迁移/适配器映射）：
 * - V11 迁移：新库一次建全 feed_* 表（索引/列齐备），升级存量 V10 库保留旧 dynamic_posts 数据不动，
 *   重复打开幂等不回退水位；
 * - TauriDynamicService：所有方法经 dynamic_* IPC 命令（camelCase 参数名与 Rust 命令对齐），
 *   后端 `code: message` 错误串映射为 FeedError（保留 code，不泄露敏感信息）；
 * - MockDynamicService 轻量冒烟：外部来源只读、发布/编辑/删除。
 */
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fakeInvoke } = vi.hoisted(() => ({ fakeInvoke: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: fakeInvoke,
}));

import { openAstrLinkDb, type SqlDriver } from '@/services/adapters/tauri/db';
import {
  MIGRATION_V1_STATEMENTS,
  MIGRATION_V10_STATEMENTS,
  MIGRATION_V11_STATEMENTS,
  SCHEMA_VERSION,
} from '@/services/adapters/tauri/migrations';
import { TauriDynamicService } from '@/services/adapters/tauri/dynamic';
import { FeedError } from '@/services/dynamic';
import { MockDynamicService } from '@/services/adapters/mock/dynamic';
import { createMockWorld } from '@/services/adapters/mock/world';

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

function buildLegacyV10Db(seed?: (db: DatabaseSync) => void): SqlDriver {
  const db = new DatabaseSync(':memory:');
  for (const stmt of [...MIGRATION_V1_STATEMENTS, ...MIGRATION_V10_STATEMENTS]) {
    db.prepare(stmt).run();
  }
  db.prepare('PRAGMA user_version = 10').run();
  seed?.(db);
  return rawDriver(db);
}

describe('V11 迁移：feed_* 表与旧 dynamic_posts 共存', () => {
  it('全新库一次到位：5 张 feed_* 表存在，水位为 SCHEMA_VERSION', async () => {
    const db = new DatabaseSync(':memory:');
    const driver = rawDriver(db);
    await openAstrLinkDb({ driver });
    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(SCHEMA_VERSION);

    const tables = (
      await driver.select<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    ).map((row) => row.name);
    for (const table of ['feed_posts', 'feed_comments', 'feed_likes', 'feed_sources', 'feed_plugin_clients']) {
      expect(tables).toContain(table);
    }
    // 旧表仍在且列未变（V1 的 dynamic_posts 不动）
    const dynamicCols = (await driver.select<{ name: string }>('PRAGMA table_info(dynamic_posts)')).map((c) => c.name);
    expect(dynamicCols).toEqual([
      'id',
      'instance_id',
      'author_user_id',
      'author_nickname',
      'author_avatar_path',
      'content',
      'media_json',
      'source',
      'stats_json',
      'created_at',
      'posted_at',
    ]);
    // 关键唯一约束/索引
    const indexes = (
      await driver.select<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'")
    ).map((row) => row.name);
    for (const index of [
      'idx_feed_posts_deleted_created',
      'idx_feed_posts_origin_created',
      'idx_feed_posts_author_created',
      'idx_feed_comments_post_created',
      'idx_feed_comments_remote',
    ]) {
      expect(indexes).toContain(index);
    }
    // feed_likes 主键唯一约束防重复赞
    const likePk = await driver.select<{ name: string; pk: number }>('PRAGMA table_info(feed_likes)');
    expect(likePk.filter((c) => c.pk > 0).map((c) => c.name).sort()).toEqual(['actor_id', 'actor_kind', 'post_id']);
  });

  it('存量 V10 库升级：旧 dynamic_posts 行原样保留，V11 表新建，重复打开幂等', async () => {
    const driver = buildLegacyV10Db((db) => {
      db.prepare(
        `INSERT INTO instances (id, name, ws_url, heartbeat_interval, enabled, created_at, updated_at)
         VALUES ('inst-old', '旧实例', 'ws://127.0.0.1:6199/ws', 15, 1, 1, 1)`,
      ).run();
      db.prepare(
        `INSERT INTO dynamic_posts (id, instance_id, author_user_id, author_nickname, content, created_at, posted_at)
         VALUES ('dp-old', 'inst-old', '10001', '旧用户', '旧表动态内容', 100, 100)`,
      ).run();
    });
    await openAstrLinkDb({ driver });
    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(SCHEMA_VERSION);
    const legacy = await driver.select<{ content: string }>("SELECT content FROM dynamic_posts WHERE id = 'dp-old'");
    expect(legacy[0]?.content).toBe('旧表动态内容');
    const feedCount = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM feed_posts');
    expect(Number(feedCount[0]?.n)).toBe(0);

    // 幂等：再次打开不报错、不重建/清空数据
    await openAstrLinkDb({ driver });
    const legacyAgain = await driver.select<{ content: string }>("SELECT content FROM dynamic_posts WHERE id = 'dp-old'");
    expect(legacyAgain[0]?.content).toBe('旧表动态内容');
    // V11 语句重放零副作用（IF NOT EXISTS）
    for (const stmt of MIGRATION_V11_STATEMENTS) {
      await driver.execute(stmt);
    }
    const feedCountAgain = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM feed_posts');
    expect(Number(feedCountAgain[0]?.n)).toBe(0);
  });
});

describe('TauriDynamicService：IPC 命令与错误映射', () => {
  beforeEach(() => {
    fakeInvoke.mockReset();
  });

  it('各方法按契约命令名与 camelCase 参数调用 invoke', async () => {
    const svc = new TauriDynamicService();
    fakeInvoke.mockResolvedValue({ items: [], nextCursor: null, hasMore: false });

    await svc.getStatus();
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_get_status', undefined);

    await svc.listFeed({ view: 'public', origin: 'all', limit: 10 });
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_list_feed', {
      query: { view: 'public', origin: 'all', limit: 10 },
    });

    await svc.getPostDetail('p-1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_get_post', { postId: 'p-1' });

    await svc.publishPost({ content: 'hello' });
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_publish_post', { input: { content: 'hello' } });

    await svc.editPost('p-1', { content: 'edited' });
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_edit_post', {
      postId: 'p-1',
      input: { content: 'edited' },
    });

    await svc.deletePost('p-1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_delete_post', { postId: 'p-1' });

    await svc.likePost('p-1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_like_post', { postId: 'p-1' });

    await svc.unlikePost('p-1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_unlike_post', { postId: 'p-1' });

    await svc.createComment('p-1', 'hello');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_create_comment', { postId: 'p-1', content: 'hello' });

    await svc.createComment('p-1', 'reply', 'c-1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_create_comment', {
      postId: 'p-1',
      content: 'reply',
      parentId: 'c-1',
    });

    await svc.deleteComment('c-1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_delete_comment', { commentId: 'c-1' });

    await svc.resolveMedia('m-1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_resolve_media', { mediaId: 'm-1' });

    await svc.getLegacySourceSettings();
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_get_legacy_sources', undefined);

    await svc.setLegacySource({ instanceId: 'i1', enabled: true, dashboardBaseUrl: 'http://127.0.0.1:6185' });
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_set_legacy_source', {
      input: { instanceId: 'i1', enabled: true, dashboardBaseUrl: 'http://127.0.0.1:6185' },
    });

    await svc.removeLegacySource('i1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_remove_legacy_source', { instanceId: 'i1' });

    await svc.syncLegacySource();
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_sync_legacy_source', {});

    await svc.syncLegacySource('i1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_sync_legacy_source', { instanceId: 'i1' });

    await svc.getInstanceCredentials('i1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_get_instance_credentials', { instanceId: 'i1' });

    await svc.resetInstanceToken('i1');
    expect(fakeInvoke).toHaveBeenLastCalledWith('dynamic_reset_instance_token', { instanceId: 'i1' });
  });

  it('后端 "code: message" 错误串映射为 FeedError（code 保留，未知归 internal）', async () => {
    const svc = new TauriDynamicService();
    fakeInvoke.mockRejectedValueOnce('read_only: 外部来源动态只读');
    await expect(svc.likePost('p-1')).rejects.toMatchObject({ name: 'FeedError', code: 'read_only' });

    fakeInvoke.mockRejectedValueOnce('legacy_auth_failed: 旧来源访问凭据无效或已失效，请检查配置');
    await expect(svc.syncLegacySource('i1')).rejects.toMatchObject({ code: 'legacy_auth_failed' });

    fakeInvoke.mockRejectedValueOnce('unknown_backend_error');
    await expect(svc.getStatus()).rejects.toMatchObject({ code: 'internal' });

    fakeInvoke.mockRejectedValueOnce(new Error('forbidden: 只能编辑自己的动态'));
    const err = await svc.editPost('p-1', { content: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FeedError);
    expect((err as FeedError).code).toBe('forbidden');
  });
});

describe('MockDynamicService 轻量冒烟', () => {
  it('外部来源只读、本地动态可发布/编辑/删除', async () => {
    const svc = new MockDynamicService(createMockWorld());
    const page = await svc.listFeed({ view: 'public', origin: 'all', limit: 20 });
    expect(page.items.length).toBeGreaterThan(0);
    const qzone = page.items.find((p) => p.origin === 'qzone');
    expect(qzone).toBeDefined();
    expect(qzone!.canEdit).toBe(false);
    expect(qzone!.canDelete).toBe(false);
    expect(qzone!.canLike).toBe(false);
    expect(qzone!.canComment).toBe(false);
    await expect(svc.likePost(qzone!.id)).rejects.toMatchObject({ code: 'read_only' });

    const created = await svc.publishPost({ content: '冒烟动态' });
    expect(created.origin).toBe('local');
    expect(created.canEdit && created.canDelete).toBe(true);
    const edited = await svc.editPost(created.id, { content: '冒烟改过' });
    expect(edited.content).toBe('冒烟改过');
    expect(edited.createdAt).toBe(created.createdAt);
    await svc.deletePost(created.id);
    await expect(svc.getPostDetail(created.id)).rejects.toMatchObject({ code: 'not_found' });
  });
});
