/**
 * MockConnectionService：假 AstrBot 实例的连接状态机 + action 三档分发 + 假 bot 自动回复。
 * - 连接：connect 后 1s 进入 connected，发出 lifecycle.connect 元事件并按配置间隔发 heartbeat；
 *   连接成功后自动 ensure 与 AstrBot 的私聊会话（E-2，与 Tauri 适配器语义一致）。
 *   单连接世界：新连接顶替现有连接（真实适配器多连接并存），多实例 UI 可用性不受影响。
 * - 会话语义（与 Tauri 适配器一致性说明）：mock 世界已预置会话（world.seedSessions），连接前后均可见；
 *   Tauri 适配器则在连接成功（lifecycle.connect 上报后）自动 ensure 与 AstrBot 的私聊会话
 *   （peer=虚拟身份账号，标题 AstrBot，幂等）——两者对 UI 的最终可见语义一致（E-2）。
 * - 三档分发（内部规格 §4.1 铁律）：真实档按语义响应（数据来自 MockWorld）；可模拟档返回协议兼容值；
 *   其余 action 静默兜底 {status:"ok",retcode:0,data:{}} 并留痕（内存日志 + console.debug）。
 * - 假 bot 回复：用户消息出站 800ms 后经 send_private_msg/send_group_msg action 管线送达
 *   （走真实三档分发路径），35% 概率连发两条（150ms 间隔）用于验证流式输出逐条呈现。
 */
import type { ActionHandler, CallActionOptions, EventContext, IConnectionService, Unsubscribe } from '@/services/connection';
import type { MockContactService } from './mock-contacts';
import type { MockSessionService } from './mock-session';
import type { ActionRequest, ActionResponse, ConnectionState, GroupRole, InstanceConfig, Message, OneBotEvent, Segment, SendGroupMsgParams, SendPrivateMsgParams } from '@/types';
import {
  ONEBOT_PROTOCOL_VERSION,
  ONLINE_STATUS,
  Retcode,
  resolveActionTier,
  silentFallbackResponse,
} from '@/types';
import { deriveBotSelfId, isValidOneBotId, nowUnixSec, parseOneBotIdParam } from '@/services/utils';
import { PERSONA_NICKNAME, PERSONA_PEER_ID } from '@/services/contacts';
import { segmentsHaveBase64, segmentsToCQString, segmentsToWireSegments } from '@/services/onebot';
import { t } from '@/lib/i18n';
import { MOCK_INSTANCE_ID, MOCK_SELF_ID, MockWorld, nextMessageId } from './world';

/** connect 后进入 connected 的模拟耗时（毫秒） */
const CONNECT_DELAY_MS = 1000;
/** bot 自动回复延迟（毫秒，任务书指定 800ms） */
const BOT_REPLY_DELAY_MS = 800;
/** 连发第二条的间隔（毫秒） */
const BURST_GAP_MS = 150;
/** 连发两条的概率 */
const BURST_PROBABILITY = 0.35;
/** 连接抖动恢复时长（毫秒） */
const FLAP_DURATION_MS = 1200;

/** bot 回复话术（轮换取用） */
const CANNED_REPLIES = [
  '收到，这是一条 MockBot 测试回复。',
  '好的，我已经记下了。',
  '这条回复用于验证流式输出逐字渲染。',
  '你好，我是 MockBot——一个假的 AstrBot 实例。',
  '消息链路通了：连接 → 发送 → 回复。',
];
/** 连发时的第二条话术 */
const CANNED_SECOND_REPLIES = ['（第二条）分段连发用于验证逐条流式呈现。', '（补充）再看看这一条。'];

/** 静默兜底留痕记录（被调用即记录，内部规格 §4.1） */
export interface SilentFallbackRecord {
  /** 记录时间（Unix 秒） */
  time: number;
  /** 被兜底的 action 名 */
  action: string;
  /** 请求 echo（任意 JSON 值原样留痕；aiocqhttp 1.4.4 为 {"seq":<int>} dict 形态，E-3） */
  echo?: unknown;
}

/** sleep 工具 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 构造失败响应（真实档语义失败；data 恒为空对象） */
function failResponse(msg: string, retcode: number = Retcode.OPERATION_FAILED): ActionResponse {
  return { status: 'failed', retcode, msg, data: {} };
}

/** Mock 连接服务 */
export class MockConnectionService implements IConnectionService {
  private world: MockWorld;
  private session: MockSessionService;
  /** 联系人服务（M3a：6 个查询 action 与 send_private_msg 寻址从联系人数据层读数） */
  private contacts: MockContactService;

