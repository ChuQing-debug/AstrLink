/**
 * 打开实例与 AstrBot 的主会话（实例管理页「聊天」按钮与实例主页「发消息」共用）：
 * 主会话 peer = 虚拟身份（用户）；标题取该实例内置好友展示名（与聊天列表/联系人页同源）。
 * 成功后返回 true（调用方负责导航）；缺少虚拟身份时已 toast 提示并返回 false；
 * 其余错误原样抛出，由调用方 toast 展示。
 */
import { t } from '@/lib/i18n';
import { toast } from '@/lib/toast';
import { resolveInstanceFriendDisplay } from '@/lib/session-display';
import { getServices } from '@/services';
import { useContactStore, useIdentityStore, useInstanceStore, useSessionStore } from '@/stores';
import type { InstanceConfig } from '@/types';

export async function openInstanceBotChat(instance: InstanceConfig): Promise<boolean> {
  const identity = useIdentityStore.getState().identity;
  if (!identity?.qqNumber) {
    toast('error', t('请先在设置中配置虚拟身份'));
    return false;
  }
  const instances = useInstanceStore.getState().instances;
  const friends = useContactStore.getState().friends;
  const title = resolveInstanceFriendDisplay(instance.id, friends, instances).name;
  const session = await getServices().session.ensureSession(
    instance.id,
    'private',
    identity.qqNumber,
    title,
  );
  await useSessionStore.getState().loadSessions(instance.id);
  await useSessionStore.getState().openSession(session.id);
  return true;
}
