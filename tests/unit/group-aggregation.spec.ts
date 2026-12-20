/**
 * 同群聚合单测（2026-12-14 多 bot 群聊）：
 * - mergeGroupConversations：同群号跨实例会话合并为一条（主会话=最近活跃，未读求和）；
 *   不同群、私聊不受影响；空输入/仅私聊 → 空。
 * - groupSessionIds：按群号取全部实例会话 id。
 * - sessionStore.openSession：群视图把各实例会话的消息合并到同一视图（去重排序 + 全部已读）。
 *   （store 用例走 mock 适配器双实例世界，不依赖 GUI。）
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { groupSessionIds, mergeGroupConversations } from '@/lib/group-conversations';
import { MOCK_INSTANCE_B_ID, MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';
import { getServices } from '@/services';
import { useContactStore } from '@/stores/contactStore';
import { useInstanceStore } from '@/stores/instanceStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/types';

const GROUP_ID = '777001';

const mkSession = (instanceId: string, peerId: string, over: Partial<Session> = {}): Session => ({
  id: `sess-${instanceId}-${peerId}`,
  instanceId,
  type: 'group',
  peerId,
  title: '测试群',
  unread: 0,
  lastMessagePreview: '',
  updatedAt: 0,
  ...over,
});

describe('mergeGroupConversations', () => {
  it('同群号跨实例合并为一条：主会话取最近活跃，未读求和，时间取最新', () => {
    const convs = mergeGroupConversations([
      mkSession('inst-a', GROUP_ID, { unread: 2, updatedAt: 100, lastMessagePreview: 'A 的消息' }),
      mkSession('inst-b', GROUP_ID, { unread: 3, updatedAt: 200, lastMessagePreview: 'B 的消息' }),
    ]);
    expect(convs).toHaveLength(1);
    expect(convs[0].groupId).toBe(GROUP_ID);
    expect(convs[0].primary.instanceId).toBe('inst-b'); // 最近活跃者
    expect(convs[0].unread).toBe(5);
    expect(convs[0].updatedAt).toBe(200);
    expect(convs[0].lastMessagePreview).toBe('B 的消息');
    expect(convs[0].sessions).toHaveLength(2);
  });

  it('不同群各自一条；私聊不参与合并；并列活跃按 instanceId 稳定取主', () => {
    const convs = mergeGroupConversations([
      mkSession('inst-a', 'grp-1', { updatedAt: 50 }),
      mkSession('inst-a', 'grp-2', { updatedAt: 60 }),
      { id: 'dm', instanceId: 'inst-a', type: 'private', peerId: '20001', title: '星野', unread: 0, lastMessagePreview: '', updatedAt: 70 },
      mkSession('inst-z', 'grp-1', { updatedAt: 50 }),
    ]);
    expect(convs.map((c) => c.groupId).sort()).toEqual(['grp-1', 'grp-2']);
    expect(convs.find((c) => c.groupId === 'grp-1')!.primary.instanceId).toBe('inst-a'); // 并列取字典序小者
  });

  it('主会话优先取非镜像群会话（真实群归属实例），镜像群仅承载其它实例回复', () => {
    const mirrorKey = 'inst-b:grp-m';
    const convs = mergeGroupConversations(
      [
        mkSession('inst-a', 'grp-m', { updatedAt: 100 }),
        mkSession('inst-b', 'grp-m', { updatedAt: 200 }),
      ],
      { isMirror: (s) => `${s.instanceId}:${s.peerId}` === mirrorKey },
    );
    expect(convs[0].primary.instanceId).toBe('inst-a'); // 尽管 B 更活跃，仍取非镜像会话
    expect(convs[0].updatedAt).toBe(200); // 预览/时间仍取全组最新
  });

  it('空输入 / 仅私聊 → 无聚合条目', () => {
    expect(mergeGroupConversations([])).toEqual([]);
    expect(
      mergeGroupConversations([
        { id: 'dm', instanceId: 'inst-a', type: 'private', peerId: '20001', title: 'x', unread: 0, lastMessagePreview: '', updatedAt: 1 },
      ]),
    ).toEqual([]);
  });
});

describe('groupSessionIds', () => {
  it('按群号收集全部实例的会话 id（忽略其它群与私聊）', () => {
    const sessions = [
      mkSession('inst-a', GROUP_ID),
      mkSession('inst-b', GROUP_ID),
      mkSession('inst-a', 'other'),
      { id: 'dm', instanceId: 'inst-a', type: 'private', peerId: '20001', title: 'x', unread: 0, lastMessagePreview: '', updatedAt: 1 },
    ];
    expect(groupSessionIds(sessions, GROUP_ID).sort()).toEqual(
      [`sess-inst-a-${GROUP_ID}`, `sess-inst-b-${GROUP_ID}`].sort(),
    );
  });
});

describe('sessionStore.openSession：群聚合视图', () => {
  beforeEach(async () => {
    useSessionStore.getState().clearAllSessions();
    useContactStore.getState().clearAllContacts();
    await useInstanceStore.getState().load();
  });

  it('同群号两个实例的消息合并到同一视图、按时间排序、全部已读', async () => {
    const services = getServices();
    for (const instanceId of [MOCK_INSTANCE_ID, MOCK_INSTANCE_B_ID]) {
      await services.contacts.upsertGroup(instanceId, { groupId: GROUP_ID, name: '聚合测试群' });
    }
    const [sessionA, sessionB] = await Promise.all([
      services.session.ensureSession(MOCK_INSTANCE_ID, 'group', GROUP_ID, '聚合测试群'),
      services.session.ensureSession(MOCK_INSTANCE_B_ID, 'group', GROUP_ID, '聚合测试群'),
    ]);
    // 各实例落一条接收消息（模拟两个 bot 各自的回复）
    await services.session.appendMessage({
      localId: `agg-a-${Date.now()}`,
      instanceId: MOCK_INSTANCE_ID,
      sessionId: sessionA.id,
      direction: 'receive',
      sender: { userId: '111111111', nickname: '实例A机器人' },
      segments: [{ type: 'text', data: { text: '来自实例A' } }],
      status: 'sent',
      time: 1000,
    });
    await services.session.appendMessage({
      localId: `agg-b-${Date.now()}`,
      instanceId: MOCK_INSTANCE_B_ID,
      sessionId: sessionB.id,
      direction: 'receive',
      sender: { userId: '222222222', nickname: '实例B机器人' },
      segments: [{ type: 'text', data: { text: '来自实例B' } }],
      status: 'sent',
      time: 1001,
    });
    // 先人为置未读（模拟两个实例都有新回复），验证聚合打开后双侧归零
    useSessionStore.setState((state) => ({
      sessions: state.sessions.map((s) =>
        s.type === 'group' && s.peerId === GROUP_ID ? { ...s, unread: 2 } : s,
      ),
    }));

    await useSessionStore.getState().loadSessions();
    await useSessionStore.getState().openSession(sessionA.id);

    const view = useSessionStore.getState().messagesBySession[sessionA.id] ?? [];
    expect(view.map((m) => m.sender.nickname)).toEqual(['实例A机器人', '实例B机器人']);
    expect(useSessionStore.getState().relatedSessionIds[sessionA.id]?.sort()).toEqual(
      [sessionA.id, sessionB.id].sort(),
    );
    const sessions = useSessionStore.getState().sessions.filter((s) => s.type === 'group' && s.peerId === GROUP_ID);
    expect(sessions.every((s) => s.unread === 0)).toBe(true);
  });

  it('不同实例出现相同 messageId 时聚合视图不会误吞消息', async () => {
    const services = getServices();
    const sharedGroupId = '777002';
    for (const instanceId of [MOCK_INSTANCE_ID, MOCK_INSTANCE_B_ID]) {
      await services.contacts.upsertGroup(instanceId, { groupId: sharedGroupId, name: '撞号测试群' });
    }
    const [sessionA, sessionB] = await Promise.all([
      services.session.ensureSession(MOCK_INSTANCE_ID, 'group', sharedGroupId, '撞号测试群'),
      services.session.ensureSession(MOCK_INSTANCE_B_ID, 'group', sharedGroupId, '撞号测试群'),
    ]);
    await services.session.appendMessage({
      localId: 'collide-local-a',
      messageId: '99999',
      instanceId: MOCK_INSTANCE_ID,
      sessionId: sessionA.id,
      direction: 'receive',
      sender: { userId: '111111111', nickname: 'BotA' },
      segments: [{ type: 'text', data: { text: 'A-99999' } }],
      status: 'sent',
      time: 2000,
    });
    await services.session.appendMessage({
      localId: 'collide-local-b',
      messageId: '99999',
      instanceId: MOCK_INSTANCE_B_ID,
      sessionId: sessionB.id,
      direction: 'receive',
      sender: { userId: '222222222', nickname: 'BotB' },
      segments: [{ type: 'text', data: { text: 'B-99999' } }],
      status: 'sent',
      time: 2001,
    });

    await useSessionStore.getState().loadSessions();
    await useSessionStore.getState().openSession(sessionA.id);

    const view = useSessionStore.getState().messagesBySession[sessionA.id] ?? [];
    expect(view.filter((m) => m.messageId === '99999')).toHaveLength(2);
    expect(view.map((m) => m.sender.nickname)).toEqual(['BotA', 'BotB']);
  });

  it('正在查看聚合视图时，次级实例新消息保持未读为 0；解散后清理 relatedSessionIds', async () => {
    const services = getServices();
    const activeGroupId = '777003';
    for (const instanceId of [MOCK_INSTANCE_ID, MOCK_INSTANCE_B_ID]) {
      await services.contacts.upsertGroup(instanceId, { groupId: activeGroupId, name: '已读测试群' });
    }
    const [sessionA, sessionB] = await Promise.all([
      services.session.ensureSession(MOCK_INSTANCE_ID, 'group', activeGroupId, '已读测试群'),
      services.session.ensureSession(MOCK_INSTANCE_B_ID, 'group', activeGroupId, '已读测试群'),
    ]);

    await useSessionStore.getState().loadSessions();
    await useSessionStore.getState().openSession(sessionA.id);

    useSessionStore.getState().ingestEvent(
      {
        postType: 'message',
        messageType: 'group',
        subType: 'normal',
        selfId: '10002',
        time: 3000,
        messageId: 'active-b-1',
        groupId: activeGroupId,
        userId: '222222222',
        message: [{ type: 'text', data: { text: '次级实例实时回复' } }],
        sender: { userId: '222222222', nickname: 'BotB' },
      },
      { instanceId: MOCK_INSTANCE_B_ID },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));

    const updatedSessions = useSessionStore
      .getState()
      .sessions.filter((s) => s.type === 'group' && s.peerId === activeGroupId);
    expect(updatedSessions.every((s) => s.unread === 0)).toBe(true);
    expect(
      (useSessionStore.getState().messagesBySession[sessionA.id] ?? []).some(
        (m) => m.sessionId === sessionB.id && m.messageId === 'active-b-1',
      ),
    ).toBe(true);

    useSessionStore.getState().removeGroupSessions(activeGroupId);
    expect(useSessionStore.getState().relatedSessionIds[sessionA.id]).toBeUndefined();
  });
});
