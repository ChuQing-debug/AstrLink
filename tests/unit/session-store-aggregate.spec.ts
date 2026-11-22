/**
 * sessionStore 聚合多实例回归（Bug B 防串扰 + 聚合视图）：
 * - loadSessions() 无参 = 全实例聚合；
 * - loadSessions(instanceId) = 仅合并该实例条目，其余实例原样保留；
 * - ingestEvent：本地列表缺失的会话按实例合并刷新，绝不挤掉其他实例的条目（串实例回归）；
 * - ingestEvent：已在列表中的会话正常累加未读（非 fromDb 路径）。
 * 走 mock 适配器（vitest 无 Tauri 运行时，resolveMode 自动落 mock）。
 * 注意：MockWorld 是进程级单例（跨测试用例持久），故每个用例使用独立实例 id 与唯一 peer，
 * 断言一律按实例 id 作用域化，不依赖全局会话总数。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { useInstanceStore } from '@/stores/instanceStore';
import { useSessionStore } from '@/stores/sessionStore';
import { getServices } from '@/services';
import { MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';
import type { InstanceConfig, OneBotEvent } from '@/types';

/** 用例内自增实例序号（保证每用例独立实例 id） */
let caseSeq = 0;

/** 构造私聊消息事件（AstrBot 回包形态：user_id=虚拟身份账号即 AstrBot 会话） */
function privateMessageEvent(userId: string, text: string): OneBotEvent {
  return {
    postType: 'message',
    messageType: 'private',
    subType: 'friend',
    selfId: '10001',
    time: Math.floor(Date.now() / 1000),
    messageId: `msg-${Math.random().toString(36).slice(2)}`,
    userId,
    message: [{ type: 'text', data: { text } }],
    sender: { userId, nickname: 'AstrBot' },
  };
}

/** 等待 ingestEvent 内部异步编排完成 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

/** 为用例入库一个独立实例（经 store.save，保证 instances 列表同步）；
 * MockWorld 为进程级单例，端口随用例序号递增，避免触发"同地址+端口判重" */
async function makeInstance(): Promise<string> {
  caseSeq += 1;
  const id = `inst-store-t${caseSeq}`;
  const cfg: InstanceConfig = {
    id,
    name: id,
    wsUrl: `ws://127.0.0.1:${6200 + caseSeq}/ws`,
    heartbeatIntervalSec: 15,
    enabled: true,
  };
  await useInstanceStore.getState().save(cfg);
  return id;
}

async function resetStores(): Promise<void> {
  useInstanceStore.setState({ instances: [], activeInstanceId: null, loaded: false });
  useSessionStore.setState({
    sessions: [],
    loaded: false,
    messagesBySession: {},
    activeSessionId: null,
    loadingMore: {},
  });
  useInstanceStore.getState().load();
  await useSessionStore.getState().loadSessions();
}

beforeEach(async () => {
  await resetStores();
});

describe('sessionStore 聚合多实例', () => {
  it('loadSessions() 聚合全部实例会话（种子实例 3 条 + 新实例 AstrBot 会话）', async () => {
    const instId = await makeInstance();
    getServices().session.ensureSession(instId, 'private', '10001', 'AstrBot');

    await useSessionStore.getState().loadSessions();
    const sessions = useSessionStore.getState().sessions;
    expect(sessions.filter((s) => s.instanceId === MOCK_INSTANCE_ID)).toHaveLength(3);
    expect(sessions.filter((s) => s.instanceId === instId)).toHaveLength(1);
  });

  it('loadSessions(instanceId) 仅合并该实例，其余实例条目原样保留（引用不变）', async () => {
    const instId = await makeInstance();
    getServices().session.ensureSession(instId, 'private', '10001', 'AstrBot');
    await useSessionStore.getState().loadSessions();
    const before = useSessionStore.getState().sessions;

    getServices().session.ensureSession(instId, 'private', '20001', '星野');
    await useSessionStore.getState().loadSessions(instId);

    const after = useSessionStore.getState().sessions;
    expect(after.filter((s) => s.instanceId === instId)).toHaveLength(2);
    for (const prev of before.filter((s) => s.instanceId === MOCK_INSTANCE_ID)) {
      expect(after.find((s) => s.id === prev.id)).toBe(prev);
    }
  });

  it('ingestEvent：未入库实例的事件不污染列表；入库后事件按实例合并且种子条目不丢（Bug B 回归）', async () => {
    await useSessionStore.getState().loadSessions();
    const seedCount = useSessionStore.getState().sessions.filter((s) => s.instanceId === MOCK_INSTANCE_ID).length;
    expect(seedCount).toBeGreaterThan(0);

    // 未入库实例的事件：找不到会话，合并后为空，不崩、不污染
    await useSessionStore.getState().ingestEvent(privateMessageEvent('10001', '幽灵事件'), {
      instanceId: 'inst-ghost',
    });
    await settle();
    expect(useSessionStore.getState().sessions.filter((s) => s.instanceId === 'inst-ghost')).toHaveLength(0);
    expect(useSessionStore.getState().sessions.filter((s) => s.instanceId === MOCK_INSTANCE_ID)).toHaveLength(seedCount);

    // 入库后事件到达：会话进聚合列表，种子条目全部保留
    const instId = await makeInstance();
    getServices().session.ensureSession(instId, 'private', '10001', 'AstrBot');
    await useSessionStore.getState().ingestEvent(privateMessageEvent('10001', '来自新实例'), { instanceId: instId });
    await settle();

    const sessions = useSessionStore.getState().sessions;
    expect(sessions.filter((s) => s.instanceId === MOCK_INSTANCE_ID)).toHaveLength(seedCount);
    const mine = sessions.filter((s) => s.instanceId === instId);
    expect(mine).toHaveLength(1);
    expect(mine[0].peerId).toBe('10001');
    expect(mine[0].lastMessagePreview).toBe('来自新实例');
  });

  it('ingestEvent：已在列表中的私聊会话未读累加（非 fromDb 路径）', async () => {
    await useSessionStore.getState().loadSessions();
    const target = useSessionStore.getState().sessions.find(
      (s) => s.instanceId === MOCK_INSTANCE_ID && s.type === 'private',
    )!;
    const before = target.unread;

    await useSessionStore.getState().ingestEvent(privateMessageEvent(target.peerId, '你好'), {
      instanceId: MOCK_INSTANCE_ID,
    });
    await settle();

    const after = useSessionStore.getState().sessions.find((s) => s.id === target.id)!;
    expect(after.unread).toBe(before + 1);
    expect(after.lastMessagePreview).toBe('你好');
  });

  it('removeInstanceSessions：本地清理指定实例缓存，activeSessionId 归属则清空', async () => {
    const instId = await makeInstance();
    getServices().session.ensureSession(instId, 'private', '10001', 'AstrBot');
    await useSessionStore.getState().loadSessions();
    const target = useSessionStore.getState().sessions.find((s) => s.instanceId === instId)!;
    await useSessionStore.getState().openSession(target.id);
    expect(useSessionStore.getState().activeSessionId).toBe(target.id);

    useSessionStore.getState().removeInstanceSessions(instId);
    const state = useSessionStore.getState();
    expect(state.sessions.filter((s) => s.instanceId === instId)).toHaveLength(0);
    expect(state.messagesBySession[target.id]).toBeUndefined();
    expect(state.activeSessionId).toBeNull();
    // 其他实例会话不受影响
    expect(state.sessions.filter((s) => s.instanceId === MOCK_INSTANCE_ID)).toHaveLength(3);
  });
});
