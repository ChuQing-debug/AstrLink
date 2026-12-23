/**
 * TauriConnectionService：IConnectionService 真实实现（反向 WS 客户端，角色 Universal）。
 *
 * 协议行为（内部规格 §2/§4，基于对 aiocqhttp 1.4.4 的实测）：
 * - 握手必须携带 X-Self-ID 与 X-Client-Role: Universal 头（缺任一 → 服务端 HTTP 400）；
 *   token 非空时携带 Authorization: Bearer <token>（服务端同时接受 Token 前缀，铁律取 Bearer）；
 * - 连接成功立即上报 lifecycle.connect（self_id=虚拟身份 账号 ID），随后按配置间隔发 heartbeat；
 * - 重连成功重新上报 lifecycle.connect，心跳计时随之重置；
 * - 断线自动指数退避重连（1s 起 ×2 封顶 60s，恢复后清零）；手动 disconnect 不重连；
 * - 首次 connect 失败不自动重连（配置错误需用户介入，与 Mock 语义一致）。
 *
 * action 三档（内部规格 §4.1 铁律）：
 * - 真实档 14 个按语义响应（数据来自本地模型/存储）；
 * - 可模拟档返回协议兼容固定值；
 * - 其余一律静默兜底 {status:"ok",retcode:0,data:{}} 并留痕（getSilentFallbackLog 可查）。
 *   M1 阶段 set_group_ban 等群管类同属静默兜底（真实禁言链路在 M5 经伴随插件接通）。
 *
 * 接收管线：非 JSON 帧 → warning 留痕；含 post_type 的事件帧 → 防御性忽略（对端不发事件）；
 * 含 echo+status 的响应帧 → 出站在途表回填（callAction 内部预留）；含 action 的请求帧 →
 * 三档调度 → 按请求 echo 原样回包。
 *
 * 安全：token 仅存 instances 表，日志与错误信息永不携带凭据字面量（脱敏靠"从不打印"约束）。
 */

import { t } from '@/lib/i18n';
import type {
  ActionHandler,
  CallActionOptions,
  EventContext,
  IConnectionService,
  Unsubscribe,
} from '@/services/connection';
import {
  RECONNECT_BACKOFF_FACTOR,
  RECONNECT_INITIAL_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
} from '@/services/connection';
import type {
  ActionRequest,
  ActionResponse,
  ConnectionState,
  DeleteMsgParams,
  EventSender,
  GetGroupInfoParams,
  GetGroupMemberInfoParams,
  GetImageParams,
  GetMsgParams,
  GetStrangerInfoParams,
  GroupRole,
  InstanceConfig,
  Message,
  MessageStatus,
  OneBotEvent,
  SendGroupMsgParams,
  SendPrivateMsgParams,
  SendMsgParamsUnion,
  Session,
  Segment,
  VirtualIdentity,
} from '@/types';
import {
  DEFAULT_HEARTBEAT_INTERVAL_SEC,
  ONEBOT_PROTOCOL_VERSION,
  ONLINE_STATUS,
  Retcode,
  WS_AUTH_HEADER,
  WS_CLIENT_ROLE_HEADER,
  WS_CLIENT_ROLE_UNIVERSAL,
  WS_SELF_ID_HEADER,
  resolveActionTier,
  silentFallbackResponse,
} from '@/types';
import { DEFAULT_GROUP_MAX_MEMBERS, PERSONA_NICKNAME, PERSONA_PEER_ID } from '@/services/contacts';
import { deriveBotSelfId, isValidOneBotId, newLocalId, newMessageId, normalizeWsUrl, nowUnixSec, parseOneBotIdParam, validateInstanceConfig } from '@/services/utils';
import {
  buildGroupMessageEvent,
  buildHeartbeatEvent,
  buildLifecycleConnectEvent,
  buildNoticeEvent,
  buildPrivateMessageEvent,
  failResponse,
  okResponse,
  parseMessageInput,
  segmentsHaveBase64,
  segmentsToCQString,
  segmentsToWireSegments,
  serializeActionResponse,
  serializeEvent,
} from '@/services/onebot';
import type { IContactService } from '@/services/contacts';
import type { IMediaService } from '@/services/media';
import type { SqlDriver } from './db';
import { createDefaultSecretStore, resolveStoredToken, type SecretStore } from './secrets';
import type { WSLike, WSFactory } from './transport';
import { describeWsError } from './transport';

// ---------------------------------------------------------------------------
// 协议常量与公共类型
// ---------------------------------------------------------------------------

/** AstrBot 虚拟 persona 的 peer id（get_friend_list 恒在置顶条目；契约层 PERSONA_PEER_ID 别名） */
export const ASTRBOT_PEER_ID = PERSONA_PEER_ID;

/** AstrBot persona 昵称（会话标题/消息发送者展示；契约层 PERSONA_NICKNAME 别名） */
export const ASTRBOT_NICKNAME = PERSONA_NICKNAME;

/** 出站 action 响应超时（服务端 api_timeout_sec=180，客户端 30s 从速失败） */
const CALL_ACTION_TIMEOUT_MS = 30000;

/** 静默兜底留痕上限（内存环形，防泄漏） */
const SILENT_LOG_LIMIT = 500;

/** accessToken 掩码（与 TauriInstanceService.list 回传约定一致） */
const TOKEN_MASK = '******';

/** 静默兜底留痕记录（被调用即记录，沿用阶段一 MockConnectionService.getSilentFallbackLog 语义） */
export interface SilentFallbackRecord {
  /** 记录时间（Unix 秒） */
  time: number;
  /** 被兜底的 action 名 */
  action: string;
  /** 请求 echo（任意 JSON 值原样留痕；aiocqhttp 1.4.4 为 {"seq":<int>} dict 形态，E-3） */
  echo?: unknown;
}

/** 单条连接的运行态 */
interface Conn {
  /** 生效配置（connect 时从库直读，token 为真实值） */
  cfg: InstanceConfig;
  /**
   * 机器人账号 ID（wire self_id：X-Self-ID / lifecycle / heartbeat / get_login_info）。
   * 身份拆分（2026-11-30）：实例 = 机器人，由实例内部 id 稳定派生；重连/改名不变。
   */
  selfId: string;
  /** 用户账号 ID（虚拟身份 qqNumber）：主会话 peer、消息发送者上报身份；重连时刷新 */
  userId: string;
  ws: WSLike | null;
  state: ConnectionState;
  /** true=期望保持连接（自动重连）；手动 disconnect 置 false */
  wantConnected: boolean;
  /** 已完成的失败重连尝试次数（退避指数；成功后清零） */
  attempt: number;
  /** 心跳间隔（毫秒，事件 interval 字段用） */
  heartbeatIntervalMs: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
}

/** 构造依赖（工厂注入；测试可整体替换 wsFactory） */
export interface TauriConnectionDeps {
  session: import('./session').TauriSessionService;
  contacts: IContactService;
  wsFactory: WSFactory;
  db: Promise<SqlDriver>;
  /** get_version_info 响应的 app_version */
  appVersion?: string;
  /** 系统凭据存储（缺省按运行环境自动装配） */
  secrets?: SecretStore;
  /** 媒体解析服务（get_image 回查/引用媒体读取用） */
  media: IMediaService;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// wire 参数 ID 字段的统一校验入口：parseOneBotIdParam（@/services/utils，Mock/Tauri 共享）。
// 外部（AstrBot/插件）传入的 user_id/group_id/message_id 必须为纯数字字符串（1-20 位），
// 非法即 null → 调用方按 BAD_PARAM 回包，绝不进入持久化（S-1 污点链切断）。

// ---------------------------------------------------------------------------
// 服务本体
// ---------------------------------------------------------------------------

export class TauriConnectionService implements IConnectionService {
  private readonly deps: TauriConnectionDeps;

  private conns = new Map<string, Conn>();
  private stateSubs = new Set<(s: ConnectionState) => void>();
  private eventSubs = new Set<(event: OneBotEvent, ctx: EventContext) => void>();
  private actionSubs: ActionHandler[] = [];

  /** 出站在途 action 表（echo → instanceId/resolver/rejector；断线/拆链时立即清理防悬挂） */
  private pendingActions = new Map<string, { instanceId: string; resolve: (resp: ActionResponse) => void; reject: (err: Error) => void }>();
  private echoSeq = 0;

  /** 静默兜底留痕（环形） */
  private silentLog: SilentFallbackRecord[] = [];

