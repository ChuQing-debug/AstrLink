/**
 * INC-3 v0.4.0：send_group_msg 真实档全链路单测（node:sqlite 适配器，惯例同 connection-dispatch.spec.ts）。
 * 覆盖：
 * - 正常路径：合法 group_id 发文本 → 落库（sender 恰为 bot 身份 {userId: 实例派生机器人 ID,
 *   nickname:'AstrBot'}，V9）、群会话自动 ensure（type=group，peer=群号，title=群名）、响应
 *   data.message_id 走 AstrLink ID 空间（数字串 int64 安全）、零 wire 铁律锚点（echo 响应切片内
 *   post_type='message' 事件帧数为 0——接收方向绝不上报消息事件帧，回声循环回归锚点）；
 * - 失败路径：group_id 非法 → BAD_PARAM(100)；群不存在 → DATA_NOT_FOUND(1200)（真实档语义失败，
 *   不静默兜底不自动建群）；虚拟身份缺失 → requireIdentity 抛错经调度层转语义失败（1400）；
 * - send_msg message_type='group' 分流 → 落同一群会话（含 group_id 显式而 message_type 缺省的
 *   消歧分支）。
 * 注意：resolveSenderDisplay 对 bot 发送者（实例派生 ID / 历史 persona 10000）的实例展示分支
 * 由 session-display.spec.ts 覆盖；真实档端到端（真机 AstrBot 插件回包）属 T9 真机阶段，
 * 此处以单测锚定协议口径。
 * 无任何真实凭据。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { useLocaleStore } from '@/lib/i18n';
import { Retcode } from '@/types';

import { parseFrames, until } from '../helpers/fake-server';
import { makeConnectedHarness, teardown, type Harness } from '../helpers/harness';

// 服务层错误文案随界面语言本地化：单测固定 zh-CN，避免依赖宿主语言。
beforeEach(() => {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
});

const INSTANCE_ID = 'inst-grp';
const GROUP_ID = '30001';
const GROUP_NAME = 'QA 测试群';
const SELF_ID = '100001';

let harness: Harness;

/** 服务端下发 action 请求并等待响应帧（按 echo 匹配，返回该 echo 切片全部帧） */
async function roundtrip(
  action: string,
  params: Record<string, unknown>,
  echo: string,
): Promise<{ resp: Record<string, unknown>; slice: Array<Record<string, unknown>> }> {
  const before = harness.server.frames.length;
  harness.server.deliver({ action, params, echo });
  await until(
    () => parseFrames(harness.server.frames.slice(before)).some((f) => f.echo === echo),
    3000,
    `action ${action} 响应`,
  );
  const slice = parseFrames(harness.server.frames.slice(before));
  return { resp: slice.find((f) => f.echo === echo) as Record<string, unknown>, slice };
}

/** 种子测试群（群名 GROUP_NAME + 2 名非本人成员） */
async function seedGroup(): Promise<void> {
  await harness.services.contacts.upsertGroup(INSTANCE_ID, { groupId: GROUP_ID, name: GROUP_NAME });
  await harness.services.contacts.addGroupMembers(INSTANCE_ID, GROUP_ID, ['20001', '20002']);
}

beforeAll(async () => {
  harness = await makeConnectedHarness({ instanceId: INSTANCE_ID, selfId: SELF_ID, nickname: '群聊QA用户' });
  await seedGroup();
});

afterAll(() => {
  teardown(harness);
});

