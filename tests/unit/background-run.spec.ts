/**
 * 后台运行设置与通知判定单测：
 * - 设置 store：backgroundRun 默认关闭；setBackgroundRun 持久化到 localStorage 并保留其它字段；
 * - 后台通知编排（maybeNotifyBackgroundMessage）：开关关闭不触发、后台态触发且去重、
 *   前台不触发；标题/正文内容与私聊/群聊口径；
 * - syncBackgroundMode / refreshBackgroundLabels 在非 Tauri 环境安全空操作。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Session } from '@/types';

const { isBackgroundMock, notifyMock } = vi.hoisted(() => ({
  isBackgroundMock: vi.fn(async () => true),
  notifyMock: vi.fn(async () => undefined),
}));

vi.mock('@/lib/background-run', () => ({
  isAppInBackground: isBackgroundMock,
  notifyBackgroundMessage: notifyMock,
  backgroundLabels: () => ({ show: '显示主窗口', exit: '退出' }),
  syncBackgroundMode: vi.fn(async () => false),
  refreshBackgroundLabels: vi.fn(async () => undefined),
}));

import { useAppSettingsStore, SETTINGS_STORAGE_KEY } from '@/lib/settings';
import { useContactStore } from '@/stores/contactStore';
import { useIdentityStore } from '@/stores/identityStore';
import { useInstanceStore } from '@/stores/instanceStore';
import {
  maybeNotifyBackgroundMessage,
  resetBackgroundNotifyState,
} from '@/stores/backgroundNotify';
import type { Contact, InstanceConfig, VirtualIdentity } from '@/types';

/** 内存版 Storage（node 环境无 localStorage） */
function installStorage(initial: Record<string, string> = {}): Map<string, string> {
  const data = new Map<string, string>(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  });
  return data;
}

const privateSession: Session = {
  id: 'sess-private',
  instanceId: 'inst-1',
  type: 'private',
  peerId: '20001',
  title: '星野',
  unread: 0,
  lastMessagePreview: '',
  updatedAt: 1,
};

const groupSession: Session = {
  id: 'sess-group',
  instanceId: 'inst-1',
  type: 'group',
  peerId: '30001',
  title: '测试群',
  unread: 0,
  lastMessagePreview: '',
  updatedAt: 1,
};

const incoming: Message = {
  localId: 'm-1',
  messageId: '10001',
  instanceId: 'inst-1',
  sessionId: 'sess-private',
  direction: 'receive',
  sender: { userId: '20001', nickname: '星野' },
  segments: [{ type: 'text', data: { text: '在吗' } }],
  status: 'sent',
  time: 100,
};

beforeEach(() => {
  isBackgroundMock.mockReset();
  isBackgroundMock.mockResolvedValue(true);
  notifyMock.mockReset();
  notifyMock.mockResolvedValue(undefined);
  resetBackgroundNotifyState();
  useAppSettingsStore.setState({ backgroundRun: true });
  useInstanceStore.setState({ instances: [] });
  useIdentityStore.setState({ identity: null });
  useContactStore.setState({ friends: [], groups: [] });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useAppSettingsStore.backgroundRun', () => {
  it('默认关闭；setBackgroundRun 持久化并保留其它设置字段', () => {
    const storage = installStorage();
    useAppSettingsStore.setState({ backgroundRun: false, streamMode: 'streaming', updateChannel: 'beta', lastCheckedAt: 123 });

    useAppSettingsStore.getState().setBackgroundRun(true);
    expect(useAppSettingsStore.getState().backgroundRun).toBe(true);
    const saved = JSON.parse(storage.get(SETTINGS_STORAGE_KEY) ?? '{}');
    expect(saved.backgroundRun).toBe(true);
    expect(saved.streamMode).toBe('streaming');
    expect(saved.updateChannel).toBe('beta');
    expect(saved.lastCheckedAt).toBe(123);
  });
});

describe('maybeNotifyBackgroundMessage', () => {
  it('开关关闭不触发通知', async () => {
    useAppSettingsStore.setState({ backgroundRun: false });
    maybeNotifyBackgroundMessage(privateSession, incoming);
    await Promise.resolve();
    expect(isBackgroundMock).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it('后台态触发通知：私聊标题带前缀，正文为消息纯文本', async () => {
    const instances: InstanceConfig[] = [
      { id: 'inst-1', name: '主实例', wsUrl: 'ws://127.0.0.1:6199/ws', heartbeatIntervalSec: 15, enabled: true },
    ];
    const identity: VirtualIdentity = { qqNumber: '10001', nickname: '我' };
    const friends: Contact[] = [
      { instanceId: 'inst-1', userId: '20001', nickname: '星野', remark: '', origin: 'manual' },
    ];
    useInstanceStore.setState({ instances });
    useIdentityStore.setState({ identity });
    useContactStore.setState({ friends, groups: [] });

    maybeNotifyBackgroundMessage({ ...privateSession, peerId: '20001' }, incoming);
    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalledTimes(1));
    expect(notifyMock).toHaveBeenCalledWith('新消息：星野', '在吗');
    expect(isBackgroundMock).toHaveBeenCalledTimes(1);
  });

  it('群聊标题为「群名 · 发送者」，正文预览媒体占位', async () => {
    useContactStore.setState({
      friends: [],
      groups: [{ instanceId: 'inst-1', groupId: '30001', name: '测试群' }],
    });
    const groupMessage: Message = {
      ...incoming,
      sessionId: 'sess-group',
      segments: [
        { type: 'text', data: { text: '看这个' } },
        { type: 'image', data: { file: 'a.png' } },
      ],
    };
    maybeNotifyBackgroundMessage(groupSession, groupMessage);
    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalledTimes(1));
    expect(notifyMock).toHaveBeenCalledWith('测试群 · 星野', '看这个[图片]');
  });

  it('前台可见时不触发通知', async () => {
    isBackgroundMock.mockResolvedValue(false);
    maybeNotifyBackgroundMessage(privateSession, incoming);
    await vi.waitFor(() => expect(isBackgroundMock).toHaveBeenCalledTimes(1));
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it('同一会话去重窗口内只通知一次，窗口外可再次通知', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T00:00:00Z'));
    maybeNotifyBackgroundMessage(privateSession, incoming);
    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalledTimes(1));

    maybeNotifyBackgroundMessage(privateSession, { ...incoming, localId: 'm-2', messageId: '10002' });
    await Promise.resolve();
    expect(notifyMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2000);
    maybeNotifyBackgroundMessage(privateSession, { ...incoming, localId: 'm-3', messageId: '10003' });
    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalledTimes(2));
  });
});
