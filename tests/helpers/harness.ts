/**
 * 连接服务测试夹具（test-qa 所有）：假服务端 + 内存库驱动 createTauriServices 全链路。
 * 本机实例无 token（本任务无真实凭据）；虚拟身份/实例配置入库满足外键约束。
 */
import { createTauriServices, type TauriServices } from '@/services/adapters/tauri';
import type { SqlDriver } from '@/services/adapters/tauri/db';
import type { OneBotEvent } from '@/types';
import type { EventContext } from '@/services/connection';

import { FakeServer, makeSqliteDriver, parseFrames, until, type LoggedStatement } from './fake-server';

export interface Harness {
  server: FakeServer;
  services: TauriServices;
  /** 内存 SQLite 驱动（断言表行数/自查用） */
  driver: SqlDriver;
  /** SQL 留痕（内存驱动） */
  sqlLog: LoggedStatement[];
  /** onEvent 收到的契约事件（按序） */
  events: Array<{ event: OneBotEvent; ctx: EventContext }>;
  /** 帧 JSON 数组快捷读取 */
  frames(): Array<Record<string, unknown>>;
}

export interface HarnessOptions {
  instanceId?: string;
  selfId?: string;
  nickname?: string;
  heartbeatIntervalSec?: number;
  appVersion?: string;
}

/** 装配已连接的完整服务栈（identity + instance 入库 → connect → lifecycle 已上报） */
export async function makeConnectedHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const instanceId = opts.instanceId ?? 'inst-1';
  const selfId = opts.selfId ?? '100001';
  const nickname = opts.nickname ?? '测试QA用户';

  const driver = makeSqliteDriver();
  const server = new FakeServer();
  const services = createTauriServices({
    wsFactory: server.makeFactory(),
    db: driver,
    appVersion: opts.appVersion ?? '0.1.0-test',
  });

  await services.contacts.saveVirtualIdentity({ qqNumber: selfId, nickname });
  await services.instance.save({
    id: instanceId,
    name: '本地 AstrBot',
    wsUrl: 'ws://127.0.0.1:6199/ws',
    heartbeatIntervalSec: opts.heartbeatIntervalSec ?? 15,
    enabled: true,
  });

  const events: Array<{ event: OneBotEvent; ctx: EventContext }> = [];
  services.connection.onEvent((event, ctx) => events.push({ event, ctx }));

  await services.connection.connect({
    id: instanceId,
    name: '本地 AstrBot',
    wsUrl: 'ws://127.0.0.1:6199/ws',
    heartbeatIntervalSec: opts.heartbeatIntervalSec ?? 15,
    enabled: true,
  });
  await until(() => parseFrames(server.frames).some((f) => f.meta_event_type === 'lifecycle'), 3000, 'lifecycle 上报');

  return {
    server,
    services,
    driver,
    sqlLog: driver.sqlLog,
    events,
    frames: () => parseFrames(server.frames),
  };
}

/** 断开连接并停止心跳定时器（防句柄泄漏挂住进程） */
export function teardown(h: Harness): void {
  h.services.connection.disconnect();
}
