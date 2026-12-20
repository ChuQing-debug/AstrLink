/**
 * M3a 联系人基座单测：虚拟联系人 ID 校验/分配纯函数 + 联系人数据层 CRUD + V4 迁移。
 * - 纯函数：validateVirtualContactId（形态白名单 + 保留值红线）、allocateVirtualContactId（10 位随机 + 查重）；
 * - Tauri 数据层（node:sqlite 内存库）：好友/群 upsert+删除、群成员增删、resolveContactName、
 *   persona 好友合成置顶且不可删、好友 upsert 的会话 ensure/标题联动、群成员昵称联动、
 *   stranger 自动登记幂等、校验失败绝不上库；
 * - 轻绑定扩展（2026-11-22 拍板）：listFriends 纳入 stranger（kind 标注 + 分段排序）、
 *   deleteFriend 对 stranger 生效、upsertFriend 拒绝 stranger 升级、群成员跨实例资料解析、
 *   ensureSession 升入 ISessionService 契约面（幂等 upsert / S-1 守卫）；
 * - V4 迁移：group_members 表落定（写入可查）+ user_id 索引存在（INC-2 V6 后全链水位 6）；
 * - INC-2 v0.3.0（bind 模式退役）：avatarPath 三态保留（undefined=保留 / null=清除 /
 *   string=设置）、origin/dirty 库列镜像口径（新增态恒落 manual/0、形状省略）、编辑态 dirty
 *   规则（computeDirtyOnEdit 经 upsertFriend 端到端：改昵称/设头像/清头像置真、仅改备注不置、
 *   已 dirty 粘滞；当前无同步消费者，为恢复绑定预留）。实例 profile 同步机制
 *   实例 profile 同步方法已随 bind 退役整体删除，相关用例移除。
 * 无任何真实凭据；未连接实例（联系人 CRUD 不依赖连接）。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { useLocaleStore } from '@/lib/i18n';
import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import { MIGRATION_V6_STATEMENTS, MIGRATION_V8_STATEMENTS, SCHEMA_VERSION } from '@/services/adapters/tauri/migrations';
import { allocateVirtualContactId, instanceFriendId, validateVirtualContactId } from '@/services/contacts';
import type { ISessionService } from '@/services/session';
import { makeSqliteDriver, type LoggedStatement } from '../helpers/fake-server';

// 服务层校验/联系人错误文案随界面语言本地化：单测固定 zh-CN，避免依赖宿主语言。
beforeEach(() => {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
});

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

  it('保留值拒绝：persona 10000 与用户虚拟身份（错误文案不含"QQ"字样）', () => {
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
/** 本实例内置机器人 ID（V9：instanceFriendId → 与 wire self_id 同源；身份 selfId=100001） */
const BOT_ID = instanceFriendId(INSTANCE_ID, '100001');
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

