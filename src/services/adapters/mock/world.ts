/**
 * MockWorld：MockBot 假 AstrBot 实例的全部内存态（2 实例、每实例一条内置好友 + 2 手动好友、
 * 2 群——其中 1 群仅 1 名（非本人）成员、4 会话、种子历史消息。
 * 全内存、重启即空（ARCH D4）；不引用任何 Tauri API。
 */
import type { Contact, Group, GroupMember, InstanceConfig, Message, Session, VirtualIdentity } from '@/types';
import { instanceFriendId } from '@/services/contacts';
import { newLocalId, nowUnixSec, segmentsToPlainText } from '@/services/utils';
import { base64Encode } from '@/lib/media-sniff';
import { wrapPcm16leAsWav } from '@/lib/wav';

/** 消息 ID 计数起点（本地自增字符串，从 "1000001" 起） */
export const MESSAGE_ID_START = 1000001;

/** Mock 实例 id（单实例假世界） */
export const MOCK_INSTANCE_ID = 'inst-mock-1';

/** 演示第二实例 id（聚合列表多实例展示用：来源徽标 + 自定义头像） */
export const MOCK_INSTANCE_B_ID = 'inst-mock-2';

/** 演示第二实例头像（本地 PNG 静态资源路径，避免内联 SVG dataURL） */
export const MOCK_INSTANCE_B_AVATAR = '/logo.png';

/** 好友/成员 账号 ID（与虚拟身份区分开的假人） */
export const MOCK_FRIEND_A = '20001';
export const MOCK_FRIEND_B = '20002';
export const MOCK_GROUP_ID = '30001';
/** 演示用单人小群（仅 1 名成员，不含本人成员数=1 低于显示门控阈值，INC-3 v0.4.0） */
export const MOCK_GROUP_TINY_ID = '30002';

/** 种子虚拟身份账号 ID（重置应用后 mock 连接侧兜底用，仅开发环境边界） */
export const MOCK_SELF_ID = '10001';

/** 种子演示图片：极小 1×1 PON（68/69 字节，魔数嗅探 PNG） */
export const MOCK_DEMO_IMAGE_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

/** 失败源演示图片地址（mock 恒失败且 retryable=true；重试仍失败） */
export const MOCK_BROKEN_IMAGE_URL = 'https://mock.invalid/broken.png';

/** flaky 演示图片地址：mock 首次失败、重试成功返回一张小 PNG base64 */
export const MOCK_FLAKY_IMAGE_URL = 'https://mock.astrlink.local/flaky.png';

let cachedDemoWavBase64: string | null = null;

