/**
 * MockWorld：MockBot 假 AstrBot 实例的全部内存态（2 实例、每实例一条内置好友 + 2 手动好友、
 * 2 群——其中 1 群仅 1 名成员低于会话显示门控阈值、4 会话、种子历史消息）。
 * 全内存、重启即空（ARCH D4）；不引用任何 Tauri API。
 */
import type { Contact, Group, GroupMember, InstanceConfig, Message, Session, VirtualIdentity } from '@/types';
import { PERSONA_PEER_ID } from '@/services/contacts';
import { newLocalId, nowUnixSec, segmentsToPlainText } from '@/services/utils';

/** 消息 ID 计数起点（本地自增字符串，从 "1000001" 起） */
export const MESSAGE_ID_START = 1000001;

/** Mock 实例 id（单实例假世界） */
export const MOCK_INSTANCE_ID = 'inst-mock-1';

/** 演示第二实例 id（聚合列表多实例展示用：来源徽标 + 自定义头像） */
export const MOCK_INSTANCE_B_ID = 'inst-mock-2';

/** 演示第二实例头像（SVG dataURL，蓝底 M2，与首字母占位区分） */
export const MOCK_INSTANCE_B_AVATAR =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="14" fill="#3498db"/><text x="32" y="42" font-size="24" font-weight="bold" text-anchor="middle" fill="white" font-family="sans-serif">M2</text></svg>`,
  );

/** 好友/成员 账号 ID（与虚拟身份区分开的假人） */
export const MOCK_FRIEND_A = '20001';
export const MOCK_FRIEND_B = '20002';
export const MOCK_GROUP_ID = '30001';
/** 演示用单人小群（仅 1 名成员，不含本人成员数=1 低于显示门控阈值，INC-3 v0.4.0） */
export const MOCK_GROUP_TINY_ID = '30002';

/** 种子虚拟身份账号 ID（重置应用后 mock 连接侧兜底用，仅开发环境边界） */
export const MOCK_SELF_ID = '10001';

/** Mock 内存世界 */
export interface MockWorld {
  /** 全部实例配置（多实例并存；种子数据/演示联系人挂在 MOCK_INSTANCE_ID 名下） */
  instances: InstanceConfig[];
  /** 当前生效实例配置（mock 连接服务单连接世界：connect 时被传入配置覆盖） */
  instance: InstanceConfig;
  /** 虚拟身份（可被向导保存覆盖；重置应用后为 null，对齐首次启动未配置态） */
  identity: VirtualIdentity | null;
  /** 好友列表 */
  friends: Contact[];
  /** 陌生人列表（get_stranger_info / 未知 peer 寻址的自动登记，M3a；种子数据为空） */
  strangers: Contact[];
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
  const identity: VirtualIdentity = { qqNumber: MOCK_SELF_ID, nickname: 'AstrLink 用户' };

  // 演示第二实例（聚合列表可见多实例并存；连接目标仍走单连接世界的 world.instance）
  const instanceB: InstanceConfig = {
    id: MOCK_INSTANCE_B_ID,
    name: 'MockBot 远程实例',
    wsUrl: 'ws://127.0.0.1:6200/ws',
    heartbeatIntervalSec: 15,
    enabled: true,
    displayName: 'MockBot 2号',
    avatarPath: MOCK_INSTANCE_B_AVATAR,
  };

  // V8：每个实例一条内置好友行（origin='instance'，remote_id='10000'）——资料默认跟随实例；
  // 种子数据显式落 origin，与 Tauri contacts 库行口径一致（listFriends 不再头部合成）
  const friends: Contact[] = [
    {
      instanceId: MOCK_INSTANCE_ID,
      userId: PERSONA_PEER_ID,
      nickname: 'MockBot 本地实例',
      remark: '',
      kind: 'friend',
      origin: 'instance',
    },
    {
      instanceId: MOCK_INSTANCE_B_ID,
      userId: PERSONA_PEER_ID,
      nickname: 'MockBot 2号',
      remark: '',
      kind: 'friend',
      origin: 'instance',
      avatarPath: MOCK_INSTANCE_B_AVATAR,
    },
    { instanceId: MOCK_INSTANCE_ID, userId: MOCK_FRIEND_A, nickname: '星野', remark: '' },
    { instanceId: MOCK_INSTANCE_ID, userId: MOCK_FRIEND_B, nickname: '白露', remark: '' },
  ];

  const groups: Group[] = [
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, name: 'AstrLink 测试群', memberCount: 3, maxMemberCount: 500 },
    // 单人小群（低于显示门控阈值）：不含本人的成员数=1，前端隐藏分支验证种子（INC-3 v0.4.0）
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_TINY_ID, name: 'AstrLink 单人小群', memberCount: 1, maxMemberCount: 500 },
  ];

  const members: GroupMember[] = [
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, userId: identity.qqNumber, nickname: identity.nickname, card: '群主本尊', role: 'member' },
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, userId: MOCK_FRIEND_A, nickname: '星野', card: '星野老板', role: 'owner' },
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, userId: MOCK_FRIEND_B, nickname: '白露', card: '', role: 'admin' },
    // 单人小群唯一成员（非本人）：nonSelfMemberCount=1，不建会话（未达门控，也无历史）
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_TINY_ID, userId: MOCK_FRIEND_A, nickname: '星野', card: '', role: 'member' },
  ];

  const world: MockWorld = {
    instances: [instance, instanceB],
    instance,
    identity,
    friends,
    strangers: [],
    groups,
    members,
    sessions: new Map(),
    messages: new Map(),
    messageIdSeq: MESSAGE_ID_START,
    replyCursor: 0,
  };

  seedSessions(world, identity);
  return world;
}

/** 预置 3 个会话与少量历史消息，保证未连接时 UI 也有数据可渲染 */
function seedSessions(world: MockWorld, identity: VirtualIdentity): void {
  const now = nowUnixSec();
  const mkSession = (instanceId: string, type: Session['type'], peerId: string, title: string): Session => ({
    // 与 Tauri 适配器 ensureSession 的 id 口径一致：sess-{instanceId}-{type}-{peerId}
    id: `sess-${instanceId}-${type}-${peerId}`,
    instanceId,
    type,
    peerId,
    title,
    unread: 0,
    lastMessagePreview: '',
    updatedAt: 0,
  });

  const privateA = mkSession(MOCK_INSTANCE_ID, 'private', MOCK_FRIEND_A, '星野');
  const privateB = mkSession(MOCK_INSTANCE_ID, 'private', MOCK_FRIEND_B, '白露');
  const group = mkSession(MOCK_INSTANCE_ID, 'group', MOCK_GROUP_ID, 'AstrLink 测试群');
  // 第二实例的 AstrBot persona 会话（peer = 身份账号）：聚合列表展示来源徽标 + 实例头像
  const personaB = mkSession(MOCK_INSTANCE_B_ID, 'private', identity.qqNumber, 'AstrBot');

  pushSeedMessage(world, privateA, 'receive', world.friends[0], [{ type: 'text', data: { text: '嗨，我是星野，MockBot 的测试好友之一。' } }], now - 600);
  pushSeedMessage(world, privateA, 'send', { userId: identity.qqNumber, nickname: identity.nickname }, [{ type: 'text', data: { text: '你好呀，这里是 AstrLink mock 环境。' } }], now - 590);
  pushSeedMessage(world, privateB, 'receive', world.friends[1], [{ type: 'text', data: { text: '（白露打了个招呼）' } }], now - 3000);
  pushSeedMessage(world, group, 'receive', { userId: MOCK_FRIEND_A, nickname: '星野', card: '星野老板' }, [{ type: 'text', data: { text: '大家好，群聊测试开始。' } }], now - 120);
  pushSeedMessage(world, personaB, 'receive', { userId: identity.qqNumber, nickname: 'AstrBot' }, [{ type: 'text', data: { text: '你好，我是 2 号 MockBot——聚合列表与消息头像演示用。' } }], now - 90, MOCK_INSTANCE_B_ID);

  for (const s of [privateA, privateB, group, personaB]) {
    world.sessions.set(s.id, s);
    if (!world.messages.has(s.id)) world.messages.set(s.id, []);
  }
}

/** 写入一条种子消息并同步会话预览（不走 outbox 逻辑；instanceId 缺省为种子实例） */
function pushSeedMessage(
  world: MockWorld,
  session: Session,
  direction: Message['direction'],
  sender: { userId: string; nickname: string; card?: string },
  segments: Message['segments'],
  time: number,
  instanceId: string = MOCK_INSTANCE_ID,
): void {
  const msg: Message = {
    localId: newLocalId(),
    messageId: nextMessageId(world),
    instanceId,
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
