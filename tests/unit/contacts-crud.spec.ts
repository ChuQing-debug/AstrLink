/**
 * M3a 联系人基座单测（core-logic）：虚拟联系人 ID 校验/分配纯函数 + 联系人数据层 CRUD + V4 迁移。
 * - 纯函数：validateVirtualContactId（形态白名单 + 保留值红线）、allocateVirtualContactId（10 位随机 + 查重）；
 * - Tauri 数据层（node:sqlite 内存库）：好友/群 upsert+删除、群成员增删、resolveContactName、
 *   persona 好友合成置顶且不可删、好友 upsert 的会话 ensure/标题联动、群成员昵称联动、
 *   stranger 自动登记幂等、校验失败绝不上库；
 * - 轻绑定扩展（2026-11-22 拍板）：listFriends 纳入 stranger（kind 标注 + 分段排序）、
 *   deleteFriend 对 stranger 生效、upsertFriend 拒绝 stranger 升级、群成员跨实例资料解析、
 *   ensureSession 升入 ISessionService 契约面（幂等 upsert / S-1 守卫）；
 * - V4 迁移：group_members 表落定（写入可查）+ user_id 索引存在（INC-1 后全链水位 5）；
 * - INC-1 v0.3.0 绑定同步（本期）：avatarPath 三态（undefined=保留 / null=清除 / string=设置）、
 *   origin/dirty 落库与形状省略口径（manual/0 不落键）、编辑态 dirty 规则（computeDirtyOnEdit
 *   经 upsertFriend 端到端：改昵称/设头像/清头像置真、仅改备注不置、已 dirty 粘滞）、
 *   applyInstanceProfileToFriends 五例（未 dirty 跟随含 null 清空 / dirty 豁免 / manual 不动 /
 *   群成员昵称联动 / 会话标题联动与无会话跳过）。
 * 无任何真实凭据；未连接实例（联系人 CRUD 不依赖连接）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import { allocateVirtualContactId, validateVirtualContactId } from '@/services/contacts';
import type { ISessionService } from '@/services/session';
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

describe('M3a：V4 迁移落定（INC-1 v0.3.0 后全链水位 5）', () => {
  it('版本水位 5（V1→V5 全链应用）；group_members 表与 user_id 索引存在', async () => {
    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(5);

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
    // persona 恒在、置顶，且非库内条目（库中仅虚拟好友；合成条目 kind='friend'）
    expect(friends[0]).toEqual({ instanceId: INSTANCE_ID, userId: '10000', nickname: 'AstrBot', remark: 'AstrBot', kind: 'friend' });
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

// ---------------------------------------------------------------------------
// M3a 扩展（2026-11-22 轻绑定拍板）：stranger 对联系人页可见 / 跨实例资料解析 / ensureSession 契约面
// ---------------------------------------------------------------------------

describe('M3a 扩展：listFriends 纳入 stranger（轻绑定）', () => {
  it('stranger 条目带 kind 字段；friend 段在前、stranger 段在后，各自按 userId 升序', async () => {
    await services.contacts.upsertStranger(INSTANCE_ID, '70002', '陌生乙');
    await services.contacts.upsertStranger(INSTANCE_ID, '70001', '陌生甲');
    const friends = await services.contacts.listFriends(INSTANCE_ID);

    // persona 头部合成条目仍在最头（kind='friend'）
    expect(friends[0]).toMatchObject({ userId: '10000', nickname: 'AstrBot', kind: 'friend' });

    // friend 段（除 persona）与 stranger 段各自升序；stranger 段含先前用例登记的 '777'
    const friendIds = friends.filter((f) => f.kind === 'friend' && f.userId !== '10000').map((f) => f.userId);
    expect(friendIds.length).toBeGreaterThan(0);
    expect(friendIds).toEqual([...friendIds].sort());
    const strangerIds = friends.filter((f) => f.kind === 'stranger').map((f) => f.userId);
    expect(strangerIds).toEqual(['70001', '70002', '777']);

    // 两段不交错：最后一条 friend 在第一条 stranger 之前
    const firstStrangerIdx = friends.findIndex((f) => f.kind === 'stranger');
    const lastFriendIdx = friends.map((f) => f.kind === 'friend').lastIndexOf(true);
    expect(lastFriendIdx).toBeLessThan(firstStrangerIdx);
  });

  it('deleteFriend 对 stranger 同样生效；upsertFriend 拒绝把 stranger 升级好友（M3a 最小化）', async () => {
    await services.contacts.upsertStranger(INSTANCE_ID, '71001', '待删陌生');
    expect((await services.contacts.listFriends(INSTANCE_ID)).some((f) => f.userId === '71001')).toBe(true);
    await services.contacts.deleteFriend(INSTANCE_ID, '71001');
    expect((await services.contacts.listFriends(INSTANCE_ID)).some((f) => f.userId === '71001')).toBe(false);

    // 撞号拒绝：已登记 stranger 的 userId 不可直接建好友（不做"加为好友"），拒绝后零落库
    await services.contacts.upsertStranger(INSTANCE_ID, '71002', '已登记陌生');
    await expect(services.contacts.upsertFriend(INSTANCE_ID, { userId: '71002', nickname: 'x' })).rejects.toThrow(/陌生人/);
    const friendRows = await driver.select<{ remote_id: string }>(
      "SELECT remote_id FROM contacts WHERE instance_id = $1 AND kind = 'friend' AND remote_id = $2",
      [INSTANCE_ID, '71002'],
    );
    expect(friendRows).toHaveLength(0);
  });
});

describe('M3a 扩展：addGroupMembers 跨实例资料解析', () => {
  it('B 实例好友加入 A 实例群 → 昵称/头像取 B 好友资料；同实例命中优先且头像快照不丢', async () => {
    await services.instance.save({
      id: 'inst-contacts-b',
      name: '联系人测试实例B',
      wsUrl: 'ws://127.0.0.1:6299/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    await services.contacts.upsertFriend('inst-contacts-b', {
      userId: '26001',
      nickname: 'B实例名',
      remark: 'B实例备注',
      avatarPath: '/tmp/cross-b.png',
    });
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '31005', name: '跨实例群' });
    await services.contacts.addGroupMembers(INSTANCE_ID, '31005', ['26001']);

    let members = await services.contacts.listGroupMembers(INSTANCE_ID, '31005');
    expect(members.find((m) => m.userId === '26001')!.nickname).toBe('B实例备注'); // remark||nickname 口径
    expect(members.every((m) => m.instanceId === INSTANCE_ID)).toBe(true); // 成员行仍落群所在实例
    let avatarRows = await driver.select<{ avatar_file: string | null }>(
      'SELECT avatar_file FROM group_members WHERE instance_id = $1 AND group_id = $2 AND user_id = $3',
      [INSTANCE_ID, '31005', '26001'],
    );
    expect(avatarRows[0].avatar_file).toBe('/tmp/cross-b.png'); // 登记时资料快照（含头像）

    // 同实例命中优先：A 实例后来也登记同号好友（无头像）→ 昵称切到 A 资料，头像快照保留
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '26001', nickname: 'A实例名', remark: 'A实例备注' });
    await services.contacts.addGroupMembers(INSTANCE_ID, '31005', ['26001']);
    members = await services.contacts.listGroupMembers(INSTANCE_ID, '31005');
    expect(members.find((m) => m.userId === '26001')!.nickname).toBe('A实例备注');
    avatarRows = await driver.select<{ avatar_file: string | null }>(
      'SELECT avatar_file FROM group_members WHERE instance_id = $1 AND group_id = $2 AND user_id = $3',
      [INSTANCE_ID, '31005', '26001'],
    );
    expect(avatarRows[0].avatar_file).toBe('/tmp/cross-b.png');
  });
});

describe('M3a 扩展：ensureSession 升入契约面（ISessionService 可直调）', () => {
  it('tauri：幂等 upsert 不覆盖标题并返回 Session 模型；非法 peerId 抛错（S-1）', async () => {
    const svc: ISessionService = services.session; // 契约面编译期证明（无需 Tauri 扩展类型）
    const first = await svc.ensureSession(INSTANCE_ID, 'private', '72001', '初始标题');
    expect(first).toMatchObject({ instanceId: INSTANCE_ID, type: 'private', peerId: '72001', title: '初始标题' });
    expect(first.id).toBe(`sess-${INSTANCE_ID}-private-72001`);

    const again = await svc.ensureSession(INSTANCE_ID, 'private', '72001', '不应覆盖的新标题');
    expect(again.id).toBe(first.id);
    expect(again.title).toBe('初始标题'); // 已存在不覆盖标题

    await expect(svc.ensureSession(INSTANCE_ID, 'group', 'abc!!', '群')).rejects.toThrow(/非法/);
    const rows = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM sessions WHERE peer_id = $1', ['abc!!']);
    expect(Number(rows[0].n)).toBe(0); // 守卫拒绝零落库
  });
});

// ---------------------------------------------------------------------------
// INC-1 v0.3.0 绑定同步（avatarPath 三态 / origin-dirty 落库 / 编辑态 dirty 规则）
// 断言注意形状约定：manual/未 dirty 返回体省略 origin/dirty 键；无头像省略 avatarPath 键。
// ---------------------------------------------------------------------------

describe('INC-1：avatarPath 三态（string=设置 / null=清除 / undefined=保留）', () => {
  it('null 清除头像：avatar_file 落 NULL，返回与列表形状省略 avatarPath 键', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21001', nickname: '三态甲', avatarPath: '/tmp/tri-a.png' });
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21001', nickname: '三态甲', avatarPath: null });

    const saved = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21001', nickname: '三态甲' }); // undefined 保留（仍为空）
    expect('avatarPath' in saved).toBe(false);
    const rows = await driver.select<{ avatar_file: string | null }>(
      'SELECT avatar_file FROM contacts WHERE instance_id = $1 AND remote_id = $2',
      [INSTANCE_ID, '21001'],
    );
    expect(rows[0].avatar_file).toBeNull();
    const friends = await services.contacts.listFriends(INSTANCE_ID);
    expect('avatarPath' in friends.find((f) => f.userId === '21001')!).toBe(false);
  });

  it('undefined 保留原值：编辑态不动头像时 avatar_file 不变（与既有 20003 用例互为印证）', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21001', nickname: '三态甲', avatarPath: '/tmp/tri-b.png' });
    // 仅改昵称（avatarPath 缺省）：库中 avatar_file 必须保持
    const edited = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21001', nickname: '三态甲新' });
    expect(edited.avatarPath).toBe('/tmp/tri-b.png');
    const rows = await driver.select<{ avatar_file: string | null }>(
      'SELECT avatar_file FROM contacts WHERE instance_id = $1 AND remote_id = $2',
      [INSTANCE_ID, '21001'],
    );
    expect(rows[0].avatar_file).toBe('/tmp/tri-b.png');
  });
});

describe('INC-1：origin/dirty 落库（新增态生效；编辑态 origin 不可变）', () => {
  it('新增态 origin=instance + dirty=true 落库正确，返回形状带两键', async () => {
    const saved = await services.contacts.upsertFriend(INSTANCE_ID, {
      userId: '21002',
      nickname: '实例派生',
      origin: 'instance',
      dirty: true,
    });
    expect(saved.origin).toBe('instance');
    expect(saved.dirty).toBe(true);
    const rows = await driver.select<{ origin: string; dirty: number }>(
      'SELECT origin, dirty FROM contacts WHERE instance_id = $1 AND remote_id = $2',
      [INSTANCE_ID, '21002'],
    );
    expect(rows[0]).toEqual({ origin: 'instance', dirty: 1 });
  });

  it('缺省落 manual/0（形状省略 origin/dirty 键）；显式 dirty:false/origin:manual 同样省略', async () => {
    const saved = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21003', nickname: '手动条目' });
    expect('origin' in saved).toBe(false);
    expect('dirty' in saved).toBe(false);
    const rows = await driver.select<{ origin: string; dirty: number }>(
      'SELECT origin, dirty FROM contacts WHERE instance_id = $1 AND remote_id = $2',
      [INSTANCE_ID, '21003'],
    );
    expect(rows[0]).toEqual({ origin: 'manual', dirty: 0 });
  });

  it('编辑态 origin 输入被忽略（origin 创建后不可变）', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21004', nickname: '来源甲', origin: 'instance' });
    const edited = await services.contacts.upsertFriend(INSTANCE_ID, {
      userId: '21004',
      nickname: '来源甲',
      remark: '仅改备注',
      origin: 'manual', // 编辑态忽略
    });
    expect(edited.origin).toBe('instance');
    const rows = await driver.select<{ origin: string }>(
      'SELECT origin FROM contacts WHERE instance_id = $1 AND remote_id = $2',
      [INSTANCE_ID, '21004'],
    );
    expect(rows[0].origin).toBe('instance');
  });
});

describe('INC-1：编辑态 dirty 规则（computeDirtyOnEdit 语义经 upsertFriend 端到端）', () => {
  it('改昵称置 dirty', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21005', nickname: '昵称原名' });
    const edited = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21005', nickname: '昵称新名' });
    expect(edited.dirty).toBe(true);
    const rows = await driver.select<{ dirty: number }>(
      'SELECT dirty FROM contacts WHERE instance_id = $1 AND remote_id = $2',
      [INSTANCE_ID, '21005'],
    );
    expect(rows[0].dirty).toBe(1);
  });

  it('仅改备注不置 dirty（昵称不变、头像不动）', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21006', nickname: '备注乙' });
    const edited = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21006', nickname: '备注乙', remark: '备注乙改' });
    expect('dirty' in edited).toBe(false);
    const rows = await driver.select<{ dirty: number }>(
      'SELECT dirty FROM contacts WHERE instance_id = $1 AND remote_id = $2',
      [INSTANCE_ID, '21006'],
    );
    expect(rows[0].dirty).toBe(0);
  });

  it('仅设头像置 dirty（avatarPath=string，昵称不变）', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21007', nickname: '头像丙' });
    const edited = await services.contacts.upsertFriend(INSTANCE_ID, {
      userId: '21007',
      nickname: '头像丙',
      avatarPath: '/tmp/dirty-c.png',
    });
    expect(edited.dirty).toBe(true);
    expect(edited.avatarPath).toBe('/tmp/dirty-c.png');
  });

  it('仅清头像置 dirty（avatarPath=null，昵称不变）', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21008', nickname: '头像丁', avatarPath: '/tmp/dirty-d.png' });
    const edited = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21008', nickname: '头像丁', avatarPath: null });
    expect(edited.dirty).toBe(true);
    expect('avatarPath' in edited).toBe(false);
  });

  it('已 dirty 恒保持（粘滞）：改回原昵称/仅改备注不回退；编辑态 dirty:false 输入被忽略', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21009', nickname: '原名戊' });
    const dirtied = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21009', nickname: '新名戊' });
    expect(dirtied.dirty).toBe(true);
    // 改回原名 + 仅补备注 + 显式 dirty:false：三重尝试均不得清除粘滞 dirty
    const sticky = await services.contacts.upsertFriend(INSTANCE_ID, {
      userId: '21009',
      nickname: '原名戊',
      remark: '备注戊',
      dirty: false,
    });
    expect(sticky.dirty).toBe(true);
    const rows = await driver.select<{ dirty: number }>(
      'SELECT dirty FROM contacts WHERE instance_id = $1 AND remote_id = $2',
      [INSTANCE_ID, '21009'],
    );
    expect(rows[0].dirty).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// INC-1 v0.3.0：applyInstanceProfileToFriends（实例 profile 同步五例）
// 专用实例 inst-profile-sync，避免与既有 manual 条目互相牵连；含跨实例隔离抽查。
// ---------------------------------------------------------------------------

describe('INC-1：applyInstanceProfileToFriends（实例 profile 同步）', () => {
  const SYNC_ID = 'inst-profile-sync';

  beforeAll(async () => {
    await services.instance.save({
      id: SYNC_ID,
      name: '资料同步实例',
      wsUrl: 'ws://127.0.0.1:6398/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    // 未 dirty 绑定好友（无 remark，创建即带会话 title=绑定甲）
    await services.contacts.upsertFriend(SYNC_ID, { userId: '22001', nickname: '绑定甲', origin: 'instance' });
    // 未 dirty 绑定好友（带 remark，会话标题 remark 优先=乙备注）
    await services.contacts.upsertFriend(SYNC_ID, { userId: '22002', nickname: '绑定乙', remark: '乙备注', origin: 'instance' });
    // dirty 好友：instance 创建后手改昵称 → 粘滞 dirty 豁免同步
    await services.contacts.upsertFriend(SYNC_ID, { userId: '22003', nickname: '绑定丙', origin: 'instance' });
    await services.contacts.upsertFriend(SYNC_ID, { userId: '22003', nickname: '手改名丙' });
    // manual 好友（不参与同步）
    await services.contacts.upsertFriend(SYNC_ID, { userId: '22004', nickname: '手动丁' });
    // 无会话绑定好友：删除其会话行（ISessionService 契约面无删除 API，直接操作测试驱动）
    await services.contacts.upsertFriend(SYNC_ID, { userId: '22005', nickname: '无会话戊', origin: 'instance' });
    await driver.execute("DELETE FROM sessions WHERE instance_id = $1 AND type = 'private' AND peer_id = $2", [SYNC_ID, '22005']);
    // 群 + 成员（绑定甲进群，供群成员昵称联动断言）
    await services.contacts.upsertGroup(SYNC_ID, { groupId: '32001', name: '同步群' });
    await services.contacts.addGroupMembers(SYNC_ID, '32001', ['22001']);
  });

  it('未 dirty 绑定好友昵称/头像全量跟随；dirty 好友与 manual 好友不动；跨实例零串扰', async () => {
    await services.contacts.applyInstanceProfileToFriends(SYNC_ID, { nickname: '实例新昵', avatarPath: '/tmp/inst.png' });

    const friends = await services.contacts.listFriends(SYNC_ID);
    const bound = friends.find((f) => f.userId === '22001')!;
    expect(bound.nickname).toBe('实例新昵');
    expect(bound.avatarPath).toBe('/tmp/inst.png');
    expect(bound.origin).toBe('instance'); // origin 不被同步改写
    expect('dirty' in bound).toBe(false); // 同步不置 dirty（幂等前提）
    const boundB = friends.find((f) => f.userId === '22002')!;
    expect(boundB.nickname).toBe('实例新昵');
    expect(boundB.avatarPath).toBe('/tmp/inst.png');

    const dirtyFriend = friends.find((f) => f.userId === '22003')!;
    expect(dirtyFriend.nickname).toBe('手改名丙'); // dirty 豁免
    expect('avatarPath' in dirtyFriend).toBe(false);
    expect(dirtyFriend.dirty).toBe(true);
    expect(dirtyFriend.origin).toBe('instance');

    const manualFriend = friends.find((f) => f.userId === '22004')!;
    expect(manualFriend.nickname).toBe('手动丁'); // manual 不参与
    expect('avatarPath' in manualFriend).toBe(false);
    expect('origin' in manualFriend).toBe(false);

    // 跨实例隔离：另一实例（INSTANCE_ID）的 instance 派生条目 21004 不受影响
    const other = await services.contacts.listFriends(INSTANCE_ID);
    expect(other.find((f) => f.userId === '21004')!.nickname).toBe('来源甲');
  });

  it('群成员昵称联动（card 不动）；会话标题联动：无 remark 用新昵称、remark 优先、豁免条目不动', async () => {
    await services.contacts.applyInstanceProfileToFriends(SYNC_ID, { nickname: '实例昵称B', avatarPath: '/tmp/inst-b.png' });

    const members = await services.contacts.listGroupMembers(SYNC_ID, '32001');
    const member = members.find((m) => m.userId === '22001')!;
    expect(member.nickname).toBe('实例昵称B'); // 随 profile 联动
    expect(member.card).toBe(''); // 群名片独立，不联动

    const sessions = await services.session.listSessions(SYNC_ID);
    expect(sessions.find((s) => s.peerId === '22001')!.title).toBe('实例昵称B'); // remark 空 → 新昵称
    expect(sessions.find((s) => s.peerId === '22002')!.title).toBe('乙备注'); // remark 优先
    expect(sessions.find((s) => s.peerId === '22003')!.title).toBe('手改名丙'); // dirty 豁免 → 不动
    expect(sessions.find((s) => s.peerId === '22004')!.title).toBe('手动丁'); // manual → 不动
  });

  it('avatarPath=null 清空命中好友头像（库列落 NULL）；重复调用幂等', async () => {
    await services.contacts.applyInstanceProfileToFriends(SYNC_ID, { nickname: '实例昵称B', avatarPath: null });
    const rows = await driver.select<{ remote_id: string; name: string; avatar_file: string | null }>(
      "SELECT remote_id, name, avatar_file FROM contacts WHERE instance_id = $1 AND kind = 'friend' AND origin = 'instance' AND dirty = 0",
      [SYNC_ID],
    );
    expect(rows.map((r) => r.remote_id).sort()).toEqual(['22001', '22002', '22005']);
    expect(rows.every((r) => r.avatar_file === null)).toBe(true);
    expect(rows.every((r) => r.name === '实例昵称B')).toBe(true);

    // 幂等：同参数重放，结果一致（nickname/avatar 均不漂移）
    await services.contacts.applyInstanceProfileToFriends(SYNC_ID, { nickname: '实例昵称B', avatarPath: null });
    const replay = await driver.select<{ remote_id: string; name: string; avatar_file: string | null }>(
      "SELECT remote_id, name, avatar_file FROM contacts WHERE instance_id = $1 AND kind = 'friend' AND origin = 'instance' AND dirty = 0",
      [SYNC_ID],
    );
    expect(replay).toEqual(rows);
    const friends = await services.contacts.listFriends(SYNC_ID);
    expect('avatarPath' in friends.find((f) => f.userId === '22001')!).toBe(false);
  });

  it('无会话跳过：命中好友无会话时昵称仍更新，且不凭空新建会话', async () => {
    const beforeSessions = await services.session.listSessions(SYNC_ID);
    expect(beforeSessions.some((s) => s.peerId === '22005')).toBe(false);

    await services.contacts.applyInstanceProfileToFriends(SYNC_ID, { nickname: '无会话新昵', avatarPath: null });

    const friends = await services.contacts.listFriends(SYNC_ID);
    expect(friends.find((f) => f.userId === '22005')!.nickname).toBe('无会话新昵'); // 条目照常覆盖
    const afterSessions = await services.session.listSessions(SYNC_ID);
    expect(afterSessions.some((s) => s.peerId === '22005')).toBe(false); // 无会话 → 零行更新即跳过
    expect(afterSessions.map((s) => s.peerId).sort()).toEqual(beforeSessions.map((s) => s.peerId).sort()); // 会话集合不变
  });
});