/** 自备小生成函数：约 0.2s 8kHz 16bit 单声道静音 WAV → base64 */
function demoWavBase64(): string {
  if (cachedDemoWavBase64) return cachedDemoWavBase64;
  const frames = 1600; // 8kHz × 0.2s
  const pcm: number[] = [];
  for (let i = 0; i < frames * 2; i += 1) pcm.push(0);
  cachedDemoWavBase64 = base64Encode(wrapPcm16leAsWav(pcm, 8000));
  return cachedDemoWavBase64;
}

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
  /**
   * 删除/解散墓碑（操作持久化，2026-12-21）：键 `friend:<instanceId>:<remoteId>` /
   * `group:<instanceId>:<groupId>`。删除好友/解散群聊后记录；自动登记（upsertStranger）
   * 与镜像群重建跳过被删对象；用户显式重建同名条目时清除（与 Tauri 适配器同语义）。
   */
  tombstones: Set<string>;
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

  // V9：每个实例一条内置好友行（origin='instance'），userId = 本实例机器人派生 ID
  // （与连接层 wire self_id 同源——多实例不再共用 persona 保留值 10000，可互相区分）；
  // 种子数据显式落 origin，与 Tauri contacts 库行口径一致（listFriends 不再头部合成）
  const friends: Contact[] = [
    {
      instanceId: MOCK_INSTANCE_ID,
      userId: instanceFriendId(MOCK_INSTANCE_ID, identity.qqNumber),
      nickname: 'MockBot 本地实例',
      remark: '',
      kind: 'friend',
      origin: 'instance',
    },
    {
      instanceId: MOCK_INSTANCE_B_ID,
      userId: instanceFriendId(MOCK_INSTANCE_B_ID, identity.qqNumber),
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
    // 单人小群（不含本人的成员数=1）：2026-12-14 起此类群在消息列表可见（门控由 >1 放宽为 ≥1），
    // 但种子态无群会话故不占位；加成员后 ensure 会话即入列（INC-3 D1 用例）
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_TINY_ID, name: 'AstrLink 单人小群', memberCount: 1, maxMemberCount: 500 },
  ];

  const members: GroupMember[] = [
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, userId: identity.qqNumber, nickname: identity.nickname, card: '群主本尊', role: 'member' },
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, userId: MOCK_FRIEND_A, nickname: '星野', card: '星野老板', role: 'owner' },
    { instanceId: MOCK_INSTANCE_ID, groupId: MOCK_GROUP_ID, userId: MOCK_FRIEND_B, nickname: '白露', card: '', role: 'admin' },
    // 单人小群唯一成员（非本人）：nonSelfMemberCount=1；种子态不建会话（加成员后由服务层 ensure）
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
    tombstones: new Set(),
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

  const firstSeed = pushSeedMessage(world, privateA, 'receive', world.friends[0], [{ type: 'text', data: { text: '嗨，我是星野，MockBot 的测试好友之一。' } }], now - 600);
  pushSeedMessage(world, privateA, 'send', { userId: identity.qqNumber, nickname: identity.nickname }, [{ type: 'text', data: { text: '你好呀，这里是 AstrLink mock 环境。' } }], now - 590);
  pushSeedMessage(world, privateB, 'receive', world.friends[1], [{ type: 'text', data: { text: '（白露打了个招呼）' } }], now - 3000);
  pushSeedMessage(world, group, 'receive', { userId: MOCK_FRIEND_A, nickname: '星野', card: '星野老板' }, [{ type: 'text', data: { text: '大家好，群聊测试开始。' } }], now - 120);
  pushSeedMessage(world, personaB, 'receive', { userId: identity.qqNumber, nickname: 'AstrBot' }, [{ type: 'text', data: { text: '你好，我是 2 号 MockBot——聚合列表与消息头像演示用。' } }], now - 90, MOCK_INSTANCE_B_ID);
  // M2 种子演示：bot 发来的图片（1×1 PON）与 WAV 静音语音 + 一条带 reply 段的种子消息（引用既有消息）
  pushSeedMessage(
    world,
    privateA,
    'receive',
    world.friends[0],
    [{ type: 'image', data: { file: `base64://${MOCK_DEMO_IMAGE_BASE64}`, fileName: 'demo-1x1.png' } }],
    now - 580,
  );
  pushSeedMessage(
    world,
    privateA,
    'receive',
    world.friends[0],
    [{ type: 'record', data: { file: `base64://${demoWavBase64()}` } }],
    now - 575,
  );
  pushSeedMessage(
    world,
    privateA,
    'receive',
    world.friends[0],
    [
      { type: 'reply', data: { id: firstSeed.messageId as string } },
      { type: 'text', data: { text: '（引用回复种子演示）' } },
    ],
    now - 570,
  );
  // 图片查看器 UI 批演示种子：一条消息 2 张图（多图计数/切换）+ 坏源失败 + flaky 重试成功源
  pushSeedMessage(
    world,
    privateA,
    'receive',
    world.friends[0],
    [
      { type: 'image', data: { file: `base64://${MOCK_DEMO_IMAGE_BASE64}`, fileName: 'demo-multi-1.png' } },
      { type: 'image', data: { file: `base64://${MOCK_DEMO_IMAGE_BASE64}`, fileName: 'demo-multi-2.png' } },
    ],
    now - 565,
  );
  pushSeedMessage(
    world,
    privateA,
    'receive',
    world.friends[0],
    [{ type: 'image', data: { file: MOCK_BROKEN_IMAGE_URL, fileName: 'broken.png' } }],
    now - 560,
  );
  pushSeedMessage(
    world,
    privateA,
    'receive',
    world.friends[0],
    [{ type: 'image', data: { file: MOCK_FLAKY_IMAGE_URL, fileName: 'flaky.png' } }],
    now - 555,
  );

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
): Message {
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
  return msg;
}

/** 从计数器取下一个 message_id（string，int64 精度） */
export function nextMessageId(world: MockWorld): string {
  const id = String(world.messageIdSeq);
  world.messageIdSeq += 1;
  return id;
}
