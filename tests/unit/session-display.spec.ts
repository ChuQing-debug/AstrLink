/**
 * 展示名/头像解析单测（V8 好友列表绑定实例名单后）：
 * - resolveInstanceFriendDisplay：内置实例好友记录优先（自定义昵称/头像）、缺失回落实例资料、
 *   实例缺失回落「未命名实例」、无头像键缺失语义；
 * - resolveSessionDisplay：persona 主会话标题/头像取内置好友记录（与联系人页同源），
 *   非 persona 会话不覆盖；
 * - resolveSenderDisplay：自己→身份头像；实例 persona/群内 bot → 内置好友资料 + 实例色锚占位；
 *   联系人/陌生人→群名片优先；实例缺失（消息残留）回退服务端口径不崩溃；
 * - resolveGroupAvatar：群会话头像（命中/未命中/null）保持既有口径。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { t, useLocaleStore } from '@/lib/i18n';
import {
  localizePreview,
  resolveGroupAvatar,
  resolveGroupMemberCount,
  resolveInstanceFriendDisplay,
  resolveSenderDisplay,
  resolveSessionDisplay,
} from '@/lib/session-display';
import type { Contact, Group, InstanceConfig, Message, Session, VirtualIdentity } from '@/types';

// 展示名回退文案走 t()：单测固定 zh-CN，避免依赖宿主语言（阶段 3b 修复）。
beforeEach(() => {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
});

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

/** 内置实例好友（V8 落库；inst-a 有头像、inst-b 无头像） */
const BUILTIN_FRIENDS: Contact[] = [
  {
    instanceId: 'inst-a',
    userId: '10000',
    nickname: '小A',
    remark: '',
    kind: 'friend',
    origin: 'instance',
    avatarPath: 'data:image/png;base64,AAAA',
  },
  {
    instanceId: 'inst-b',
    userId: '10000',
    nickname: '实例二',
    remark: '',
    kind: 'friend',
    origin: 'instance',
  },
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

describe('resolveInstanceFriendDisplay（内置实例好友单点解析，V8）', () => {
  it('好友记录优先：自定义昵称/头像覆盖实例资料', () => {
    const custom: Contact = {
      ...BUILTIN_FRIENDS[0],
      nickname: '自定义甲',
      remark: '甲老板',
      avatarPath: 'data:image/png;base64,CCCC',
    };
    expect(resolveInstanceFriendDisplay('inst-a', [custom], INSTANCES)).toEqual({
      name: '甲老板',
      avatarSrc: 'data:image/png;base64,CCCC',
    });
  });

  it('备注 > 昵称 > 实例名称：昵称为空时回落实例名称（不再兜底 AstrBot）', () => {
    const blankBoth: Contact = { ...BUILTIN_FRIENDS[0], nickname: '   ', remark: '' };
    expect(resolveInstanceFriendDisplay('inst-a', [blankBoth], INSTANCES).name).toBe('实例一');
    expect(resolveInstanceFriendDisplay('inst-b', [{ ...BUILTIN_FRIENDS[1], nickname: '' }], INSTANCES).name).toBe(
      '实例二',
    );
    // 好友记录存在但实例缺失、且备注/昵称均为空时，才兜底 AstrBot 协议昵称
    const orphanFriend: Contact = { ...blankBoth, instanceId: 'inst-gone' };
    expect(resolveInstanceFriendDisplay('inst-gone', [orphanFriend], INSTANCES).name).toBe('AstrBot');
  });

  it('好友记录缺失：回落实例 displayName / 实例名称（trim 优先）；头像透传', () => {
    expect(resolveInstanceFriendDisplay('inst-a', [], INSTANCES)).toEqual({
      name: '小A',
      avatarSrc: 'data:image/png;base64,AAAA',
    });
    const padded: InstanceConfig[] = [{ ...INSTANCES[0], displayName: '  小A  ' }];
    expect(resolveInstanceFriendDisplay('inst-a', [], padded).name).toBe('小A');
    // displayName 未配置 → 实例名称（V8 默认口径；不再是「未命名实例」）
    expect(resolveInstanceFriendDisplay('inst-b', [], INSTANCES)).toEqual({ name: '实例二' });
  });

  it('实例缺失（防御性回落）：「未命名实例」且无头像键', () => {
    const result = resolveInstanceFriendDisplay('inst-gone', [], INSTANCES);
    expect(result.name).toBe('未命名实例');
    expect('avatarSrc' in result).toBe(false);
  });

  it('未配置头像时结果无 avatarSrc 键（键缺失语义）', () => {
    const withoutAvatar = resolveInstanceFriendDisplay('inst-b', BUILTIN_FRIENDS, INSTANCES);
    expect(withoutAvatar).toEqual({ name: '实例二' });
    expect('avatarSrc' in withoutAvatar).toBe(false);
  });
});

describe('resolveSessionDisplay（会话级）', () => {
  it('persona 主会话：内置好友昵称/头像覆盖标题（与联系人页同源）', () => {
    const display = resolveSessionDisplay(sessionOf('inst-a', '100001'), INSTANCES, IDENTITY, BUILTIN_FRIENDS);
    expect(display).toEqual({ title: '小A', avatarSrc: 'data:image/png;base64,AAAA' });
  });

  it('persona 主会话：好友记录优先于实例资料（自定义昵称即时生效）', () => {
    const custom: Contact[] = [{ ...BUILTIN_FRIENDS[0], nickname: '改名后', avatarPath: undefined }];
    expect(resolveSessionDisplay(sessionOf('inst-a', '100001'), INSTANCES, IDENTITY, custom)).toEqual({
      title: '改名后',
    });
  });

  it('persona 主会话：备注优先于昵称，昵称为空时回落实例名称', () => {
    const remarkOnly: Contact[] = [{ ...BUILTIN_FRIENDS[0], nickname: '机器人昵称', remark: '备注甲' }];
    expect(resolveSessionDisplay(sessionOf('inst-a', '100001'), INSTANCES, IDENTITY, remarkOnly).title).toBe('备注甲');
    const blankNickname: Contact[] = [{ ...BUILTIN_FRIENDS[0], nickname: '', remark: '' }];
    expect(resolveSessionDisplay(sessionOf('inst-a', '100001'), INSTANCES, IDENTITY, blankNickname).title).toBe(
      '实例一',
    );
  });

  it('好友记录缺失：回落实例资料（displayName 优先、否则实例名称）；非 persona 会话不覆盖', () => {
    expect(resolveSessionDisplay(sessionOf('inst-a', '100001'), INSTANCES, IDENTITY, []).title).toBe('小A');
    expect(resolveSessionDisplay(sessionOf('inst-b', '100001'), INSTANCES, IDENTITY, []).title).toBe('实例二');
    expect(resolveSessionDisplay(sessionOf('inst-a', '20001'), INSTANCES, IDENTITY, BUILTIN_FRIENDS).title).toBe(
      'AstrBot',
    );
  });

  it('实例缺失（消息残留）：保持会话原标题不崩溃', () => {
    expect(resolveSessionDisplay(sessionOf('inst-gone', '100001'), INSTANCES, IDENTITY, []).title).toBe('AstrBot');
  });
});

describe('resolveSenderDisplay（发送者级）', () => {
  it('发送方向（自己）：身份头像（非实例头像）+ 昵称兜底"我"', () => {
    const self = msgOf('send', 'inst-a', '100001', { nickname: '' });
    expect(resolveSenderDisplay(self, INSTANCES, IDENTITY, BUILTIN_FRIENDS)).toEqual({
      name: '我',
      avatarSrc: 'data:image/png;base64,BBBB',
    });
  });

  it('接收方向（实例 persona）：内置好友昵称/头像覆盖——消息气泡跟随新头像', () => {
    const bot = msgOf('receive', 'inst-a', '100001');
    expect(resolveSenderDisplay(bot, INSTANCES, IDENTITY, BUILTIN_FRIENDS)).toEqual({
      name: '小A',
      avatarSrc: 'data:image/png;base64,AAAA',
      hueSeed: 'inst-a',
      variant: 'letters',
    });
    // 无自定义头像的实例：头像回退纯色占位（src undefined、色锚实例 id）
    const botB = msgOf('receive', 'inst-b', '100001');
    expect(resolveSenderDisplay(botB, INSTANCES, IDENTITY, BUILTIN_FRIENDS)).toEqual({
      name: '实例二',
      hueSeed: 'inst-b',
      variant: 'solid',
    });
  });

  it('群名片优先于内置好友昵称（persona 带群名片时）', () => {
    const botWithCard = msgOf('receive', 'inst-a', '100001', { card: '群名片A' });
    const display = resolveSenderDisplay(botWithCard, INSTANCES, IDENTITY, BUILTIN_FRIENDS);
    expect(display.name).toBe('群名片A');
    expect(display.avatarSrc).toBe('data:image/png;base64,AAAA');
  });

  it('非 persona 接收（联系人/陌生人）：群名片优先、无头像', () => {
    const stranger = msgOf('receive', 'inst-a', '20001', { nickname: '星野', card: '星野老板' });
    expect(resolveSenderDisplay(stranger, INSTANCES, IDENTITY, BUILTIN_FRIENDS)).toEqual({ name: '星野老板' });
  });

  it('实例已删除（消息残留）：回退服务端口径不崩溃；未配置身份同样回退', () => {
    const orphan = msgOf('receive', 'inst-gone', '100001', { card: '' });
    expect(resolveSenderDisplay(orphan, [], IDENTITY, [])).toEqual({ name: 'AstrBot' });
    const noIdentity = msgOf('receive', 'inst-a', '100001');
    expect(resolveSenderDisplay(noIdentity, INSTANCES, null, BUILTIN_FRIENDS)).toEqual({ name: 'AstrBot' });
  });
});

// ---------------------------------------------------------------------------
// INC-3 v0.4.0：群会话头像 resolveGroupAvatar + 发送者级 '10000' persona 分支
// ---------------------------------------------------------------------------

const GROUPS: Group[] = [
  { instanceId: 'inst-a', groupId: '30001', name: '测试群', avatarPath: 'data:image/png;base64,GGGG' },
  { instanceId: 'inst-a', groupId: '30002', name: '无头像群' },
];

describe('resolveGroupAvatar（群会话头像，INC-3）', () => {
  it('命中：群会话返回对应群 avatarPath（contacts.avatar_file 沿袭）', () => {
    const session = sessionOf('inst-a', '30001', 'group');
    expect(resolveGroupAvatar(session, GROUPS)).toBe('data:image/png;base64,GGGG');
  });

  it('未命中：群条目存在但未设置头像 → null（调用方回落首字母占位）', () => {
    const session = sessionOf('inst-a', '30002', 'group');
    expect(resolveGroupAvatar(session, GROUPS)).toBeNull();
  });

  it('null：非群会话恒 null；群条目缺失（含实例不匹配）→ null', () => {
    // 私聊会话即使 peer 撞群号也返回 null（type 分支在前）
    expect(resolveGroupAvatar(sessionOf('inst-a', '30001', 'private'), GROUPS)).toBeNull();
    // 群不存在 / 实例不匹配 → null
    expect(resolveGroupAvatar(sessionOf('inst-a', '99999', 'group'), GROUPS)).toBeNull();
    expect(resolveGroupAvatar(sessionOf('inst-b', '30001', 'group'), GROUPS)).toBeNull();
    expect(resolveGroupAvatar(sessionOf('inst-a', '30001', 'group'), [])).toBeNull();
  });
});

describe('resolveGroupMemberCount（聊天窗头部群人数解析，2026-12-21）', () => {
  const COUNTED_GROUPS: Group[] = [
    { instanceId: 'inst-a', groupId: '30001', name: '测试群', memberCount: 3 },
    { instanceId: 'inst-a', groupId: '30002', name: '无人数群' },
    { instanceId: 'inst-b', groupId: '30003', name: 'B 群', memberCount: 7 },
  ];

  it('群会话按实例+群号命中：返回 memberCount（含本人口径，由服务层 listGroups 提供）', () => {
    expect(resolveGroupMemberCount(sessionOf('inst-a', '30001', 'group'), COUNTED_GROUPS)).toBe(3);
    expect(resolveGroupMemberCount(sessionOf('inst-b', '30003', 'group'), COUNTED_GROUPS)).toBe(7);
  });

  it('条目缺失/无 memberCount 返回 null；同群多实例聚合时回落任意同群号条目', () => {
    // 所属实例条目缺失但其它实例有同群号条目（聚合场景）→ 回退取该条目
    expect(resolveGroupMemberCount(sessionOf('inst-b', '30001', 'group'), COUNTED_GROUPS)).toBe(3);
    // 条目存在但 memberCount 未提供 → null
    expect(resolveGroupMemberCount(sessionOf('inst-a', '30002', 'group'), COUNTED_GROUPS)).toBeNull();
    // 群不存在 → null
    expect(resolveGroupMemberCount(sessionOf('inst-a', '99999', 'group'), COUNTED_GROUPS)).toBeNull();
    expect(resolveGroupMemberCount(sessionOf('inst-a', '30001', 'group'), [])).toBeNull();
  });

  it('非群会话恒 null（私聊 peer 撞群号也不返回）', () => {
    expect(resolveGroupMemberCount(sessionOf('inst-a', '30001', 'private'), COUNTED_GROUPS)).toBeNull();
  });
});

describe("resolveSenderDisplay '10000' 群内 bot 分支（INC-3 + V8）", () => {
  // send_group_msg 入账口径：本地 sender 恒为 persona 展示条目 {userId:'10000', nickname:'AstrBot'}
  const botMsg = (instanceId: string, sender: Partial<Message['sender']> = {}): Message =>
    msgOf('receive', instanceId, '10000', sender);

  it('有内置好友实例：name=内置好友昵称、avatarSrc=其头像（与联系人页同源）', () => {
    expect(resolveSenderDisplay(botMsg('inst-a'), INSTANCES, IDENTITY, BUILTIN_FRIENDS)).toEqual({
      name: '小A',
      avatarSrc: 'data:image/png;base64,AAAA',
      hueSeed: 'inst-a',
      variant: 'letters',
    });
  });

  it('无头像内置好友：name=内置好友昵称、无 avatarSrc 键、纯色占位', () => {
    const display = resolveSenderDisplay(botMsg('inst-b'), INSTANCES, IDENTITY, BUILTIN_FRIENDS);
    expect(display).toEqual({ name: '实例二', hueSeed: 'inst-b', variant: 'solid' });
    expect('avatarSrc' in display).toBe(false);
  });

  it('实例缺失回退：服务端口径不崩溃（name=sender.nickname=AstrBot，无占位键）', () => {
    expect(resolveSenderDisplay(botMsg('inst-gone'), INSTANCES, IDENTITY, BUILTIN_FRIENDS)).toEqual({
      name: 'AstrBot',
    });
    expect(resolveSenderDisplay(botMsg('inst-gone'), [], IDENTITY, [])).toEqual({ name: 'AstrBot' });
  });

  it('群名片优先于内置好友昵称（card 有值时）', () => {
    const display = resolveSenderDisplay(botMsg('inst-a', { card: '机器人名片' }), INSTANCES, IDENTITY, BUILTIN_FRIENDS);
    expect(display.name).toBe('机器人名片');
    expect(display.avatarSrc).toBe('data:image/png;base64,AAAA'); // 头像仍跟内置好友
  });

  it('与 identity 恒等式分支互斥：sender 10000 走本分支，sender=身份账号仍走 persona 分支，成员消息不受影响', () => {
    // identity 恒等式分支（sender.userId ≡ 身份账号 100001）同样读内置好友记录
    const persona = msgOf('receive', 'inst-a', '100001');
    expect(resolveSenderDisplay(persona, INSTANCES, IDENTITY, BUILTIN_FRIENDS)).toEqual({
      name: '小A',
      avatarSrc: 'data:image/png;base64,AAAA',
      hueSeed: 'inst-a',
      variant: 'letters',
    });
    // '10000' 恒不与身份账号重叠（保留值校验禁止占用）→ 即使身份已配置，10000 也走本分支
    const bot = botMsg('inst-a');
    expect(resolveSenderDisplay(bot, INSTANCES, IDENTITY, BUILTIN_FRIENDS).name).toBe('小A');
    // 成员消息（联系人/陌生人）不受影响：群名片优先、无头像（既有口径）
    const member = msgOf('receive', 'inst-a', '20001', { nickname: '星野', card: '星野老板' });
    expect(resolveSenderDisplay(member, INSTANCES, IDENTITY, BUILTIN_FRIENDS)).toEqual({ name: '星野老板' });
  });

  it('发送方向（自己）不受本分支影响：direction=send 优先级最高', () => {
    const self = msgOf('send', 'inst-a', '10000', { nickname: '' });
    expect(resolveSenderDisplay(self, INSTANCES, IDENTITY, BUILTIN_FRIENDS)).toEqual({
      name: '我',
      avatarSrc: 'data:image/png;base64,BBBB', // 身份头像（非实例头像）
    });
  });
});

describe('localizePreview（会话预览占位符展示本地化）', () => {
  it('en：已知占位符替换为英文，真实消息内容不翻译', () => {
    useLocaleStore.setState({ mode: 'en', locale: 'en' });
    expect(localizePreview('你好[图片][语音][表情][未知消息][合并转发]', t)).toBe(
      '你好[Image][Voice][Emoji][Unknown message][Forwarded chat]',
    );
  });

  it('zh-TW：占位符替换为繁体', () => {
    useLocaleStore.setState({ mode: 'zh-TW', locale: 'zh-TW' });
    expect(localizePreview('[未知消息][图片]', t)).toBe('[未知訊息][圖片]');
  });

  it('zh-CN 与空文本：保持原样（落库口径不变）', () => {
    expect(localizePreview('[未知消息][表情][图片]', t)).toBe('[未知消息][表情][图片]');
    expect(localizePreview('', t)).toBe('');
  });

  it('带 id 的表情占位符按语言插值，夹在文本中也不误伤其它内容', () => {
    useLocaleStore.setState({ mode: 'en', locale: 'en' });
    expect(localizePreview('[表情:178]', t)).toBe('[Emoji: 178]');
    expect(localizePreview('普通[图片]文字', t)).toBe('普通[Image]文字');
  });
});
