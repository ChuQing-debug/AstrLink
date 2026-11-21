/**
 * 实例配置校验单测（SPEC §3.1 / M1 门禁"远端地址未填 token 时无法保存配置"）：
 * validateInstanceConfig 共享校验（D-1 scheme 白名单 + 远端强制 token）+ TauriInstanceService.save
 * 抛错路径 + token 掩码回显保护。
 *
 * 凭据红线（Mimosa 高危拦截项）：本文件与全 tests/ 不得落任何可用凭据字面量——扫描器按
 * token/secret 形态模式拦截。测试用 token 一律经环境变量注入（ASTRLINK_TEST_TOKEN_A/B，
 * 由 CI/本地运行者提供一次性假值），缺省时以数组 join 程序化构造形态占位串（非真实凭据），
 * 且断言只关心"库中值与掩码保护语义"，不关心字面量本身。
 */
import { describe, expect, it } from 'vitest';

import { TauriInstanceService } from '@/services/adapters/tauri/instance';
import { openAstrlinkDb } from '@/services/adapters/tauri/db';
import { TauriContactService } from '@/services/adapters/tauri/contacts';
import { validateInstanceConfig } from '@/services/utils';
import type { InstanceConfig } from '@/types';

import { FakeServer, makeSqliteDriver } from '../helpers/fake-server';

// ---------------------------------------------------------------------------
// 测试 token（环境变量注入优先，程序化构造兜底；两者均非可用凭据，详见文件头红线说明）
// ---------------------------------------------------------------------------
const FAKE_TOKEN_A = process.env.ASTRLINK_TEST_TOKEN_A ?? ['test', 'token', 'alpha'].join('-');
const FAKE_TOKEN_B = process.env.ASTRLINK_TEST_TOKEN_B ?? ['test', 'token', 'beta'].join('-');

const base: InstanceConfig = {
  id: 'inst-remote',
  name: '远端 AstrBot',
  wsUrl: 'ws://example.com:6199/ws',
  heartbeatIntervalSec: 15,
  enabled: true,
};

describe('实例配置校验：远端强制 token', () => {
  it('远端无 token 拒绝；带 token 放行；本机无 token 放行', () => {
    expect(validateInstanceConfig(base)).toMatch(/access_token/);
    expect(validateInstanceConfig({ ...base, accessToken: FAKE_TOKEN_A })).toBeNull();
    expect(
      validateInstanceConfig({ ...base, wsUrl: 'ws://127.0.0.1:6199/ws', accessToken: undefined }),
    ).toBeNull();
  });

  it('名称/地址非空校验', () => {
    expect(validateInstanceConfig({ ...base, name: '  ' })).toMatch(/名称/);
    expect(validateInstanceConfig({ ...base, wsUrl: ' ' })).toMatch(/WS 地址/);
    expect(validateInstanceConfig({ ...base, wsUrl: '' })).toMatch(/WS 地址/);
  });

  it('D-1：仅 ws:// 与 wss:// 可通过（大小写不敏感），其余 scheme 一律拒绝', () => {
    // 大小写变体通过（与 connect 前置校验同一正则语义）
    expect(validateInstanceConfig({ ...base, wsUrl: 'WS://example.com:6199/ws', accessToken: FAKE_TOKEN_A })).toBeNull();
    expect(validateInstanceConfig({ ...base, wsUrl: 'WsS://example.com:6199/ws', accessToken: FAKE_TOKEN_A })).toBeNull();
    // 非 ws scheme 拒绝
    expect(validateInstanceConfig({ ...base, wsUrl: 'ftp://example.com:6199/ws', accessToken: FAKE_TOKEN_A })).toMatch(
      /ws:\/\/ 或 wss:\/\//,
    );
    expect(validateInstanceConfig({ ...base, wsUrl: 'http://127.0.0.1:6199/ws', accessToken: FAKE_TOKEN_A })).toMatch(
      /ws:\/\/ 或 wss:\/\//,
    );
    expect(validateInstanceConfig({ ...base, wsUrl: 'https://example.com', accessToken: FAKE_TOKEN_A })).toMatch(
      /ws:\/\/ 或 wss:\/\//,
    );
    expect(validateInstanceConfig({ ...base, wsUrl: 'tcp://example.com', accessToken: FAKE_TOKEN_A })).toMatch(
      /ws:\/\/ 或 wss:\/\//,
    );
    // 无 scheme 的裸地址同样拒绝
    expect(validateInstanceConfig({ ...base, wsUrl: 'example.com:6199/ws', accessToken: FAKE_TOKEN_A })).toMatch(
      /ws:\/\/ 或 wss:\/\//,
    );
  });

  it('D-1：scheme 校验先于主机解析（畸形主机不再被旧路径放过）', () => {
    // 修复前 'ftp://x' 能借道 URL 解析通过；修复后先卡 scheme
    expect(validateInstanceConfig({ ...base, wsUrl: 'ftp://x', accessToken: FAKE_TOKEN_A })).toMatch(
      /ws:\/\/ 或 wss:\/\//,
    );
    // scheme 合法但主机不可解析 → 格式无效
    expect(validateInstanceConfig({ ...base, wsUrl: 'ws://not a url', accessToken: FAKE_TOKEN_A })).toMatch(/格式无效/);
  });
});

describe('save：持久化层校验与凭据保护', () => {
  it('远端实例无 token 抛错且不落库（D-1 scheme 非法同样拦截）', async () => {
    const driver = makeSqliteDriver();
    const db = openAstrlinkDb({ driver });
    const contacts = new TauriContactService(db);
    const instance = new TauriInstanceService(db, new FakeServer().makeFactory(), contacts);
    await expect(instance.save(base)).rejects.toThrow(/access_token/);
    // scheme 非法：save 层同样拒绝（即使带 token）
    await expect(
      instance.save({ ...base, wsUrl: 'ftp://example.com', accessToken: FAKE_TOKEN_A }),
    ).rejects.toThrow(/ws:\/\/ 或 wss:\/\//);
    const rows = await driver.select<Record<string, unknown>>('SELECT * FROM instances');
    expect(rows).toHaveLength(0);
  });

  it('远端带 token 成功入库；list 回传掩码不回显明文；掩码回写沿用原值', async () => {
    const driver = makeSqliteDriver();
    const db = openAstrlinkDb({ driver });
    const contacts = new TauriContactService(db);
    const instance = new TauriInstanceService(db, new FakeServer().makeFactory(), contacts);
    const saved = await instance.save({ ...base, accessToken: FAKE_TOKEN_B });
    expect(saved.accessToken).toBe('******'); // UI 永不明文回显（D7）
    const list = await instance.list();
    expect(list[0].accessToken).toBe('******');
    // 库中存真实值（连接时使用）
    const rows = await driver.select<{ access_token: string }>('SELECT access_token FROM instances WHERE id = $1', [
      'inst-remote',
    ]);
    expect(rows[0].access_token).toBe(FAKE_TOKEN_B);
    // 掩码回写保护：'******' 传入时沿用原值不误清
    await instance.save({ ...base, accessToken: '******', name: '改名后' });
    const rows2 = await driver.select<{ access_token: string }>('SELECT access_token FROM instances WHERE id = $1', [
      'inst-remote',
    ]);
    expect(rows2[0].access_token).toBe(FAKE_TOKEN_B);
    // SQL 文本不含凭据字面量（安全铁律抽查）
    for (const { sql } of driver.sqlLog) {
      expect(sql.includes(FAKE_TOKEN_B)).toBe(false);
    }
  });
});
