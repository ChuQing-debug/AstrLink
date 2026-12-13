/**
 * 多 bot 群聊（2026-12-14 用户拍板「全量扇出 + 同群聚合」服务层单测）：
 * - 群镜像：跨实例机器人被加入某群 → 为它所属实例建立同号镜像群（origin='mirror'）+ 机器人成员行；
 * - 全量扇出：群消息除发往群所属实例，还按「该实例存在同号群」扇出给其它已连接实例，
 *   每份事件 self_id 为目标实例机器人 ID，段数组零改写（不再自动 @）；
 * - 触发条件收窄：无同号群 / 已移除该机器人（镜像群随之删除）/ 目标未连接 → 不扇出；
 * - 单个目标失败不影响主实例发送。
 * 用两个 FakeServer 模拟两个实例连接（工厂每次握手新建 server，帧按实例隔离）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import { deriveBotSelfId } from '@/services/utils';
import { FakeServer, makeSqliteDriver, parseFrames, until } from '../helpers/fake-server';

const SELF_ID = '100001';
const INSTANCE_A = 'inst-fan-a';
const INSTANCE_B = 'inst-fan-b';
const GROUP_ID = '99001';
const OTHER_GROUP = '99002';

let services: TauriServices;
let servers: FakeServer[];
let botA = '';
let botB = '';

/** 取某实例 socket 的消息帧（按 raw_message 包含关键字过滤） */
function messageFrames(server: FakeServer, marker: string): Array<Record<string, unknown>> {
  return parseFrames(server.frames).filter(
    (f) => f.post_type === 'message' && typeof f.raw_message === 'string' && f.raw_message.includes(marker),
  );
}

