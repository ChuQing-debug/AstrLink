/**
 * 联系人页右键菜单纯逻辑单测：
 * - isFriendDeletable：内置实例好友（origin='instance'）不可删，手动好友/陌生人可删；
 * - isGroupDissolvable：镜像群（mirror）不在联系人页展示亦不可解散，普通群可解散。
 */
import { describe, expect, it } from 'vitest';

import { isFriendDeletable, isGroupDissolvable } from '@/lib/contact-context-menu';

describe('isFriendDeletable（好友行右键「删除好友」可用性）', () => {
  it('内置实例好友不可删除', () => {
    expect(isFriendDeletable({ origin: 'instance' })).toBe(false);
  });

  it('手动好友与陌生人可删除', () => {
    expect(isFriendDeletable({})).toBe(true);
    expect(isFriendDeletable({ origin: 'manual' })).toBe(true);
  });
});

describe('isGroupDissolvable（群行右键「解散群聊」可用性）', () => {
  it('镜像群不可解散', () => {
    expect(isGroupDissolvable({ mirror: true })).toBe(false);
  });

  it('普通群可解散', () => {
    expect(isGroupDissolvable({})).toBe(true);
    expect(isGroupDissolvable({ mirror: false })).toBe(true);
  });
});
