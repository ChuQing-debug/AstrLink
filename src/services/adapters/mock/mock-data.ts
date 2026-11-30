/**
 * MockDataService：本地数据管理内存实现（浏览器开发/GUI 验收用）。
 * 语义与 Tauri 适配器对齐：分类清理互不影响、方法幂等、重置后回到「未配置身份、无实例」初始态；
 * mock 无媒体缓存落盘与媒体表，运行缓存统计恒为 0/清空为空操作。
 */
import type { DataStats, IDataService } from '@/services/data';
import { MESSAGE_ID_START, type MockWorld } from './world';

/** Mock 数据管理服务 */
export class MockDataService implements IDataService {
  private readonly world: MockWorld;

  constructor(world: MockWorld) {
    this.world = world;
  }

  async getStats(): Promise<DataStats> {
    let messageCount = 0;
    for (const list of this.world.messages.values()) messageCount += list.length;
    return {
      cache: { entryCount: 0, sizeBytes: 0 },
      chat: { messageCount, sessionCount: this.world.sessions.size },
      contacts: {
        contactCount: this.world.friends.length + this.world.strangers.length,
        groupCount: this.world.groups.length,
        memberCount: this.world.members.length,
      },
    };
  }

  async clearCache(): Promise<void> {
    // mock 无媒体缓存表/落盘文件：与真实适配器同语义的空操作
  }

  async clearChatHistory(): Promise<void> {
    this.world.sessions.clear();
    this.world.messages.clear();
  }

  async clearContacts(): Promise<void> {
    this.world.friends = [];
    this.world.strangers = [];
    this.world.groups = [];
    this.world.members = [];
  }

  async resetApp(): Promise<void> {
    await this.clearChatHistory();
    await this.clearContacts();
    this.world.instances = [];
    // 当前生效实例置空占位（重置后无实例入口；再次保存/连接时由服务层覆盖）
    this.world.instance = { id: '', name: '', wsUrl: '', heartbeatIntervalSec: 15, enabled: false };
    this.world.identity = null;
    this.world.messageIdSeq = MESSAGE_ID_START;
    this.world.replyCursor = 0;
  }
}
