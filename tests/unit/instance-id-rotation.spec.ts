/**
 * V9 内置机器人身份按实例轮换（回归锚点，2026-12-14）：
 * 背景缺陷——V8 每实例内置好友行 remote_id 恒为常量 '10000'，多实例下机器人联系人/群成员同号，
 * 前端与 AstrBot 侧无法区分来源实例；群成员里还会与连接层合成的派生 ID 机器人条目并存
 * （同群出现两个 bot 身份）。
 * 修复口径——内置行 userId = instanceFriendId(instanceId, 虚拟身份) = deriveBotSelfId(...)，
 * 与 wire self_id / 群成员合成条目 / get_login_info 完全同源：一个实例一个机器人 ID。
 * 本文件锚定：
 * 1) 双实例内置 ID 唯一且与派生值一致（Tauri + Mock）；
 * 2) V8 遗留的常量内置行在实例保存时重键到派生 ID（昵称/头像/置顶不变）；
 * 3) 机器人加入群后群成员只出现一个机器人身份（不再 10000 + 派生 ID 双份）；
 * 4) 群内 bot 发言（sender=派生 ID）在展示层解析为内置实例资料。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import { createMockServices, type MockServices } from '@/services/adapters/mock';
import { MOCK_INSTANCE_B_ID, MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';
import { PERSONA_PEER_ID, instanceFriendId } from '@/services/contacts';
import { deriveBotSelfId } from '@/services/utils';
import { resolveSenderDisplay } from '@/lib/session-display';
import type { Contact } from '@/types';
import { makeSqliteDriver, parseFrames, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown, type Harness } from '../helpers/harness';

describe('Tauri：内置机器人身份按实例轮换（V9）', () => {
  let services: TauriServices;
  let driver: ReturnType<typeof makeSqliteDriver>;
  const IDENTITY = '100001';

  beforeAll(async () => {
    driver = makeSqliteDriver();
    services = createTauriServices({ db: driver, wsFactory: () => Promise.reject(new Error('本文件不建连')) });
    await services.contacts.saveVirtualIdentity({ qqNumber: IDENTITY, nickname: '用户' });
  });

  afterAll(() => {
    services.connection.disconnect();
  });

  it('双实例内置 ID 唯一、等于 wire self_id 派生值，且绝不为 persona 保留值', async () => {
    const ids = ['inst-v9-a', 'inst-v9-b'];
    for (const [idx, id] of ids.entries()) {
      await services.instance.save({
        id,
        name: `实例${idx}`,
        wsUrl: `ws://127.0.0.1:67${idx}0/ws`,
        heartbeatIntervalSec: 15,
        enabled: true,
      });
    }
    const bots = [] as string[];
    for (const id of ids) {
      const builtin = (await services.contacts.listFriends(id))[0];
      expect(builtin.origin).toBe('instance');
      expect(builtin.userId).toBe(deriveBotSelfId(id, [IDENTITY, PERSONA_PEER_ID]));
      expect(builtin.userId).toBe(instanceFriendId(id, IDENTITY));
      expect(builtin.userId).not.toBe(PERSONA_PEER_ID);
      bots.push(builtin.userId);
    }
    expect(new Set(bots).size).toBe(2); // 多实例各自一个机器人身份
  });

  it('V8 遗留常量内置行在实例保存时重键到派生 ID（自定义昵称/备注保留）', async () => {
    // 模拟 V8 旧库：实例行已存在（绕过服务层），内置行仍在 remote_id='10000'，用户已自定义昵称
    await driver.execute(
      `INSERT INTO instances (id, name, ws_url, heartbeat_interval, enabled, created_at, updated_at)
       VALUES ('inst-v9-legacy', '旧库实例', 'ws://127.0.0.1:6790/ws', 15, 1, 1, 1)`,
    );
    await driver.execute(
      `INSERT INTO contacts (instance_id, remote_id, kind, name, remark, updated_at, origin, dirty)
       VALUES ('inst-v9-legacy', '10000', 'friend', '旧库自定义名', '老备注', 1, 'instance', 1)`,
    );
    await services.instance.save({
      id: 'inst-v9-legacy',
      name: '旧库实例',
      wsUrl: 'ws://127.0.0.1:6790/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    const friends = await services.contacts.listFriends('inst-v9-legacy');
    expect(friends).toHaveLength(1); // 不残留 10000 旧行
    expect(friends[0].userId).toBe(instanceFriendId('inst-v9-legacy', IDENTITY));
    expect(friends[0].nickname).toBe('旧库自定义名'); // dirty 停跟随，自定义资料保留
    expect(friends[0].remark).toBe('老备注');
  });
});

describe('Tauri 协议档：机器人入群后只有一个机器人身份（V9）', () => {
  let harness: Harness;
  const GROUP_ID = '30501';
  const INSTANCE_ID = 'inst-v9-grp';

  beforeAll(async () => {
    harness = await makeConnectedHarness({ instanceId: INSTANCE_ID, selfId: '100001', nickname: '身份QA' });
    await harness.services.contacts.upsertGroup(INSTANCE_ID, { groupId: GROUP_ID, name: '身份群' });
    // 机器人自己（内置好友）入群：V9 起其 ID 即 conn.selfId
    await harness.services.contacts.addGroupMembers(INSTANCE_ID, GROUP_ID, [harness.botSelfId]);
  });

  afterAll(() => {
    teardown(harness);
  });

  it('内置行 userId ≡ conn.selfId ≡ 群成员机器人 ID；member_list 不重复合成', async () => {
    const builtin = (await harness.services.contacts.listFriends(INSTANCE_ID))[0];
    expect(builtin.origin).toBe('instance');
    expect(builtin.userId).toBe(harness.botSelfId);

    harness.server.deliver({ action: 'get_group_member_list', params: { group_id: GROUP_ID }, echo: 'v9-gml' });
    await until(
      () => parseFrames(harness.server.frames).some((f) => f.echo === 'v9-gml'),
      3000,
      'v9 群成员列表响应',
    );
    const frame = parseFrames(harness.server.frames).find((f) => f.echo === 'v9-gml')!;
    const members = (frame.data as Array<{ user_id: string }>).map((m) => m.user_id);
    // 机器人身份只出现一次（V8 下 10000 与派生 ID 会各出现一次）
    expect(members.filter((id) => id === harness.botSelfId)).toHaveLength(1);
    expect(members).not.toContain(PERSONA_PEER_ID);
  });

  it('群内 bot 发言（sender=派生 ID）在展示层解析为内置实例资料（含头像/色相锚实例）', async () => {
    const friends: Contact[] = await harness.services.contacts.listFriends(INSTANCE_ID);
    const display = resolveSenderDisplay(
      {
        direction: 'receive',
        instanceId: INSTANCE_ID,
        sender: { userId: harness.botSelfId, nickname: '' },
      },
      [{ id: INSTANCE_ID, name: '本地 AstrBot', wsUrl: 'ws://x/ws', heartbeatIntervalSec: 15, enabled: true }],
      { qqNumber: '100001', nickname: '身份QA' },
      friends,
    );
    expect(display.name).toBe('本地 AstrBot'); // 内置好友默认昵称（实例名）
    expect(display.hueSeed).toBe(INSTANCE_ID); // 无头像时纯色块锚实例
    expect(display.variant).toBe('solid');

    // 历史消息兼容：V9 之前落库的 sender='10000' 仍按内置资料展示
    const legacy = resolveSenderDisplay(
      { direction: 'receive', instanceId: INSTANCE_ID, sender: { userId: PERSONA_PEER_ID, nickname: '' } },
      [{ id: INSTANCE_ID, name: '本地 AstrBot', wsUrl: 'ws://x/ws', heartbeatIntervalSec: 15, enabled: true }],
      { qqNumber: '100001', nickname: '身份QA' },
      friends,
    );
    expect(legacy.name).toBe('本地 AstrBot');
  });
});

describe('Mock：内置机器人身份按实例轮换（V9 与 Tauri 同语义）', () => {
  const mock: MockServices = createMockServices();

  it('两个种子实例内置 ID 不同，且各自等于派生值（不再同号 10000）', async () => {
    const a = (await mock.contacts.listFriends(MOCK_INSTANCE_ID))[0];
    const b = (await mock.contacts.listFriends(MOCK_INSTANCE_B_ID))[0];
    expect(a.origin).toBe('instance');
    expect(b.origin).toBe('instance');
    expect(a.userId).toBe(instanceFriendId(MOCK_INSTANCE_ID, '10001'));
    expect(b.userId).toBe(instanceFriendId(MOCK_INSTANCE_B_ID, '10001'));
    expect(a.userId).not.toBe(b.userId);
    expect(a.userId).not.toBe(PERSONA_PEER_ID);
  });
});
