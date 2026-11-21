/**
 * IContactService：好友/群/群成员查询与虚拟身份读写。
 * 联系人数据由实现层缓存（Tauri 适配器落 contacts 表，M3 扩展群成员一致性）。
 */
import type { Contact, Group, GroupMember, VirtualIdentity } from '@/types';

/** 联系人服务接口 */
export interface IContactService {
  /** 实例的好友列表 */
  listFriends(instanceId: string): Promise<Contact[]>;
  /** 实例的群列表 */
  listGroups(instanceId: string): Promise<Group[]>;
  /** 指定群的成员列表 */
  listGroupMembers(instanceId: string, groupId: string): Promise<GroupMember[]>;
  /** 读取虚拟身份（全局唯一；从未配置时返回 null，由向导产出） */
  getVirtualIdentity(): Promise<VirtualIdentity | null>;
  /** 保存虚拟身份（向导提交；覆盖式更新） */
  saveVirtualIdentity(v: VirtualIdentity): Promise<void>;
}
