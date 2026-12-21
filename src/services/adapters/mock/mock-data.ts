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
        // V8：内置实例好友（origin='instance'）为实例绑定条目，不计入用户联系人统计
        contactCount:
          this.world.friends.filter((f) => f.origin !== 'instance').length + this.world.strangers.length,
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
    // V8：内置实例好友行保留（好友列表恒绑定实例名单），仅清手动好友/群/陌生人/群成员
    this.world.friends = this.world.friends.filter((f) => f.origin === 'instance');
    this.world.strangers = [];
    this.world.groups = [];
    this.world.members = [];
    // 操作持久化：清联系人数据一并清删除/解散墓碑（清空后再自动登记的行为回到默认）
    this.world.tombstones.clear();
  }

  async resetApp(): Promise<void> {
    await this.clearChatHistory();
    await this.clearContacts();
    // clearContacts 保留内置实例好友（绑定条目）；重置应用连实例一起删除，故内置行一并清空
    this.world.friends = [];
    this.world.instances = [];
    // 当前生效实例置空占位（重置后无实例入口；再次保存/连接时由服务层覆盖）
    this.world.instance = { id: '', name: '', wsUrl: '', heartbeatIntervalSec: 15, enabled: false };
    this.world.identity = null;
    this.world.messageIdSeq = MESSAGE_ID_START;
    this.world.replyCursor = 0;
  }

  async close(): Promise<void> {
    // mock 无持久化连接
  }
}
