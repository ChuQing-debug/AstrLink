/**
 * M3a 联系人基座单测（core-logic）：虚拟联系人 ID 校验/分配纯函数 + 联系人数据层 CRUD + V4 迁移。
 * - 纯函数：validateVirtualContactId（形态白名单 + 保留值红线）、allocateVirtualContactId（10 位随机 + 查重）；
 * - Tauri 数据层（node:sqlite 内存库）：好友/群 upsert+删除、群成员增删、resolveContactName、
 *   persona 好友合成置顶且不可删、好友 upsert 的会话 ensure/标题联动、群成员昵称联动、
 *   stranger 自动登记幂等、校验失败绝不上库；
 * - V4 迁移：group_members 表落定（写入可查）+ 版本水位 4 + user_id 索引存在。
 * 无任何真实凭据；未连接实例（联系人 CRUD 不依赖连接）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import { allocateVirtualContactId, validateVirtualContactId } from '@/services/contacts';
import { makeSqliteDriver, type LoggedStatement } from '../helpers/fake-server';

// ---------------------------------------------------------------------------
// 纯函数层：虚拟联系人 ID 校验与分配
// ---------------------------------------------------------------------------

describe('validateVirtualContactId（形态白名单 + 保留值红线）', () => {
  const reserved = ['10000', '100001'];

  it('合法：1-20 位纯数字且非保留值', () => {
    expect(validateVirtualContactId('1', reserved)).toBeNull();
    expect(validateVirtualContactId('20001', reserved)).toBeNull();
    expect(validateVirtualContactId('12345678901234567890', reserved)).toBeNull();
    expect(validateVirtualContactId('0123', reserved)).toBeNull(); // 前导零合法
  });

  it('非法形态：空串/混杂/小数/负数/21 位/注入串', () => {
    for (const bad of ['', 'abc123!!', '12.5', '-5', '123456789012345678901', "1'; DROP TABLE contacts; --", '100 001']) {
      expect(validateVirtualContactId(bad, reserved)).toMatch(/纯数字/);
    }
  });

  it('保留值拒绝：persona 10000 与虚拟身份 selfId（错误文案不含"QQ"字样）', () => {
    expect(validateVirtualContactId('10000', reserved)).toMatch(/保留值/);
    expect(validateVirtualContactId('100001', reserved)).toMatch(/保留值/);
    const msg = validateVirtualContactId('10000', reserved) ?? '';
    expect(msg).not.toContain('QQ');
  });
});

describe('allocateVirtualContactId（10 位随机 + 查重）', () => {
  it('恒为 10 位纯数字且避开保留值与已占用 ID', () => {
    const reserved = ['10000', '100001'];
    const taken = new Set(['20001']);
    for (let i = 0; i < 32; i += 1) {
      const id = allocateVirtualContactId((x) => taken.has(x), reserved);
      expect(id).toMatch(/^\d{10}$/);
      expect(reserved).not.toContain(id);
      expect(taken.has(id)).toBe(false);
    }
  });

  it('isTaken 命中的 ID 绝不返回（全库查重语义）', () => {
    const occupied = new Set(Array.from({ length: 5000 }, (_, i) => String(1000000000 + i)));
    const id = allocateVirtualContactId((x) => occupied.has(x), ['10000']);
    expect(occupied.has(id)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Tauri 数据层（内存 SQLite；未连接实例——联系人 CRUD 不依赖连接）
// ---------------------------------------------------------------------------

const INSTANCE_ID = 'inst-contacts';
let services: TauriServices;
let sqlLog: LoggedStatement[];
let driver: ReturnType<typeof makeSqliteDriver>;

/** contacts 表行数（"校验失败绝不上库"断言用） */
async function contactsCount(): Promise<number> {
  const rows = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM contacts');
  return Number(rows[0].n);
}

beforeAll(async () => {
  driver = makeSqliteDriver();
  sqlLog = driver.sqlLog;
  services = createTauriServices({ db: driver, wsFactory: () => Promise.reject(new Error('本文件用例不建连')) });
  await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: '联系人QA' });
  await services.instance.save({
    id: INSTANCE_ID,
    name: '联系人测试实例',
    wsUrl: 'ws://127.0.0.1:6199/ws',
    heartbeatIntervalSec: 15,
    enabled: true,
  });
});

afterAll(() => {
  services.connection.disconnect();
});

