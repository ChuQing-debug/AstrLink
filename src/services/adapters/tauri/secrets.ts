/**
 * 实例 access_token 系统凭据库适配：
 * - 桌面运行时经 Tauri IPC 写入系统原生凭据管理器（Windows Credential Manager / Keychain / Secret Service）；
 * - 单测或无 Tauri 运行时回退内存存储（可由测试显式注入）；
 * - SQLite `instances.access_token` 列仅保存占位符 `'__keyring__'`（或 NULL），杜绝凭据明文落库；
 * - 兼容升级：读取到旧版明文 token 时自动迁入系统凭据库并抹除库内明文。
 */
import { invoke } from '@tauri-apps/api/core';

import type { SqlDriver } from './db';

/** SQLite 中表示“真实 token 已托管于系统凭据库”的哨兵值 */
export const KEYRING_SENTINEL = '__keyring__';

export interface SecretStore {
  get(instanceId: string): Promise<string | null>;
  set(instanceId: string, token: string): Promise<void>;
  delete(instanceId: string): Promise<void>;
  clear(instanceIds: string[]): Promise<void>;
}

export function createTauriSecretStore(): SecretStore {
  return {
    get: (instanceId) => invoke<string | null>('secret_get_token', { instanceId }),
    set: (instanceId, token) => invoke<void>('secret_set_token', { instanceId, token }),
    delete: (instanceId) => invoke<void>('secret_delete_token', { instanceId }),
    clear: (instanceIds) => invoke<void>('secret_clear_tokens', { instanceIds }),
  };
}

export function createMemorySecretStore(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(instanceId) {
      return map.get(instanceId) ?? null;
    },
    async set(instanceId, token) {
      if (!token) map.delete(instanceId);
      else map.set(instanceId, token);
    },
    async delete(instanceId) {
      map.delete(instanceId);
    },
    async clear(instanceIds) {
      for (const id of instanceIds) map.delete(id);
    },
  };
}

export function createDefaultSecretStore(): SecretStore {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    return createTauriSecretStore();
  }
  return createMemorySecretStore();
}

/**
 * 解析库内 access_token 列：
 * - 空 → null；
 * - 哨兵 `'__keyring__'` → 从系统凭据库读取；
 * - 旧版明文 → 自动迁入系统凭据库并将库内改写为 `'__keyring__'`。
 */
export async function resolveStoredToken(
  db: SqlDriver,
  secrets: SecretStore,
  instanceId: string,
  dbValue: string | null | undefined,
): Promise<string | null> {
  if (!dbValue) return null;
  if (dbValue === KEYRING_SENTINEL) {
    return secrets.get(instanceId);
  }
  try {
    await secrets.set(instanceId, dbValue);
    await db.execute('UPDATE instances SET access_token = $2 WHERE id = $1', [instanceId, KEYRING_SENTINEL]);
  } catch (err) {
    console.warn(`[secrets] 迁移实例 token 到系统凭据库失败（instanceId=${instanceId}）`, err);
  }
  return dbValue;
}
