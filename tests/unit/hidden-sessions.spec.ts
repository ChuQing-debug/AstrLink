/**
 * 会话列表右键「从当前页面移除显示」单测：
 * - sessionHideKey：私聊按 实例+账号，群聊按 群号（跨实例聚合整行隐藏）；
 * - isSessionHidden / parseHiddenKeys：判定与持久化脏值容错；
 * - useHiddenSessionsStore：hide/unhide/clearAll 幂等与状态流转；
 * - sessionStore.openSession 再次打开被隐藏会话时自动恢复显示；closeSession 仅清打开态。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  isSessionHidden,
  parseHiddenKeys,
  sessionHideKey,
  useHiddenSessionsStore,
} from '@/lib/hidden-sessions';
import { useSessionStore } from '@/stores/sessionStore';
import { MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';

const privateSession = { type: 'private' as const, instanceId: 'inst-a', peerId: '20001' };
const groupSession = { type: 'group' as const, instanceId: 'inst-a', peerId: '30001' };

beforeEach(() => {
  useHiddenSessionsStore.setState({ hiddenKeys: new Set() });
});

describe('sessionHideKey / isSessionHidden', () => {
  it('私聊隐藏键含实例 + 对方账号；群聊隐藏键只含群号', () => {
    expect(sessionHideKey(privateSession)).toBe('private:inst-a:20001');
    expect(sessionHideKey(groupSession)).toBe('group:30001');
    expect(sessionHideKey({ ...groupSession, instanceId: 'inst-b' })).toBe('group:30001');
  });

  it('同实例同账号命中；不同实例/不同账号不命中；群聊按群号跨实例命中', () => {
    const keys = new Set([sessionHideKey(privateSession), sessionHideKey(groupSession)]);
    expect(isSessionHidden(keys, privateSession)).toBe(true);
    expect(isSessionHidden(keys, { ...privateSession, instanceId: 'inst-b' })).toBe(false);
    expect(isSessionHidden(keys, { ...privateSession, peerId: '20002' })).toBe(false);
    expect(isSessionHidden(keys, { ...groupSession, instanceId: 'inst-b' })).toBe(true);
    expect(isSessionHidden(keys, { type: 'private', instanceId: 'inst-a', peerId: '30001' })).toBe(false);
  });
});

describe('parseHiddenKeys（持久化容错）', () => {
  it('非法 JSON / 非数组 / 空值 → 空表', () => {
    expect(parseHiddenKeys(null)).toEqual([]);
    expect(parseHiddenKeys('')).toEqual([]);
    expect(parseHiddenKeys('{')).toEqual([]);
    expect(parseHiddenKeys('{"a":1}')).toEqual([]);
    expect(parseHiddenKeys('"str"')).toEqual([]);
  });

  it('过滤非字符串/空串并去重保序', () => {
    expect(parseHiddenKeys(JSON.stringify(['group:1', 2, '   ', 'private:a:b', 'group:1', null, ' ']))).toEqual([
      'group:1',
      'private:a:b',
    ]);
  });
});

describe('useHiddenSessionsStore', () => {
  it('hide 幂等加入；unhide 仅移除命中键；clearAll 清空', () => {
    const store = useHiddenSessionsStore.getState();
    store.hide(privateSession);
    store.hide(privateSession);
    store.hide(groupSession);
    let keys = useHiddenSessionsStore.getState().hiddenKeys;
    expect(keys.size).toBe(2);
    expect(keys.has('private:inst-a:20001')).toBe(true);
    expect(keys.has('group:30001')).toBe(true);

    useHiddenSessionsStore.getState().unhide({ ...privateSession, instanceId: 'inst-b' });
    expect(useHiddenSessionsStore.getState().hiddenKeys.size).toBe(2);

    useHiddenSessionsStore.getState().unhide(privateSession);
    keys = useHiddenSessionsStore.getState().hiddenKeys;
    expect(keys.has('private:inst-a:20001')).toBe(false);
    expect(keys.has('group:30001')).toBe(true);

    useHiddenSessionsStore.getState().clearAll();
    expect(useHiddenSessionsStore.getState().hiddenKeys.size).toBe(0);
  });
});

describe('sessionStore 联动', () => {
  it('openSession 打开被隐藏会话时自动恢复显示；closeSession 仅清 activeSessionId', async () => {
    const sessionId = 'sess-inst-mock-1-private-20001';
    useHiddenSessionsStore.getState().hide({ type: 'private', instanceId: MOCK_INSTANCE_ID, peerId: '20001' });
    expect(useHiddenSessionsStore.getState().hiddenKeys.size).toBe(1);

    useSessionStore.setState({
      sessions: [
        {
          id: sessionId,
          instanceId: MOCK_INSTANCE_ID,
          type: 'private',
          peerId: '20001',
          title: '星野',
          unread: 0,
          lastMessagePreview: '',
          updatedAt: 1,
        },
      ],
      messagesBySession: { [sessionId]: [] },
      activeSessionId: null,
      hydratedSessions: { [sessionId]: true },
      relatedSessionIds: {},
    });

    await useSessionStore.getState().openSession(sessionId);
    expect(useSessionStore.getState().activeSessionId).toBe(sessionId);
    expect(useHiddenSessionsStore.getState().hiddenKeys.size).toBe(0);

    useSessionStore.getState().closeSession('other-session');
    expect(useSessionStore.getState().activeSessionId).toBe(sessionId);
    useSessionStore.getState().closeSession(sessionId);
    expect(useSessionStore.getState().activeSessionId).toBeNull();
    // 关闭打开态不删除会话/消息缓存
    expect(useSessionStore.getState().sessions.some((s) => s.id === sessionId)).toBe(true);
  });
});