  private state: ConnectionState = { instanceId: MOCK_INSTANCE_ID, status: 'disconnected' };
  private stateSubs = new Set<(s: ConnectionState) => void>();
  private eventSubs = new Set<(event: OneBotEvent, ctx: EventContext) => void>();
  private actionSubs: ActionHandler[] = [];

  private connectPromise: Promise<void> | null = null;
  private connectReject: ((err: Error) => void) | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  private echoSeq = 0;
  private silentLog: SilentFallbackRecord[] = [];

  constructor(world: MockWorld, session: MockSessionService, contacts: MockContactService) {
    this.world = world;
    this.session = session;
    this.contacts = contacts;
  }

  /**
   * 机器人账号 ID（wire self_id）：由实例内部 id 稳定派生（身份拆分 2026-11-30；
   * 2026-12-03 取消 botSelfId 配置，恒用派生值）。
   * 与 Tauri 适配器同口径：虚拟身份 = 用户；实例 = 机器人。
   */
  private get selfId(): string {
    return deriveBotSelfId(this.world.instance.id, [this.userId, PERSONA_PEER_ID]);
  }

  /** 机器人昵称：实例显示昵称 trim 非空，否则 AstrBot 默认昵称 */
  private get selfNickname(): string {
    return this.world.instance.displayName?.trim() || PERSONA_NICKNAME;
  }

  /** 用户账号 ID（虚拟身份 qqNumber）：主会话 peer 与消息发送者 */
  private get userId(): string {
    return this.world.identity?.qqNumber ?? MOCK_SELF_ID;
  }

  /** 用户昵称（虚拟身份；空态回退） */
  private get userNickname(): string {
    return this.world.identity?.nickname ?? 'AstrLink 用户';
  }

  // ------------------------------------------------------------------
  // 连接状态机
  // ------------------------------------------------------------------

  connect(cfg: InstanceConfig): Promise<void> {
    // mock 单连接世界：新连接顶替现有连接（真实适配器多连接并存）；先广播旧实例回落 disconnected
    if (this.state.status !== 'disconnected' && this.state.instanceId !== cfg.id) {
      this.setState({ status: 'disconnected', message: undefined, attempt: 0 });
    }
    if (this.state.status === 'connecting' && this.connectPromise) return this.connectPromise;
    this.stopTimers();
    this.world.instance = { ...cfg };
    this.setState({ instanceId: cfg.id, status: 'connecting', message: undefined, attempt: 0 });
    this.connectPromise = new Promise<void>((resolve, reject) => {
      this.connectReject = reject;
      this.connectTimer = setTimeout(() => {
        this.connectPromise = null;
        this.connectReject = null;
        void (async () => {
          // E-2 时序（INC-3 D2）：先 ensure persona 主会话落库再广播 connected——stores/index.ts
          // 的 mergeSessionsOnConnected 在 connected 瞬间按实例拉取会话镜像，广播后 ensure 会使
          // 首连/重连镜像缺 persona 主会话（既有实例已有会话时复查条件亦不触发）。失败不阻断连接
          // （与 Tauri ensureAstrBotSession 同语义：重连或首条消息到达时补建）。
          try {
            await this.session.ensureSession(cfg.id, 'private', this.userId, this.selfNickname);
          } catch (err) {
            console.warn(`[mock] 自动建立 AstrBot 会话失败（instance=${cfg.id}）`, err);
          }
          this.setState({ instanceId: cfg.id, status: 'connected', message: undefined, attempt: 0 });
          this.emitLifecycle();
          this.startHeartbeat();
          resolve();
        })();
      }, CONNECT_DELAY_MS);
    });
    return this.connectPromise;
  }

  disconnect(instanceId?: string): void {
    // mock 单连接世界：指定实例与当前连接不一致时无此连接，按幂等无操作
    if (instanceId !== undefined && instanceId !== this.state.instanceId) return;
    const wasPending = this.connectTimer !== null;
    this.stopTimers();
    if (wasPending && this.connectReject) {
      const reject = this.connectReject;
      this.connectReject = null;
      this.connectPromise = null;
      reject(new Error('连接建立过程中被手动断开'));
    }
    this.setState({ status: 'disconnected', message: undefined, attempt: 0 });
  }

  /** 模拟连接抖动：connected → reconnecting → connected（重发 lifecycle、心跳重置），供演示重连 UI */
  async mockConnectionFlap(): Promise<void> {
    if (this.state.status !== 'connected') return;
    this.setState({ status: 'reconnecting', message: '模拟连接抖动', attempt: (this.state.attempt ?? 0) + 1 });
    this.stopHeartbeat();
    await sleep(FLAP_DURATION_MS);
    this.setState({ status: 'connected', message: undefined, attempt: 0 });
    this.emitLifecycle();
    this.startHeartbeat();
  }

