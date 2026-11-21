/**
 * TauriContactService：好友/群/群成员查询与虚拟身份读写（IContactService 真实实现）。
 *
 * M1 语义（对齐 Mock/任务书）：
 * - 好友/群列表落 contacts 表（向导与后续 M3 虚拟成员体系写入；M1 仅支持查询缓存）；
 * - 虚拟身份全局单行（virtual_identity.id=1），upsert 覆盖式更新；
 * - 群成员列表 M3 实现（contacts 表 M1 无 groupId 维度），恒返回空数组。
 *
 * 安全铁律：全部 SQL 使用 $N 占位符参数绑定，无任何字符串拼接用户数据。
 */

import type { IContactService } from '@/services/contacts';
import type { Contact, Group, GroupMember, VirtualIdentity } from '@/types';
import { nowUnixSec } from '@/services/utils';
import type { SqlDriver } from './db';

/** contacts 表行 */
interface ContactRow {
  instance_id: string;
  remote_id: string;
  kind: string;
  name: string;
  remark: string;
  avatar_file: string | null;
}

/** virtual_identity 表行 */
interface IdentityRow {
  qq_number: string;
  nickname: string;
  avatar_path: string | null;
}

export class TauriContactService implements IContactService {
  private readonly db: Promise<SqlDriver>;

  constructor(db: Promise<SqlDriver>) {
    this.db = db;
  }

  async listFriends(instanceId: string): Promise<Contact[]> {
    const db = await this.db;
    const rows = await db.select<ContactRow>(
      "SELECT * FROM contacts WHERE instance_id = $1 AND kind = 'friend' ORDER BY remote_id ASC",
      [instanceId],
    );
    return rows.map((row) => ({
      instanceId: row.instance_id,
      userId: row.remote_id,
      nickname: row.name,
      remark: row.remark,
      ...(row.avatar_file ? { avatarPath: row.avatar_file } : {}),
    }));
  }

  async listGroups(instanceId: string): Promise<Group[]> {
    const db = await this.db;
    const rows = await db.select<ContactRow>(
      "SELECT * FROM contacts WHERE instance_id = $1 AND kind = 'group' ORDER BY remote_id ASC",
      [instanceId],
    );
    return rows.map((row) => ({ instanceId: row.instance_id, groupId: row.remote_id, name: row.name }));
  }

  async listGroupMembers(_instanceId: string, _groupId: string): Promise<GroupMember[]> {
    // 虚拟成员体系与一致性在 M3 实现（contacts 表按 kind 划分不含 groupId 维度，届时迁移扩展）
    return [];
  }

  async getVirtualIdentity(): Promise<VirtualIdentity | null> {
    const db = await this.db;
    const rows = await db.select<IdentityRow>('SELECT qq_number, nickname, avatar_path FROM virtual_identity WHERE id = 1');
    const row = rows[0];
    if (!row) return null;
    return {
      qqNumber: row.qq_number,
      nickname: row.nickname,
      ...(row.avatar_path ? { avatarPath: row.avatar_path } : {}),
    };
  }

  async saveVirtualIdentity(identity: VirtualIdentity): Promise<void> {
    const db = await this.db;
    await db.execute(
      `INSERT INTO virtual_identity (id, qq_number, nickname, avatar_path, updated_at)
       VALUES (1, $1, $2, $3, $4)
       ON CONFLICT(id) DO UPDATE SET qq_number = excluded.qq_number, nickname = excluded.nickname,
         avatar_path = excluded.avatar_path, updated_at = excluded.updated_at`,
      [identity.qqNumber, identity.nickname, identity.avatarPath ?? null, nowUnixSec()],
    );
  }
}
