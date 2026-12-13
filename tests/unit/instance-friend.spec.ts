/**
 * 内置实例好友专项单测（Tauri + Mock 双适配器）：
 * V8 起每实例一条内置好友行（origin='instance'）；V9 起该行 remote_id 为实例机器人派生 ID
 * （instanceFriendId(instanceId)：与 wire self_id 同源，多实例互不同号）：
 * - 实例保存即落库，name/avatar 默认取实例 displayName/avatarPath（displayName 空则实例 name）；
 * - 实例资料变更 → 内置行跟随（dirty=0）；用户编辑内置行昵称/头像 → dirty=1 停跟随；
 * - 仅改备注不置 dirty；编辑内置行联动主会话（peer=用户虚拟身份）标题；
 * - 机器人账号不得占用 persona 保留值 10000；实例删除级联清除内置行；
 * - 清联系人保留内置行（好友列表恒绑定已配置实例名单）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import { TauriDataService } from '@/services/adapters/tauri/data';
import { createMockServices, type MockServices } from '@/services/adapters/mock';
import { PERSONA_PEER_ID, instanceFriendId } from '@/services/contacts';
import { makeSqliteDriver } from '../helpers/fake-server';

describe('Tauri：内置实例好友（V8/V9）', () => {
  let services: TauriServices;
  let driver: ReturnType<typeof makeSqliteDriver>;
  const IDENTITY = '100001';
  /** V9：实例内置机器人 ID（与连接层 wire self_id 同源） */
  const BOT_A = instanceFriendId('inst-v8-a', IDENTITY);
  const BOT_B = instanceFriendId('inst-v8-b', IDENTITY);

  beforeAll(async () => {
    driver = makeSqliteDriver();
    services = createTauriServices({ db: driver, wsFactory: () => Promise.reject(new Error('本文件不建连')) });
    await services.contacts.saveVirtualIdentity({ qqNumber: IDENTITY, nickname: '用户' });
  });

  afterAll(() => {
    services.connection.disconnect();
  });

  it('实例保存即落库内置好友：displayName/avatar 默认、origin=instance、置顶', async () => {
    await services.instance.save({
      id: 'inst-v8-a',
      name: '实例A',
      wsUrl: 'ws://127.0.0.1:6401/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
      displayName: '机器人甲',
      avatarPath: '/tmp/a.png',
    });
    const friends = await services.contacts.listFriends('inst-v8-a');
    expect(friends[0]).toEqual({
      instanceId: 'inst-v8-a',
      userId: BOT_A,
      nickname: '机器人甲',
      remark: '',
      kind: 'friend',
      origin: 'instance',
      avatarPath: '/tmp/a.png',
    });
    // V9：内置行 userId 即本实例机器人派生 ID（多实例不同号，可区分来源）
    expect(friends[0].userId).not.toBe(PERSONA_PEER_ID);
    // displayName 缺省 → 实例名称
    await services.instance.save({
      id: 'inst-v8-b',
      name: '实例B',
      wsUrl: 'ws://127.0.0.1:6402/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const friendB = (await services.contacts.listFriends('inst-v8-b'))[0];
    expect(friendB.nickname).toBe('实例B');
    expect(friendB.userId).toBe(BOT_B);
    expect(BOT_A).not.toBe(BOT_B);
  });

  it('实例资料变更 → 内置行跟随（dirty=0）；用户自定义后停跟随', async () => {
    await services.instance.save({
      id: 'inst-v8-a',
      name: '实例A',
      wsUrl: 'ws://127.0.0.1:6401/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
      displayName: '机器人乙',
      avatarPath: '/tmp/b.png',
    });
    let builtin = (await services.contacts.listFriends('inst-v8-a'))[0];
    expect(builtin.nickname).toBe('机器人乙');
    expect(builtin.avatarPath).toBe('/tmp/b.png');

    // 用户自定义昵称 + 清头像 → dirty=1
    const edited = await services.contacts.upsertFriend('inst-v8-a', {
      userId: BOT_A,
      nickname: '自定义名',
      avatarPath: null,
    });
    expect(edited.origin).toBe('instance');
    expect(edited.dirty).toBe(true);
    expect(edited.avatarPath).toBeUndefined();

    // 再保存实例资料：dirty 条目不被覆盖（remark 不受影响）
    await services.instance.save({
      id: 'inst-v8-a',
      name: '实例A',
      wsUrl: 'ws://127.0.0.1:6401/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
      displayName: '机器人丙',
      avatarPath: '/tmp/c.png',
    });
    builtin = (await services.contacts.listFriends('inst-v8-a'))[0];
    expect(builtin.nickname).toBe('自定义名');
    expect(builtin.avatarPath).toBeUndefined();
    expect(builtin.dirty).toBe(true);
  });

  it('仅改备注不置 dirty；编辑内置行联动主会话标题', async () => {
    const session = await services.session.ensureSession('inst-v8-b', 'private', IDENTITY, '旧标题');
    await services.contacts.upsertFriend('inst-v8-b', {
      userId: BOT_B,
      nickname: '实例B',
      remark: '备注甲',
    });
    let builtin = (await services.contacts.listFriends('inst-v8-b'))[0];
    expect(builtin.remark).toBe('备注甲');
    expect(builtin.dirty).toBeUndefined(); // 仅改备注不置 dirty

    // 主会话标题已联动 remark||nickname
    const sessions = await services.session.listSessions('inst-v8-b');
    expect(sessions.find((s) => s.id === session.id)!.title).toBe('备注甲');

    // 实例改名仍跟随（dirty 未置）
    await services.instance.save({
      id: 'inst-v8-b',
      name: '实例B',
      wsUrl: 'ws://127.0.0.1:6402/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
      displayName: '机器人新',
    });
    builtin = (await services.contacts.listFriends('inst-v8-b'))[0];
    expect(builtin.nickname).toBe('机器人新');
    expect(builtin.remark).toBe('备注甲'); // 备注独立保留
  });

  it('机器人账号不得占用保留值 10000；实例删除级联清除内置行', async () => {
    await expect(
      services.instance.save({
        id: 'inst-v8-c',
        name: '实例C',
        wsUrl: 'ws://127.0.0.1:6403/ws',
        heartbeatIntervalSec: 15,
        enabled: true,
        botSelfId: PERSONA_PEER_ID,
      }),
    ).rejects.toThrow(/保留值/);

    await services.instance.save({
      id: 'inst-v8-d',
      name: '实例D',
      wsUrl: 'ws://127.0.0.1:6404/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    expect((await services.contacts.listFriends('inst-v8-d')).length).toBe(1);
    await services.instance.remove('inst-v8-d');
    expect(await services.contacts.listFriends('inst-v8-d')).toEqual([]);
  });

  it('清联系人保留内置行（手动条目清空、绑定条目仍在）', async () => {
    await services.contacts.upsertFriend('inst-v8-a', { userId: '25001', nickname: '手动好友' });
    await services.contacts.upsertStranger('inst-v8-a', '25002', '陌生好友');
    const data = new TauriDataService(Promise.resolve(driver));
    await data.clearContacts();
    const friends = await services.contacts.listFriends('inst-v8-a');
    expect(friends.map((f) => f.userId)).toEqual([BOT_A]);
    expect(friends[0].origin).toBe('instance');
    // 统计口径：内置条目不计入用户联系人
    await expect(data.getStats()).resolves.toMatchObject({ contacts: { contactCount: 0 } });
  });
});

describe('Mock：内置实例好友（V8/V9 与 Tauri 同语义）', () => {
  const mock: MockServices = createMockServices();
  /** 种子虚拟身份账号（mock world 缺省） */
  const BOT_MOCK = instanceFriendId('inst-v8-mock', '10001');

  it('实例保存落库内置行；资料跟随；dirty 停跟随；删除实例清理', async () => {
    await mock.instance.save({
      id: 'inst-v8-mock',
      name: 'Mock 实例',
      wsUrl: 'ws://127.0.0.1:6405/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
      displayName: 'Mock 机器人',
      avatarPath: '/tmp/mock.png',
    });
    let builtin = (await mock.contacts.listFriends('inst-v8-mock'))[0];
    expect(builtin).toMatchObject({
      userId: BOT_MOCK,
      nickname: 'Mock 机器人',
      origin: 'instance',
      avatarPath: '/tmp/mock.png',
    });

    // 用户自定义 → dirty 停跟随
    const edited = await mock.contacts.upsertFriend('inst-v8-mock', {
      userId: BOT_MOCK,
      nickname: 'Mock 自定义',
      avatarPath: null,
    });
    expect(edited.dirty).toBe(true);
    await mock.instance.save({
      id: 'inst-v8-mock',
      name: 'Mock 实例',
      wsUrl: 'ws://127.0.0.1:6405/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
      displayName: 'Mock 机器人二',
      avatarPath: '/tmp/mock2.png',
    });
    builtin = (await mock.contacts.listFriends('inst-v8-mock'))[0];
    expect(builtin.nickname).toBe('Mock 自定义');
    expect(builtin.avatarPath).toBeUndefined();

    // 机器人账号保留值拒绝
    await expect(
      mock.instance.save({
        id: 'inst-v8-mock2',
        name: 'Mock 实例2',
        wsUrl: 'ws://127.0.0.1:6406/ws',
        heartbeatIntervalSec: 15,
        enabled: true,
        botSelfId: PERSONA_PEER_ID,
      }),
    ).rejects.toThrow(/保留值/);

    // 删除实例 → 内置行随实例清理
    await mock.instance.remove('inst-v8-mock');
    expect((await mock.contacts.listFriends('inst-v8-mock')).length).toBe(0);
  });
});