  // ------------------------------------------------------------------
  // 订阅
  // ------------------------------------------------------------------

  onEvent(cb: (event: OneBotEvent, ctx: EventContext) => void): Unsubscribe {
    this.eventSubs.add(cb);
    return () => this.eventSubs.delete(cb);
  }

  onAction(cb: ActionHandler): Unsubscribe {
    this.actionSubs.push(cb);
    return () => {
      const idx = this.actionSubs.indexOf(cb);
      if (idx >= 0) this.actionSubs.splice(idx, 1);
    };
  }

  subscribeState(cb: (state: ConnectionState) => void): Unsubscribe {
    this.stateSubs.add(cb);
    cb({ ...this.state });
    return () => this.stateSubs.delete(cb);
  }

  /**
   * 向对端发起 action 请求（Mock 无真实服务端，仅模拟往返延迟并返回兜底成功响应；
   * 三档分发只服务于对端→AstrLink 方向的 dispatchAction）。
   */
  async callAction<T = unknown>(_action: string, _params: Record<string, unknown>, _opts?: CallActionOptions): Promise<ActionResponse<T>> {
    await sleep(100);
    return { status: 'ok', retcode: Retcode.OK, data: {} as T } satisfies ActionResponse<T>;
  }

  // ------------------------------------------------------------------
  // 假 bot 自动回复（出站消息触发）
  // ------------------------------------------------------------------

  /** 出站监听入口（工厂注入 MockSessionService.setOutboxListener）：连接中才产生回复并返回 sent */
  handleLocalSend(msg: Message): 'sent' | 'failed' {
    if (this.state.status !== 'connected') return 'failed';
    setTimeout(() => {
      void this.deliverBotReply(msg);
    }, BOT_REPLY_DELAY_MS);
    return 'sent';
  }

  /** 生成假 bot 回复并走 action 管线（send_*_msg → 三档分发 → 落库 → onEvent 事件） */
  private async deliverBotReply(userMsg: Message): Promise<void> {
    const session = this.world.sessions.get(userMsg.sessionId);
    if (!session || this.state.status !== 'connected') return;
    const burst = Math.random() < BURST_PROBABILITY ? 2 : 1;
    const hasImage = userMsg.segments.some((seg) => seg.type === 'image');
    const hasRecord = userMsg.segments.some((seg) => seg.type === 'record');
    const replySeg = userMsg.segments.find((seg) => seg.type === 'reply');
    let quoutedId: string | null = null;
    if (
      replySeg &&
      replySeg.type === 'reply' &&
      typeof replySeg.data.id === 'string' &&
      isValidOneBotId(replySeg.data.id)
    ) {
      quoutedId = replySeg.data.id;
    }
    for (let i = 0; i < burst; i++) {
      if (i > 0) await sleep(BURST_GAP_MS);
      let text: string;
      if (hasImage || hasRecord) {
        const parts: string[] = [];
        if (hasImage) parts.push(t('（收到图片）'));
        if (hasRecord) parts.push(t('（收到语音）'));
        text = parts.join(' ');
      } else {
        text = i === 0 ? this.pickReply() : CANNED_SECOND_REPLIES[this.world.replyCursor++ % CANNED_SECOND_REPLIES.length];
      }
      const outSegments: Segment[] = [];
      if (quoutedId) outSegments.push({ type: 'reply', data: { id: quoutedId } });
      outSegments.push({ type: 'text', data: { text } });
      const req: ActionRequest =
        session.type === 'private'
          ? {
              action: 'send_private_msg',
              params: { user_id: session.peerId, message: outSegments } satisfies SendPrivateMsgParams,
              echo: this.nextEcho(),
            }
          : {
              action: 'send_group_msg',
              params: {
                group_id: session.peerId,
                // 2026-11-28 / V9：假回复以 bot 身份（本实例机器人派生 ID）发言，对齐真实
                // send_group_msg 口径（sender=派生 ID → 气泡显示实例显示名/头像）——此前模拟
                // 成员发言导致 mock 验收时"实例头像不出现"的误判（sender_id 成员发言参数保留供测试）
                sender_id: this.selfId,
                message: outSegments,
              } satisfies SendGroupMsgParams & { sender_id: string },
              echo: this.nextEcho(),
            };
      const resp = await this.dispatchAction(req);
      if (resp.status !== 'ok') {
        console.debug('[mock] 假 bot 回复分发失败', req.action, resp.msg);
      }
    }
  }

