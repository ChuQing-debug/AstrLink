/**
 * IInstanceService：实例配置 CRUD 与连接测试。
 * 校验规则（实现层强制，SPEC §3.1）：远端实例（wsUrl 主机非 localhost/127.0.0.1/::1）必须配置 access_token。
 */
import type { InstanceConfig } from '@/types';

/** 连接测试结果 */
export interface ConnectionTestResult {
  /** 是否可连 */
  ok: boolean;
  /** 结果说明（失败原因或成功详情；不含凭据） */
  detail: string;
}

/** 实例服务接口 */
export interface IInstanceService {
  /** 全部实例配置 */
  list(): Promise<InstanceConfig[]>;
  /** 新建（id 为空时）或更新实例配置；校验失败抛出中文错误说明 */
  save(cfg: InstanceConfig): Promise<InstanceConfig>;
  /** 删除实例（关联会话/消息级联清除） */
  remove(id: string): Promise<void>;
  /** 连接测试（真实适配器发起一次性 WS 握手；Mock 适配器按校验规则模拟） */
  testConnection(cfg: InstanceConfig): Promise<ConnectionTestResult>;
}
