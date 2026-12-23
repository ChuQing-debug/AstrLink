/**
 * 入站消息事件落账后的后台通知判定（sessionStore 入账末尾调用）：
 * - 仅「允许后台运行」开启、且主窗口处于后台（隐藏/最小化/失焦）时触发；
 * - 标题：私聊取会话显示名并加「新消息：」前缀；群聊取群名 + 发送者；正文取消息纯文本预览；
 * - 同一会话 1.5s 内去重（防短时间刷屏）；通知失败静默（不阻断消息入账）。
 */
import { isAppInBackground, notifyBackgroundMessage } from '@/lib/background-run';
import { t } from '@/lib/i18n';
import { resolveSessionDisplay } from '@/lib/session-display';
import { useAppSettingsStore } from '@/lib/settings';
import { segmentsToPlainText } from '@/services/utils';
import type { Message, Session } from '@/types';
import { useIdentityStore } from './identityStore';
import { useInstanceStore } from './instanceStore';

/** 同一会话通知去重窗口（毫秒） */
const NOTIFY_DEDUP_MS = 1500;
const lastNotifiedAt = new Map<string, number>();

/**
 * 入站消息落账后的后台通知判定（调用方已确认本次事件产生了一条新消息）。
 * 异步执行、永不抛出：后台状态查询或通知失败都只告警。
 */
export function maybeNotifyBackgroundMessage(session: Session, message: Message): void {
  if (!useAppSettingsStore.getState().backgroundRun) return;
  void (async () => {
    if (!(await isAppInBackground())) return;
    const now = Date.now();
    const last = lastNotifiedAt.get(session.id) ?? 0;
    if (now - last < NOTIFY_DEDUP_MS) return;
    lastNotifiedAt.set(session.id, now);
    if (lastNotifiedAt.size > 128) {
      // 防止长时间运行后 Map 无限增长：清掉过期键
      for (const [key, at] of lastNotifiedAt) {
        if (now - at >= NOTIFY_DEDUP_MS) lastNotifiedAt.delete(key);
      }
    }
    // 动态导入避免与 contactStore → sessionStore 形成模块环依赖
    const { useContactStore } = await import('./contactStore');
    const display = resolveSessionDisplay(
      session,
      useInstanceStore.getState().instances,
      useIdentityStore.getState().identity,
      useContactStore.getState().friends,
    );
    const senderName = message.sender.card || message.sender.nickname;
    const title =
      session.type === 'group'
        ? `${display.title} · ${senderName}`
        : t('新消息：{name}', { name: display.title });
    const body = segmentsToPlainText(message.segments) || t('（无消息）');
    await notifyBackgroundMessage(title, body);
  })();
}

/** 清空去重状态（重置应用/测试用） */
export function resetBackgroundNotifyState(): void {
  lastNotifiedAt.clear();
}