  /** get_image 真实实现：候选键同 Tauri 语义；base64 直返，历史 image 段命中取 file（仅 base64 可回），否则 1200 */
  private async handleGetImage(params: Record<string, unknown>): Promise<ActionResponse> {
    const pick = (value: unknown): string | null =>
      typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
    const candidate = pick(params.file) ?? pick(params.file_id) ?? pick(params.id) ?? pick(params.image);
    if (!candidate) return failResponse('图片参数缺失或非法', Retcode.BAD_PARAM);
    if (candidate.startsWith('base64://')) {
      return { status: 'ok', retcode: Retcode.OK, data: { file: candidate } };
    }
    for (const list of this.world.messages.values()) {
      for (const msg of list) {
        for (const seg of msg.segments) {
          if (!seg || seg.type !== 'image') continue;
          const data = seg.data as { file?: string; fileName?: string };
          const file = typeof data.file === 'string' ? data.file : '';
          const fileName = typeof data.fileName === 'string' ? data.fileName : '';
          if (!file) continue;
          if (file === candidate || fileName === candidate || file.endsWith(candidate)) {
            if (file.startsWith('base64://')) {
              return { status: 'ok', retcode: Retcode.OK, data: { file } };
            }
            return failResponse('图片不存在或无法读取', Retcode.DATA_NOT_FOUND);
          }
        }
      }
    }
    return failResponse('图片不存在或无法读取', Retcode.DATA_NOT_FOUND);
  }

  /** 轮换取一条回复话术 */
  private pickReply(): string {
    const text = CANNED_REPLIES[this.world.replyCursor % CANNED_REPLIES.length];
    this.world.replyCursor += 1;
    return text;
  }

  private nextEcho(): string {
    this.echoSeq += 1;
    return `mock-echo-${this.echoSeq}`;
  }

  // ------------------------------------------------------------------
  // action 三档分发
  // ------------------------------------------------------------------

  /**
   * action 请求入口（对端→AstrLink 方向）。
   * 先遍历 onAction 处理器（首个返回非 void 响应者覆盖默认分发），否则按三档响应。
   */
  async dispatchAction(req: ActionRequest): Promise<ActionResponse> {
    const ctx: EventContext = { instanceId: this.world.instance.id };
    for (const handler of this.actionSubs) {
      const overridden = await handler(req, ctx);
      if (overridden) return overridden;
    }
    const tier = resolveActionTier(req.action);
    if (tier === 'fallback') {
      // 静默兜底：立即返回 ok 空响应，绝不让插件收到错误；被调用即留痕
      this.silentLog.push({ time: nowUnixSec(), action: req.action, echo: req.echo });
      console.debug(`[mock] 静默兜底 action=${req.action} echo=${req.echo ?? '-'}`);
      return silentFallbackResponse(req.echo);
    }
    const resp = tier === 'simulated' ? this.handleSimulated(req) : await this.handleReal(req);
    return { ...resp, echo: req.echo };
  }

  /** 可模拟档：协议兼容固定/推导值 */
  private handleSimulated(req: ActionRequest): ActionResponse {
    switch (req.action) {
      case 'get_version_info':
        return { status: 'ok', retcode: Retcode.OK, data: { app_name: 'AstrLink', app_version: `${__APP_VERSION__}-mock`, protocol_version: ONEBOT_PROTOCOL_VERSION } };
      case 'get_status': {
        const online = this.state.status === 'connected';
        // 与 heartbeat.status 同一口径（任务 onebot-4304）；未连接时如实回落 online/good=false
        return { status: 'ok', retcode: Retcode.OK, data: { ...ONLINE_STATUS, online, good: online } };
      }
      case 'can_send_image':
        return { status: 'ok', retcode: Retcode.OK, data: { yes: true } };
      case 'can_send_record':
        // 声明覆盖语音+视频，表协议兼容（内部规格 §4.1）
        return { status: 'ok', retcode: Retcode.OK, data: { yes: true } };
      default:
        return failResponse(`未知的可模拟 action：${req.action}`, Retcode.ACTION_NOT_FOUND);
    }
  }

