/**
 * MockInstanceService：内存实例配置 CRUD + 模拟连接测试。
 * 校验规则与 Tauri 适配器一致（委托共享实现，SPEC §3.1：远端实例强制 access_token）。
 */
import type { ConnectionTestResult, IInstanceService } from '@/services/instance';
import type { InstanceConfig } from '@/types';
import { newLocalId, nowUnixSec, validateInstanceConfig } from '@/services/utils';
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
    return [{ ...this.world.instance, accessToken: this.world.instance.accessToken ? '******' : undefined }];
  }

  async save(cfg: InstanceConfig): Promise<InstanceConfig> {
    const error = validateInstance(cfg);
    if (error) throw new Error(error);
    const saved: InstanceConfig = {
      ...cfg,
      id: cfg.id || newLocalId(),
      heartbeatIntervalSec: cfg.heartbeatIntervalSec > 0 ? cfg.heartbeatIntervalSec : 15,
    };
    if (cfg.id === this.world.instance.id || !cfg.id) {
      // mock 世界仅维护单实例：同 id 更新或以新配置替换种子实例
      this.world.instance = { ...saved };
    }
    return { ...saved };
  }

  async remove(id: string): Promise<void> {
    if (id === this.world.instance.id) {
      throw new Error('mock 环境种子实例不可删除（真实适配器按级联策略删除）');
    }
  }

  async testConnection(cfg: InstanceConfig): Promise<ConnectionTestResult> {
    const error = validateInstance(cfg);
    if (error) return { ok: false, detail: error };
    return { ok: true, detail: `配置校验通过（mock 环境模拟成功，时间 ${nowUnixSec()}）；真实拨测在阶段二接入` };
  }
}
