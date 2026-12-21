/**
 * MockInstanceService：内存实例配置 CRUD + 模拟连接测试（多实例并存）。
 * 校验规则与 Tauri 适配器一致（委托共享实现，内部规格 §3.1：远端实例强制 access_token）。
 */
import type { ConnectionTestResult, IInstanceService } from '@/services/instance';
import type { InstanceConfig } from '@/types';
import { PERSONA_PEER_ID, instanceFriendDefaultName } from '@/services/contacts';
import { deriveBotSelfId, newLocalId, normalizeWsUrl, nowUnixSec, validateInstanceConfig, wsOriginKey } from '@/services/utils';
import type { MockWorld } from './world';

/** 远端实例校验（供 save 与 testConnection 共用；规则统一在 services/utils 实现） */
export function validateInstance(cfg: InstanceConfig): string | null {
  return validateInstanceConfig(cfg);
}

/** Mock 实例服务 */
export class MockInstanceService implements IInstanceService {
  private world: MockWorld;

  constructor(world: MockWorld) {
    this.world = world;
  }

  async list(): Promise<InstanceConfig[]> {
    // 不回传 accessToken 明文（D7：UI 永不明文回显）；真实适配器同样只回传掩码
    return this.world.instances.map((inst) => ({ ...inst, accessToken: inst.accessToken ? '******' : undefined }));
  }

  async save(cfg: InstanceConfig): Promise<InstanceConfig> {
    // wsUrl 规范化（路径可省略自动补 /ws），与 Tauri 适配器同口径
    const wsUrl = normalizeWsUrl(cfg.wsUrl);
    const id = cfg.id || newLocalId();
    const prevInstance = this.world.instances.find((inst) => inst.id === id);
    // 掩码回写保护：空值或 '******' 沿用原 token，避免编辑态误清空或明文回显
    const resolvedToken = this.resolveToken(cfg);
    const error = validateInstance({ ...cfg, wsUrl, ...(resolvedToken ? { accessToken: resolvedToken } : {}) });
    if (error) throw new Error(error);
    // 身份拆分（V7）：机器人账号 ID 必须全局唯一且 ≠ 虚拟身份（用户账号）
    const botSelfId = cfg.botSelfId?.trim() || undefined;
    if (botSelfId) {
      if (botSelfId === PERSONA_PEER_ID) {
        throw new Error(`机器人账号 ID 不能使用系统保留值 ${PERSONA_PEER_ID}`);
      }
      if (botSelfId === this.world.identity?.qqNumber) {
        throw new Error('机器人账号 ID 不能与虚拟身份（用户账号）相同');
      }
      const dupBot = this.world.instances.find((inst) => inst.id !== id && inst.botSelfId === botSelfId);
      if (dupBot) {
        throw new Error(`机器人账号 ID ${botSelfId} 已被实例「${dupBot.name}」使用`);
      }
    }
    // 唯一性校验：同一地址+端口只允许一个实例；编辑自身除外（与 Tauri 适配器同语义）
    const origin = wsOriginKey(wsUrl);
    if (origin) {
      const dup = this.world.instances.find((inst) => inst.id !== id && wsOriginKey(inst.wsUrl) === origin);
      if (dup) {
        throw new Error(`已存在连接相同地址与端口的实例「${dup.name}」，请直接编辑该实例或更换地址/端口`);
      }
    }
    const saved: InstanceConfig = {
      ...cfg,
      wsUrl,
      id,
      ...(resolvedToken ? { accessToken: resolvedToken } : {}),
      heartbeatIntervalSec: cfg.heartbeatIntervalSec > 0 ? cfg.heartbeatIntervalSec : 15,
      ...(botSelfId ? { botSelfId } : {}),
    };
    if (!resolvedToken) delete saved.accessToken;
    if (!botSelfId) delete saved.botSelfId;
    const idx = this.world.instances.findIndex((inst) => inst.id === saved.id);
    if (idx >= 0) {
      this.world.instances[idx] = { ...saved };
    } else {
      this.world.instances.push({ ...saved });
    }
    // V9：同步内置实例好友（每实例一条 origin='instance'），userId = 本实例机器人派生 ID
    // （与 Tauri UPSERT_INSTANCE_FRIEND_SQL 同语义）；dirty=1 时保留用户自定义昵称/头像
    const builtinName = instanceFriendDefaultName(saved);
    const selfIdForBot = this.world.identity?.qqNumber;
    const instanceBotId = deriveBotSelfId(
      id,
      [selfIdForBot, PERSONA_PEER_ID].filter((x): x is string => Boolean(x)),
    );
    // V9 兼容：旧常量内置行（userId='10000'）重键到派生 ID（保留自定义昵称/头像，幂等）
    const legacyBuiltin = this.world.friends.find(
      (f) => f.instanceId === id && f.userId === PERSONA_PEER_ID && f.origin === 'instance',
    );
    if (legacyBuiltin && !this.world.friends.some((f) => f.instanceId === id && f.userId === instanceBotId)) {
      legacyBuiltin.userId = instanceBotId;
    }
    const builtin = this.world.friends.find(
      (f) => f.instanceId === id && f.origin === 'instance',
    );
    if (!builtin) {
      this.world.friends.push({
        instanceId: id,
        userId: instanceBotId,
        nickname: builtinName,
        remark: '',
        kind: 'friend',
        origin: 'instance',
        ...(saved.avatarPath ? { avatarPath: saved.avatarPath } : {}),
      });
    } else if (builtin.dirty !== true) {
      builtin.nickname = builtinName;
      builtin.origin = 'instance';
      builtin.kind = 'friend';
      if (saved.avatarPath) builtin.avatarPath = saved.avatarPath;
      else delete builtin.avatarPath;
    }
    // 机器人账号不是好友（2026-12-03：恒清理实例派生 ID；兼容旧配置值/旧库值；内置条目不清理）
    const cleanupIds = new Set<string>();
    cleanupIds.add(instanceBotId);
    if (botSelfId) cleanupIds.add(botSelfId);
    if (prevInstance?.botSelfId) cleanupIds.add(prevInstance.botSelfId);
    cleanupIds.delete(PERSONA_PEER_ID);
    this.world.friends = this.world.friends.filter(
      (f) => f.origin === 'instance' || !(f.instanceId === id && cleanupIds.has(f.userId)),
    );
    this.world.strangers = this.world.strangers.filter(
      (f) => !(f.instanceId === id && cleanupIds.has(f.userId)),
    );
    // 当前生效实例（mock 连接服务的连接目标）配置随保存同步
    if (saved.id === this.world.instance.id) {
      this.world.instance = { ...saved };
    }
    // D7：永不向调用方回传明文 accessToken，统一返回掩码形态
    return {
      ...saved,
      ...(saved.accessToken ? { accessToken: '******' } : {}),
    };
  }