  constructor(deps: TauriConnectionDeps) {
    this.deps = deps;
  }

  // ------------------------------------------------------------------
  // 连接生命周期
  // ------------------------------------------------------------------

  async connect(cfg: InstanceConfig): Promise<void> {
    const existing = this.conns.get(cfg.id);
    if (existing) await this.teardown(existing);

    // 前置校验：URL 形态与虚拟身份（缺任一即失败，不进入重连循环）
    if (!/^wss?:\/\//i.test(cfg.wsUrl.trim())) {
      const message = t('WS 地址必须以 ws:// 或 wss:// 开头：{url}', { url: cfg.wsUrl });
      this.broadcastState({ instanceId: cfg.id, status: 'error', message, attempt: 0, since: Date.now() });
      throw new Error(message);
    }
    const identity = await this.requireIdentity(cfg.id);

    const effective = await this.resolveEffectiveConfig(cfg);
    // wsUrl 兜底规范化（路径可省略自动补 /ws）：存量库中裸地址实例免重新保存即可直连
    effective.wsUrl = normalizeWsUrl(effective.wsUrl);
    // 建连前校验：非本机实例必须配置 access_token；公网明文 ws:// 不拦截，由实例表单提示风险
    const configErr = validateInstanceConfig(effective);
    if (configErr) {
      this.broadcastState({ instanceId: cfg.id, status: 'error', message: configErr, attempt: 0, since: Date.now() });
      throw new Error(configErr);
    }
    const conn: Conn = {
      cfg: effective,
      // 身份拆分（2026-12-03 修订）：机器人账号 ID 配置已取消，恒用实例内部 id 派生的
      // 9 位数字 ID（避开虚拟身份与 persona 10000）；旧 bot_self_id 列忽略。
      selfId: deriveBotSelfId(cfg.id, [identity.qqNumber, ASTRBOT_PEER_ID]),
      userId: identity.qqNumber,
      ws: null,
      state: { instanceId: cfg.id, status: 'disconnected' },
      wantConnected: true,
      attempt: 0,
      heartbeatIntervalMs: Math.max(1, Math.floor(effective.heartbeatIntervalSec || DEFAULT_HEARTBEAT_INTERVAL_SEC)) * 1000,
      reconnectTimer: null,
      heartbeatTimer: null,
    };
    this.conns.set(cfg.id, conn);
    this.setState(conn, { status: 'connecting', message: undefined, attempt: 0, since: Date.now() });

    try {
      const ws = await this.openSocket(conn);
      // 手动断开/重连竞态守卫：建连期间连接已被 teardown/替换时，收尾新 socket 并如实拒绝
      if (!conn.wantConnected || this.conns.get(cfg.id) !== conn) {
        await ws.close().catch(() => undefined);
        throw new Error(t('连接已被手动断开'));
      }
      conn.ws = ws;
      this.attach(conn, ws);
      // E-2 时序（INC-3 D2）：先 ensure persona 主会话落库再广播 connected——connected 瞬间
      // stores/index.ts 的 mergeSessionsOnConnected 按实例拉取镜像，广播后 ensure 会使首连/重连
      // 镜像缺 persona 主会话（既有实例已有会话时复查条件亦不触发）。ensure 内部失败仅告警不阻断。
      await this.ensureAstrBotSession(conn);
      this.setState(conn, { status: 'connected', message: undefined, attempt: 0, since: Date.now() });
      await this.sendLifecycle(conn);
      this.startHeartbeat(conn);
    } catch (err) {
      // 手动断开竞态：状态已由 teardown 置 disconnected，如实 rejection，不误标 error
      if (!conn.wantConnected || this.conns.get(cfg.id) !== conn) {
        throw new Error(t('连接已被手动断开'));
      }
      // 首连失败不自动重连（地址/token/身份错误需用户介入修改）；
      // 清理 handleDrop（如 sendLifecycle 失败）可能已安排的重连定时器，避免孤儿重连循环
      conn.wantConnected = false;
      this.stopHeartbeat(conn);
      if (conn.reconnectTimer) {
        clearTimeout(conn.reconnectTimer);
        conn.reconnectTimer = null;
      }
      const ws = conn.ws;
      conn.ws = null;
      if (ws) await ws.close().catch(() => undefined);
      this.conns.delete(cfg.id);
      this.setState(conn, { status: 'error', message: describeWsError(err).message, attempt: 0 });
      throw new Error(t('连接失败：{message}', { message: describeWsError(err).message }));
    }
  }

  disconnect(instanceId?: string): void {
    if (instanceId === undefined) {
      for (const conn of [...this.conns.values()]) void this.teardown(conn);
      return;
    }
    const conn = this.conns.get(instanceId);
    if (conn) void this.teardown(conn);
  }

  /** 手动拆链：清定时器、关 WS、不重连；状态回落 disconnected */
  private async teardown(conn: Conn): Promise<void> {
    conn.wantConnected = false;
    this.stopHeartbeat(conn);
    if (conn.reconnectTimer) {
      clearTimeout(conn.reconnectTimer);
      conn.reconnectTimer = null;
    }
    const ws = conn.ws;
    conn.ws = null;
    if (ws) await ws.close().catch(() => undefined);
    // 仅当实例仍映射到本连接时才清理/广播：旧连接的迟到 teardown 不得删掉新建连接或误报 disconnected
    if (this.conns.get(conn.cfg.id) === conn) {
      this.rejectPendingActions(conn.cfg.id, '连接已断开，出站 action 已取消');
      this.conns.delete(conn.cfg.id);
      this.setState(conn, { status: 'disconnected', message: undefined, attempt: 0 });
    }
  }

  /** 建连（transport 工厂注入点；错误统一转为可读 Error） */
  private openSocket(conn: Conn): Promise<WSLike> {
    const headers: Record<string, string> = {
      [WS_SELF_ID_HEADER]: conn.selfId,
      [WS_CLIENT_ROLE_HEADER]: WS_CLIENT_ROLE_UNIVERSAL,
      ...(conn.cfg.accessToken && conn.cfg.accessToken !== TOKEN_MASK
        ? { [WS_AUTH_HEADER]: `Bearer ${conn.cfg.accessToken}` }
        : {}),
    };
    return this.deps.wsFactory(conn.cfg.wsUrl, headers);
  }

  /**
   * 挂接帧回调（文本帧 → 接收管线；异常关闭 → 断线处理）。
   * 防僵尸守卫（重复消息根因之一）：仅"当前连接"（conn.ws === ws）的帧进入接收管线；
   * 被更新连接替换的旧 socket 若收到迟到帧/关闭事件，静默收尾——绝不重复入账、不误报断线。
   */
  private attach(conn: Conn, ws: WSLike): void {
    ws.onMessage((data) => {
      if (conn.ws !== ws) return;
      this.handleFrame(conn, data);
    });
    ws.onClose((err) => {
      if (conn.ws !== ws) {
        // 迟到的旧连接关闭事件：旧 socket 已被替换，静默收尾（不触发断线重连）
        void ws.close().catch(() => undefined);
        return;
      }
      this.handleDrop(conn, err);
    });
  }

  /** lifecycle.connect 上报（wire 帧 + 本地 onEvent 出口，与 Mock 语义一致）；发送失败视为连接异常进入断线处理 */
  private async sendLifecycle(conn: Conn): Promise<void> {
    const event = buildLifecycleConnectEvent(conn.selfId);
    this.emitEvent(event, conn.cfg.id);
    try {
      await conn.ws?.send(JSON.stringify(serializeEvent(event)));
    } catch (err) {
      this.handleDrop(conn, err);
      throw err;
    }
  }

  /**
   * E-2：连接成功后自动 ensure 本实例与 AstrBot 的私聊会话（首连与重连成功路径均调用）。
   * 时序（INC-3 D2）：ensure 先于 connected 状态广播（广播瞬间 store 会按实例拉取会话镜像，
   * 广播后 ensure 会导致 persona 主会话不即时显示）。
   * peerId 口径与 handleSendPrivate 一致：peer = 虚拟身份账号（conn.userId，身份拆分后为「用户」），
   * 标题 'AstrBot'——AstrBot 回包寻址 user_id = 虚拟身份账号，两条路径落进同一会话
   * （ensureSession 幂等，无新增 SQL）；机器人账号（conn.selfId）仅用于 wire self_id，不参与会话 peer。
   * 失败仅告警不阻断连接：下次重连成功或首条消息到达时仍会补建。
   */
  private async ensureAstrBotSession(conn: Conn): Promise<void> {
    try {
      await this.deps.session.ensureSession(conn.cfg.id, 'private', conn.userId, this.botNickname(conn));
    } catch (err) {
      console.warn(`[conn] 自动建立 AstrBot 会话失败（instance=${conn.cfg.id}），待重连/首条消息时补建`, err);
    }
  }

