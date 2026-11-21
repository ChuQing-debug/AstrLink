/**
 * MockContactService：内存好友/群/群成员与虚拟身份（全部为假数据，重启即空）。
 */
import type { IContactService } from '@/services/contacts';
import type { Contact, Group, GroupMember, VirtualIdentity } from '@/types';
import type { MockWorld } from './world';

/** Mock 联系人服务 */
export class MockContactService implements IContactService {
  private world: MockWorld;

  constructor(world: MockWorld) {
    this.world = world;
  }

  async listFriends(instanceId: string): Promise<Contact[]> {
    return this.world.friends.filter((f) => f.instanceId === instanceId).map((f) => ({ ...f }));
  }

  async listGroups(instanceId: string): Promise<Group[]> {
    return this.world.groups.filter((g) => g.instanceId === instanceId).map((g) => ({ ...g }));
  }

  async listGroupMembers(instanceId: string, groupId: string): Promise<GroupMember[]> {
    return this.world.members
      .filter((m) => m.instanceId === instanceId && m.groupId === groupId)
      .map((m) => ({ ...m }));
  }

  async getVirtualIdentity(): Promise<VirtualIdentity | null> {
    return { ...this.world.identity };
  }

  async saveVirtualIdentity(v: VirtualIdentity): Promise<void> {
    this.world.identity = { ...v };
    // 同步群成员列表里本人的资料（mock 世界一致性）
    const self = this.world.members.find((m) => m.userId === v.qqNumber);
    if (self) {
      self.nickname = v.nickname;
      if (!self.card) self.card = v.nickname;
    }
  }
}