  async remove(id: string): Promise<void> {
    if (id === this.world.instance.id) {
      throw new Error('mock 环境当前生效实例不可删除（真实适配器按级联策略删除）');
    }
    // 级联清理该实例的会话与消息（与真实适配器 FK CASCADE 语义对齐）
    for (const [sessionId, session] of [...this.world.sessions]) {
      if (session.instanceId === id) {
        this.world.sessions.delete(sessionId);
        this.world.messages.delete(sessionId);
      }
    }
    // 联系人/群/群成员/陌生人随实例删除（V8 好友列表绑定实例名单；此前 mock 遗漏联系人级联）
    this.world.friends = this.world.friends.filter((f) => f.instanceId !== id);
    this.world.strangers = this.world.strangers.filter((s) => s.instanceId !== id);
    this.world.groups = this.world.groups.filter((g) => g.instanceId !== id);
    this.world.members = this.world.members.filter((m) => m.instanceId !== id);
    // 操作持久化：该实例墓碑随实例删除（与 Tauri 外键级联口径一致）
    for (const key of [...this.world.tombstones]) {
      if (key.startsWith(`friend:${id}:`) || key.startsWith(`group:${id}:`)) this.world.tombstones.delete(key);
    }
    this.world.instances = this.world.instances.filter((inst) => inst.id !== id);
  }

  async testConnection(cfg: InstanceConfig): Promise<ConnectionTestResult> {
    // 编辑态拨测 token 回填（与 Tauri 适配器 Bug D 修复同语义）：掩码/留空且有实例 id 时沿用原值
    const token = this.resolveToken(cfg);
    const error = validateInstance({ ...cfg, ...(token ? { accessToken: token } : {}) });
    if (error) return { ok: false, detail: error };
    return { ok: true, detail: `配置校验通过（mock 环境模拟成功，时间 ${nowUnixSec()}）；真实拨测在阶段二接入` };
  }

  /** 编辑态 token 解析：明文优先；掩码 '******' 或留空时沿用 world 中原值（新建无原值则为空） */
  private resolveToken(cfg: InstanceConfig): string | undefined {
    if (cfg.accessToken && cfg.accessToken !== '******') return cfg.accessToken;
    return cfg.id ? this.world.instances.find((inst) => inst.id === cfg.id)?.accessToken : undefined;
  }
}