  private startHeartbeat(conn: Conn): void {
    this.stopHeartbeat(conn);
    conn.heartbeatTimer = setInterval(() => void this.sendHeartbeat(conn), conn.heartbeatIntervalMs);
  }

  private stopHeartbeat(conn: Conn): void {
    if (conn.heartbeatTimer) {
      clearInterval(conn.heartbeatTimer);
      conn.heartbeatTimer = null;
    }
  }

  private async sendHeartbeat(conn: Conn): Promise<void> {
    if (conn.state.status !== 'connected' || !conn.ws) return;
    const event = buildHeartbeatEvent(conn.selfId, conn.heartbeatIntervalMs);
    this.emitEvent(event, conn.cfg.id);
    try {
      await conn.ws.send(JSON.stringify(serializeEvent(event)));
    } catch (err) {
      console.warn(`[conn] heartbeat 发送失败（instance=${conn.cfg.id}），进入断线处理`, err);
      this.handleDrop(conn, err);
    }
  }

  // ------------------------------------------------------------------
  // 断线与指数退避重连
  // ------------------------------------------------------------------

  /** 连接异常断开：清心跳 → reconnecting → 首次退避 1s（manual disconnect 已被 wantConnected 挡住） */
  private handleDrop(conn: Conn, err?: unknown): void {
    this.stopHeartbeat(conn);
    conn.ws = null;
    this.rejectPendingActions(conn.cfg.id, err ? `连接已断开：${describeWsError(err).message}` : '连接已断开');
    if (!conn.wantConnected) return; // 手动断开流程已接管状态
    this.setState(conn, {
      status: 'reconnecting',
      message: err ? describeWsError(err).message : t('连接已断开'),
      attempt: 1,
      since: Date.now(),
    });
    this.scheduleReconnect(conn);
  }

  private scheduleReconnect(conn: Conn): void {
    if (conn.reconnectTimer) clearTimeout(conn.reconnectTimer);
    const delay = Math.min(
      RECONNECT_INITIAL_DELAY_MS * Math.pow(RECONNECT_BACKOFF_FACTOR, conn.attempt),
      RECONNECT_MAX_DELAY_MS,
    );
    conn.reconnectTimer = setTimeout(() => {
      conn.reconnectTimer = null;
      void this.reconnect(conn);
    }, delay);
  }

  /** 单次重连尝试：成功→connected + 重新 lifecycle + 心跳重置清零；失败→attempt+1 继续退避 */
  private async reconnect(conn: Conn): Promise<void> {
    if (!conn.wantConnected) return;
    // 连接已被 teardown/替换：不再为孤儿 Conn 建立 socket
    if (this.conns.get(conn.cfg.id) !== conn) return;
    try {
      await this.refreshIdentity(conn);
      const ws = await this.openSocket(conn);
      // 手动断开竞态守卫：建连期间被 teardown 时，收尾新 socket 并静默结束
      if (!conn.wantConnected || this.conns.get(conn.cfg.id) !== conn) {
        await ws.close().catch(() => undefined);
        return;
      }
      conn.ws = ws;
      this.attach(conn, ws);
      conn.attempt = 0;
      // E-2 时序（INC-3 D2）：重连成功同样先 ensure persona 主会话再广播 connected（与首连同口径；
      // connected 瞬间 store 按实例拉取会话镜像）。
      await this.ensureAstrBotSession(conn);
      this.setState(conn, { status: 'connected', message: undefined, attempt: 0, since: Date.now() });
      await this.sendLifecycle(conn);
      this.startHeartbeat(conn);
    } catch (err) {
      if (!conn.wantConnected || this.conns.get(conn.cfg.id) !== conn) return;
      conn.attempt += 1;
      this.setState(conn, {
        status: 'reconnecting',
        message: describeWsError(err).message,
        attempt: conn.attempt + 1,
      });
      this.scheduleReconnect(conn);
    }
  }

  /** 重连间隙刷新虚拟身份（向导可能在断线期间修改身份；失败沿用旧值不阻断重连） */
  private async refreshIdentity(conn: Conn): Promise<void> {
    try {
      const identity = await this.deps.contacts.getVirtualIdentity();
      if (identity?.qqNumber) {
        conn.userId = identity.qqNumber;
        // 机器人身份恒由实例内部 id 派生（2026-12-03 取消 botSelfId 配置）；派生值稳定，
        // 仅当与新的用户身份/保留 ID 冲突时重算（避免 AstrBot 认成同一人）
        conn.selfId = deriveBotSelfId(conn.cfg.id, [identity.qqNumber, ASTRBOT_PEER_ID]);
      }
    } catch (err) {
      console.warn(`[conn] 重连前刷新虚拟身份失败，沿用 self_id=${conn.selfId}`, err);
    }
  }

  // ------------------------------------------------------------------
  // 接收管线
  // ------------------------------------------------------------------

  private handleFrame(conn: Conn, data: string): void {
    let payload: unknown;
    try {
      payload = JSON.parse(data);
    } catch {
      console.warn(`[conn] 非 JSON 帧已忽略（instance=${conn.cfg.id}，长度=${data.length}）`);
      return;
    }
    if (!isRecord(payload)) {
      console.warn('[conn] WS 帧不是 JSON 对象，已忽略');
      return;
    }

    // 事件帧（对端不会主动发事件，防御性忽略并留 debug 痕）
    if (typeof payload.post_type === 'string') {
      console.debug(`[conn] 收到对端事件帧 post_type=${payload.post_type}，防御性忽略`);
      return;
    }
    // action 请求帧 → 三档调度 → 按请求 echo 回包
    if (typeof payload.action === 'string') {
      void this.handleActionRequest(conn, payload);
      return;
    }
    // 出站 action 的响应帧（callAction 在途表回填；M1 无出站调用方，防御性支持）
    if (typeof payload.status === 'string' && payload.echo !== undefined) {
      const echo = String(payload.echo);
      const pending = this.pendingActions.get(echo);
      if (!pending) {
        console.debug(`[conn] 收到未在途的 action 响应（echo=${echo}），已忽略`);
        return;
      }
      this.pendingActions.delete(echo);
      pending.resolve({
        status: payload.status as ActionResponse['status'],
        retcode: Number(payload.retcode ?? 0),
        data: payload.data,
        echo,
        ...(typeof payload.msg === 'string' ? { msg: payload.msg } : {}),
      });
      return;
    }
    console.debug('[conn] 无法识别的 WS 帧，已忽略');
  }

  /** 服务端→AstrLink 的 action 请求：三档调度 + 响应回包（echo 原样回带） */
  private async handleActionRequest(conn: Conn, payload: Record<string, unknown>): Promise<void> {
    const req: ActionRequest = {
      action: payload.action as ActionRequest['action'],
      params: isRecord(payload.params) ? payload.params : {},
      // echo 任意 JSON 值原样保留（OneBot 11 规范：echo 可为任意 JSON；aiocqhttp 1.4.4 实证为
      // dict {"seq":<int>}，按 string 过滤会静默丢弃 → 响应缺 echo → 对端 future 永不 resolve
      // → 180s 超时，E-3 根因）
      ...(payload.echo !== undefined ? { echo: payload.echo } : {}),
    };
    let resp: ActionResponse;
    try {
      resp = await this.dispatchAction(req, conn);
    } catch (err) {
      console.warn(`[conn] action ${req.action} 分发异常`, err);
      resp = failResponse(`action 处理异常：${describeWsError(err).message}`, Retcode.OPERATION_FAILED);
    }
    const response = { ...resp, ...(req.echo !== undefined ? { echo: req.echo } : {}) };
    try {
      await conn.ws?.send(JSON.stringify(serializeActionResponse(response)));
    } catch (err) {
      console.warn(`[conn] action 响应发送失败（action=${req.action}）`, err);
    }
  }

