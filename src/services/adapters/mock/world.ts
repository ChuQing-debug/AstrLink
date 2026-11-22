/**
 * MockWorld：MockBot 假 AstrBot 实例的全部内存态（2 好友、1 群 3 成员、3 会话、种子历史消息）。
 * 全内存、重启即空（ARCH D4）；不引用任何 Tauri API。
 */
import type { Contact, Group, GroupMember, InstanceConfig, Message, Session, VirtualIdentity } from '@/types';
import { newLocalId, nowUnixSec, segmentsToPlainText } from '@/services/utils';

/** 消息 ID 计数起点（本地自增字符串，从 "1000001" 起） */
export const MESSAGE_ID_START = 1000001;

/** Mock 实例 id（单实例假世界） */
export const MOCK_INSTANCE_ID = 'inst-mock-1';

/** 好友/成员 账号 ID（与虚拟身份区分开的假人） */
export const MOCK_FRIEND_A = '20001';
export const MOCK_FRIEND_B = '20002';
export const MOCK_GROUP_ID = '30001';

/** Mock 内存世界 */
export interface MockWorld {
  /** 全部实例配置（多实例并存；种子数据/演示联系人挂在 MOCK_INSTANCE_ID 名下） */
  instances: InstanceConfig[];
  /** 当前生效实例配置（mock 连接服务单连接世界：connect 时被传入配置覆盖） */
  instance: InstanceConfig;
  /** 虚拟身份（可被向导保存覆盖） */
  identity: VirtualIdentity;
  /** 好友列表 */
  friends: Contact[];
  /** 群列表 */
  groups: Group[];
  /** 群成员列表 */
  members: GroupMember[];
  /** 会话表：sessionId → Session */
  sessions: Map<string, Session>;
  /** 消息表：sessionId → 按时间升序的消息数组 */
  messages: Map<string, Message[]>;
  /** message_id 计数器（AstrLink ID 空间，从 1000001 起自增） */
  messageIdSeq: number;
  /** 假 bot 回复话术轮换游标 */
  replyCursor: number;
}

/** 构造 Mock 内存世界（含种子数据） */
export function createMockWorld(): MockWorld {
  const instance: InstanceConfig = {
    id: MOCK_INSTANCE_ID,
    name: 'MockBot 本地实例',
    // 示例地址非真实凭据；mock 不使用任何 access_token
    wsUrl: 'ws://127.0.0.1:6199/ws',
    heartbeatIntervalSec: 15,
    enabled: true,
  };
  const identity: VirtualIdentity = { qqNumber: '10001', nickname: 'AstrLink 用户' };

  const friends: Contact[] = [
    { instanceId: MOCK_INSTANCE_ID, userId: MOCK_FRIEND_A, nickname: '星野', remark: '' },
    { instanceId: MOCK_INSTANCE_ID, userId: MOCK_FRIEND_B, nickname: '白露', remark: '' },
  ];

  const groups: Group[] = [
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, name: 'AstrLink 测试群', memberCount: 3, maxMemberCount: 500 },
  ];

  const members: GroupMember[] = [
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, userId: identity.qqNumber, nickname: identity.nickname, card: '群主本尊', role: 'member' },
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, userId: MOCK_FRIEND_A, nickname: '星野', card: '星野老板', role: 'owner' },
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, userId: MOCK_FRIEND_B, nickname: '白露', card: '', role: 'admin' },
  ];

  const world: MockWorld = {
    instances: [instance],
    instance,
    identity,
    friends,
    groups,
    members,
    sessions: new Map(),
    messages: new Map(),
    messageIdSeq: MESSAGE_ID_START,
    replyCursor: 0,
  };

  seedSessions(world);
  return world;
}

/** 预置 3 个会话与少量历史消息，保证未连接时 UI 也有数据可渲染 */
function seedSessions(world: MockWorld): void {
  const now = nowUnixSec();
  const mkSession = (type: Session['type'], peerId: string, title: string): Session => ({
    // 与 Tauri 适配器 ensureSession 的 id 口径一致：sess-{instanceId}-{type}-{peerId}
    id: `sess-${MOCK_INSTANCE_ID}-${type}-${peerId}`,
    instanceId: MOCK_INSTANCE_ID,
    type,
    peerId,
    title,
    unread: 0,
    lastMessagePreview: '',
    updatedAt: 0,
  });

  const privateA = mkSession('private', MOCK_FRIEND_A, '星野');
  const privateB = mkSession('private', MOCK_FRIEND_B, '白露');
  const group = mkSession('group', MOCK_GROUP_ID, 'AstrLink 测试群');

  pushSeedMessage(world, privateA, 'receive', world.friends[0], [{ type: 'text', data: { text: '嗨，我是星野，MockBot 的测试好友之一。' } }], now - 600);
  pushSeedMessage(world, privateA, 'send', { userId: world.identity.qqNumber, nickname: world.identity.nickname }, [{ type: 'text', data: { text: '你好呀，这里是 AstrLink mock 环境。' } }], now - 590);
  pushSeedMessage(world, privateB, 'receive', world.friends[1], [{ type: 'text', data: { text: '（白露打了个招呼）' } }], now - 3000);
  pushSeedMessage(world, group, 'receive', { userId: MOCK_FRIEND_A, nickname: '星野', card: '星野老板' }, [{ type: 'text', data: { text: '大家好，群聊测试开始。' } }], now - 120);

  for (const s of [privateA, privateB, group]) {
    world.sessions.set(s.id, s);
    if (!world.messages.has(s.id)) world.messages.set(s.id, []);
  }
}

/** 写入一条种子消息并同步会话预览（不走 outbox 逻辑） */
function pushSeedMessage(
  world: MockWorld,
  session: Session,
  direction: Message['direction'],
  sender: { userId: string; nickname: string; card?: string },
  segments: Message['segments'],
  time: number,
): void {
  const msg: Message = {
    localId: newLocalId(),
    messageId: nextMessageId(world),
    instanceId: MOCK_INSTANCE_ID,
    sessionId: session.id,
    direction,
    sender,
    segments,
    status: 'sent',
    time,
  };
  const list = world.messages.get(session.id) ?? [];
  list.push(msg);
  world.messages.set(session.id, list);
  session.lastMessagePreview = segmentsToPlainText(segments);
  session.updatedAt = time;
}

/** 从计数器取下一个 message_id（string，int64 精度） */
export function nextMessageId(world: MockWorld): string {
  const id = String(world.messageIdSeq);
  world.messageIdSeq += 1;
  return id;
}
