/**
 * Mock 演示入口（验收用，不属于正式运行时依赖）：
 * 完成 连接 → 用户发文本 → MockBot 自动回复 → 可模拟档/静默兜底验证 → 连接抖动重连 → 断开 全流程。
 *
 * 运行方式（任选其一，不改动正式 App.tsx / main.tsx）：
 * 1. 浏览器 devtools 控制台：临时组件或 `import('@/services/adapters/mock/_demo').then(m => m.runMockDemo())`；
 * 2. Node 冒烟：esbuild 打包本文件为单文件 mjs 后 `node` 执行（见 M1 报告）。
 */
import type { ActionResponse, Message, VersionInfoData } from '@/types';
import { Retcode } from '@/types';
import { createMockServices } from './index';
import { MOCK_FRIEND_A, MOCK_INSTANCE_ID } from './world';
import { newLocalId, nowUnixSec } from '@/services/utils';

/** 演示结果汇总（供断言/展示） */
export interface MockDemoResult {
  /** 连接是否成功建立过 */
  connected: boolean;
  /** 用户消息 localId */
  userSentLocalId: string;
  /** bot 回复条数 */
  botReplyCount: number;
  /** bot 回复的 message_id 列表（Astrlink ID 空间） */
  botReplyMessageIds: string[];
  /** 可模拟档响应（get_version_info） */
  versionInfo: ActionResponse<VersionInfoData>;
  /** 静默兜底响应（set_group_ban） */
  silentFallback: ActionResponse;
  /** 静默兜底留痕条数 */
  silentFallbackLogSize: number;
  /** lifecycle.connect 发出次数（首连 1 次 + 抖动重连 1 次） */
  lifecycleConnectCount: number;
  /** 抖动后是否恢复 connected */
  flapRestored: boolean;
  /** 最终是否已断开 */
  disconnected: boolean;
}

/** 等待条件成立（超时抛错） */
async function waitFor(desc: string, predicate: () => boolean, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`demo 超时：${desc}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** 执行全流程演示（log 缺省为 console.log） */
export async function runMockDemo(log: (line: string) => void = (line) => console.log(`[mock-demo] ${line}`)): Promise<MockDemoResult> {
  const services = createMockServices();
  const { connection, session, instance } = services;

  let lifecycleConnectCount = 0;
  let lastState = 'disconnected';
  const botReplyMessageIds: string[] = [];
  connection.onEvent((event, ctx) => {
    if (event.postType === 'meta_event' && event.metaEventType === 'lifecycle' && event.subType === 'connect') {
      lifecycleConnectCount += 1;
      log(`元事件 lifecycle.connect（self_id=${event.selfId}，instance=${ctx.instanceId}）`);
      return;
    }
    if (event.postType === 'meta_event' && event.metaEventType === 'heartbeat') {
      log(`元事件 heartbeat（interval=${event.interval}ms）`);
      return;
    }
    if (event.postType === 'message') {
      const who = event.sender.nickname;
      const segs = Array.isArray(event.message) ? event.message : [];
      const text = segs.map((seg) => (seg.type === 'text' ? seg.data.text : `[${seg.type}]`)).join('');
      log(`消息事件 message/${event.messageType}：${who}（${event.sender.userId}）说：${text}（message_id=${event.messageId}）`);
      botReplyMessageIds.push(event.messageId);
    }
  });
  connection.subscribeState((s) => {
    lastState = s.status;
    log(`连接状态 → ${s.status}${s.message ? `（${s.message}）` : ''}`);
  });

  // 1. 连接
  const configs = await instance.list();
  const cfg = configs.find((c) => c.id === MOCK_INSTANCE_ID) ?? configs[0];
  if (!cfg) throw new Error('demo 失败：mock 实例配置缺失');
  log(`连接 ${cfg.name}（${cfg.wsUrl}）…`);
  await connection.connect(cfg);
  log('已连接（1s 模拟握手完成）');

  // 2. 用户发送文本（走 appendMessage outbox → 假 bot 800ms 后经 send_private_msg action 回复）
  const sessions = await session.listSessions(MOCK_INSTANCE_ID);
  const target = sessions.find((s) => s.type === 'private' && s.peerId === MOCK_FRIEND_A);
  if (!target) throw new Error('demo 失败：未找到与星野的私聊会话');
  const userMsg: Message = {
    localId: newLocalId(),
    instanceId: MOCK_INSTANCE_ID,
    sessionId: target.id,
    direction: 'send',
    sender: { userId: '10001', nickname: 'Astrlink 用户' },
    segments: [{ type: 'text', data: { text: `你好 MockBot！演示消息（${nowUnixSec()}）` } }],
    status: 'pending',
    time: nowUnixSec(),
  };
  await session.appendMessage(userMsg);
  await session.updateMessageStatus(userMsg.localId, 'sent');
  log(`用户消息已发送（localId=${userMsg.localId}，message_id=${userMsg.messageId}），等待 bot 回复…`);
  await waitFor('bot 回复到达', () => botReplyMessageIds.length >= 1, 5000);
  log('收到 bot 回复');

  // 3. 可模拟档 action（对端→Astrlink 方向的三档分发）
  const versionInfo = await connection.dispatchAction({ action: 'get_version_info', params: {}, echo: 'demo-sim-1' });
  log(`get_version_info（可模拟档）→ status=${versionInfo.status} app=${(versionInfo.data as VersionInfoData).app_name} protocol=${(versionInfo.data as VersionInfoData).protocol_version}`);

  // 4. 静默兜底 action（set_group_ban：零效果 + 留痕）
  const silentFallback = await connection.dispatchAction({ action: 'set_group_ban', params: { group_id: '30001', user_id: '20002', duration: 60 }, echo: 'demo-fb-1' });
  const silentFallbackLogSize = connection.getSilentFallbackLog().length;
  log(`set_group_ban（静默兜底）→ status=${silentFallback.status} retcode=${silentFallback.retcode} data=${JSON.stringify(silentFallback.data)}；留痕 ${silentFallbackLogSize} 条`);

  // 5. 连接抖动演示（reconnecting → connected + 重发 lifecycle）
  log('触发连接抖动 mockConnectionFlap()…');
  await connection.mockConnectionFlap();
  log(`抖动恢复，lifecycle.connect 累计 ${lifecycleConnectCount} 次`);

  // 6. 断开
  connection.disconnect();
  await waitFor('状态回到 disconnected', () => lastState === 'disconnected', 1000);

  const result: MockDemoResult = {
    connected: true,
    userSentLocalId: userMsg.localId,
    botReplyCount: botReplyMessageIds.length,
    botReplyMessageIds: [...botReplyMessageIds],
    versionInfo: versionInfo as unknown as ActionResponse<VersionInfoData>,
    silentFallback,
    silentFallbackLogSize,
    lifecycleConnectCount,
    flapRestored: lifecycleConnectCount >= 2,
    disconnected: true,
  };
  log(`演示完成：回复 ${result.botReplyCount} 条；兜底 retcode=${result.silentFallback.retcode}（期望 ${Retcode.OK}）；lifecycle ${result.lifecycleConnectCount} 次`);
  return result;
}