async function appendGroupText(groupId: string, text: string): Promise<void> {
  const session = await services.session.ensureSession(INSTANCE_A, 'group', groupId, '扇出测试群');
  await services.session.appendMessage({
    localId: `fan-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    instanceId: INSTANCE_A,
    sessionId: session.id,
    direction: 'send',
    sender: { userId: SELF_ID, nickname: '扇出QA' },
    segments: [{ type: 'text', data: { text } }],
    status: 'pending',
    time: Math.floor(Date.now() / 1000),
  });
}

beforeEach(async () => {
  const driver = makeSqliteDriver();
  servers = [];
  // 每次握手新建一个 FakeServer：实例 A/B 各自一条连接、各自一份帧记录
  const wsFactory = (url: string, headers: Record<string, string>) => {
    const server = new FakeServer();
    servers.push(server);
    return server.makeFactory()(url, headers);
  };
  services = createTauriServices({ db: driver, wsFactory });
  await services.contacts.saveVirtualIdentity({ qqNumber: SELF_ID, nickname: '扇出QA' });
  botA = deriveBotSelfId(INSTANCE_A, [SELF_ID, '10000']);
  botB = deriveBotSelfId(INSTANCE_B, [SELF_ID, '10000']);
  for (const [id, name, port] of [
    [INSTANCE_A, '远端实例-1', '6711'],
    [INSTANCE_B, '远端实例-2', '6712'],
  ] as const) {
    await services.instance.save({
      id,
      name,
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    await services.connection.connect({
      id,
      name,
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      heartbeatIntervalSec: 15,
      enabled: true,
    });
  }
});

afterEach(() => {
  services.connection.disconnect();
});

describe('群镜像（跨实例机器人入群）', () => {
  it('把 B 的机器人加入 A 的群 → B 侧出现同号镜像群 + 机器人成员行', async () => {
    await services.contacts.upsertGroup(INSTANCE_A, { groupId: GROUP_ID, name: '扇出测试群' });
    expect(await services.contacts.hasGroup(INSTANCE_B, GROUP_ID)).toBe(false);

    await services.contacts.addGroupMembers(INSTANCE_A, GROUP_ID, [botB]);

    expect(await services.contacts.hasGroup(INSTANCE_B, GROUP_ID)).toBe(true);
    const groupsB = await services.contacts.listGroups(INSTANCE_B);
    const mirror = groupsB.find((g) => g.groupId === GROUP_ID)!;
    expect(mirror.name).toBe('扇出测试群');
    const membersB = await services.contacts.listGroupMembers(INSTANCE_B, GROUP_ID);
    expect(membersB.some((m) => m.userId === botB)).toBe(true);
    // A 侧成员关系保持群所属实例
    const membersA = await services.contacts.listGroupMembers(INSTANCE_A, GROUP_ID);
    expect(membersA.some((m) => m.userId === botB)).toBe(true);
  });

  it('移除该机器人 → 镜像群随之删除；源群改名 → 镜像群名同步', async () => {
    await services.contacts.upsertGroup(INSTANCE_A, { groupId: GROUP_ID, name: '扇出测试群' });
    await services.contacts.addGroupMembers(INSTANCE_A, GROUP_ID, [botB]);

    await services.contacts.upsertGroup(INSTANCE_A, { groupId: GROUP_ID, name: '改名后的群' });
    const renamed = (await services.contacts.listGroups(INSTANCE_B)).find((g) => g.groupId === GROUP_ID)!;
    expect(renamed.name).toBe('改名后的群');

    await services.contacts.removeGroupMember(INSTANCE_A, GROUP_ID, botB);
    expect(await services.contacts.hasGroup(INSTANCE_B, GROUP_ID)).toBe(false);
    expect((await services.contacts.listGroupMembers(INSTANCE_B, GROUP_ID)).length).toBe(0);
  });
});

describe('群消息全量扇出', () => {
  it('A 群发消息 → A 收到 self_id=A 的事件，B（有同号镜像群）收到 self_id=B 的同一消息', async () => {
    await services.contacts.upsertGroup(INSTANCE_A, { groupId: GROUP_ID, name: '扇出测试群' });
    await services.contacts.addGroupMembers(INSTANCE_A, GROUP_ID, [botB]);

    await appendGroupText(GROUP_ID, '扇出正文');
    await until(
      () => messageFrames(servers[0], '扇出正文').length === 1 && messageFrames(servers[1], '扇出正文').length === 1,
      3000,
      '两实例各收到一条群消息帧',
    );

    const frameA = messageFrames(servers[0], '扇出正文')[0];
    const frameB = messageFrames(servers[1], '扇出正文')[0];
    expect(frameA.self_id).toBe(botA);
    expect(frameB.self_id).toBe(botB);
    // 段数组零改写：不再自动前置 at（2026-12-14 取消自动 @）
    expect(frameA.message).toEqual([{ type: 'text', data: { text: '扇出正文' } }]);
    expect(frameB.message).toEqual([{ type: 'text', data: { text: '扇出正文' } }]);
    // 发送者身份两处一致（用户虚拟身份）
    expect(frameB.user_id).toBe(SELF_ID);
  });

  it('用户手动 @ B 的机器人 → 扇出帧里 at 段原样保留（B 侧据此唤醒）', async () => {
    await services.contacts.upsertGroup(INSTANCE_A, { groupId: GROUP_ID, name: '扇出测试群' });
    await services.contacts.addGroupMembers(INSTANCE_A, GROUP_ID, [botB]);

    const session = await services.session.ensureSession(INSTANCE_A, 'group', GROUP_ID, '扇出测试群');
    await services.session.appendMessage({
      localId: `fan-at-${Date.now()}`,
      instanceId: INSTANCE_A,
      sessionId: session.id,
      direction: 'send',
      sender: { userId: SELF_ID, nickname: '扇出QA' },
      segments: [
        { type: 'at', data: { qq: botB } },
        { type: 'text', data: { text: ' 定向呼唤' } },
      ],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    });
    await until(() => messageFrames(servers[1], '定向呼唤').length === 1, 3000, 'B 收到定向群消息');

    const frameB = messageFrames(servers[1], '定向呼唤')[0];
    expect(frameB.self_id).toBe(botB);
    expect(frameB.message).toEqual([
      { type: 'at', data: { qq: botB } },
      { type: 'text', data: { text: ' 定向呼唤' } },
    ]);
    // A 侧同一条消息也带着这个 at（对它而言是 @ 别人的群成员）——正是「A 不唤醒、B 唤醒」的关键
    const frameA = messageFrames(servers[0], '定向呼唤')[0];
    expect(frameA.message).toEqual([
      { type: 'at', data: { qq: botB } },
      { type: 'text', data: { text: ' 定向呼唤' } },
    ]);
  });

  it('无同号群（B 未参与该群）→ 不扇出', async () => {
    await services.contacts.upsertGroup(INSTANCE_A, { groupId: OTHER_GROUP, name: '仅 A 的群' });
    await services.contacts.addGroupMembers(INSTANCE_A, OTHER_GROUP, ['20001']);

    await appendGroupText(OTHER_GROUP, '只给A');
    await until(() => messageFrames(servers[0], '只给A').length === 1, 3000, 'A 收到群消息');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(messageFrames(servers[1], '只给A')).toHaveLength(0);
  });

  it('私聊不扇出', async () => {
    const session = await services.session.ensureSession(INSTANCE_A, 'private', '20001', '星野');
    await services.session.appendMessage({
      localId: `fan-dm-${Date.now()}`,
      instanceId: INSTANCE_A,
      sessionId: session.id,
      direction: 'send',
      sender: { userId: SELF_ID, nickname: '扇出QA' },
      segments: [{ type: 'text', data: { text: '只给A的私聊' } }],
      status: 'pending',
      time: Math.floor(Date.now() / 1000),
    });
    await until(() => messageFrames(servers[0], '只给A的私聊').length === 1, 3000, 'A 收到私聊');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(messageFrames(servers[1], '只给A的私聊')).toHaveLength(0);
  });
});