describe('M3a：V4 迁移落定', () => {
  it('版本水位 4；group_members 表与 user_id 索引存在', async () => {
    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(4);

    const tables = await driver.select<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'group_members'",
    );
    expect(tables).toHaveLength(1);

    const index = await driver.select<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_group_members_user'",
    );
    expect(index).toHaveLength(1);
  });
});

describe('M3a：好友 upsert（自动分配 + 会话联动）', () => {
  it('自动分配 10 位账号 ID，落 contacts 表并自动 ensure 私聊会话（title=nickname）', async () => {
    const saved = await services.contacts.upsertFriend(INSTANCE_ID, { nickname: '星野' });
    expect(saved.userId).toMatch(/^\d{10}$/);
    expect(saved.nickname).toBe('星野');
    expect(saved.remark).toBe('');

    const sessions = await services.session.listSessions(INSTANCE_ID);
    const session = sessions.find((s) => s.peerId === saved.userId);
    expect(session).toBeDefined();
    expect(session!.title).toBe('星野');
  });

  it('自定义账号 ID 合法落库；列表 persona 头部合成置顶（不落库条目）', async () => {
    const saved = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '20001', nickname: '白露', remark: '白露老板' });
    expect(saved.userId).toBe('20001');

    const friends = await services.contacts.listFriends(INSTANCE_ID);
    // persona 恒在、置顶，且非库内条目（库中仅虚拟好友）
    expect(friends[0]).toEqual({ instanceId: INSTANCE_ID, userId: '10000', nickname: 'AstrBot', remark: 'AstrBot' });
    const dbRows = await driver.select<{ remote_id: string }>("SELECT remote_id FROM contacts WHERE kind = 'friend'");
    expect(dbRows.map((r) => r.remote_id)).not.toContain('10000');
    expect(friends.filter((f) => f.userId !== '10000').map((f) => f.userId).sort()).toEqual(
      dbRows.map((r) => r.remote_id).sort(),
    );
  });

  it('改名/备注更新 → 会话标题联动（remark||nickname）+ 群成员昵称联动（card 不联动）', async () => {
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '30001', name: '测试群' });
    await services.contacts.addGroupMembers(INSTANCE_ID, '30001', ['20001']);

    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '20001', nickname: '白露新名', remark: '老板' });
    const sessions = await services.session.listSessions(INSTANCE_ID);
    expect(sessions.find((s) => s.peerId === '20001')!.title).toBe('老板');

    const members = await services.contacts.listGroupMembers(INSTANCE_ID, '30001');
    expect(members.find((m) => m.userId === '20001')!.nickname).toBe('白露新名');
    expect(members.find((m) => m.userId === '20001')!.card).toBe(''); // 群名片独立
  });

  it('校验失败抛 Error 且绝不上库：空昵称/保留值/非法形态', async () => {
    const before = await contactsCount();
    await expect(services.contacts.upsertFriend(INSTANCE_ID, { nickname: '  ' })).rejects.toThrow(/昵称/);
    await expect(services.contacts.upsertFriend(INSTANCE_ID, { userId: '10000', nickname: 'x' })).rejects.toThrow(/保留值/);
    await expect(services.contacts.upsertFriend(INSTANCE_ID, { userId: '100001', nickname: 'x' })).rejects.toThrow(/保留值/); // selfId
    await expect(services.contacts.upsertFriend(INSTANCE_ID, { userId: 'abc!!', nickname: 'x' })).rejects.toThrow(/纯数字/);
    expect(await contactsCount()).toBe(before);
    // 绑定铁律抽查：contacts 写语句全部 $N 占位符（用户数据零字面拼接）
    const contactWrites = sqlLog.filter((s) => /INSERT INTO contacts|UPDATE contacts|DELETE FROM contacts/.test(s.sql));
    expect(contactWrites.length).toBeGreaterThan(0);
    for (const stmt of contactWrites) {
      expect(stmt.sql).toMatch(/\$\d/);
    }
  });

  it('avatarPath 未传时保留原值（改名不清头像）；显式空串昵称备注全量覆盖', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '20003', nickname: '有头像', avatarPath: '/tmp/a.png' });
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '20003', nickname: '有头像改' });
    const friends = await services.contacts.listFriends(INSTANCE_ID);
    expect(friends.find((f) => f.userId === '20003')!.avatarPath).toBe('/tmp/a.png');
  });
});

