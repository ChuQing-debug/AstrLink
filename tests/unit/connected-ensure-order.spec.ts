/**
 * INC-3 D2 回归（黑盒验收缺陷）：连接后自动 ensure 的 persona 主会话必须先于 connected 广播落库。
 *
 * 背景：stores/index.ts 的 mergeSessionsOnConnected 在 connected 状态广播瞬间按实例拉取会话镜像；
 * 若 ensure 在广播之后执行，首连（或已有会话的既有实例重连）镜像缺 persona 主会话——复查条件
 * （实例完全无会话）不成立，UI 不会补拉。
 *
 * 本文件直接锚定两侧适配器的时序：在 connected 状态回调内同步发起"会话快照查询"（Mock 为内存
 * 拷贝、Tauri 为内存 SQLite 同步执行），断言快照已包含 persona 主会话；并补一条 store 接线
 * 用例（mock 单例 + initStores）验证镜像即时可见。本文件属 D1/D2 修复的直接相关用例（豁免范围内
 * 新增），不改动既有断言。
 */
import { describe, expect, it } from 'vitest';

import { createMockServices } from '@/services/adapters/mock';
import { MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';
import { createTauriServices } from '@/services/adapters/tauri';
import { getServices } from '@/services';
import { initStores } from '@/stores';
import { useSessionStore } from '@/stores/sessionStore';
import type { InstanceConfig, Session } from '@/types';

import { FakeServer, makeSqliteDriver, until } from '../helpers/fake-server';

/** mock 世界种子虚拟身份账号（persona 主会话 peer） */
const MOCK_SELF_ID = '10001';

describe('D2（Mock）：connected 广播瞬间 persona 主会话已落库', () => {
  it('状态回调内拉取的会话快照已含主会话（type=private，peer=selfId，title=AstrBot）', async () => {
    const mock = createMockServices();
    const cfg = (await mock.instance.list()).find((c) => c.id === MOCK_INSTANCE_ID)!;
    // 每个 connected 广播回调内同步拉取快照（listSessions 在首次 await 前同步拷贝内存世界）
    const snapshots: Session[][] = [];
    const unsub = mock.connection.subscribeState((s) => {
      if (s.status === 'connected') {
        void mock.session.listSessions(cfg.id).then((list) => snapshots.push(list));
      }
    });
    try {
      await mock.connection.connect(cfg);
      await new Promise((resolve) => setTimeout(resolve, 0)); // 快照 .then 落地
      expect(snapshots).toHaveLength(1);
      const persona = snapshots[0].filter((s) => s.type === 'private' && s.peerId === MOCK_SELF_ID);
      expect(persona).toHaveLength(1);
      expect(persona[0].title).toBe('AstrBot');
    } finally {
      unsub();
      mock.connection.disconnect();
    }
  });
});

describe('D2（Tauri）：connected 广播瞬间 persona 主会话已落库', () => {
  it('状态回调内发起的会话查询已命中主会话行（共 1 行）', async () => {
    const driver = makeSqliteDriver();
    const server = new FakeServer();
    const services = createTauriServices({ wsFactory: server.makeFactory(), db: driver });
    const cfg: InstanceConfig = {
      id: 'inst-d2',
      name: 'D2 时序实例',
      wsUrl: 'ws://127.0.0.1:6199/ws',
      heartbeatIntervalSec: 15,
      enabled: true,
    };
    await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: 'D2 QA' });
    await services.instance.save(cfg);

    // 在 connected 回调内同步发起查询：内存驱动的 async 体同步执行 SQL → 结果即广播时刻库状态
    const rowCounts: number[] = [];
    const unsub = services.connection.subscribeState((s) => {
      if (s.status === 'connected') {
        void driver
          .select<{ n: number }>(
            "SELECT COUNT(*) AS n FROM sessions WHERE instance_id = $1 AND type = 'private' AND peer_id = $2",
            [cfg.id, '100001'],
          )
          .then((rows) => rowCounts.push(Number(rows[0].n)));
      }
    });
    try {
      await services.connection.connect(cfg);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(rowCounts).toHaveLength(1);
      expect(rowCounts[0]).toBe(1);
    } finally {
      unsub();
      services.connection.disconnect();
    }
  });
});

describe('D2（Mock + store 接线）：连接后 persona 主会话即时进入聚合镜像', () => {
  it('seed 实例已有会话（复查条件不触发）时，connected 后镜像仍含 persona 主会话', async () => {
    initStores();
    const services = getServices();
    const cfg = (await services.instance.list()).find((c) => c.id === MOCK_INSTANCE_ID)!;
    try {
      await services.connection.connect(cfg);
      // mergeSessionsOnConnected 在 connected 广播时启动；修复后首跳拉取即命中（无需 200ms 复查）
      await until(
        () =>
          useSessionStore
            .getState()
            .sessions.some((s) => s.instanceId === cfg.id && s.type === 'private' && s.peerId === MOCK_SELF_ID),
        1000,
        '镜像 persona 主会话',
      );
      const persona = useSessionStore
        .getState()
        .sessions.find((s) => s.instanceId === cfg.id && s.type === 'private' && s.peerId === MOCK_SELF_ID)!;
      expect(persona.title).toBe('AstrBot');
    } finally {
      services.connection.disconnect();
    }
  });
});
