/**
 * MockInstanceService：内存实例配置 CRUD + 模拟连接测试（多实例并存）。
 * 校验规则与 Tauri 适配器一致（委托共享实现，SPEC §3.1：远端实例强制 access_token）。
 */
import type { ConnectionTestResult, IInstanceService } from '@/services/instance';
import type { InstanceConfig } from '@/types';
import { newLocalId, normalizeWsUrl, nowUnixSec, validateInstanceConfig, wsOriginKey } from '@/services/utils';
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
    const error = validateInstance({ ...cfg, wsUrl });
    if (error) throw new Error(error);
    const id = cfg.id || newLocalId();
    // 身份拆分（V7）：机器人账号 ID 必须全局唯一且 ≠ 虚拟身份（用户账号）
    const botSelfId = cfg.botSelfId?.trim() || undefined;
    if (botSelfId) {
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
      heartbeatIntervalSec: cfg.heartbeatIntervalSec > 0 ? cfg.heartbeatIntervalSec : 15,
      ...(botSelfId ? { botSelfId } : {}),
    };
    if (!botSelfId) delete saved.botSelfId;
    const idx = this.world.instances.findIndex((inst) => inst.id === saved.id);
    if (idx >= 0) {
      this.world.instances[idx] = { ...saved };
    } else {
      this.world.instances.push({ ...saved });
    }
    // 机器人账号不是好友：配置 botSelfId 后清理同 ID 的 friend/stranger 条目
    if (botSelfId) {
      this.world.friends = this.world.friends.filter(
        (f) => !(f.instanceId === id && f.userId === botSelfId),
      );
      this.world.strangers = this.world.strangers.filter(
        (f) => !(f.instanceId === id && f.userId === botSelfId),
      );
    }
    // 当前生效实例（mock 连接服务的连接目标）配置随保存同步
    if (saved.id === this.world.instance.id) {
      this.world.instance = { ...saved };
    }
    return { ...saved };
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
    this.world.instances = this.world.instances.filter((inst) => inst.id !== id);
  }

  async testConnection(cfg: InstanceConfig): Promise<ConnectionTestResult> {
    const error = validateInstance(cfg);
    if (error) return { ok: false, detail: error };
    return { ok: true, detail: `配置校验通过（mock 环境模拟成功，时间 ${nowUnixSec()}）；真实拨测在阶段二接入` };
  }
}
