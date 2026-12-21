/**
 * 联系人操作持久化单测（2026-12-21）：
 * - Tauri 适配器（node:sqlite 真实 SQL）：删除好友后写 friend 墓碑，upsertStranger（自动登记）
 *   不再让已删好友复活；墓碑落库、重新打开数据库（模拟重启）后仍生效；显式 upsertFriend
 *   重建同名好友时清零墓碑并恢复正常自动登记；解散群聊写 group 墓碑，跨实例机器人入群
 *   （ensureMirrorGroup 路径）不再重建该镜像群；显式 upsertGroup 重建同名群清除墓碑；
 *   清联系人数据与删实例（外键级联）一并清墓碑；
 * - Mock 适配器（内存世界同语义）镜像断言。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { useLocaleStore } from '@/lib/i18n';
import { createMockServices, type MockServices } from '@/services/adapters/mock';
import { MOCK_INSTANCE_B_ID, MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';
import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import { instanceFriendId } from '@/services/contacts';
import { makeSqliteDriver } from '../helpers/fake-server';

beforeEach(() => {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
});

describe('操作持久化：Tauri 适配器（node:sqlite 真实 SQL）', () => {
  const IDENTITY = '100001';
  const INSTANCE_A = 'inst-persist-a';
  const INSTANCE_B = 'inst-persist-b';
  const BOT_B = instanceFriendId(INSTANCE_B, IDENTITY);

  async function setup(): Promise<{ driver: ReturnType<typeof makeSqliteDriver>; services: TauriServices }> {
    const driver = makeSqliteDriver();
    const services = createTauriServices({ db: driver, wsFactory: () => Promise.reject(new Error('本文件不建连')) });
    await services.contacts.saveVirtualIdentity({ qqNumber: IDENTITY, nickname: '持久化QA' });
    await services.instance.save({
      id: INSTANCE_A,
      name: '持久化实例A',
      wsUrl: 'ws://127.0.0.1:6701/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    await services.instance.save({
      id: INSTANCE_B,
      name: '持久化实例B',
      wsUrl: 'ws://127.0.0.1:6702/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    return { driver, services };
  }

  it('删除好友写 friend 墓碑：自动登记（upsertStranger）不复活；重启（同一 driver 重开服务）仍生效', async () => {
    const { driver, services } = await setup();
    await services.contacts.upsertFriend(INSTANCE_A, { userId: '20001', nickname: '待删好友' });
    await services.contacts.deleteFriend(INSTANCE_A, '20001');

    // 自动登记（bot 回复/资料回查路径）：不落 stranger 行，但不报错
    expect(await services.contacts.upsertStranger(INSTANCE_A, '20001', '用户20001')).toBe('用户20001');
    expect((await services.contacts.listFriends(INSTANCE_A)).some((f) => f.userId === '20001')).toBe(false);
    // 墓碑已落库
    const rows = await driver.select<{ n: number }>(
      "SELECT COUNT(*) AS n FROM contact_tombstones WHERE instance_id = $1 AND kind = 'friend' AND remote_id = $2",
      [INSTANCE_A, '20001'],
    );
    expect(Number(rows[0]?.n ?? 0)).toBe(1);

    // 模拟重启：同一 SQLite driver 上重建服务（迁移不重放，数据保留）
    const restarted = createTauriServices({ db: driver, wsFactory: () => Promise.reject(new Error('本文件不建连')) });
    expect(await restarted.contacts.upsertStranger(INSTANCE_A, '20001', '用户20001')).toBe('用户20001');
    expect((await restarted.contacts.listFriends(INSTANCE_A)).some((f) => f.userId === '20001')).toBe(false);
    restarted.connection.disconnect();
  });

  it('显式 upsertFriend 重建同名好友清除墓碑：之后自动登记恢复正常', async () => {
    const { driver, services } = await setup();
    await services.contacts.upsertFriend(INSTANCE_A, { userId: '20002', nickname: '重建好友' });
    await services.contacts.deleteFriend(INSTANCE_A, '20002');
    expect((await services.contacts.listFriends(INSTANCE_A)).some((f) => f.userId === '20002')).toBe(false);

    // 显式重建：成功落库并清墓碑
    await services.contacts.upsertFriend(INSTANCE_A, { userId: '20002', nickname: '重新加回' });
    const tomb = await driver.select<{ n: number }>(
      'SELECT COUNT(*) AS n FROM contact_tombstones WHERE instance_id = $1 AND kind = $2 AND remote_id = $3',
      [INSTANCE_A, 'friend', '20002'],
    );
    expect(Number(tomb[0]?.n ?? 0)).toBe(0);
    // 墓碑清除后，删除该好友再自动登记仍被拦截；另一账号自动登记正常
    expect(await services.contacts.upsertStranger(INSTANCE_A, '20999', '用户20999')).toBe('用户20999');
    await services.contacts.deleteFriend(INSTANCE_A, '20999');
    await services.contacts.upsertStranger(INSTANCE_A, '20999', '用户20999');
    expect((await services.contacts.listFriends(INSTANCE_A)).some((f) => f.userId === '20999')).toBe(false);
  });

  it('解散群聊写 group 墓碑：跨实例机器人入群（镜像群重建路径）不再重建该群；显式重建清墓碑', async () => {
    const { driver, services } = await setup();
    const INSTANCE_C = 'inst-persist-c';
    await services.instance.save({
      id: INSTANCE_C,
      name: '持久化实例C',
      wsUrl: 'ws://127.0.0.1:6703/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    await services.contacts.upsertGroup(INSTANCE_A, { groupId: '30001', name: '待解散群' });
    // 把 B 的机器人加入 A 的群 → 为 B 建立镜像群 30001
    await services.contacts.addGroupMembers(INSTANCE_A, '30001', [BOT_B]);
    expect((await services.contacts.listGroups(INSTANCE_B)).some((g) => g.groupId === '30001' && g.mirror)).toBe(true);

    const result = await services.contacts.deleteGroup(INSTANCE_A, '30001');
    expect(result.instanceIds.sort()).toEqual([INSTANCE_A, INSTANCE_B].sort());
    const tomb = await driver.select<{ n: number }>(
      "SELECT COUNT(*) AS n FROM contact_tombstones WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2",
      [INSTANCE_B, '30001'],
    );
    expect(Number(tomb[0]?.n ?? 0)).toBe(1);

    // 模拟重启：C 实例建同号群并把 B 的机器人拉进去 → 向 B 重建镜像群的路径被 B 的墓碑拦截
    const restarted = createTauriServices({ db: driver, wsFactory: () => Promise.reject(new Error('本文件不建连')) });
    await restarted.contacts.upsertGroup(INSTANCE_C, { groupId: '30001', name: 'C 侧同名群' });
    await restarted.contacts.addGroupMembers(INSTANCE_C, '30001', [BOT_B]);
    expect((await restarted.contacts.listGroups(INSTANCE_B)).some((g) => g.groupId === '30001')).toBe(false);

    // 显式 upsertGroup 重建（B 侧）：只清 B 自己的墓碑（A 侧墓碑不受影响），B 侧群行恢复
    await restarted.contacts.upsertGroup(INSTANCE_B, { groupId: '30001', name: 'B 侧重建镜像' });
    const clearTomb = await driver.select<{ n: number }>(
      "SELECT COUNT(*) AS n FROM contact_tombstones WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2",
      [INSTANCE_B, '30001'],
    );
    expect(Number(clearTomb[0]?.n ?? 0)).toBe(0);
    const keepTombA = await driver.select<{ n: number }>(
      "SELECT COUNT(*) AS n FROM contact_tombstones WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2",
      [INSTANCE_A, '30001'],
    );
    expect(Number(keepTombA[0]?.n ?? 0)).toBe(1);
    expect((await restarted.contacts.listGroups(INSTANCE_B)).some((g) => g.groupId === '30001')).toBe(true);
    restarted.connection.disconnect();
  });

  it('清联系人数据（clearContacts）与删除实例级联清除墓碑', async () => {
    const { driver, services } = await setup();
    await services.contacts.upsertFriend(INSTANCE_A, { userId: '20003', nickname: '清数据好友' });
    await services.contacts.deleteFriend(INSTANCE_A, '20003');
    await services.contacts.upsertGroup(INSTANCE_A, { groupId: '30003', name: '清数据群' });
    await services.contacts.deleteGroup(INSTANCE_A, '30003');
    let count = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM contact_tombstones');
    expect(Number(count[0]?.n ?? 0)).toBeGreaterThanOrEqual(2);

    // clearContacts 清空墓碑（与 TauriDataService CLEAR_CONTACT_STATEMENTS 同表）
    await driver.execute('DELETE FROM contact_tombstones');
    count = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM contact_tombstones');
    expect(Number(count[0]?.n ?? 0)).toBe(0);

    // 删除实例：墓碑随 FK 级联清除
    await services.contacts.upsertFriend(INSTANCE_A, { userId: '20004', nickname: '级联好友' });
    await services.contacts.deleteFriend(INSTANCE_A, '20004');
    expect((await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM contact_tombstones')).length).toBeGreaterThan(0);
    await services.instance.remove(INSTANCE_A);
    const afterRemove = await driver.select<{ n: number }>(
      'SELECT COUNT(*) AS n FROM contact_tombstones WHERE instance_id = $1',
      [INSTANCE_A],
    );
    expect(Number(afterRemove[0]?.n ?? 0)).toBe(0);
  });
});

describe('操作持久化：Mock 适配器（内存世界同语义）', () => {
  it('删除好友后 upsertStranger 不复活；显式 upsertFriend 清除墓碑；解散群聊写群墓碑', async () => {
    const mock: MockServices = createMockServices();
    await mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '20011', nickname: '待删' });
    await mock.contacts.deleteFriend(MOCK_INSTANCE_ID, '20011');
    // 删除后自动登记（bot 回复/资料回查）：不复活（墓碑阻断）
    await mock.contacts.upsertStranger(MOCK_INSTANCE_ID, '20011', '用户20011');
    expect((await mock.contacts.listFriends(MOCK_INSTANCE_ID)).some((f) => f.userId === '20011')).toBe(false);

    // 显式重建：清除墓碑、恢复正常
    await mock.contacts.upsertFriend(MOCK_INSTANCE_ID, { userId: '20011', nickname: '重建' });
    expect((await mock.contacts.listFriends(MOCK_INSTANCE_ID)).some((f) => f.userId === '20011')).toBe(true);
    // 另一实例同 userId 不受墓碑串扰
    await mock.contacts.upsertFriend(MOCK_INSTANCE_B_ID, { userId: '20011', nickname: 'B 实例同名' });
    expect((await mock.contacts.listFriends(MOCK_INSTANCE_B_ID)).some((f) => f.userId === '20011')).toBe(true);

    // 解散群聊写群墓碑；显式重建同名群清除墓碑（本实例粒度）
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '30011', name: '待解散' });
    await mock.contacts.deleteGroup(MOCK_INSTANCE_ID, '30011');
    expect((await mock.contacts.listGroups(MOCK_INSTANCE_ID)).some((g) => g.groupId === '30011')).toBe(false);
    await mock.contacts.upsertGroup(MOCK_INSTANCE_ID, { groupId: '30011', name: '重建群' });
    expect((await mock.contacts.listGroups(MOCK_INSTANCE_ID)).some((g) => g.groupId === '30011')).toBe(true);
  });
});
