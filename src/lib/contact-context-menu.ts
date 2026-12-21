/**
 * 联系人页右键菜单纯逻辑（不依赖 DOM / Tauri，单测直测）：
 * - isFriendDeletable：好友/陌生人条目可删除；内置实例好友（每实例一条，绑定实例名单）不可删除；
 * - isGroupDissolvable：群条目可解散；镜像群仅用于跨实例扇出、不在联系人页展示，不可解散。
 */
import type { Contact, Group } from '@/types';

/** 好友条目是否可经右键菜单删除（内置实例好友由实例绑定，不可删除） */
export function isFriendDeletable(friend: Pick<Contact, 'origin'>): boolean {
  return friend.origin !== 'instance';
}

/** 群条目是否可经右键菜单解散（镜像群不参与联系人页展示） */
export function isGroupDissolvable(group: Pick<Group, 'mirror'>): boolean {
  return group.mirror !== true;
}