  /**
   * action 三档分发入口（公开挂载点：测试可注入请求直接验证三档行为）。
   * onAction 处理器先于默认分发遍历，首个返回非 void 响应者覆盖默认结果（契约语义）。
   */
  async dispatchAction(req: ActionRequest, conn?: Conn): Promise<ActionResponse> {
    const target = conn ?? this.onlyConnectedConn();
    if (!target) throw new Error('实例未连接，无法分发 action 请求');
    const ctx: EventContext = { instanceId: target.cfg.id };
    for (const handler of this.actionSubs) {
      const overridden = await handler(req, ctx);
      if (overridden) return overridden;
    }
    const tier = resolveActionTier(req.action);
    if (tier === 'fallback') {
      // 静默兜底：立即返回 ok 空响应，绝不让插件收到错误；被调用即留痕
      this.recordSilentFallback(req);
      return silentFallbackResponse(req.echo);
    }
    if (tier === 'simulated') return this.handleSimulated(req);
    return await this.handleReal(req, target);
  }

  // ------------------------------------------------------------------
  // 可模拟档
  // ------------------------------------------------------------------

  private handleSimulated(req: ActionRequest): ActionResponse {
    switch (req.action) {
      case 'get_version_info':
        return okResponse({
          app_name: 'AstrLink',
          app_version: this.deps.appVersion ?? __APP_VERSION__,
          protocol_version: ONEBOT_PROTOCOL_VERSION,
        });
      case 'get_status':
        // 与 heartbeat.status 共用同一口径（任务 onebot-4304）
        return okResponse({ ...ONLINE_STATUS });
      case 'can_send_image':
      case 'can_send_record':
        // can_send_record 声明覆盖语音+视频，表协议兼容（内部规格 §4.1）
        return okResponse({ yes: true });
      default:
        return failResponse(`未知的可模拟 action：${req.action}`, Retcode.ACTION_NOT_FOUND);
    }
  }

  // ------------------------------------------------------------------
  // 真实档（数据来自本地模型/存储）
  // ------------------------------------------------------------------

  private async handleReal(req: ActionRequest, conn: Conn): Promise<ActionResponse> {
    const params = req.params;
    switch (req.action) {
      case 'send_private_msg':
        return this.handleSendPrivate(params as unknown as SendPrivateMsgParams, conn);
      case 'send_group_msg':
        return this.handleSendGroupMsg(params as unknown as SendGroupMsgParams, conn);
      case 'send_msg':
        return this.handleSendAny(params as unknown as SendMsgParamsUnion, conn);
      case 'delete_msg':
        return this.handleDeleteMsg(params as unknown as DeleteMsgParams, conn);
      case 'get_msg':
        return this.handleGetMsg(params as unknown as GetMsgParams, conn);
      case 'get_forward_msg':
        // 合并转发发出与存档在 M2 实现（get_forward_msg 回查依赖 forwards 表，届时启用）
        return failResponse('合并转发存档不存在（M2 实现合并转发发出与存档）', Retcode.DATA_NOT_FOUND);
      case 'get_login_info':
        // 身份拆分（2026-11-30 用户拍板）：登录信息 = 机器人账号（实例派生 ID + 实例显示昵称），
        // 不再是用户虚拟身份——AstrBot 据此区分「机器人自己」与「发消息的用户」。
        return okResponse({ user_id: conn.selfId, nickname: this.botNickname(conn) });
      case 'get_friend_list': {
        // persona 好友（10000 恒在、置顶，listFriends 头部合成）+ 虚拟好友（contacts 表 friend）；
        // stranger 条目仅对联系人页可见（轻绑定 2026-11-22 拍板），协议响应过滤只回 friend
        const friends = (await this.deps.contacts.listFriends(conn.cfg.id)).filter(
          (f) => (f.kind ?? 'friend') === 'friend',
        );
        return okResponse(
          friends.map((f) => ({ user_id: f.userId, nickname: f.nickname, remark: f.remark })),
        );
      }
      case 'get_group_list': {
        // 虚拟群（contacts 表 group）；memberCount 实时计数，max 协议兼容缺省
        const groups = await this.deps.contacts.listGroups(conn.cfg.id);
        return okResponse(
          groups.map((g) => ({
            group_id: g.groupId,
            group_name: g.name,
            member_count: g.memberCount ?? 0,
            max_member_count: g.maxMemberCount ?? DEFAULT_GROUP_MAX_MEMBERS,
          })),
        );
      }
      case 'get_group_info':
        return this.handleGetGroupInfo(params as unknown as GetGroupInfoParams, conn);
      case 'get_group_member_list':
        return this.handleGetGroupMemberList(params as unknown as GetGroupInfoParams, conn);
      case 'get_group_member_info':
        return this.handleGetGroupMemberInfo(params as unknown as GetGroupMemberInfoParams, conn);
      case 'get_stranger_info':
        return this.handleGetStrangerInfo(params as unknown as GetStrangerInfoParams, conn);
      case 'get_image':
        return this.handleGetImage(params as unknown as GetImageParams, conn);
      default:
        // 真实档清单与分发判定不一致时的防御分支
        return failResponse(`未实现的真实档 action：${req.action}`, Retcode.ACTION_NOT_FOUND);
    }
  }