describe('send_group_msg 真实档：正常路径', () => {
  it('合法 group_id 发文本 → ok + message_id（AstrLink ID 空间）+ 零 wire message 帧（铁律锚点）', async () => {
    const msgCountBefore = (await harness.driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM messages'))[0].n;
    const { resp, slice } = await roundtrip(
      'send_group_msg',
      { group_id: GROUP_ID, message: '群里见[CQ:face,id=2]' },
      'req-g-ok',
    );

    expect(resp.status).toBe('ok');
    expect(resp.retcode).toBe(0);
    const messageId = (resp.data as Record<string, unknown>).message_id as string;
    // AstrLink ID 空间：Date.now()*100+seq 的纯数字串（int64 → string，ARCH §5.1）
    expect(typeof messageId).toBe('string');
    expect(messageId).toMatch(/^\d{14,16}$/);

    // 零 wire 铁律锚点：echo 响应帧已到达，本切片内 post_type==='message' 事件帧数必须为 0
    const wireMessageFrames = slice.filter((f) => f.post_type === 'message');
    expect(wireMessageFrames).toHaveLength(0);
    expect(slice.some((f) => (f.raw_message as string)?.includes('群里见'))).toBe(false);

    // 落库恰好新增 1 行
    const msgCountAfter = (await harness.driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM messages'))[0].n;
    expect(msgCountAfter - msgCountBefore).toBe(1);
  });

  it('落库：群会话自动 ensure（type=group，peer=群号，title=群名）+ sender 恰为 {实例派生 ID, AstrBot}', async () => {
    const sessions = await harness.services.session.listSessions(INSTANCE_ID);
    const session = sessions.find((s) => s.type === 'group' && s.peerId === GROUP_ID);
    expect(session).toBeDefined();
    expect(session!.title).toBe(GROUP_NAME); // 标题取群名（listGroups 数据）

    const stored = await harness.services.session.getMessages(session!.id);
    expect(stored).toHaveLength(1);
    expect(stored[0].direction).toBe('receive');
    expect(stored[0].status).toBe('sent');
    // bot 身份口径（V9）：本地 sender 恒为 {userId: 本实例机器人派生 ID, nickname: 实例显示昵称||AstrBot}，
    // 不得用 identity.qqNumber（100001）——message-row 以 selfQQ 排除自己会导致 bot 消息不显名
    expect(stored[0].sender).toEqual({ userId: harness.botSelfId, nickname: 'AstrBot' });
    expect(stored[0].messageId).toMatch(/^\d{14,16}$/);
    expect(stored[0].recalled).toBeFalsy();
    // 内容段数组入账（CQ 码已在解析层归一化）
    expect(stored[0].segments).toEqual([
      { type: 'text', data: { text: '群里见' } },
      { type: 'face', data: { id: '2' } },
    ]);
  });

  it('本地 onEvent 收到群消息契约事件（messageType=group，userId=实例派生 ID，groupId=群号）；不重复建会话', async () => {
    const eventsBefore = harness.events.filter((e) => e.event.postType === 'message').length;
    const sessionsBefore = (await harness.services.session.listSessions(INSTANCE_ID)).filter(
      (s) => s.type === 'group' && s.peerId === GROUP_ID,
    ).length;

    const { resp, slice } = await roundtrip('send_group_msg', { group_id: GROUP_ID, message: '第二条' }, 'req-g-ok-2');
    expect(resp.status).toBe('ok');
    expect(slice.filter((f) => f.post_type === 'message')).toHaveLength(0); // 零 wire 锚点（再次锚定）

    // 本地出口恰好 +1 条 message 事件（仅 emitEvent，不上 wire）
    await until(
      () => harness.events.filter((e) => e.event.postType === 'message').length - eventsBefore >= 1,
      3000,
      '本地群消息事件',
    );
    const evt = harness.events.filter((e) => e.event.postType === 'message').at(-1)!.event;
    if (evt.postType === 'message') {
      expect(evt.messageType).toBe('group');
      expect(evt.selfId).toBe(harness.botSelfId);
      expect((evt as { groupId?: string }).groupId).toBe(GROUP_ID);
      expect((evt as { userId?: string }).userId).toBe(harness.botSelfId);
    }

    // 会话仍恰好 1 个（ensureSession 幂等），消息累计 2 条
    expect(
      (await harness.services.session.listSessions(INSTANCE_ID)).filter((s) => s.type === 'group' && s.peerId === GROUP_ID),
    ).toHaveLength(sessionsBefore);
    const session = (await harness.services.session.listSessions(INSTANCE_ID)).find(
      (s) => s.type === 'group' && s.peerId === GROUP_ID,
    )!;
    expect(await harness.services.session.getMessages(session.id)).toHaveLength(2);
  });
});

describe('send_group_msg 真实档：失败路径', () => {
  it('group_id 非法（非纯数字/缺省）→ BAD_PARAM(100)，不落库不建会话', async () => {
    const sessionsBefore = (await harness.services.session.listSessions(INSTANCE_ID)).length;
    const msgCountBefore = (await harness.driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM messages'))[0].n;

    const bad = await roundtrip('send_group_msg', { group_id: 'abc!!', message: 'x' }, 'req-g-badform');
    expect(bad.resp.status).toBe('failed');
    expect(bad.resp.retcode).toBe(Retcode.BAD_PARAM);
    const missing = await roundtrip('send_group_msg', { message: 'x' }, 'req-g-badmiss');
    expect(missing.resp.status).toBe('failed');
    expect(missing.resp.retcode).toBe(Retcode.BAD_PARAM);

    expect((await harness.services.session.listSessions(INSTANCE_ID)).length).toBe(sessionsBefore);
    expect((await harness.driver.select<{ n: number }>('SELECT COUNT(*) AS n FROM messages'))[0].n).toBe(msgCountBefore);
  });

  it('群不存在 → DATA_NOT_FOUND(1200)（真实档语义失败，非静默兜底、不自动建群）', async () => {
    const { resp } = await roundtrip('send_group_msg', { group_id: '99999', message: 'x' }, 'req-g-miss');
    expect(resp.status).toBe('failed');
    expect(resp.retcode).toBe(Retcode.DATA_NOT_FOUND);
    expect((resp.msg as string).length).toBeGreaterThan(0);
    // 不自动建群/建会话
    expect(
      (await harness.services.session.listSessions(INSTANCE_ID)).some((s) => s.type === 'group' && s.peerId === '99999'),
    ).toBe(false);
  });

  it('虚拟身份缺失 → requireIdentity 抛错经调度层转语义失败（1400，消息含引导文案）', async () => {
    // connect 本身强制身份（lifecycle 需 self_id，connection.ts:190），真实应用由向导门控；
    // 此处以"清空身份后走 wire 帧路径"构造缺失态，finally 恢复身份。
    // 账号 ID 不可二次修改（服务层守卫）后不能再经 saveVirtualIdentity 写空身份，改为直接清库行。
    // 错误转换点在 handleActionRequest（ws 帧入口）：requireIdentity 抛错 → failResponse(1400)，
    // 对 AstrBot 呈现标准失败响应（非静默兜底）。
    await harness.driver.execute('DELETE FROM virtual_identity WHERE id = 1');
    try {
      const { resp } = await roundtrip('send_group_msg', { group_id: GROUP_ID, message: 'x' }, 'req-g-noid');
      expect(resp.status).toBe('failed');
      expect(resp.retcode).toBe(Retcode.OPERATION_FAILED);
      expect(resp.msg).toMatch(/虚拟身份/);
      // 零落库：身份缺失时不新建群会话（既有群会话仅为正常路径建出的 30001）
      const peers = (await harness.services.session.listSessions(INSTANCE_ID))
        .filter((s) => s.type === 'group')
        .map((s) => s.peerId);
      expect(peers).toEqual([GROUP_ID]);
    } finally {
      await harness.services.contacts.saveVirtualIdentity({ qqNumber: SELF_ID, nickname: '群聊QA用户' });
    }
  });
});

describe('send_msg message_type=group 分流', () => {
  it("message_type='group' → 落同一群会话（sender 口径与 send_group_msg 一致）+ 零 wire message 帧", async () => {
    const session = (await harness.services.session.listSessions(INSTANCE_ID)).find(
      (s) => s.type === 'group' && s.peerId === GROUP_ID,
    )!;
    const countBefore = (await harness.services.session.getMessages(session.id)).length;

    const { resp, slice } = await roundtrip(
      'send_msg',
      { message_type: 'group', group_id: GROUP_ID, message: 'send_msg 分流' },
      'req-any-g',
    );
    expect(resp.status).toBe('ok');
    expect(slice.filter((f) => f.post_type === 'message')).toHaveLength(0);

    const stored = await harness.services.session.getMessages(session.id);
    expect(stored).toHaveLength(countBefore + 1);
    expect(stored.at(-1)!.sender).toEqual({ userId: harness.botSelfId, nickname: 'AstrBot' });
    expect(stored.at(-1)!.segments).toEqual([{ type: 'text', data: { text: 'send_msg 分流' } }]);
  });

  it('message_type 缺省而 group_id 显式（无 user_id）→ 同样分流到群档', async () => {
    const session = (await harness.services.session.listSessions(INSTANCE_ID)).find(
      (s) => s.type === 'group' && s.peerId === GROUP_ID,
    )!;
    const countBefore = (await harness.services.session.getMessages(session.id)).length;

    const { resp } = await roundtrip('send_msg', { group_id: GROUP_ID, message: 'group_id 消歧分流' }, 'req-any-g2');
    expect(resp.status).toBe('ok');
    expect((await harness.services.session.getMessages(session.id)).length).toBe(countBefore + 1);
  });

  it("message_type='private' 不受群分流影响：仍走私聊档（回归保护）", async () => {
    const { resp } = await roundtrip('send_msg', { message_type: 'private', user_id: SELF_ID, message: '私聊不串扰' }, 'req-any-p');
    expect(resp.status).toBe('ok');
    const sessions = await harness.services.session.listSessions(INSTANCE_ID);
    const main = sessions.find((s) => s.type === 'private' && s.peerId === SELF_ID);
    expect(main).toBeDefined();
    const stored = await harness.services.session.getMessages(main!.id);
    expect(stored.at(-1)!.segments).toEqual([{ type: 'text', data: { text: '私聊不串扰' } }]);
    expect(stored.at(-1)!.sender.userId).toBe(SELF_ID); // 主会话 peer=身份（既有口径不动）
  });
});
