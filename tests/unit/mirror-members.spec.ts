/**
 * P3（2026-12-20）：镜像群（origin='mirror'）成员视图读源群。
 * 背景：跨实例机器人入群时只为该实例建一条镜像群行 + 机器人自己的成员行；镜像实例的
 * AstrBot 调 get_group_info / get_group_member_list / get_group_member_info / get_stranger_info
 * 时此前只能看到「本人 + 机器人」两个成员、member_count 失真、查其它真实成员 DATA_NOT_FOUND。
 * 修复口径：镜像群的成员列表/成员计数/按 userId 找成员一律转读源群（同群号非镜像群行所在实例），
 * 无源群时回退镜像自身薄行；成员视图随源群增删改实时反映（不做写时复制）。
 * 覆盖：Tauri 服务层（计数、成员、findGroupMember、源群改名实时跟随）+ Tauri 协议档
 * （get_group_info / get_group_member_list / get_group_member_info / get_stranger_info）
 * + Mock 适配器同口径。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { useLocaleStore } from '@/lib/i18n';
import { MockContactService } from '@/services/adapters/mock/mock-contacts';
import { MockSessionService } from '@/services/adapters/mock/mock-session';
import { createMockWorld, MOCK_FRIEND_A, MOCK_GROUP_ID, MOCK_INSTANCE_B_ID, MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';
import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import { instanceFriendId } from '@/services/contacts';
import type { Group } from '@/types';
import { makeSqliteDriver, parseFrames, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown, type Harness } from '../helpers/harness';

beforeEach(() => {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
});

// ---------------------------------------------------------------------------
// Tauri 服务层：镜像群成员视图/计数/查成员读源群
// ---------------------------------------------------------------------------

describe('Tauri：镜像群成员视图读源群（P3）', () => {
  const SRC_ID = 'inst-p3-src';
  const BOT_ID = 'inst-p3-bot';
  const GROUP_ID = '33120';
  const MEMBER_ID = '20001';
  let services: TauriServices;
  let driver: ReturnType<typeof makeSqliteDriver>;
  let botBId: string;

  beforeAll(async () => {
    driver = makeSqliteDriver();
    services = createTauriServices({ db: driver, wsFactory: () => Promise.reject(new Error('本文件用例不建连')) });
    await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: '镜像成员QA' });
    await services.instance.save({
      id: SRC_ID,
      name: '源群实例',
      wsUrl: 'ws://127.0.0.1:6411/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    await services.instance.save({
      id: BOT_ID,
      name: '跨实例 bot 实例',
      wsUrl: 'ws://127.0.0.1:6412/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    botBId = instanceFriendId(BOT_ID, '100001');
    await services.contacts.upsertFriend(SRC_ID, { userId: MEMBER_ID, nickname: '星野' });
    await services.contacts.upsertGroup(SRC_ID, { groupId: GROUP_ID, name: '镜像成员源群' });
    await services.contacts.addGroupMembers(SRC_ID, GROUP_ID, [MEMBER_ID, botBId]);
  });

  afterAll(() => {
    services.connection.disconnect();
  });

  it('镜像群 listGroups 成员数与源群一致（源 2 成员 + 本人合成 = 3）', async () => {
    const sourceGroup = (await services.contacts.listGroups(SRC_ID)).find((g) => g.groupId === GROUP_ID)!;
    const mirrorGroup = (await services.contacts.listGroups(BOT_ID)).find((g) => g.groupId === GROUP_ID)!;
    expect(mirrorGroup.mirror).toBe(true);
    expect(sourceGroup.memberCount).toBe(3);
    expect(mirrorGroup.memberCount).toBe(sourceGroup.memberCount);
    expect(mirrorGroup.nonSelfMemberCount).toBe(sourceGroup.nonSelfMemberCount);
    expect(mirrorGroup.nonSelfMemberCount).toBe(2);
  });

  it('镜像群 listGroupMembers 与源群同成员（含合成本人）并实时跟随源群改名', async () => {
    const sourceMembers = await services.contacts.listGroupMembers(SRC_ID, GROUP_ID);
    const mirrorMembers = await services.contacts.listGroupMembers(BOT_ID, GROUP_ID);
    expect(mirrorMembers.map((m) => m.userId)).toEqual(sourceMembers.map((m) => m.userId));
    expect(mirrorMembers.map((m) => m.userId)).toContain(MEMBER_ID);
    expect(mirrorMembers.map((m) => m.userId)).toContain(botBId);
    expect(mirrorMembers[0]).toMatchObject({ userId: '100001' });
    expect(mirrorMembers.find((m) => m.userId === MEMBER_ID)?.nickname).toBe('星野');

    await services.contacts.upsertFriend(SRC_ID, { userId: MEMBER_ID, nickname: '星野改名' });
    const renamed = (await services.contacts.listGroupMembers(BOT_ID, GROUP_ID)).find((m) => m.userId === MEMBER_ID)!;
    expect(renamed.nickname).toBe('星野改名');
  });

  it('镜像群 findGroupMember 能从源群解析成员；未知 ID 仍返回 null', async () => {
    const found = await services.contacts.findGroupMember(BOT_ID, MEMBER_ID);
    expect(found?.nickname).toBe('星野改名');
    expect(await services.contacts.findGroupMember(BOT_ID, '99999')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Tauri 协议档：镜像群连接的群查询响应
// ---------------------------------------------------------------------------

describe('Tauri 协议档：镜像群连接的群成员视图（P3）', () => {
  const PROTO_SRC_ID = 'inst-p3-proto-a';
  const PROTO_B_ID = 'inst-p3-proto-b';
  const PROTO_GROUP_ID = '33121';
  const PROTO_MEM = '20005';
  let harness: Harness;

  async function roundtrip(action: string, params: Record<string, unknown>, echo: string): Promise<Record<string, unknown>> {
    const before = harness.server.frames.length;
    harness.server.deliver({ action, params, echo });
    await until(
      () => parseFrames(harness.server.frames.slice(before)).some((f) => f.echo === echo),
      3000,
      `action ${action} 响应`,
    );
    return parseFrames(harness.server.frames.slice(before)).find((f) => f.echo === echo) as Record<string, unknown>;
  }

  beforeAll(async () => {
    harness = await makeConnectedHarness({ instanceId: PROTO_B_ID, selfId: '100001', nickname: '镜像协议用户' });
    await harness.services.instance.save({
      id: PROTO_SRC_ID,
      name: '协议源群实例',
      wsUrl: 'ws://127.0.0.1:6421/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    await harness.services.contacts.upsertFriend(PROTO_SRC_ID, { userId: PROTO_MEM, nickname: '群成员甲' });
    await harness.services.contacts.upsertGroup(PROTO_SRC_ID, { groupId: PROTO_GROUP_ID, name: '镜像协议源群' });
    await harness.services.contacts.addGroupMembers(PROTO_SRC_ID, PROTO_GROUP_ID, [PROTO_MEM, harness.botSelfId]);
  });

  afterAll(() => {
    teardown(harness);
  });

  it('get_group_info：镜像群返回源群成员数', async () => {
    const resp = await roundtrip('get_group_info', { group_id: PROTO_GROUP_ID }, 'p3-ginfo');
    expect(resp.status).toBe('ok');
    expect(resp.data).toMatchObject({
      group_id: PROTO_GROUP_ID,
      group_name: '镜像协议源群',
      member_count: 3,
      max_member_count: 500,
    });
  });

  it('get_group_member_list：包含源群真实成员与本人/机器人合成条目', async () => {
    const resp = await roundtrip('get_group_member_list', { group_id: PROTO_GROUP_ID }, 'p3-gml');
    expect(resp.status).toBe('ok');
    const members = resp.data as Array<{ user_id: string; nickname: string }>;
    expect(members.map((m) => m.user_id)).toContain(PROTO_MEM);
    expect(members.map((m) => m.user_id)).toContain('100001');
    expect(members.map((m) => m.user_id)).toContain(harness.botSelfId);
    expect(members.find((m) => m.user_id === PROTO_MEM)?.nickname).toBe('群成员甲');
    expect(members).toHaveLength(3);
  });

  it('get_group_member_info / get_stranger_info：可解析源群真实成员', async () => {
    const infoResp = await roundtrip(
      'get_group_member_info',
      { group_id: PROTO_GROUP_ID, user_id: PROTO_MEM },
      'p3-gminfo',
    );
    expect(infoResp.status).toBe('ok');
    expect(infoResp.data).toMatchObject({ user_id: PROTO_MEM, nickname: '群成员甲', role: 'member' });

    const strangerResp = await roundtrip('get_stranger_info', { user_id: PROTO_MEM }, 'p3-stranger');
    expect(strangerResp.status).toBe('ok');
    expect(strangerResp.data).toMatchObject({ user_id: PROTO_MEM, nickname: '群成员甲' });
  });
});

// ---------------------------------------------------------------------------
// Mock 适配器：同口径（手工种入镜像群行，mock 世界目前不自动产生镜像）
// ---------------------------------------------------------------------------

describe('Mock：镜像群成员视图读源群（P3）', () => {
  it('镜像群 listGroups/listGroupMembers/findGroupMember 与源群一致', async () => {
    const world = createMockWorld();
    const session = new MockSessionService(world);
    const contacts = new MockContactService(world, session);
    // 手工种入镜像群行（模拟跨实例机器人入群时 ensureMirrorGroup 的结果）
    world.groups.push({
      instanceId: MOCK_INSTANCE_B_ID,
      groupId: MOCK_GROUP_ID,
      name: 'AstrLink 测试群',
      mirror: true,
    } as Group);

    const sourceGroup = (await contacts.listGroups(MOCK_INSTANCE_ID)).find((g) => g.groupId === MOCK_GROUP_ID)!;
    const mirorGroup = (await contacts.listGroups(MOCK_INSTANCE_B_ID)).find((g) => g.groupId === MOCK_GROUP_ID)!;
    expect(mirorGroup.mirror).toBe(true);
    expect(mirorGroup.memberCount).toBe(sourceGroup.memberCount);
    expect(mirorGroup.nonSelfMemberCount).toBe(sourceGroup.nonSelfMemberCount);

    const sourceMembers = await contacts.listGroupMembers(MOCK_INSTANCE_ID, MOCK_GROUP_ID);
    const mirorMembers = await contacts.listGroupMembers(MOCK_INSTANCE_B_ID, MOCK_GROUP_ID);
    expect(mirorMembers.map((m) => m.userId)).toEqual(sourceMembers.map((m) => m.userId));

    const found = await contacts.findGroupMember(MOCK_INSTANCE_B_ID, MOCK_FRIEND_A);
    expect(found?.nickname).toBe('星野');
  });
});