  /**
   * send_private_msg 寻址归一（决策 #20 修订，2026-11-22：事件 user_id ≡ session.peerId，两方向一致）：
   * - user_id ∈ {用户虚拟身份, 机器人派生 self_id, '10000'} → 主会话（peer=用户虚拟身份，标题 AstrBot）；
   * - 好友 ID → 好友会话（title/sender 昵称取 contacts：remark||nickname）；
   * - 未知 peer → 自动登记 stranger + ensureSession（title 兜底 `用户{userId}`，零报错铁律）。
   * 接收方向入账不上报消息事件帧（回声循环回归锚点，见 ingestIncomingMessage）；
   * 本地 Message.sender 恒为真实说话人且 sender.userId ≡ session.peerId（sessionStore 查找不变量）；
   * 插件回 send_private_msg(user_id=好友ID) 经本寻址落回好友会话，回复路由闭环。
   * 身份拆分（2026-11-30）：机器人 self_id 与用户虚拟身份是两个不同账号，主会话正常寻址的是用户 ID。
   */
  private async handleSendPrivate(params: SendPrivateMsgParams, conn: Conn): Promise<ActionResponse> {
    const userId = parseOneBotIdParam(params.user_id);
    if (!userId) return failResponse('user_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    // auto_escape=true：消息按纯文本原样发送，不解析 CQ 码
    const parsed =
      params.auto_escape === true && typeof params.message === 'string'
        ? { segments: [{ type: 'text' as const, data: { text: params.message } }], warnings: [] as string[] }
        : parseMessageInput(params.message);
    if (parsed.warnings.length > 0) console.debug('[conn] send_private_msg 消息解析降级', parsed.warnings);

    // 主会话：persona 在"与用户（虚拟身份）的私聊"里发言（寻址用户 ID / 机器人自身 / persona 10000
    // 均归一至此；身份拆分后机器人 self_id 与用户 ID 不同，AstrBot 正常寻址的是用户 ID）
    if (userId === conn.userId || userId === conn.selfId || userId === ASTRBOT_PEER_ID) {
      const session = await this.deps.session.ensureSession(conn.cfg.id, 'private', conn.userId, this.botNickname(conn));
      // sender.userId 恒等于会话 peerId（sessionStore 依赖 peer===sender 查找不变量），昵称统一 AstrBot
      const sender = { userId: conn.userId, nickname: ASTRBOT_NICKNAME };
      return await this.ingestIncomingMessage(conn, session, sender, parsed.segments);
    }

    // 好友/陌生人会话：显示名取联系人解析名（remark||nickname）；未知 peer 自动登记 stranger 兜底
    const knownName = await this.deps.contacts.resolveContactName(conn.cfg.id, userId);
    const nickname = knownName ?? (await this.deps.contacts.upsertStranger(conn.cfg.id, userId, `用户${userId}`));
    const session = await this.deps.session.ensureSession(conn.cfg.id, 'private', userId, nickname);
    const sender = { userId: session.peerId, nickname };
    return await this.ingestIncomingMessage(conn, session, sender, parsed.segments);
  }

  /** get_group_info：群存在→资料；不存在→DATA_NOT_FOUND(1200)（真实档语义失败，非静默兜底） */
  private async handleGetGroupInfo(params: GetGroupInfoParams, conn: Conn): Promise<ActionResponse> {
    const groupId = parseOneBotIdParam(params.group_id);
    if (!groupId) return failResponse('group_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    const group = (await this.deps.contacts.listGroups(conn.cfg.id)).find((g) => g.groupId === groupId);
    if (!group) return failResponse(`群不存在：${groupId}`, Retcode.DATA_NOT_FOUND);
    return okResponse({
      group_id: group.groupId,
      group_name: group.name,
      member_count: group.memberCount ?? 0,
      max_member_count: group.maxMemberCount ?? DEFAULT_GROUP_MAX_MEMBERS,
    });
  }

  /** get_group_member_list：群存在→成员全量数组；群不存在→DATA_NOT_FOUND（空群合法，返回 []）。
   *  身份拆分（2026-11-30）：列表恒附加两个合成条目（不落库，对齐好友 persona 合成先例）：
   *  - 用户（虚拟身份）：AstrBot 解析群消息 sender/at 段需要；
   *  - 机器人（实例派生 self_id + 实例显示昵称）：AstrBot 群聊上下文需要 bot 在成员列表中。
   *  成员表已有同 ID 行时不重复。 */
  private async handleGetGroupMemberList(params: GetGroupInfoParams, conn: Conn): Promise<ActionResponse> {
    const groupId = parseOneBotIdParam(params.group_id);
    if (!groupId) return failResponse('group_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    if (!(await this.groupExists(conn, groupId))) return failResponse(`群不存在：${groupId}`, Retcode.DATA_NOT_FOUND);
    const identity = await this.requireIdentity(conn.cfg.id);
    const members = await this.deps.contacts.listGroupMembers(conn.cfg.id, groupId);
    const mapped = members.map((m) => ({
      group_id: m.groupId,
      user_id: m.userId,
      nickname: m.nickname,
      card: m.card,
      role: m.role,
      level: 0,
    }));
    // 用户（虚拟身份）合成条目置顶（成员表无该 ID 行时）
    if (!mapped.some((m) => m.user_id === identity.qqNumber)) {
      mapped.unshift({
        group_id: groupId,
        user_id: identity.qqNumber,
        nickname: identity.nickname,
        card: '',
        role: 'member',
        level: 0,
      });
    }
    // 机器人（实例）合成条目：AstrBot 群聊上下文/at 段回查依赖 bot 在成员列表
    if (!mapped.some((m) => m.user_id === conn.selfId)) {
      mapped.push({
        group_id: groupId,
        user_id: conn.selfId,
        nickname: this.botNickname(conn),
        card: '',
        role: 'member',
        level: 0,
      });
    }
    return okResponse(mapped);
  }

  /** get_group_member_info：群与成员都在→单成员；群不存在或成员不在群→DATA_NOT_FOUND。
   *  身份拆分（2026-11-30）：机器人（conn.selfId）与用户（虚拟身份）均合成返回（不查成员表）——
   *  AstrBot 解析群消息 at 段时会回查对应资料，查不到会忽略 at 段（群聊唤醒断裂）或把发送者当陌生人（认错人）。 */
  private async handleGetGroupMemberInfo(params: GetGroupMemberInfoParams, conn: Conn): Promise<ActionResponse> {
    const groupId = parseOneBotIdParam(params.group_id);
    if (!groupId) return failResponse('group_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    const userId = parseOneBotIdParam(params.user_id);
    if (!userId) return failResponse('user_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    if (!(await this.groupExists(conn, groupId))) return failResponse(`群不存在：${groupId}`, Retcode.DATA_NOT_FOUND);
    const identity = await this.requireIdentity(conn.cfg.id);
    // 机器人（实例）合成条目
    if (userId === conn.selfId) {
      return okResponse({
        group_id: groupId,
        user_id: conn.selfId,
        nickname: this.botNickname(conn),
        card: '',
        role: 'member',
        level: 0,
      });
    }
    if (userId === identity.qqNumber) {
      // 用户（虚拟身份）合成条目（不落库，对齐好友 persona 合成先例）
      return okResponse({
        group_id: groupId,
        user_id: identity.qqNumber,
        nickname: identity.nickname,
        card: '',
        role: 'member',
        level: 0,
      });
    }
    const member = (await this.deps.contacts.listGroupMembers(conn.cfg.id, groupId)).find((m) => m.userId === userId);
    if (!member) return failResponse(`群成员不在群内或不存在：${userId}`, Retcode.DATA_NOT_FOUND);
    return okResponse({
      group_id: member.groupId,
      user_id: member.userId,
      nickname: member.nickname,
      card: member.card,
      role: member.role,
      level: 0,
    });
  }

  /**
   * get_stranger_info：好友→nickname/remark；群成员→nickname/card；内置实例好友（V9：实例派生
   * 机器人 ID，兼容旧 persona '10000'）→自定义昵称/备注（落库资料）；机器人（实例）→实例显示昵称；
   * 用户（虚拟身份）→身份昵称；都没有→自动登记 stranger 后返回 `用户{userId}`
   * （零报错铁律，绝不报 DATA_NOT_FOUND）。
   */
  private async handleGetStrangerInfo(params: GetStrangerInfoParams, conn: Conn): Promise<ActionResponse> {
    const userId = parseOneBotIdParam(params.user_id);
    if (!userId) return failResponse('user_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    // 内置实例好友条目恒可解析（V9：userId 即本实例机器人派生 ID；nickname/remark 为用户自定义资料）
    if (userId === conn.selfId || userId === ASTRBOT_PEER_ID) {
      const builtin = (await this.deps.contacts.listFriends(conn.cfg.id)).find((f) => f.origin === 'instance');
      return okResponse({
        user_id: userId,
        nickname: builtin?.nickname || ASTRBOT_NICKNAME,
        ...(builtin?.remark ? { remark: builtin.remark } : {}),
      });
    }
    const identity = await this.requireIdentity(conn.cfg.id);
    // 用户（虚拟身份）恒可解析——AstrBot 处理群消息 at 段/发送者资料时会回查本档，
    // 查不到会忽略 at 段（群聊唤醒断裂）或把发送者当陌生人（认错人）
    if (userId === identity.qqNumber) {
      return okResponse({ user_id: identity.qqNumber, nickname: identity.nickname });
    }
    const friend = (await this.deps.contacts.listFriends(conn.cfg.id)).find((f) => f.userId === userId);
    if (friend) {
      return okResponse({ user_id: userId, nickname: friend.nickname, ...(friend.remark ? { remark: friend.remark } : {}) });
    }
    const member = await this.deps.contacts.findGroupMember(conn.cfg.id, userId);
    if (member) {
      return okResponse({ user_id: userId, nickname: member.nickname, ...(member.card ? { card: member.card } : {}) });
    }
    // 自动登记 stranger（幂等，已登记沿用原名）后返回
    const nickname = await this.deps.contacts.upsertStranger(conn.cfg.id, userId, `用户${userId}`);
    return okResponse({ user_id: userId, nickname });
  }

  /** 群内角色（群消息事件/get_msg 用）：成员表查不到默认 member（用户/机器人未登记场景） */
  private async resolveGroupRole(instanceId: string, groupId: string, userId: string): Promise<GroupRole> {
    const member = (await this.deps.contacts.listGroupMembers(instanceId, groupId)).find((m) => m.userId === userId);
    return member?.role ?? 'member';
  }

  /** 群存在性检查（联系人数据层的 group 类条目） */
  private async groupExists(conn: Conn, groupId: string): Promise<boolean> {
    return (await this.deps.contacts.listGroups(conn.cfg.id)).some((g) => g.groupId === groupId);
  }

  /**
   * send_group_msg 真实档（INC-3 v0.4.0 升级，对照 Mock handleSendGroup 与 handleSendPrivate 先例）：
   * - group_id 非法 → BAD_PARAM 语义失败；虚拟身份缺失 → requireIdentity 抛错（调度层转语义失败）；
   * - 群不存在 → DATA_NOT_FOUND（先例 get_group_info：真实档语义失败，不静默兜底、不自动建群）；
   * - 消息解析复用 parseMessageInput（CQ 码/段数组双格式，与 handleSendPrivate 同一入口；
   *   auto_escape 参数与私聊同处理路径——均为归一化段数组入账）；
   * - ensureSession 建群会话（peer=群号，标题=群名，幂等）；
   * - 本地 Message.sender 恒取 persona 展示条目 {userId:'10000', nickname:'AstrBot'}，不得用
   *   identity.qqNumber——message-row 以 selfQQ 排除自己会导致 bot 消息不显名（persona 合成
   *   机制不动，'10000' 仅为发送者三元组口径，服务层合成不落库）；
   * - 经 ingestIncomingMessage 落库（内含零 wire 上报锚点，接收方向绝不上报消息事件帧，
   *   不另造入账路径）；响应 data.message_id 走 AstrLink ID 空间（与私聊同惯例）。
   */
  private async handleSendGroupMsg(params: SendGroupMsgParams, conn: Conn): Promise<ActionResponse> {
    const groupId = parseOneBotIdParam(params.group_id);
    if (!groupId) return failResponse('group_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    const parsed =
      params.auto_escape === true && typeof params.message === 'string'
        ? { segments: [{ type: 'text' as const, data: { text: params.message } }], warnings: [] as string[] }
        : parseMessageInput(params.message);
    if (parsed.warnings.length > 0) console.debug('[conn] send_group_msg 消息解析降级', parsed.warnings);
    await this.requireIdentity(conn.cfg.id);

    const group = (await this.deps.contacts.listGroups(conn.cfg.id)).find((g) => g.groupId === groupId);
    if (!group) return failResponse(`群不存在：${groupId}`, Retcode.DATA_NOT_FOUND);

    const session = await this.deps.session.ensureSession(conn.cfg.id, 'group', groupId, group.name);
    // sender 口径（INC-3 拍板 + V9）：bot 消息在本地以「本实例机器人身份」发言——
    // userId = 实例派生机器人 ID（与内置好友行、群成员合成条目同号），多实例互不混淆
    const sender = { userId: conn.selfId, nickname: this.botNickname(conn) };
    return await this.ingestIncomingMessage(conn, session, sender, parsed.segments);
  }

  /** send_msg：message_type/group_id 消歧 private|group（群分流 → send_group_msg 真实档，路由既有零改动） */
  private async handleSendAny(params: SendMsgParamsUnion, conn: Conn): Promise<ActionResponse> {
    const isGroup = params.message_type === 'group' || (params.group_id !== undefined && params.user_id === undefined);
    if (isGroup) return this.handleSendGroupMsg(params as unknown as SendGroupMsgParams, conn);
    return this.handleSendPrivate(params as unknown as SendPrivateMsgParams, conn);
  }

  /**
   * 统一入账：预留 message_id → 落库 → onEvent 本地推送 → 响应 message_id。
   * 接收方向（action 触发入账）一律不上报消息事件帧（回声循环回归锚点，2026-11-22 评审
   * 裁定）：真机实证该上报会把 bot 回复当用户消息回声给 AstrBot，触发 LLM 循环；M3b 群聊
   * ingest 沿用同规则。
   */
  private async ingestIncomingMessage(
    conn: Conn,
    session: Session,
    sender: { userId: string; nickname: string },
    segments: Segment[],
  ): Promise<ActionResponse> {
    const messageId = newMessageId();
    const replySeg = segments.find((seg) => seg.type === 'reply');
    let replyToMessageId: string | undefined;
    if (replySeg && replySeg.type === 'reply') {
      const replyId = typeof replySeg.data.id === 'string' ? replySeg.data.id : null;
      if (replyId && isValidOneBotId(replyId)) replyToMessageId = replyId;
    }
    const msg: Message = {
      localId: newLocalId(),
      messageId,
      instanceId: conn.cfg.id,
      sessionId: session.id,
      direction: 'receive',
      sender,
      segments,
      status: 'sent',
      time: nowUnixSec(),
      ...(replyToMessageId ? { replyToMessageId } : {}),
    };
    await this.deps.session.appendMessage(msg);

    // 群消息事件补 sender.role（私聊不输出；成员表查不到默认 member）
    const eventSender =
      session.type === 'group'
        ? { ...sender, role: await this.resolveGroupRole(conn.cfg.id, session.peerId, sender.userId) }
        : sender;
    const event =
      session.type === 'group'
        ? buildGroupMessageEvent({
            selfId: conn.selfId,
            messageId,
            groupId: session.peerId,
            userId: sender.userId,
            segments,
            sender: eventSender,
            time: msg.time,
          })
        : buildPrivateMessageEvent({
            selfId: conn.selfId,
            messageId,
            userId: session.peerId,
            segments,
            sender,
            time: msg.time,
          });
    // 仅本地 onEvent 出口（UI 镜像消费）；绝不回写 wire——回声循环根因即此处上报，已按裁定移除
    this.emitEvent(event, conn.cfg.id);
    return okResponse({ message_id: messageId });
  }

  /** delete_msg：标记本地撤回 + 上报 friend_recall/group_recall notice（M1 基础联动，内部规格 §4.6） */
  private async handleDeleteMsg(params: DeleteMsgParams, conn: Conn): Promise<ActionResponse> {
    const messageId = parseOneBotIdParam(params.message_id);
    if (!messageId) return failResponse('message_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    await this.requireIdentity(conn.cfg.id);

    const recalled = await this.deps.session.markRecalled(conn.cfg.id, messageId);
    if (!recalled) return failResponse(`消息不存在：${messageId}`, Retcode.DATA_NOT_FOUND);

    const event =
      recalled.session.type === 'group'
        ? buildNoticeEvent({
            selfId: conn.selfId,
            noticeType: 'group_recall',
            groupId: recalled.session.peerId,
            userId: recalled.senderUserId,
            operatorId: recalled.senderUserId,
            extra: { message_id: messageId },
          })
        : buildNoticeEvent({
            selfId: conn.selfId,
            noticeType: 'friend_recall',
            // friend_recall 的 user_id 对齐流身份恒等式（决策 #20 修订，2026-11-22）：
            // 取 session.peerId 而非消息 sender（私聊 sender ≡ peerId 同源一致）；group_recall 不动
            userId: recalled.session.peerId,
            extra: { message_id: messageId },
          });
    this.emitEvent(event, conn.cfg.id);
    try {
      await conn.ws?.send(JSON.stringify(serializeEvent(event)));
    } catch (err) {
      console.warn('[conn] 撤回 notice 上报失败', err);
    }
    return okResponse({});
  }

  /** get_msg：按 AstrLink 声明的 message_id 回查本地存档，返回完整 OneBot v11 消息对象
   *  （AstrBot 4.30.4 的引用回复回查依赖 message_type/group_id/self_id/user_id 等字段） */
  private async handleGetMsg(params: GetMsgParams, conn: Conn): Promise<ActionResponse> {
    const messageId = parseOneBotIdParam(params.message_id);
    if (!messageId) return failResponse('message_id 参数缺失或非法（应为纯数字字符串）', Retcode.BAD_PARAM);
    let msg: Message | null = await this.deps.session.getMessageByMessageId(conn.cfg.id, messageId);
    if (!msg) {
      // 跨实例回查仅限共享群（多 bot 同群回复/引用需要）；禁止借跨实例回查读取其它实例私聊消息
      const fallback = await this.deps.session.findMessageByMessageId(messageId);
      if (fallback) {
        const fallbackSession = await this.deps.session.getSessionById(fallback.sessionId);
        const sharedGroup =
          fallbackSession?.type === 'group' &&
          fallbackSession.instanceId !== conn.cfg.id &&
          (await this.deps.contacts.hasGroup(conn.cfg.id, fallbackSession.peerId));
        if (sharedGroup) msg = fallback;
      }
    }
    if (!msg) return failResponse(`消息不存在：${messageId}`, Retcode.DATA_NOT_FOUND);
    const session = await this.deps.session.getSessionById(msg.sessionId);
    if (!session) return failResponse(`消息所属会话不存在：${messageId}`, Retcode.DATA_NOT_FOUND);

    const isGroup = session.type === 'group';
    const role = isGroup ? await this.resolveGroupRole(msg.instanceId, session.peerId, msg.sender.userId) : undefined;
    return okResponse({
      message_type: session.type,
      message_id: messageId,
      real_id: messageId,
      self_id: conn.selfId,
      user_id: msg.sender.userId,
      ...(isGroup ? { group_id: session.peerId } : {}),
      time: msg.time,
      sender: {
        user_id: msg.sender.userId,
        nickname: msg.sender.nickname,
        ...(msg.sender.card ? { card: msg.sender.card } : {}),
        ...(role !== undefined ? { role } : {}),
      },
      message: segmentsToWireSegments(msg.segments),
      raw_message: segmentsHaveBase64(msg.segments) ? '' : segmentsToCQString(msg.segments),
      font: 0,
    });
  }

  /**
   * get_image 真实实现（AstrBot ImageResolver 候选键：file/file_id/id/image）：
   * 1. base64:// 直接返回；2. http(s)/file 经 media.readBase64 取字节包 base64://；
   * 3. 文件名/hash 候选：本实例历史 image 段（file/fileName 相等或 file 末尾匹配）回查，
   *    再查 media_cache（hash 前缀 / path 命中）读缓存文件；都不中 → 1200。
   * 错误文案统一脱敏（不含令牌/代理 URL 原文）。
   */
  private async handleGetImage(params: GetImageParams, conn: Conn): Promise<ActionResponse> {
    const rawCandidate = params.file ?? params.file_id ?? params.id ?? params.image;
    if (typeof rawCandidate !== 'string' || rawCandidate.trim().length === 0) {
      return failResponse('图片参数缺失或非法', Retcode.BAD_PARAM);
    }
    return await this.resolveImageCandidate(rawCandidate.trim(), conn, 0);
  }

  private async resolveImageCandidate(candidate: string, conn: Conn, depth: number): Promise<ActionResponse> {
    if (candidate.startsWith('base64://')) return okResponse({ file: candidate });
    if (candidate.startsWith('http://') || candidate.startsWith('https://') || candidate.startsWith('file://')) {
      try {
        const media = await this.deps.media.readBase64(candidate, { kind: 'image', instanceId: conn.cfg.id });
        if (!media.base64) return failResponse('图片不存在或无法读取', Retcode.DATA_NOT_FOUND);
        return okResponse({ file: `base64://${media.base64}` });
      } catch {
        return failResponse('图片不存在或无法读取', Retcode.DATA_NOT_FOUND);
      }
    }
    if (depth < 1) {
      const fileFromMessage = await this.findImageFileCandidate(conn.cfg.id, candidate);
      if (fileFromMessage && fileFromMessage !== candidate) {
        return await this.resolveImageCandidate(fileFromMessage, conn, depth + 1);
      }
    }
    const cachePath = await this.findMediaCachePath(candidate);
    if (cachePath) {
      const reader = this.deps.media as unknown as { readCacheBase64?: (path: string) => Promise<string> };
      if (typeof reader.readCacheBase64 === 'function') {
        try {
          const base64 = await reader.readCacheBase64(cachePath);
          if (base64) return okResponse({ file: `base64://${base64}` });
        } catch {
          // 落到 1200
        }
      }
    }
    return failResponse('图片不存在或无法读取', Retcode.DATA_NOT_FOUND);
  }

  /** 本实例历史消息中找 image 段（file/fileName 等于候选，或 file 末尾匹配候选） */
  private async findImageFileCandidate(instanceId: string, candidate: string): Promise<string | null> {
    try {
      const db = await this.deps.db;
      const rows = await db.select<{ content_json: string }>(
        'SELECT content_json FROM messages WHERE instance_id = $1 ORDER BY time DESC LIMIT 500',
        [instanceId],
      );
      for (const row of rows) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(row.content_json);
        } catch {
          continue;
        }
        if (!Array.isArray(parsed)) continue;
        for (const seg of parsed as Segment[]) {
          if (!seg || seg.type !== 'image') continue;
          const data = seg.data as { file?: string; fileName?: string };
          const file = typeof data.file === 'string' ? data.file : '';
          const fileName = typeof data.fileName === 'string' ? data.fileName : '';
          if (!file) continue;
          if (file === candidate || fileName === candidate) return file;
          // 模糊尾匹配需足够区分度（带扩展名的文件名 ≥5 字符，或长哈希/路径 ≥8 字符），避免短候选误命中
          if ((candidate.includes('.') && candidate.length >= 5) || candidate.length >= 8) {
            if (file.endsWith(candidate)) return file;
          }
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  /** media_cache 表按 hash 前缀 / path 命中 */
  private async findMediaCachePath(candidate: string): Promise<string | null> {
    try {
      const db = await this.deps.db;
      const rows = await db.select<{ hash: string; path: string }>('SELECT hash, path FROM media_cache LIMIT 500');
      for (const row of rows) {
        const hash = row.hash ?? '';
        const path = row.path ?? '';
        if (hash === candidate || path === candidate) return path || null;
        if (candidate.length >= 8 && hash.startsWith(candidate)) return path || null;
        if (candidate.length >= 8 && path.length > 0 && path.endsWith(candidate)) return path;
      }
    } catch {
      return null;
    }
    return null;
  }

  // ------------------------------------------------------------------
  // 出站消息（发送 outbox，工厂接线 session.appendMessage(send) → 此处上报）
  // ------------------------------------------------------------------
  /**
   * 发送方向消息上报 WS（未连接时不投递，状态由 store 依连接状态处置）。
   * 出站恒等式（决策 #20 修订，2026-11-22）：私聊事件 user_id = session.peerId——主会话
   * peer=用户虚拟身份；好友会话上报 user_id=好友ID，AstrBot 插件回 send_private_msg(user_id=好友ID)
   * 落回好友会话（回复路由闭环）。身份拆分（2026-11-30）：wire self_id = 实例派生机器人 ID，
   * 与主会话 user_id（用户虚拟身份）不同，AstrBot 不再把机器人与用户认成同一人。
   * 私聊 wire sender 分支式：aiocqhttp 私聊寻址与回复收件人均取 sender.user_id（真机实证），
   * 非主会话（好友/陌生人）sender 必须 ≡ session.peerId 才能闭环——persona 口径
   * {userId: session.peerId, nickname: session.title || `用户{peerId}`}；主会话与群聊分支
   * 维持真实说话人身份（虚拟身份）不变；本地 Message.sender 口径不变。
   */
  async handleLocalSend(msg: Message): Promise<MessageStatus> {
    const conn = this.conns.get(msg.instanceId);
    if (!conn || !conn.ws || conn.state.status !== 'connected') {
      await this.deps.session.updateMessageStatus(msg.localId, 'failed').catch(() => undefined);
      return 'failed';
    }
    try {
      const session = await this.deps.session.getSessionById(msg.sessionId);
      if (!session) {
        await this.deps.session.updateMessageStatus(msg.localId, 'failed').catch(() => undefined);
        return 'failed';
      }
      const identity = await this.requireIdentity(conn.cfg.id);
      const ws = conn.ws;
      if (!ws || conn.state.status !== 'connected') {
        throw new Error('实例连接已断开');
      }
      const messageId = msg.messageId ?? newMessageId();
      // 私聊非主会话 → persona sender（userId ≡ session.peerId，昵称取会话标题，空标题兜底
      // `用户{peerId}` 写死不留待定）；主会话/群聊 → 真实说话人（虚拟身份）。
      // 群聊补 sender.role（用户在群成员表查不到时默认 member）；私聊恒不输出 role。
      const sender =
        session.type === 'group'
          ? {
              userId: identity.qqNumber,
              nickname: identity.nickname,
              role: await this.resolveGroupRole(conn.cfg.id, session.peerId, identity.qqNumber),
            }
          : session.peerId !== identity.qqNumber
            ? { userId: session.peerId, nickname: session.title || `用户${session.peerId}` }
            : { userId: identity.qqNumber, nickname: identity.nickname };
      // 群聊唤醒口径（2026-12-14 用户拍板）：**不再自动前置 at 本实例机器人**。
      // 以前「用户没 @ 就补一个 at(conn.selfId)」会让该实例的 AstrBot 每条群消息都看到
      // 「@ 自己」→ 无条件抢答；是否唤醒现在完全由用户手动 @ 决定（wire 段数组零改写）。
      const event =
        session.type === 'group'
          ? buildGroupMessageEvent({
              selfId: conn.selfId,
              messageId,
              groupId: session.peerId,
              userId: identity.qqNumber,
              segments: msg.segments,
              sender,
              time: msg.time,
            })
          : buildPrivateMessageEvent({
              selfId: conn.selfId,
              messageId,
              // 流身份恒等式：事件 user_id ≡ session.peerId（出站方向改造点，决策 #20 修订）
              userId: session.peerId,
              segments: msg.segments,
              sender,
              time: msg.time,
            });
      // 群聊唤醒口径（2026-12-14 用户拍板）：**不再自动 @ 本实例机器人**——是否唤醒由用户
      // 手动 @ 决定（此前自动前置 at 会让群所属实例的 bot 每条都看到「@ 自己」而抢答）。
      // wire segments 即用户输入的段数组，零改写。
      await ws.send(JSON.stringify(serializeEvent(event)));
      await this.deps.session.updateMessageStatus(msg.localId, 'sent', messageId);
      // 多 bot 群聊（2026-12-14）：群消息全量扇出到「同号群存在于其 contacts」的其它实例连接，
      // 让各实例的 AstrBot 都能看到这条消息并按自己的 @ 命中情况决定是否唤醒。
      if (session.type === 'group') {
        await this.fanoutGroupMessage({ origin: conn, session, msg, sender });
      }
      return 'sent';
    } catch (err) {
      console.warn(`[conn] 消息上报失败，状态置 failed（localId=${msg.localId}）`, err);
      await this.deps.session.updateMessageStatus(msg.localId, 'failed').catch(() => undefined);
      return 'failed';
    }
  }

  /**
   * 群消息扇出（2026-12-14 用户拍板「全量扇出 + 同群聚合」的多 bot 群聊）：
   * 把同一条群消息作为 message 事件推给「其它实例」的连接——条件是那个实例的 contacts 里
   * 存在同号群（真实群，或跨实例机器人入群时由 contacts.ensureMirrorGroup 建的镜像群）。
   * - 每份事件的 self_id 用**目标实例**的机器人 ID，at 段原样保留：用户 @ 了哪个实例的机器人，
   *   就只有那个实例的 AstrBot 命中唤醒；其余实例只见到群消息（用于上下文，不回复）。
   * - 只上 wire，不落本地库、不发本地 onEvent：扇出不是本地会话历史；各实例的回复经自己的
   *   send_group_msg 回流到该实例的同号群会话，UI 按群号聚合展示。
   * - 单个目标失败（未连接 / 写失败 / 无群行）不影响主实例与其它目标。
   */
  private async fanoutGroupMessage(args: {
    origin: Conn;
    session: Session;
    msg: Message;
    sender: EventSender;
  }): Promise<void> {
    const groupId = args.session.peerId;
    for (const [instanceId, other] of this.conns) {
      if (instanceId === args.origin.cfg.id) continue;
      if (!other.ws || other.state.status !== 'connected') continue;
      try {
        if (!(await this.deps.contacts.hasGroup(instanceId, groupId))) continue;
        const role = await this.resolveGroupRole(instanceId, groupId, args.sender.userId);
        const event = buildGroupMessageEvent({
          selfId: other.selfId,
          messageId: args.msg.messageId ?? newMessageId(),
          groupId,
          userId: args.sender.userId,
          segments: args.msg.segments,
          sender: { ...args.sender, role },
          time: args.msg.time,
        });
        await other.ws.send(JSON.stringify(serializeEvent(event)));
      } catch (err) {
        console.debug(`[conn] 群消息扇出失败（instanceId=${instanceId}）`, err);
      }
    }
  }

  // ------------------------------------------------------------------
  // callAction（内部预留：受控透传，M1 无调用方）
  // ------------------------------------------------------------------

  async callAction<T = unknown>(
    action: string,
    params: Record<string, unknown>,
    opts?: CallActionOptions,
  ): Promise<ActionResponse<T>> {
    const conn = opts?.instanceId ? this.conns.get(opts.instanceId) : this.onlyConnectedConn();
    if (!conn || !conn.ws || conn.state.status !== 'connected') {
      throw new Error(`实例未连接，无法发起 action：${action}`);
    }
    const echo = `astrlink-${Date.now()}-${(this.echoSeq += 1)}`;
    return new Promise<ActionResponse<T>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingActions.delete(echo);
        reject(new Error(`action 响应超时（${CALL_ACTION_TIMEOUT_MS / 1000}s）：${action}`));
      }, CALL_ACTION_TIMEOUT_MS);
      this.pendingActions.set(echo, {
        instanceId: conn.cfg.id,
        resolve: (resp) => {
          clearTimeout(timer);
          resolve(resp as ActionResponse<T>);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      void conn.ws!
        .send(JSON.stringify({ action, params, echo }))
        .catch((err: unknown) => {
          clearTimeout(timer);
          this.pendingActions.delete(echo);
          reject(new Error(`action 发送失败：${describeWsError(err).message}`));
        });
    });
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

  subscribeState(cb: (s: ConnectionState) => void): Unsubscribe {
    this.stateSubs.add(cb);
    // 订阅时立即回放当前已知状态（契约语义）
    for (const conn of this.conns.values()) cb({ ...conn.state });
    return () => this.stateSubs.delete(cb);
  }

  /** 静默兜底留痕只读副本（沿用阶段一 Mock 适配器语义；调试/演示用） */
  getSilentFallbackLog(): readonly SilentFallbackRecord[] {
    return [...this.silentLog];
  }

  // ------------------------------------------------------------------
  // 内部工具
  // ------------------------------------------------------------------

  private setState(conn: Conn, patch: Partial<ConnectionState>): void {
    conn.state = { ...conn.state, ...patch, instanceId: conn.cfg.id };
    const snapshot = { ...conn.state };
    for (const cb of this.stateSubs) cb(snapshot);
  }

  /** 无实例上下文的状态广播（connect 前置校验失败路径） */
  private broadcastState(state: ConnectionState): void {
    for (const cb of this.stateSubs) cb(state);
  }

  private emitEvent(event: OneBotEvent, instanceId: string): void {
    const ctx: EventContext = { instanceId };
    for (const cb of this.eventSubs) cb(event, ctx);
  }

  /** 唯一已连接实例（M1 单实例主视角；M4 多实例由 opts.instanceId 指定） */
  private onlyConnectedConn(): Conn | null {
    for (const conn of this.conns.values()) {
      if (conn.state.status === 'connected') return conn;
    }
    return null;
  }

  /** 机器人昵称：实例显示昵称（displayName）trim 非空，否则 AstrBot 默认昵称 */
  private botNickname(conn: Conn): string {
    return conn.cfg.displayName?.trim() || ASTRBOT_NICKNAME;
  }

  private async requireIdentity(instanceId?: string): Promise<VirtualIdentity> {
    const identity = await this.deps.contacts.getVirtualIdentity();
    if (!identity?.qqNumber) {
      const message = t('尚未配置虚拟身份（账号 ID），请先完成虚拟身份向导');
      throw new Error(instanceId ? `${message}（instanceId=${instanceId}）` : message);
    }
    return identity;
  }

  /** 生效配置：库为真源（token 掩码穿透），库不可达时回退传入配置 */
  private async resolveEffectiveConfig(cfg: InstanceConfig): Promise<InstanceConfig> {
    try {
      const db = await this.deps.db;
      const rows = await db.select<{
        id: string;
        name: string;
        ws_url: string;
        access_token: string | null;
        heartbeat_interval: number;
        enabled: number;
        display_name: string | null;
        avatar_path: string | null;
      }>('SELECT * FROM instances WHERE id = $1', [cfg.id]);
      const row = rows[0];
      if (!row) return cfg;
      const secrets = this.deps.secrets ?? createDefaultSecretStore();
      const resolvedToken = await resolveStoredToken(db, secrets, row.id, row.access_token);
      return {
        id: row.id,
        name: row.name,
        wsUrl: row.ws_url,
        ...(resolvedToken ? { accessToken: resolvedToken } : {}),
        heartbeatIntervalSec: Number(row.heartbeat_interval) || DEFAULT_HEARTBEAT_INTERVAL_SEC,
        enabled: Number(row.enabled) === 1,
        // 身份拆分：机器人昵称/头像取实例显示资料；bot_self_id 列已停用（2026-12-03），不映射
        ...(row.display_name ? { displayName: row.display_name } : {}),
        ...(row.avatar_path ? { avatarPath: row.avatar_path } : {}),
      };
    } catch (err) {
      console.warn(`[conn] 读取实例配置失败，使用传入配置（instanceId=${cfg.id}）`, err);
      return cfg;
    }
  }

  /** 断线/拆链时立刻取消该实例所有在途 callAction，避免空等 30s 超时 */
  private rejectPendingActions(instanceId: string, reason: string): void {
    const err = new Error(reason);
    for (const [echo, entry] of [...this.pendingActions.entries()]) {
      if (entry.instanceId !== instanceId) continue;
      this.pendingActions.delete(echo);
      entry.reject(err);
    }
  }

  private recordSilentFallback(req: ActionRequest): void {
    this.silentLog.push({ time: nowUnixSec(), action: req.action, ...(req.echo !== undefined ? { echo: req.echo } : {}) });
    if (this.silentLog.length > SILENT_LOG_LIMIT) this.silentLog.splice(0, this.silentLog.length - SILENT_LOG_LIMIT);
    console.debug(`[conn] 静默兜底 action=${req.action} echo=${req.echo ?? '-'}`);
  }
}