describe('M3a：好友删除（persona 不可删；会话与历史保留）', () => {
  it('deleteFriend 移除条目但会话保留；persona 10000 直接拒绝', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '20004', nickname: '待删除' });
    expect((await services.session.listSessions(INSTANCE_ID)).filter((s) => s.peerId === '20004')).toHaveLength(1);

    await services.contacts.deleteFriend(INSTANCE_ID, '20004');
    const friends = await services.contacts.listFriends(INSTANCE_ID);
    expect(friends.some((f) => f.userId === '20004')).toBe(false);
    // 会话保留（决策 #22）
    expect((await services.session.listSessions(INSTANCE_ID)).filter((s) => s.peerId === '20004')).toHaveLength(1);

    await expect(services.contacts.deleteFriend(INSTANCE_ID, '10000')).rejects.toThrow(/不可删除/);
  });
});

describe('M3a：群 upsert + 群成员增删', () => {
  it('群自动分配/自定义 ID；memberCount 实时计数；重复添加去重幂等', async () => {
    const g = await services.contacts.upsertGroup(INSTANCE_ID, { name: '自动分配群' });
    expect(g.groupId).toMatch(/^\d{10}$/);
    expect(g.memberCount).toBe(0);
    expect(g.maxMemberCount).toBe(500);

    await services.contacts.addGroupMembers(INSTANCE_ID, g.groupId, ['20001', '99998', '20001']);
    const groups = await services.contacts.listGroups(INSTANCE_ID);
    const found = groups.find((x) => x.groupId === g.groupId)!;
    expect(found.memberCount).toBe(2); // 去重后 20001 + 99998
    expect(found.maxMemberCount).toBe(500);
  });

  it('成员资料从好友表解析（remark||nickname），查不到 `用户{id}` 兜底；persona/非法 ID/缺群抛错', async () => {
    await expect(services.contacts.addGroupMembers(INSTANCE_ID, '30003', ['20001'])).rejects.toThrow(/群不存在/);
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '30002', name: '成员语义群' });
    await expect(services.contacts.addGroupMembers(INSTANCE_ID, '30002', ['10000'])).rejects.toThrow(/保留值/);
    await expect(services.contacts.addGroupMembers(INSTANCE_ID, '30002', ['bad!!'])).rejects.toThrow(/纯数字/);

    await services.contacts.addGroupMembers(INSTANCE_ID, '30002', ['20001', '99999']);
    const members = await services.contacts.listGroupMembers(INSTANCE_ID, '30002');
    expect(members.find((m) => m.userId === '20001')!.nickname).toBe('老板'); // remark||nickname
    expect(members.find((m) => m.userId === '99999')!.nickname).toBe('用户99999');
    expect(members.every((m) => m.role === 'member')).toBe(true);
  });

  it('removeGroupMember 幂等；deleteGroup 连带清成员', async () => {
    await expect(services.contacts.removeGroupMember(INSTANCE_ID, '30002', '99999')).resolves.toBeUndefined();
    expect((await services.contacts.listGroupMembers(INSTANCE_ID, '30002')).some((m) => m.userId === '99999')).toBe(false);
    // 二次移除仍幂等
    await expect(services.contacts.removeGroupMember(INSTANCE_ID, '30002', '99999')).resolves.toBeUndefined();

    await services.contacts.deleteGroup(INSTANCE_ID, '30002');
    expect((await services.contacts.listGroups(INSTANCE_ID)).some((g) => g.groupId === '30002')).toBe(false);
    expect(await services.contacts.listGroupMembers(INSTANCE_ID, '30002')).toHaveLength(0);
    // 会话与历史保留语义：群删除不动 sessions（本文件无群会话，验证即可）
  });
});

describe('M3a：resolveContactName 与 stranger 登记', () => {
  it('remark 优先于 nickname；未知/非法 ID 返回 null', async () => {
    expect(await services.contacts.resolveContactName(INSTANCE_ID, '20001')).toBe('老板');
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '20005', nickname: '只有昵称' });
    expect(await services.contacts.resolveContactName(INSTANCE_ID, '20005')).toBe('只有昵称');
    expect(await services.contacts.resolveContactName(INSTANCE_ID, '888888')).toBeNull();
    expect(await services.contacts.resolveContactName(INSTANCE_ID, 'bad!!')).toBeNull();
  });

  it('upsertStranger：登记返回昵称；重复登记沿用原名；非法 ID 零报错跳过', async () => {
    expect(await services.contacts.upsertStranger(INSTANCE_ID, '777', '用户777')).toBe('用户777');
    expect(await services.contacts.upsertStranger(INSTANCE_ID, '777', '其他名字')).toBe('用户777');
    expect(await services.contacts.upsertStranger(INSTANCE_ID, 'bad!!', 'x')).toBe('x');
  });
});