describe('M3a：V4 迁移落定（INC-2 V6 + V7 后全链水位=当前版本）', () => {
  it('版本水位=SCHEMA_VERSION（V1→V8 全链应用）；group_members 表与 user_id 索引存在', async () => {
    const version = await driver.select<{ user_version: number }>('PRAGMA user_version');
    expect(Number(version[0].user_version)).toBe(SCHEMA_VERSION);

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

  it('自定义账号 ID 合法落库；列表内置实例好友置顶（V9 库行：userId=实例派生机器人 ID）', async () => {
    const saved = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '20001', nickname: '白露', remark: '白露老板' });
    expect(saved.userId).toBe('20001');

    const friends = await services.contacts.listFriends(INSTANCE_ID);
    // 内置实例好友是 contacts 表真实库行（origin='instance'）；V9 起 userId 为该实例派生机器人 ID
    expect(friends[0]).toEqual({
      instanceId: INSTANCE_ID,
      userId: BOT_ID,
      nickname: '联系人测试实例',
      remark: '',
      kind: 'friend',
      origin: 'instance',
    });
    const dbRows = await driver.select<{ remote_id: string }>("SELECT remote_id FROM contacts WHERE kind = 'friend'");
    expect(dbRows.map((r) => r.remote_id)).toContain(BOT_ID);
    expect(friends.filter((f) => f.userId !== BOT_ID).map((f) => f.userId).sort()).toEqual(
      dbRows.filter((r) => r.remote_id !== BOT_ID).map((r) => r.remote_id).sort(),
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

  it('校验失败抛 Error 且绝不上库：空昵称/保留值/非法形态；内置条目编辑仅限已存在绑定行', async () => {
    const before = await contactsCount();
    await expect(services.contacts.upsertFriend(INSTANCE_ID, { nickname: '  ' })).rejects.toThrow(/昵称/);
    // V9：内置条目以 origin='instance' 识别；无绑定行的实例传 persona 保留值 → 按保留值拒绝，绝不新建 manual 行
    await expect(services.contacts.upsertFriend('inst-without-builtin', { userId: '10000', nickname: 'x' })).rejects.toThrow(
      /保留值/,
    );
    await expect(services.contacts.upsertFriend(INSTANCE_ID, { userId: '100001', nickname: 'x' })).rejects.toThrow(/保留值/); // selfId
    await expect(services.contacts.upsertFriend(INSTANCE_ID, { userId: 'abc!!', nickname: 'x' })).rejects.toThrow(/纯数字/);
    expect(await contactsCount()).toBe(before);
    // 绑定铁律抽查：contacts 写语句全部 $N 占位符（用户数据零字面拼接）；
    // 无参语句仅允许迁移清单声明的固定 DML（V6 数据清理 / V8 内置好友回填，静态字面量、零用户数据）
    const contactWrites = sqlLog.filter((s) => /INSERT INTO contacts|UPDATE contacts|DELETE FROM contacts/.test(s.sql));
    expect(contactWrites.length).toBeGreaterThan(0);
    for (const stmt of contactWrites) {
      if (stmt.params.length === 0) {
        expect([...MIGRATION_V6_STATEMENTS, ...MIGRATION_V8_STATEMENTS]).toContain(stmt.sql);
        continue;
      }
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
  it('deleteFriend 移除条目但会话保留；内置条目（origin=instance）直接拒绝', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '20004', nickname: '待删除' });
    expect((await services.session.listSessions(INSTANCE_ID)).filter((s) => s.peerId === '20004')).toHaveLength(1);

    await services.contacts.deleteFriend(INSTANCE_ID, '20004');
    const friends = await services.contacts.listFriends(INSTANCE_ID);
    expect(friends.some((f) => f.userId === '20004')).toBe(false);
    // 会话保留（决策 #22）
    expect((await services.session.listSessions(INSTANCE_ID)).filter((s) => s.peerId === '20004')).toHaveLength(1);

    await expect(services.contacts.deleteFriend(INSTANCE_ID, BOT_ID)).rejects.toThrow(/不可删除/);
  });
});

describe('M3a：群 upsert + 群成员增删', () => {
  it('群自动分配/自定义 ID；memberCount 实时计数（含本人）；重复添加去重幂等', async () => {
    const g = await services.contacts.upsertGroup(INSTANCE_ID, { name: '自动分配群' });
    expect(g.groupId).toMatch(/^\d{10}$/);
    expect(g.memberCount).toBe(1); // 空群 + 虚拟身份本人合成条目
    expect(g.maxMemberCount).toBe(500);

    await services.contacts.addGroupMembers(INSTANCE_ID, g.groupId, ['20001', '99998', '20001']);
    const groups = await services.contacts.listGroups(INSTANCE_ID);
    const found = groups.find((x) => x.groupId === g.groupId)!;
    expect(found.memberCount).toBe(3); // 去重后 20001 + 99998 + 本人
    expect(found.maxMemberCount).toBe(500);
  });

  it('成员资料从好友表解析（remark||nickname），查不到 `用户{id}` 兜底；内置好友可入群/非法 ID/缺群抛错', async () => {
    await expect(services.contacts.addGroupMembers(INSTANCE_ID, '30003', ['20001'])).rejects.toThrow(/群不存在/);
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '30002', name: '成员语义群' });
    // 2026-12-03：内置实例好友（V9：实例派生 ID）允许加入群，资料取内置好友显示名
    await services.contacts.addGroupMembers(INSTANCE_ID, '30002', [BOT_ID]);
    const builtinMembers = await services.contacts.listGroupMembers(INSTANCE_ID, '30002');
    expect(builtinMembers.find((m) => m.userId === BOT_ID)!.nickname).toBe('联系人测试实例');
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
  });

  it('解散群：该群号会话与聊天记录一并销毁（deleteSession 级联 artifacts）', async () => {
    // 造群 + 群会话 + 两条消息（含一条带 message_id 的，验证 message_id_map 一并清）
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '30009', name: '解散测试群' });
    const session = await services.session.ensureSession(INSTANCE_ID, 'group', '30009', '解散测试群');
    await services.session.appendMessage({
      localId: 'disband-msg-1',
      instanceId: INSTANCE_ID,
      sessionId: session.id,
      direction: 'receive',
      sender: { userId: '20001', nickname: '老板' },
      segments: [{ type: 'text', data: { text: '解散前的消息' } }],
      status: 'sent',
      messageId: '900001',
      time: 1000,
    });
    expect(await services.session.getMessages(session.id)).toHaveLength(1);
    // message_id_map 生产链路当前无写入方（预留表），此处手工落一行以验证 deleteSession 的清理分支
    await driver.execute(
      'INSERT INTO message_id_map (instance_id, message_id, local_message_id, created_at) VALUES ($1, $2, $3, $4)',
      [INSTANCE_ID, '900001', 'disband-msg-1', 1000],
    );
    expect(await driver.select('SELECT * FROM message_id_map WHERE message_id = $1', ['900001'])).toHaveLength(1);

    await services.contacts.deleteGroup(INSTANCE_ID, '30009');

    // 会话行 / 消息行 / 映射行全部消失
    expect(await driver.select('SELECT * FROM sessions WHERE id = $1', [session.id])).toHaveLength(0);
    expect(await driver.select('SELECT * FROM messages WHERE session_id = $1', [session.id])).toHaveLength(0);
    expect(await driver.select('SELECT * FROM message_id_map WHERE message_id = $1', ['900001'])).toHaveLength(0);
    expect((await services.contacts.listGroups(INSTANCE_ID)).some((g) => g.groupId === '30009')).toBe(false);
  });

  it('deleteSession 幂等：会话不存在时不抛错', async () => {
    await expect(services.session.deleteSession('sess-not-exists')).resolves.toBeUndefined();
  });

  it('群成员列表恒含本人（虚拟身份）：不在 group_members 时合成置顶；成员数含本人；群不存在不合成', async () => {
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '30004', name: '本人合成群' });
    const members = await services.contacts.listGroupMembers(INSTANCE_ID, '30004');
    expect(members).toHaveLength(1);
    expect(members[0]).toEqual({
      instanceId: INSTANCE_ID,
      groupId: '30004',
      userId: '100001',
      nickname: '联系人QA',
      card: '',
      role: 'member',
    });
    expect((await services.contacts.listGroups(INSTANCE_ID)).find((g) => g.groupId === '30004')!.memberCount).toBe(1);

    await services.contacts.deleteGroup(INSTANCE_ID, '30004');
    expect(await services.contacts.listGroupMembers(INSTANCE_ID, '30004')).toEqual([]);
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

    // 内置实例好友条目仍在最头（origin='instance'，kind='friend'；V9 userId=实例派生 ID）
    expect(friends[0]).toMatchObject({
      userId: BOT_ID,
      nickname: '联系人测试实例',
      kind: 'friend',
      origin: 'instance',
    });

    // friend 段（除内置条目）与 stranger 段各自升序；stranger 段含先前用例登记的 '777'
    const friendIds = friends.filter((f) => f.kind === 'friend' && f.userId !== BOT_ID).map((f) => f.userId);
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
// INC-2 v0.3.0（bind 模式退役）：avatarPath 三态 / origin-dirty 库列镜像 / 编辑态 dirty 规则
// 断言注意形状约定：manual/未 dirty 返回体省略 origin/dirty 键；无头像省略 avatarPath 键。
// 实例 profile 同步方法已随 bind 退役删除，相关用例移除。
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

describe('INC-2：origin/dirty 库列镜像（新增态恒落 manual/0）', () => {
  it('新增态恒落 manual/0（形状省略 origin/dirty 键）', async () => {
    const saved = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21003', nickname: '手动条目' });
    expect('origin' in saved).toBe(false);
    expect('dirty' in saved).toBe(false);
    const rows = await driver.select<{ origin: string; dirty: number }>(
      'SELECT origin, dirty FROM contacts WHERE instance_id = $1 AND remote_id = $2',
      [INSTANCE_ID, '21003'],
    );
    expect(rows[0]).toEqual({ origin: 'manual', dirty: 0 });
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

  it('已 dirty 恒保持（粘滞）：改回原昵称/仅改备注不回退', async () => {
    await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21009', nickname: '原名戊' });
    const dirtied = await services.contacts.upsertFriend(INSTANCE_ID, { userId: '21009', nickname: '新名戊' });
    expect(dirtied.dirty).toBe(true);
    // 改回原名 + 仅补备注：两重尝试均不得清除粘滞 dirty
    const sticky = await services.contacts.upsertFriend(INSTANCE_ID, {
      userId: '21009',
      nickname: '原名戊',
      remark: '备注戊',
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
// INC-3 v0.4.0（群聊修复）：listGroups 双字段映射 / upsertGroup avatarPath 三态 /
// upsertGroup 幂等 ensure 群会话 + 编辑态改群名 syncSessionTitle 联动。
// 群会话显示门控（2026-12-14 起 = nonSelfMemberCount ≥ 1 / 有历史 / 当前选中，见 lib/session-visibility）
// 为 UI 层派生消费，本文件只断言数据口径。
// ---------------------------------------------------------------------------

describe('INC-3：listGroups 双字段映射（avatarPath + nonSelfMemberCount）', () => {
  it('avatar_file 映射 avatarPath；未设置的群省略键', async () => {
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32001', name: '头像映射群', avatarPath: '/tmp/g3-a.png' });
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32002', name: '无头像群' });

    const groups = await services.contacts.listGroups(INSTANCE_ID);
    expect(groups.find((g) => g.groupId === '32001')!.avatarPath).toBe('/tmp/g3-a.png');
    // 无头像省略键（与好友 rowToFriend 形状口径一致）
    expect('avatarPath' in groups.find((g) => g.groupId === '32002')!).toBe(false);
  });

  it('nonSelfMemberCount 排除用户虚拟身份 的成员行；无本人的群全员计入', async () => {
    // 本文件 beforeAll 已配置身份 selfId=100001
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32001', name: '排除口径群' });
    // 群含本人：memberCount=3（self 100001 + 20001 + 99997），nonSelf=2
    await services.contacts.addGroupMembers(INSTANCE_ID, '32001', ['100001', '20001', '99997']);
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32003', name: '无本人群' });
    await services.contacts.addGroupMembers(INSTANCE_ID, '32003', ['20001', '99997']);

    const groups = await services.contacts.listGroups(INSTANCE_ID);
    const withSelf = groups.find((g) => g.groupId === '32001')!;
    expect(withSelf.memberCount).toBe(3);
    expect(withSelf.nonSelfMemberCount).toBe(2); // 排除本人后 2（≥2 达显示门控）
    const withoutSelf = groups.find((g) => g.groupId === '32003')!;
    // 群不含本人成员行时：memberCount = 行数 + 本人合成（2 + 1 = 3）；nonSelf=2
    expect(withoutSelf.memberCount).toBe(3);
    expect(withoutSelf.nonSelfMemberCount).toBe(2); // 无本人成员行 → 全员计入 nonSelf
  });

  it('移出成员跌破阈值：nonSelfMemberCount 实时回落（数据口径供 UI 门控）', async () => {
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32004', name: '实时计数群' });
    await services.contacts.addGroupMembers(INSTANCE_ID, '32004', ['20001', '99997']);
    expect((await services.contacts.listGroups(INSTANCE_ID)).find((g) => g.groupId === '32004')!.nonSelfMemberCount).toBe(2);

    await services.contacts.removeGroupMember(INSTANCE_ID, '32004', '99997');
    expect((await services.contacts.listGroups(INSTANCE_ID)).find((g) => g.groupId === '32004')!.nonSelfMemberCount).toBe(1);
  });
});

describe('INC-3：upsertGroup avatarPath 三态（与好友 UpsertFriendInput 同先例）', () => {
  it('string=设置；undefined=保留原值（改群名不清头像）；null=清除（键省略 + 库列 NULL）', async () => {
    // string=设置
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32005', name: '三态群', avatarPath: '/tmp/g3-c.png' });
    // undefined=保留（仅改群名）
    const kept = await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32005', name: '三态群改名' });
    expect(kept.avatarPath).toBe('/tmp/g3-c.png');
    expect((await services.contacts.listGroups(INSTANCE_ID)).find((g) => g.groupId === '32005')!.avatarPath).toBe('/tmp/g3-c.png');

    // null=清除：返回体与列表均省略 avatarPath 键；库列落 NULL
    const cleared = await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32005', name: '三态群改名', avatarPath: null });
    expect('avatarPath' in cleared).toBe(false);
    expect('avatarPath' in (await services.contacts.listGroups(INSTANCE_ID)).find((g) => g.groupId === '32005')!).toBe(false);
    const rows = await driver.select<{ avatar_file: string | null }>(
      "SELECT avatar_file FROM contacts WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2",
      [INSTANCE_ID, '32005'],
    );
    expect(rows[0].avatar_file).toBeNull();
  });
});

describe('INC-3：upsertGroup 幂等 ensure 群会话 + 编辑态改群名标题联动', () => {
  it('首次 upsert 自动 ensure 群会话（type=group，peer=群号，title=群名）；重复 upsert 不重复建', async () => {
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32006', name: '会话联动群' });

    const sessions = await services.session.listSessions(INSTANCE_ID);
    const ensured = sessions.filter((s) => s.peerId === '32006');
    expect(ensured).toHaveLength(1);
    expect(ensured[0]).toMatchObject({ instanceId: INSTANCE_ID, type: 'group', title: '会话联动群' });

    // 重复 upsert（同名）：ensureSession 幂等，不重复建会话
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32006', name: '会话联动群' });
    expect((await services.session.listSessions(INSTANCE_ID)).filter((s) => s.peerId === '32006')).toHaveLength(1);
    const rows = await driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM sessions WHERE peer_id = $1', ['32006']);
    expect(Number(rows[0].n)).toBe(1);
  });

  it('编辑态改群名 → 群会话标题 syncSessionTitle 联动刷新（群无 remark）', async () => {
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32007', name: '联动前名' });
    expect(
      (await services.session.listSessions(INSTANCE_ID)).find((s) => s.peerId === '32007')!.title,
    ).toBe('联动前名');

    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32007', name: '联动后名' });
    // ensureSession 幂等不覆盖标题，标题变更只能来自 syncSessionTitle 联动
    expect(
      (await services.session.listSessions(INSTANCE_ID)).find((s) => s.peerId === '32007')!.title,
    ).toBe('联动后名');
  });
});

// ---------------------------------------------------------------------------
// INC-3 D1（黑盒验收缺陷回归）：addGroupMembers 写成功后恒 ensure 群会话。
// 群会话此前仅由 upsertGroup 建立（存量群/建群后会话缺失时，成员达标也不出现群聊）。
// 用例先删除 upsertGroup 建出的会话行模拟存量形态，再验证加成员后按群名 ensure 且幂等；
// removeGroupMember 不做会话操作（跌破隐藏由 UI 门控承担，会话保留）。
// 本段属 D1 修复的直接相关用例（豁免范围内新增）。
// ---------------------------------------------------------------------------

describe('INC-3 D1：addGroupMembers 写成功后恒 ensure 群会话', () => {
  it('存量群无会话时加成员 → 群会话出现（type=group，peer=群号，title=群名）；重复加成员不重复建', async () => {
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32008', name: 'D1 成员达标群' });
    // 模拟存量/异常态：群条目存在但会话缺失（修复前 addGroupMembers 不补建）
    await driver.execute("DELETE FROM sessions WHERE instance_id = $1 AND type = 'group' AND peer_id = $2", [
      INSTANCE_ID,
      '32008',
    ]);
    expect((await services.session.listSessions(INSTANCE_ID)).some((s) => s.peerId === '32008')).toBe(false);

    await services.contacts.addGroupMembers(INSTANCE_ID, '32008', ['20001', '20002']);

    const ensured = (await services.session.listSessions(INSTANCE_ID)).filter(
      (s) => s.type === 'group' && s.peerId === '32008',
    );
    expect(ensured).toHaveLength(1);
    expect(ensured[0]).toMatchObject({ instanceId: INSTANCE_ID, type: 'group', title: 'D1 成员达标群' });

    // 幂等：再次加成员（含重复成员）仍恰好 1 个会话
    await services.contacts.addGroupMembers(INSTANCE_ID, '32008', ['20001', '20002']);
    expect(
      (await services.session.listSessions(INSTANCE_ID)).filter((s) => s.type === 'group' && s.peerId === '32008'),
    ).toHaveLength(1);
  });

  it('removeGroupMember 不删除/不重建会话（跌破隐藏由 UI 门控承担）', async () => {
    await services.contacts.upsertGroup(INSTANCE_ID, { groupId: '32009', name: 'D1 移出保留群' });
    await services.contacts.addGroupMembers(INSTANCE_ID, '32009', ['20001', '20002']);
    const sessionId = (await services.session.listSessions(INSTANCE_ID)).find((s) => s.peerId === '32009')!.id;

    await services.contacts.removeGroupMember(INSTANCE_ID, '32009', '20002');
    const still = (await services.session.listSessions(INSTANCE_ID)).find((s) => s.peerId === '32009');
    expect(still).toBeDefined();
    expect(still!.id).toBe(sessionId); // 会话保留（不删除、不重建）
  });
});

describe('解散群聊范围（2026-12-20 收紧）：仅目标实例与镜像群', () => {
  const MIRROR_INSTANCE_ID = 'inst-contacts-mirror';
  const OTHER_INSTANCE_ID = 'inst-contacts-other';
  const GROUP_ID = '32010';

  it('目标+镜像的会话/群被删；他实例同号独立群与会话保留；返回受影响范围', async () => {
    await services.instance.save({
      id: MIRROR_INSTANCE_ID,
      name: '范围测试镜像实例',
      wsUrl: 'ws://127.0.0.1:6201/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    await services.instance.save({
      id: OTHER_INSTANCE_ID,
      name: '范围测试独立实例',
      wsUrl: 'ws://127.0.0.1:6202/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    for (const id of [INSTANCE_ID, MIRROR_INSTANCE_ID, OTHER_INSTANCE_ID]) {
      await services.contacts.upsertGroup(id, { groupId: GROUP_ID, name: '解散范围测试群' });
    }
    // 把中间实例的同号群标为镜像群（origin='mirror'）
    await driver.execute(
      "UPDATE contacts SET origin = 'mirror' WHERE instance_id = $1 AND kind = 'group' AND remote_id = $2",
      [MIRROR_INSTANCE_ID, GROUP_ID],
    );

    const [sessA, sessMirror, sessOther] = await Promise.all([
      services.session.ensureSession(INSTANCE_ID, 'group', GROUP_ID, '解散范围测试群'),
      services.session.ensureSession(MIRROR_INSTANCE_ID, 'group', GROUP_ID, '解散范围测试群'),
      services.session.ensureSession(OTHER_INSTANCE_ID, 'group', GROUP_ID, '解散范围测试群'),
    ]);

    const result = await services.contacts.deleteGroup(INSTANCE_ID, GROUP_ID);

    expect(result.instanceIds.sort()).toEqual([INSTANCE_ID, MIRROR_INSTANCE_ID].sort());
    expect(result.sessionIds.sort()).toEqual([sessA.id, sessMirror.id].sort());
    expect(await driver.select('SELECT id FROM sessions WHERE id = $1', [sessA.id])).toHaveLength(0);
    expect(await driver.select('SELECT id FROM sessions WHERE id = $1', [sessMirror.id])).toHaveLength(0);
    expect(await driver.select('SELECT id FROM sessions WHERE id = $1', [sessOther.id])).toHaveLength(1);
    expect(
      (await services.contacts.listGroups(MIRROR_INSTANCE_ID)).some((g) => g.groupId === GROUP_ID),
    ).toBe(false);
    expect((await services.contacts.listGroups(OTHER_INSTANCE_ID)).some((g) => g.groupId === GROUP_ID)).toBe(true);
  });
});
