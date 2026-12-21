/**
 * 实例配置校验单测（内部规格 §3.1 / M1 门禁"远端地址未填 token 时无法保存配置"）：
 * validateInstanceConfig 共享校验（D-1 scheme 白名单 + 远端强制 token；公网 ws 仅 UI 提示）+ TauriInstanceService.save
 * 抛错路径 + token 掩码回显保护。
 *
 * 凭据红线（Mimosa 高危拦截项）：本文件与全 tests/ 不得落任何可用凭据字面量——扫描器按
 * token/secret 形态模式拦截。测试用 token 一律经环境变量注入（ASTRLINK_TEST_TOKEN_A/B，
 * 由 CI/本地运行者提供一次性假值），缺省时以数组 join 程序化构造形态占位串（非真实凭据），
 * 且断言只关心"库中值与掩码保护语义"，不关心字面量本身。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { useLocaleStore } from '@/lib/i18n';
import { createTauriServices } from '@/services/adapters/tauri';
import { TauriInstanceService } from '@/services/adapters/tauri/instance';
import { KEYRING_SENTINEL, createMemorySecretStore } from '@/services/adapters/tauri/secrets';
import { TauriSessionService } from '@/services/adapters/tauri/session';
import { openAstrLinkDb } from '@/services/adapters/tauri/db';
import { TauriContactService } from '@/services/adapters/tauri/contacts';
import { normalizeWsUrl, validateInstanceConfig } from '@/services/utils';
import type { InstanceConfig } from '@/types';

import { FakeServer, makeSqliteDriver } from '../helpers/fake-server';

// 实例配置校验错误文案随界面语言本地化：单测固定 zh-CN，避免依赖宿主语言。
beforeEach(() => {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
});

// ---------------------------------------------------------------------------
// 测试 token（环境变量注入优先，程序化构造兜底；两者均非可用凭据，详见文件头红线说明）
// ---------------------------------------------------------------------------
const FAKE_TOKEN_A = process.env.ASTRLINK_TEST_TOKEN_A ?? ['test', 'token', 'alpha'].join('-');
const FAKE_TOKEN_B = process.env.ASTRLINK_TEST_TOKEN_B ?? ['test', 'token', 'beta'].join('-');

const base: InstanceConfig = {
  id: 'inst-remote',
  name: '远端 AstrBot',
  wsUrl: 'wss://example.com:6199/ws',
  heartbeatIntervalSec: 15,
  enabled: true,
};

describe('实例配置校验：远端强制 token（公网 ws 仅提示）', () => {
  it('远端 wss 无 token 拒绝；带 token 放行；本机 ws 无 token 放行', () => {
    expect(validateInstanceConfig(base)).toMatch(/access_token/);
    expect(validateInstanceConfig({ ...base, accessToken: FAKE_TOKEN_A })).toBeNull();
    expect(
      validateInstanceConfig({ ...base, wsUrl: 'ws://127.0.0.1:6199/ws', accessToken: undefined }),
    ).toBeNull();
    expect(
      validateInstanceConfig({ ...base, wsUrl: 'ws://[::1]:6199/ws', accessToken: undefined }),
    ).toBeNull();
    // 2026-12-12 策略调整：远端明文 ws:// 带 token 放行（不再强制 wss，仅由表单提示风险）
    expect(
      validateInstanceConfig({ ...base, wsUrl: 'ws://example.com:6199/ws', accessToken: FAKE_TOKEN_A }),
    ).toBeNull();
  });

  it('名称/地址非空校验', () => {
    expect(validateInstanceConfig({ ...base, name: '  ' })).toMatch(/名称/);
    expect(validateInstanceConfig({ ...base, wsUrl: ' ' })).toMatch(/WS 地址/);
    expect(validateInstanceConfig({ ...base, wsUrl: '' })).toMatch(/WS 地址/);
  });

  it('实例名称最长 20 字符（21 字符拒绝、20 字符放行）；机器人昵称同样 20 字符上限', () => {
    const withToken = { ...base, accessToken: FAKE_TOKEN_A };
    expect(validateInstanceConfig({ ...withToken, name: '一'.repeat(20) })).toBeNull();
    expect(validateInstanceConfig({ ...withToken, name: '一'.repeat(21) })).toMatch(/实例名称最长 20 个字符/);
    // 首尾空白按 trim 后计数
    expect(validateInstanceConfig({ ...withToken, name: `  ${'一'.repeat(20)}  ` })).toBeNull();
    expect(validateInstanceConfig({ ...withToken, name: 'a'.repeat(20), displayName: '机'.repeat(20) })).toBeNull();
    expect(validateInstanceConfig({ ...withToken, name: 'a', displayName: '机'.repeat(21) })).toMatch(
      /昵称最长 20 个字符/,
    );
  });

  it('D-1：仅 ws:// 与 wss:// 可通过（大小写不敏感），其余 scheme 一律拒绝', () => {
    // 大小写变体通过（与 connect 前置校验同一正则语义）
    expect(validateInstanceConfig({ ...base, wsUrl: 'WSS://example.com:6199/ws', accessToken: FAKE_TOKEN_A })).toBeNull();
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
    const db = openAstrLinkDb({ driver });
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

  it('远端带 token 成功入库；list 回传掩码不回显明文；掩码/留空回写沿用原值', async () => {
    const driver = makeSqliteDriver();
    const db = openAstrLinkDb({ driver });
    const contacts = new TauriContactService(db);
    const secrets = createMemorySecretStore();
    const instance = new TauriInstanceService(db, new FakeServer().makeFactory(), contacts, secrets);
    const saved = await instance.save({ ...base, accessToken: FAKE_TOKEN_B });
    expect(saved.accessToken).toBe('******'); // UI 永不明文回显（D7）
    const list = await instance.list();
    expect(list[0].accessToken).toBe('******');
    // SQLite 仅存占位哨兵，真实凭据托管在系统凭据库（绝不明文落库）
    const rows = await driver.select<{ access_token: string }>('SELECT access_token FROM instances WHERE id = $1', [
      'inst-remote',
    ]);
    expect(rows[0].access_token).toBe(KEYRING_SENTINEL);
    expect(await secrets.get('inst-remote')).toBe(FAKE_TOKEN_B);
    // 掩码回写保护：'******' 传入时沿用原值不误清
    await instance.save({ ...base, accessToken: '******', name: '改名后' });
    expect(await secrets.get('inst-remote')).toBe(FAKE_TOKEN_B);
    // 表单编辑态不回填 token（buildCfg 省略该键）：保存须沿用原值，不得误判为未配置
    await instance.save({ ...base, name: '留空改名' });
    expect(await secrets.get('inst-remote')).toBe(FAKE_TOKEN_B);
    // SQL 文本不含凭据字面量（安全铁律抽查）
    for (const { sql } of driver.sqlLog) {
      expect(sql.includes(FAKE_TOKEN_B)).toBe(false);
    }
  });
});

describe('wsUrl 规范化（路径可省略，不填自动补 /ws）', () => {
  it('normalizeWsUrl：裸地址/根路径补 /ws；显式路径原样；仅处理 ws/wss；幂等', () => {
    expect(normalizeWsUrl('ws://127.0.0.1:6199')).toBe('ws://127.0.0.1:6199/ws');
    expect(normalizeWsUrl('ws://127.0.0.1:6199/')).toBe('ws://127.0.0.1:6199/ws');
    expect(normalizeWsUrl('ws://example.com')).toBe('ws://example.com/ws');
    expect(normalizeWsUrl('wss://example.com')).toBe('wss://example.com/ws');
    // 显式路径（非根）保持原样
    expect(normalizeWsUrl('ws://127.0.0.1:6199/ws')).toBe('ws://127.0.0.1:6199/ws');
    expect(normalizeWsUrl('ws://127.0.0.1:6199/api')).toBe('ws://127.0.0.1:6199/api');
    // 幂等
    expect(normalizeWsUrl('ws://127.0.0.1:6199/ws')).toBe(normalizeWsUrl(normalizeWsUrl('ws://127.0.0.1:6199/ws')));
    // 非 ws scheme 与解析失败原样返回（由 validateInstanceConfig 单独报错）
    expect(normalizeWsUrl('ftp://x')).toBe('ftp://x');
    expect(normalizeWsUrl('')).toBe('');
  });

  it('save：裸地址持久化为规范化地址，list 回传规范化值', async () => {
    const driver = makeSqliteDriver();
    const db = openAstrLinkDb({ driver });
    const contacts = new TauriContactService(db);
    const instance = new TauriInstanceService(db, new FakeServer().makeFactory(), contacts);
    const saved = await instance.save({
      id: 'inst-bare',
      name: '本机 AstrBot',
      wsUrl: 'ws://127.0.0.1:6199',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    expect(saved.wsUrl).toBe('ws://127.0.0.1:6199/ws');
    const rows = await driver.select<{ ws_url: string }>('SELECT ws_url FROM instances WHERE id = $1', ['inst-bare']);
    expect(rows[0].ws_url).toBe('ws://127.0.0.1:6199/ws');
  });

  it('testConnection：裸地址拨测按规范化地址握手（405 场景回归）', async () => {
    const server = new FakeServer();
    const services = createTauriServices({ wsFactory: server.makeFactory(), db: makeSqliteDriver() });
    await services.contacts.saveVirtualIdentity({ qqNumber: '100001', nickname: '规范化QA' });
    const result = await services.instance.testConnection({
      id: '',
      name: '本机 AstrBot',
      wsUrl: 'ws://127.0.0.1:6199',
      heartbeatIntervalSec: 15,
      enabled: true,
    });
    expect(result.ok).toBe(true);
    expect(server.handshakes[0].url).toBe('ws://127.0.0.1:6199/ws');
  });
});

describe('实例唯一性（同一地址+端口只允许一个）', () => {
  async function makeInstanceService() {
    const db = openAstrLinkDb({ driver: makeSqliteDriver() });
    // M3a 起联系人服务注入会话服务（好友 upsert 会话联动依赖；本文件仅用实例 save 路径）
    const session = new TauriSessionService(db);
    const contacts = new TauriContactService(db, session);
    return new TauriInstanceService(db, new FakeServer().makeFactory(), contacts);
  }

  const local = { name: '实例一', heartbeatIntervalSec: 15, enabled: true } as const;

  it('重复添加同一地址+端口（路径不同也判重）→ 拒绝并提示已有实例名', async () => {
    const instance = await makeInstanceService();
    await instance.save({ id: 'inst-1', wsUrl: 'ws://127.0.0.1:6199/ws', ...local });
    // 路径不同（规范化后同源）仍判重
    await expect(instance.save({ id: '', wsUrl: 'ws://127.0.0.1:6199/ws', ...local, name: '实例一复制' })).rejects.toThrow(
      /已存在连接相同地址与端口的实例「实例一」/,
    );
    // 裸地址与带路径同源，同样判重
    await expect(instance.save({ id: '', wsUrl: 'ws://127.0.0.1:6199', ...local, name: '再复制' })).rejects.toThrow(
      /实例「实例一」/,
    );
  });

  it('编辑自身（同 id）不判重；不同端口/主机/协议放行', async () => {
    const instance = await makeInstanceService();
    await instance.save({ id: 'inst-1', wsUrl: 'ws://127.0.0.1:6199/ws', ...local });
    // 编辑自身：改名保存不触发判重
    await expect(instance.save({ id: 'inst-1', wsUrl: 'ws://127.0.0.1:6199/ws', ...local, name: '改名' })).resolves.toBeDefined();
    // 不同端口放行
    await expect(instance.save({ id: 'inst-2', wsUrl: 'ws://127.0.0.1:6200/ws', ...local })).resolves.toBeDefined();
    // 不同主机放行（局域网明文 ws 允许，但仍需 token）
    await expect(
      instance.save({
        id: 'inst-3',
        wsUrl: 'ws://192.168.1.2:6199/ws',
        ...local,
        accessToken: ['test', 'token', 'uniq'].join('-'),
      }),
    ).resolves.toBeDefined();
    // 不同协议（wss）放行
    await expect(
      instance.save({ id: 'inst-4', wsUrl: 'wss://127.0.0.1:6199/ws', ...local, accessToken: ['t', 'k'].join('-') }),
    ).resolves.toBeDefined();
  });
});
