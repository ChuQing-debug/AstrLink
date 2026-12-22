/**
 * Mock 适配器装配工厂：返回聚合 Services（含 mock 扩展方法：连接抖动、兜底留痕查询）。
 * 全内存实现，浏览器可独立运行，不引用任何 Tauri API（ARCH D4）。
 */
import type { Services } from '@/services';
import { MockConnectionService } from './mock-connection';
import { MockContactService } from './mock-contacts';
import { MockDataService } from './mock-data';
import { MockDynamicService } from './dynamic';
import { MockInstanceService } from './mock-instance';
import { MockMediaService } from './mock-media';
import { MockSessionService } from './mock-session';
import { MockUpdateService } from './mock-update';
import { createMockWorld, MOCK_INSTANCE_ID } from './world';

/** Mock 聚合服务：在 Services 契约之上暴露 mock 专属调试/演示方法 */
export interface MockServices extends Services {
  connection: MockConnectionService;
  session: MockSessionService;
  contacts: MockContactService;
  instance: MockInstanceService;
  media: MockMediaService;
  data: MockDataService;
  update: MockUpdateService;
  dynamic: MockDynamicService;
}

/** 装配 Mock 服务全集（各适配器共享同一个 MockWorld 内存世界） */
export function createMockServices(): MockServices {
  const world = createMockWorld();
  const session = new MockSessionService(world);
  // 联系人服务注入会话服务（M3a：好友 upsert → 私聊会话 ensure 与标题联动，操作 world.sessions）
  const contacts = new MockContactService(world, session);
  const instance = new MockInstanceService(world);
  const connection = new MockConnectionService(world, session, contacts);
  const media = new MockMediaService();
  const data = new MockDataService(world);
  const update = new MockUpdateService();
  const dynamic = new MockDynamicService(world);

  // 出站消息接线：发送方向 appendMessage → 连接服务触发假 bot 回复
  session.setOutboxListener((msg) => connection.handleLocalSend(msg));

  return { connection, session, contacts, instance, media, data, update, dynamic };
}

/** Mock 实例 id（演示/前端快捷取用） */
export { MOCK_INSTANCE_ID };
