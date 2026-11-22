/**
 * 展示名/头像解析单测（resolveSessionDisplay / resolveSenderDisplay / resolveInstancePersonaDisplay）：
 * 实例显示昵称/头像（V3）在会话级与消息级的覆盖口径 + 发送者级解析的分支完备性。
 * 关键回归：实例改头像后，消息气泡（含历史）即时跟随（方案二：渲染时解析，不落快照）。
 * INC-2 v0.3.0：新增联系人页 persona 置头条目级解析 resolveInstancePersonaDisplay 四例
 * （共享派生 instancePersonaDisplay 的对外入口——trim 非空优先/未配置回落/实例缺失回落/头像透传）。
 */
import { describe, expect, it } from 'vitest';

import {
  resolveInstancePersonaDisplay,
  resolveSenderDisplay,
  resolveSessionDisplay,
} from '@/lib/session-display';
import type { InstanceConfig, Message, Session, VirtualIdentity } from '@/types';

const IDENTITY: VirtualIdentity = { qqNumber: '100001', nickname: '本人', avatarPath: 'data:image/png;base64,BBBB' };

const INSTANCES: InstanceConfig[] = [
  {
    id: 'inst-a',
    name: '实例一',
    wsUrl: 'ws://127.0.0.1:6199/ws',
    heartbeatIntervalSec: 15,
    enabled: true,
    displayName: '小A',
    avatarPath: 'data:image/png;base64,AAAA',
  },
  { id: 'inst-b', name: '实例二', wsUrl: 'ws://127.0.0.1:6200/ws', heartbeatIntervalSec: 15, enabled: true },
];

function sessionOf(instanceId: string, peerId: string, type: Session['type'] = 'private'): Session {
  return {
    id: `sess-${instanceId}-${type}-${peerId}`,
    instanceId,
    type,
    peerId,
    title: 'AstrBot',
    unread: 0,
    lastMessagePreview: '',
    updatedAt: 0,
  };
}

function msgOf(
  direction: Message['direction'],
  instanceId: string,
  senderUserId: string,
  sender: Partial<Message['sender']> = {},
): Message {
  return {
    localId: 'local-1',
    instanceId,
    sessionId: 'sess-x',
    direction,
    sender: { userId: senderUserId, nickname: 'AstrBot', ...sender },
    segments: [{ type: 'text', data: { text: 'hi' } }],
    status: 'sent',
    time: 0,
  };
}

describe('resolveSessionDisplay（会话级）', () => {
  it('实例 persona 会话：实例昵称/头像覆盖标题', () => {
    const display = resolveSessionDisplay(sessionOf('inst-a', '100001'), INSTANCES, IDENTITY);
    expect(display).toEqual({ title: '小A', avatarSrc: 'data:image/png;base64,AAAA' });
  });

  it('实例未配置昵称：缺省「未命名实例」（用户拍板 2026-11-22，不再缺省 AstrBot）；非 persona 会话（联系人）不覆盖', () => {
    expect(resolveSessionDisplay(sessionOf('inst-b', '100001'), INSTANCES, IDENTITY).title).toBe('未命名实例');
    // 联系人会话（peer ≠ 身份账号）：标题不覆盖
    expect(resolveSessionDisplay(sessionOf('inst-a', '20001'), INSTANCES, IDENTITY).title).toBe('AstrBot');
  });
});

describe('resolveSenderDisplay（发送者级）', () => {
  it('发送方向（自己）：身份头像（非实例头像）+ 昵称兜底"我"', () => {
    const self = msgOf('send', 'inst-a', '100001', { nickname: '' });
    expect(resolveSenderDisplay(self, INSTANCES, IDENTITY)).toEqual({
      name: '我',
      avatarSrc: 'data:image/png;base64,BBBB',
    });
  });

  it('接收方向（实例 persona）：实例昵称/头像覆盖——消息气泡跟随新头像', () => {
    const bot = msgOf('receive', 'inst-a', '100001');
    expect(resolveSenderDisplay(bot, INSTANCES, IDENTITY)).toEqual({
      name: '小A',
      avatarSrc: 'data:image/png;base64,AAAA',
    });
    // 无自定义头像的实例：头像回退首字母占位（src undefined）
    const botB = msgOf('receive', 'inst-b', '100001');
    expect(resolveSenderDisplay(botB, INSTANCES, IDENTITY)).toEqual({ name: 'AstrBot' });
  });

  it('群名片优先于实例昵称（persona 带群名片时）', () => {
    const botWithCard = msgOf('receive', 'inst-a', '100001', { card: '群名片A' });
    expect(resolveSenderDisplay(botWithCard, INSTANCES, IDENTITY).name).toBe('群名片A');
  });

  it('非 persona 接收（联系人/陌生人）：群名片优先、无头像（M3a 接通 contacts）', () => {
    const stranger = msgOf('receive', 'inst-a', '20001', { nickname: '星野', card: '星野老板' });
    expect(resolveSenderDisplay(stranger, INSTANCES, IDENTITY)).toEqual({ name: '星野老板' });
  });

  it('实例已删除（消息残留）：回退服务端口径不崩溃；未配置身份同样回退', () => {
    const orphan = msgOf('receive', 'inst-gone', '100001', { card: '' });
    expect(resolveSenderDisplay(orphan, [], IDENTITY)).toEqual({ name: 'AstrBot' });
    const noIdentity = msgOf('receive', 'inst-a', '100001');
    expect(resolveSenderDisplay(noIdentity, INSTANCES, null)).toEqual({ name: 'AstrBot' });
  });
});

describe('resolveInstancePersonaDisplay（联系人页 persona 条目，INC-2）', () => {
  it('displayName trim 非空优先：两侧空白剥除后作为展示名，头像透传不受影响', () => {
    const padded: InstanceConfig = { ...INSTANCES[0], displayName: '  小A  ' };
    expect(resolveInstancePersonaDisplay('inst-a', [padded])).toEqual({
      name: '小A',
      avatarSrc: 'data:image/png;base64,AAAA',
    });
  });

  it('displayName 未配置/空串/纯空白 → 「未命名实例」（不再缺省 AstrBot）', () => {
    const noName: InstanceConfig = {
      id: 'inst-c',
      name: '实例三',
      wsUrl: 'ws://127.0.0.1:6201/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    };
    expect(resolveInstancePersonaDisplay('inst-c', [noName]).name).toBe('未命名实例');
    expect(resolveInstancePersonaDisplay('inst-c', [{ ...noName, displayName: '' }]).name).toBe('未命名实例');
    expect(resolveInstancePersonaDisplay('inst-c', [{ ...noName, displayName: '   ' }]).name).toBe('未命名实例');
  });

  it('实例缺失（防御性回落）：「未命名实例」且无头像键', () => {
    const result = resolveInstancePersonaDisplay('inst-gone', INSTANCES);
    expect(result.name).toBe('未命名实例');
    expect('avatarSrc' in result).toBe(false);
  });

  it('avatarPath 透传为 avatarSrc；未配置头像时结果无 avatarSrc 键（键缺失语义）', () => {
    const withAvatar = resolveInstancePersonaDisplay('inst-a', INSTANCES);
    expect(withAvatar.avatarSrc).toBe('data:image/png;base64,AAAA'); // 透传原值
    const withoutAvatar = resolveInstancePersonaDisplay('inst-b', INSTANCES);
    expect(withoutAvatar.name).toBe('未命名实例'); // inst-b 未配置 displayName（现有夹具口径）
    expect('avatarSrc' in withoutAvatar).toBe(false); // 无头像 → 键不存在（非 undefined 键）
  });
});