  /** 真实档：按语义响应，数据来自本地模型 */
  private async handleReal(req: ActionRequest): Promise<ActionResponse> {
    switch (req.action) {
      case 'send_private_msg':
        return this.handleSendPrivate(req.params as unknown as SendPrivateMsgParams);
      case 'send_group_msg':
        return this.handleSendGroup(req.params as unknown as SendGroupMsgParams & { sender_id?: string });
      case 'send_msg':
        return this.handleSendAny(req.params);
      case 'delete_msg': {
        const messageId = parseOneBotIdParam(req.params.message_id);
        return this.handleDeleteMsg(messageId);
      }
      case 'get_msg': {
        const messageId = parseOneBotIdParam(req.params.message_id);
        return await this.handleGetMsg(messageId);
      }
      case 'get_forward_msg':
        // 合并转发存档 M2 实现（AstrLink 发出的 forward_id 本地存档）
        return failResponse('合并转发存档不存在（M2 实现合并转发发出与存档）');
      case 'get_login_info':
        return {
          status: 'ok',
          retcode: Retcode.OK,
          data: { user_id: this.selfId, nickname: this.selfNickname },
        };
      case 'get_friend_list': {
        // persona 好友（10000 恒在、置顶，listFriends 头部合成）+ 虚拟好友（world.friends）；
        // stranger 条目仅对联系人页可见（轻绑定 2026-11-22 拍板），协议响应过滤只回 friend
        const friends = (await this.contacts.listFriends(this.world.instance.id)).filter(
          (f) => (f.kind ?? 'friend') === 'friend',
        );
        return {
          status: 'ok',
          retcode: Retcode.OK,
          data: friends.map((f) => ({ user_id: f.userId, nickname: f.nickname, remark: f.remark })),
        };
      }
      case 'get_group_list': {
        const groups = await this.contacts.listGroups(this.world.instance.id);
        return {
          status: 'ok',
          retcode: Retcode.OK,
          data: groups.map((g) => ({
            group_id: g.groupId,
            group_name: g.name,
            member_count: g.memberCount ?? 0,
            max_member_count: g.maxMemberCount ?? 500,
          })),
        };
      }
      case 'get_group_info': {
        const groupId = parseOneBotIdParam(req.params.group_id);
        if (!groupId) return failResponse('group_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
        const group = (await this.contacts.listGroups(this.world.instance.id)).find((g) => g.groupId === groupId);
        if (!group) return failResponse(`群不存在：${groupId}`, Retcode.DATA_NOT_FOUND);
        return {
          status: 'ok',
          retcode: Retcode.OK,
          data: {
            group_id: group.groupId,
            group_name: group.name,
            member_count: group.memberCount ?? 0,
            max_member_count: group.maxMemberCount ?? 500,
          },
        };
      }
      case 'get_group_member_list': {
        const groupId = parseOneBotIdParam(req.params.group_id);
        if (!groupId) return failResponse('group_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
        // 群不存在 → 1200（与 Tauri 语义一致；空群合法返回 []）
        if (!(await this.contacts.listGroups(this.world.instance.id)).some((g) => g.groupId === groupId)) {
          return failResponse(`群不存在：${groupId}`, Retcode.DATA_NOT_FOUND);
        }
        const members = await this.contacts.listGroupMembers(this.world.instance.id, groupId);
        const mapped = members.map((m) => ({ group_id: m.groupId, user_id: m.userId, nickname: m.nickname, card: m.card, role: m.role, level: m.level ?? 0 }));
        // 身份拆分（2026-11-30）：用户（虚拟身份）与机器人（实例派生 self_id）均合成返回（不落库）
        if (!mapped.some((m) => m.user_id === this.userId)) {
          mapped.unshift({
            group_id: groupId,
            user_id: this.userId,
            nickname: this.userNickname,
            card: '',
            role: 'member',
            level: 0,
          });
        }
        if (!mapped.some((m) => m.user_id === this.selfId)) {
          mapped.push({
            group_id: groupId,
            user_id: this.selfId,
            nickname: this.selfNickname,
            card: '',
            role: 'member',
            level: 0,
          });
        }
        return {
          status: 'ok',
          retcode: Retcode.OK,
          data: mapped,
        };
      }
      case 'get_group_member_info': {
        const groupId = parseOneBotIdParam(req.params.group_id);
        if (!groupId) return failResponse('group_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
        const userId = parseOneBotIdParam(req.params.user_id);
        if (!userId) return failResponse('user_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
        if (!(await this.contacts.listGroups(this.world.instance.id)).some((g) => g.groupId === groupId)) {
          return failResponse(`群不存在：${groupId}`, Retcode.DATA_NOT_FOUND);
        }
        // 身份拆分（2026-11-30）：机器人（实例）与用户（虚拟身份）均合成返回，不查成员表
        if (userId === this.selfId) {
          return {
            status: 'ok',
            retcode: Retcode.OK,
            data: { group_id: groupId, user_id: this.selfId, nickname: this.selfNickname, card: '', role: 'member', level: 0 },
          };
        }
        if (userId === this.userId) {
          return {
            status: 'ok',
            retcode: Retcode.OK,
            data: { group_id: groupId, user_id: this.userId, nickname: this.userNickname, card: '', role: 'member', level: 0 },
          };
        }
        const member = (await this.contacts.listGroupMembers(this.world.instance.id, groupId)).find((m) => m.userId === userId);
        if (!member) return failResponse(`群成员不在群内或不存在：${userId}`, Retcode.DATA_NOT_FOUND);
        return {
          status: 'ok',
          retcode: Retcode.OK,
          data: { group_id: member.groupId, user_id: member.userId, nickname: member.nickname, card: member.card, role: member.role, level: member.level ?? 0 },
        };
      }
      case 'get_stranger_info': {
        const userId = parseOneBotIdParam(req.params.user_id);
        if (!userId) return failResponse('user_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
        // V9：内置实例好友（userId=本实例机器人派生 ID，兼容旧 10000）是库行——自定义昵称/备注生效
        // 身份拆分（2026-11-30）：机器人（实例）与用户（虚拟身份）恒可解析
        if (userId === this.selfId || userId === PERSONA_PEER_ID) {
          const builtin = (await this.contacts.listFriends(this.world.instance.id)).find(
            (f) => f.origin === 'instance',
          );
          return {
            status: 'ok',
            retcode: Retcode.OK,
            data: {
              user_id: userId,
              nickname: builtin?.nickname || this.selfNickname,
              ...(builtin?.remark ? { remark: builtin.remark } : {}),
            },
          };
        }
        if (userId === this.userId) {
          return { status: 'ok', retcode: Retcode.OK, data: { user_id: this.userId, nickname: this.userNickname } };
        }
        const friend = (await this.contacts.listFriends(this.world.instance.id)).find((f) => f.userId === userId);
        if (friend) {
          return {
            status: 'ok',
            retcode: Retcode.OK,
            data: { user_id: userId, nickname: friend.nickname, ...(friend.remark ? { remark: friend.remark } : {}) },
          };
        }
        // 内置实例好友行缺失兜底：机器人账号协议档恒可解析（不登记 stranger、不报错）
        if (userId === this.selfId || userId === PERSONA_PEER_ID) {
          return { status: 'ok', retcode: Retcode.OK, data: { user_id: userId, nickname: this.selfNickname } };
        }
        const member = await this.contacts.findGroupMember(this.world.instance.id, userId);
        if (member) {
          return {
            status: 'ok',
            retcode: Retcode.OK,
            data: { user_id: userId, nickname: member.nickname, ...(member.card ? { card: member.card } : {}) },
          };
        }
        // 自动登记 stranger（幂等，已登记沿用原名）后返回（零报错铁律）
        const nickname = await this.contacts.upsertStranger(this.world.instance.id, userId, `用户${userId}`);
        return { status: 'ok', retcode: Retcode.OK, data: { user_id: userId, nickname } };
      }
      case 'get_image':
        return this.handleGetImage(req.params);
      default:
        // 真实档清单与分发判定不一致时的防御分支
        return failResponse(`未实现的真实档 action：${req.action}`, Retcode.ACTION_NOT_FOUND);
    }
  }

  /**
   * send_private_msg 寻址归一（与 Tauri 适配器同语义，决策 #20 修订，2026-11-22 流身份恒等式）：
   * - user_id ∈ {用户虚拟身份, 机器人派生 self_id, '10000'} → 主会话（peer=用户虚拟身份，标题 AstrBot）；
   * - 好友 ID → 好友会话（title/sender 昵称取 contacts：remark||nickname）；
   * - 未知 peer → 自动登记 stranger + ensureSession（title 兜底 `用户{userId}`，零报错）。
   * 本地 Message.sender 恒为真实说话人且 sender.userId ≡ session.peerId（sessionStore 查找
   * 不变量）；mock 无 wire 出口，#20 修订的"私聊 wire 出站 sender 统一 persona"仅约束真实
   * 适配器的上报帧，本地口径不变。
   */
  private async handleSendPrivate(params: SendPrivateMsgParams): Promise<ActionResponse> {
    const userId = parseOneBotIdParam(params.user_id);
    if (!userId) return failResponse('user_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    const instanceId = this.world.instance.id;

    let sessionId: string;
    let sender: { userId: string; nickname: string; card?: string };
    // 主会话：persona 在"与用户（虚拟身份）的私聊"里发言（寻址用户 ID / 机器人自身 / persona 10000
    // 均归一至此；身份拆分后机器人 self_id 与用户 ID 不同）
    if (userId === this.userId || userId === this.selfId || userId === PERSONA_PEER_ID) {
      sessionId = (await this.session.ensureSession(instanceId, 'private', this.userId, this.selfNickname)).id;
      sender = { userId: this.userId, nickname: PERSONA_NICKNAME };
    } else {
      // 好友/陌生人会话：显示名取联系人解析名（remark||nickname）；未知 peer 自动登记 stranger 兜底
      const knownName = await this.contacts.resolveContactName(instanceId, userId);
      const nickname = knownName ?? (await this.contacts.upsertStranger(instanceId, userId, `用户${userId}`));
      sessionId = (await this.session.ensureSession(instanceId, 'private', userId, nickname)).id;
      sender = { userId, nickname };
    }
    return this.ingestIncomingMessage(sessionId, sender, params.message);
  }

  /** send_group_msg：sender_id=本实例机器人派生 ID（V9；兼容旧 persona 10000）→ bot 发言
   *  （对齐 Tauri handleSendGroupMsg 口径：气泡显示实例显示名/头像）；sender_id（mock 扩展）
   *  指定成员发言，未指定时取群主 */
  private async handleSendGroup(params: SendGroupMsgParams & { sender_id?: string }): Promise<ActionResponse> {
    if (!params.group_id) return failResponse('缺少 group_id', Retcode.BAD_PARAM);
    const group = this.world.groups.find((g) => g.groupId === params.group_id);
    if (!group) return failResponse(`群不存在：${params.group_id}`);
    if (params.sender_id === this.selfId || params.sender_id === PERSONA_PEER_ID) {
      const session = await this.session.ensureSession(this.world.instance.id, 'group', params.group_id, group.name);
      return this.ingestIncomingMessage(session.id, { userId: this.selfId, nickname: this.selfNickname }, params.message);
    }
    const member = this.world.members.find((m) => m.groupId === params.group_id && m.userId === params.sender_id)
      ?? this.world.members.find((m) => m.groupId === params.group_id && m.role === 'owner')
      ?? this.world.members.find((m) => m.groupId === params.group_id);
    if (!member) return failResponse(`群内无可用发言成员：${params.group_id}`);
    const session = await this.session.ensureSession(this.world.instance.id, 'group', params.group_id, group.name);
    return this.ingestIncomingMessage(session.id, { userId: member.userId, nickname: member.nickname, card: member.card }, params.message);
  }

  /** send_msg：按 message_type 分流 */
  private async handleSendAny(params: Record<string, unknown>): Promise<ActionResponse> {
    const messageType = params.message_type === 'group' || (params.group_id !== undefined && params.user_id === undefined) ? 'group' : 'private';
    if (messageType === 'group') return this.handleSendGroup(params as unknown as SendGroupMsgParams & { sender_id?: string });
    return this.handleSendPrivate(params as unknown as SendPrivateMsgParams);
  }

  /** 群内角色（群消息事件/get_msg 用）：成员表查不到默认 member（用户/机器人未登记场景） */
  private async resolveGroupRole(groupId: string, userId: string): Promise<GroupRole> {
    const members = await this.contacts.listGroupMembers(this.world.instance.id, groupId);
    return members.find((m) => m.userId === userId)?.role ?? 'member';
  }

  /** 统一入账：建消息 → 落库 → 仅本地 emitEvent（无 wire 上报，mock 无 wire 出口）→ 响应 message_id；
   *  接收方向一律不上报消息事件帧（回声循环回归锚点，与 Tauri ingest 同规则，#20 修订）；
   *  群消息事件补 sender.role（私聊不输出，任务 onebot-4304） */
  private async ingestIncomingMessage(
    sessionId: string,
    sender: { userId: string; nickname: string; card?: string },
    message: SendPrivateMsgParams['message'],
  ): Promise<ActionResponse> {
    const segments: Segment[] = typeof message === 'string' ? [{ type: 'text', data: { text: message } }] : message;
    const time = nowUnixSec();
    const messageId = nextMessageId(this.world);
    const replySeg = segments.find((seg) => seg.type === 'reply');
    let replyToMessageId: string | undefined;
    if (replySeg && replySeg.type === 'reply') {
      const replyId = typeof replySeg.data.id === 'string' ? replySeg.data.id : null;
      if (replyId && isValidOneBotId(replyId)) replyToMessageId = replyId;
    }
    const msg: Message = {
      localId: `mock-in-${time}-${Math.floor(Math.random() * 1e6)}`,
      messageId,
      instanceId: this.world.instance.id,
      sessionId,
      direction: 'receive',
      sender,
      segments,
      status: 'sent',
      time,
      ...(replyToMessageId ? { replyToMessageId } : {}),
    };
    // 落库（接收方向不触发 outbox）；防未处理拒绝
    this.session.appendMessage(msg).catch((err: unknown) => console.debug('[mock] 消息落库失败', err));

    const session = this.world.sessions.get(sessionId);
    const eventSender =
      session?.type === 'group'
        ? { ...sender, role: await this.resolveGroupRole(session.peerId, sender.userId) }
        : sender;
    const event: OneBotEvent =
      session?.type === 'group'
        ? {
            postType: 'message',
            messageType: 'group',
            subType: 'normal',
            selfId: this.selfId,
            time,
            messageId,
            groupId: session.peerId,
            userId: sender.userId,
            message: segments,
            sender: eventSender,
          }
        : {
            postType: 'message',
            messageType: 'private',
            subType: 'friend',
            selfId: this.selfId,
            time,
            messageId,
            userId: sender.userId,
            message: segments,
            sender,
          };
    this.emitEvent(event);
    return { status: 'ok', retcode: Retcode.OK, data: { message_id: messageId } };
  }

  /** delete_msg：撤回即本地删除（联动 friend_recall/group_recall 上报为 M2/M3 事项） */
  private async handleDeleteMsg(messageId: string | null): Promise<ActionResponse> {
    if (!messageId) return failResponse('message_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    for (const list of this.world.messages.values()) {
      const target = list.find((m) => m.messageId === messageId);
      if (target) {
        await this.session.deleteMessage(target.localId);
        return { status: 'ok', retcode: Retcode.OK, data: {} };
      }
    }
    return failResponse(`消息不存在：${messageId}`);
  }

  /** get_msg：按 message_id 回查消息详情（完整 OneBot v11 消息对象，与 Tauri 适配器同口径） */
  private async handleGetMsg(messageId: string | null): Promise<ActionResponse> {
    if (!messageId) return failResponse('message_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    for (const list of this.world.messages.values()) {
      const target = list.find((m) => m.messageId === messageId);
      if (target) {
        const session = this.world.sessions.get(target.sessionId);
        if (!session) return failResponse(`消息所属会话不存在：${messageId}`, Retcode.DATA_NOT_FOUND);
        const isGroup = session.type === 'group';
        const role = isGroup ? await this.resolveGroupRole(session.peerId, target.sender.userId) : undefined;
        return {
          status: 'ok',
          retcode: Retcode.OK,
          data: {
            message_type: session.type,
            message_id: messageId,
            real_id: messageId,
            self_id: this.selfId,
            user_id: target.sender.userId,
            ...(isGroup ? { group_id: session.peerId } : {}),
            time: target.time,
            sender: {
              user_id: target.sender.userId,
              nickname: target.sender.nickname,
              ...(target.sender.card ? { card: target.sender.card } : {}),
              ...(role !== undefined ? { role } : {}),
            },
            message: segmentsToWireSegments(target.segments),
            raw_message: segmentsHaveBase64(target.segments) ? '' : segmentsToCQString(target.segments),
            font: 0,
          },
        };
      }
    }
    return failResponse(`消息不存在：${messageId}`);
  }

  // ------------------------------------------------------------------
  // 内部：状态广播与事件发射
  // ------------------------------------------------------------------

  private setState(patch: Partial<ConnectionState>): void {
    this.state = { ...this.state, ...patch };
    const snapshot = { ...this.state };
    for (const cb of this.stateSubs) cb(snapshot);
  }

  private emitEvent(event: OneBotEvent): void {
    const ctx: EventContext = { instanceId: this.world.instance.id };
    for (const cb of this.eventSubs) cb(event, ctx);
  }

  private emitLifecycle(): void {
    this.emitEvent({
      postType: 'meta_event',
      metaEventType: 'lifecycle',
      subType: 'connect',
      selfId: this.selfId,
      time: nowUnixSec(),
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const sec = Math.max(1, this.world.instance.heartbeatIntervalSec || 15);
    this.heartbeatTimer = setInterval(() => {
      this.emitEvent({
        postType: 'meta_event',
        metaEventType: 'heartbeat',
        interval: sec * 1000,
        selfId: this.selfId,
        time: nowUnixSec(),
        // 与 get_status 同口径（任务 onebot-4304）
        status: { ...ONLINE_STATUS },
      });
    }, sec * 1000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private stopTimers(): void {
    this.stopHeartbeat();
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  /** 静默兜底留痕只读副本（供演示/调试） */
  getSilentFallbackLog(): readonly SilentFallbackRecord[] {
    return [...this.silentLog];
  }
}
