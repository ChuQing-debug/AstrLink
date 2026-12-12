/**
 * 安全加固单测（2026-12-12 安全补丁验收）：
 * - isSafeAvatarSrc：头像来源白名单（位图 base64 data URL / 同源静态路径），
 *   阻断 SVG、外链、协议相对地址、路径穿越与脚本协议；
 * - isLocalWsHost / isPrivateWsHost / isInsecurePublicWs / validateInstanceConfig：本机回环与
 *   局域网私有段识别；公网明文 ws:// 仅提示风险（不阻断，局域网/本机 ws:// 放行，但仍需 token）；
 * - parse：CQ 输入长度 / 段数 / node 嵌套深度上限与原型链保留键过滤（拒绝 __proto__ 等）；
 * - MockInstanceService.save：accessToken 掩码回传与留空 / 掩码回写沿用原值。
 *
 * 凭据红线同 instance-config.spec：假 token 一律程序化拼接，不落可用凭据字面量。
 */
import { describe, expect, it } from 'vitest';

import { isSafeAvatarSrc } from '@/lib/image-file';
import { parseCQString, parseMessageInput } from '@/services/onebot/parse';
import { isInsecurePublicWs, isLocalWsHost, isPrivateWsHost, validateInstanceConfig } from '@/services/utils';
import { createMockServices } from '@/services/adapters/mock';
import { MOCK_INSTANCE_B_AVATAR } from '@/services/adapters/mock/world';
import type { InstanceConfig } from '@/types';

/** 非可用凭据（程序化拼接，规避凭据形态扫描） */
const FAKE_TOKEN = ['test', 'token', 'security'].join('-');

describe('isSafeAvatarSrc：头像来源白名单', () => {
  it('放行位图 base64 data URL 与同源静态路径', () => {
    expect(isSafeAvatarSrc('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isSafeAvatarSrc('data:image/jpeg;base64,/9j/4AAQSkZJRg==')).toBe(true);
    expect(isSafeAvatarSrc('data:image/webp;base64,UklGRg==')).toBe(true);
    expect(isSafeAvatarSrc('data:image/gif;base64,R0lGODlhAQABAAAAACw=')).toBe(true);
    expect(isSafeAvatarSrc('data:image/avif;base64,AAAAIGZ0eXA=')).toBe(true);
    expect(isSafeAvatarSrc('/logo.png')).toBe(true);
    expect(isSafeAvatarSrc(MOCK_INSTANCE_B_AVATAR)).toBe(true);
    expect(isSafeAvatarSrc('/assets/avatar-1.webp')).toBe(true);
  });

  it('阻断 SVG / 非位图 / 外链 / 协议相对 / 路径穿越 / 脚本协议', () => {
    expect(isSafeAvatarSrc('data:image/svg+xml;charset=utf-8,%3Csvg%3E')).toBe(false);
    expect(isSafeAvatarSrc('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
    expect(isSafeAvatarSrc('https://evil.example/a.png')).toBe(false);
    expect(isSafeAvatarSrc('//evil.example/a.png')).toBe(false);
    expect(isSafeAvatarSrc('/a/../b.png')).toBe(false);
    expect(isSafeAvatarSrc('javascript:alert(1)')).toBe(false);
    expect(isSafeAvatarSrc(undefined)).toBe(false);
  });
});

describe('isLocalWsHost：本机回环识别', () => {
  it('localhost / 127.0.0.1 / [::1]（大小写不敏感）视为本机', () => {
    expect(isLocalWsHost('ws://127.0.0.1:6199/ws')).toBe(true);
    expect(isLocalWsHost('wss://localhost/ws')).toBe(true);
    expect(isLocalWsHost('ws://LOCALHOST:6199/ws')).toBe(true);
    expect(isLocalWsHost('ws://[::1]:6199/ws')).toBe(true);
    expect(isLocalWsHost('ws://192.168.1.2:6199/ws')).toBe(false);
    expect(isLocalWsHost('ws://example.com/ws')).toBe(false);
    expect(isLocalWsHost('not a url')).toBe(false);
  });
});

describe('isPrivateWsHost：局域网私有地址识别', () => {
  it('RFC1918 / 链路本地 / CGNAT / 环回 / IPv6 私有段 / .local 判定为私有', () => {
    expect(isPrivateWsHost('ws://10.0.0.5:6199/ws')).toBe(true);
    expect(isPrivateWsHost('ws://172.16.0.1/ws')).toBe(true);
    expect(isPrivateWsHost('ws://172.31.255.254/ws')).toBe(true);
    expect(isPrivateWsHost('ws://192.168.1.2:6199/ws')).toBe(true);
    expect(isPrivateWsHost('ws://169.254.1.1/ws')).toBe(true);
    expect(isPrivateWsHost('ws://100.64.0.1/ws')).toBe(true);
    expect(isPrivateWsHost('ws://127.0.0.1:6199/ws')).toBe(true);
    expect(isPrivateWsHost('ws://[fd00::1]:6199/ws')).toBe(true);
    expect(isPrivateWsHost('ws://[fe80::1]/ws')).toBe(true);
    expect(isPrivateWsHost('ws://astrbot.local/ws')).toBe(true);
  });

  it('公网 IP / 普通域名 / 未知主机名判定为非私有', () => {
    expect(isPrivateWsHost('ws://8.8.8.8/ws')).toBe(false);
    expect(isPrivateWsHost('ws://172.32.0.1/ws')).toBe(false);
    expect(isPrivateWsHost('ws://example.com/ws')).toBe(false);
    expect(isPrivateWsHost('ws://astrbot.lan/ws')).toBe(false);
    expect(isPrivateWsHost('not a url')).toBe(false);
  });
});

describe('isInsecurePublicWs：公网明文 ws 风险提示', () => {
  it('仅公网 ws:// 命中；wss 与私有地址不提示', () => {
    expect(isInsecurePublicWs('ws://example.com/ws')).toBe(true);
    expect(isInsecurePublicWs('ws://8.8.8.8/ws')).toBe(true);
    expect(isInsecurePublicWs('ws://172.32.0.1/ws')).toBe(true);
    expect(isInsecurePublicWs('wss://example.com/ws')).toBe(false);
    expect(isInsecurePublicWs('ws://10.0.0.5/ws')).toBe(false);
    expect(isInsecurePublicWs('ws://100.64.0.1/ws')).toBe(false);
    expect(isInsecurePublicWs('ws://127.0.0.1/ws')).toBe(false);
    expect(isInsecurePublicWs('ws://[fd00::1]/ws')).toBe(false);
    expect(isInsecurePublicWs('ws://astrbot.local/ws')).toBe(false);
    expect(isInsecurePublicWs('not a url')).toBe(false);
  });
});

describe('validateInstanceConfig：远端强制 token（公网 ws 提示）', () => {
  const remote: InstanceConfig = {
    id: 'inst-sec-check',
    name: '远端 AstrBot',
    wsUrl: 'wss://example.com:6199/ws',
    heartbeatIntervalSec: 15,
    enabled: true,
  };

  it('远端 wss 无 token 拒绝；带 token 放行', () => {
    expect(validateInstanceConfig(remote)).toMatch(/access_token/);
    expect(validateInstanceConfig({ ...remote, accessToken: FAKE_TOKEN })).toBeNull();
  });

  it('公网明文 ws:// 带 token 放行（仅提示风险）；局域网/本机 ws:// 放行', () => {
    expect(
      validateInstanceConfig({ ...remote, wsUrl: 'ws://example.com:6199/ws', accessToken: FAKE_TOKEN }),
    ).toBeNull();
    expect(
      validateInstanceConfig({ ...remote, wsUrl: 'ws://192.168.1.2:6199/ws', accessToken: FAKE_TOKEN }),
    ).toBeNull();
    expect(
      validateInstanceConfig({ ...remote, wsUrl: 'ws://10.0.0.5:6199/ws', accessToken: FAKE_TOKEN }),
    ).toBeNull();
    expect(validateInstanceConfig({ ...remote, wsUrl: 'ws://127.0.0.1:6199/ws' })).toBeNull();
  });

  it('局域网明文 ws:// 仍需 access_token', () => {
    expect(validateInstanceConfig({ ...remote, wsUrl: 'ws://192.168.1.2:6199/ws' })).toMatch(/access_token/);
  });
});

describe('CQ 解析上限与原型链防护', () => {
  it('超长输入截断并留痕', () => {
    const r = parseCQString('a'.repeat(200_001));
    expect(r.warnings.some((w) => w.includes('截断'))).toBe(true);
    expect(r.segments).toHaveLength(1);
  });

  it('段数超过 500 上限截断并留痕', () => {
    const input = Array.from({ length: 501 }, (_, i) => `[CQ:text,text=t${i}]`).join('');
    const r = parseCQString(input);
    expect(r.segments).toHaveLength(500);
    expect(r.warnings.some((w) => w.includes('段数超过 500'))).toBe(true);
  });

  it('node 内联嵌套超过最大深度降级为占位段', () => {
    let seg: unknown = { type: 'text', data: { text: 'deep' } };
    for (let i = 0; i < 12; i += 1) {
      seg = { type: 'node', data: { user_id: '1', nickname: 'n', content: [seg] } };
    }
    const r = parseMessageInput([seg]);
    expect(r.warnings.some((w) => w.includes('最大深度'))).toBe(true);
  });

  it('__proto__ / constructor / prototype 参数不进入段数据', () => {
    const r = parseCQString('[CQ:unknown,__proto__=polluted,constructor=x,prototype=y,flag=ok]');
    expect(r.segments).toHaveLength(1);
    const seg = r.segments[0];
    expect(seg.type).toBe('unknown');
    if (seg.type === 'unknown') {
      expect(Object.prototype.hasOwnProperty.call(seg.data.raw, '__proto__')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(seg.data.raw, 'constructor')).toBe(false);
      expect(seg.data.raw.flag).toBe('ok');
    }
    expect(({} as { polluted?: string }).polluted).toBeUndefined();
  });
});

describe('MockInstanceService：accessToken 掩码回写保护', () => {
  const base = {
    name: '远端 AstrBot',
    wsUrl: 'wss://example.com:6199/ws',
    heartbeatIntervalSec: 15,
    enabled: true,
  } as const;

  it('保存返回掩码；掩码 / 留空回写沿用原 token，远端校验不误拒', async () => {
    const mock = createMockServices();
    const first = await mock.instance.save({ id: 'inst-sec-1', ...base, accessToken: FAKE_TOKEN });
    expect(first.accessToken).toBe('******');
    await expect(
      mock.instance.save({ id: 'inst-sec-1', ...base, accessToken: '******' }),
    ).resolves.toBeDefined();
    await expect(mock.instance.save({ id: 'inst-sec-1', ...base })).resolves.toBeDefined();
    // 编辑态拨测：留空 token 由 world 原值回填，不应误报「未配置」
    await expect(mock.instance.testConnection({ id: 'inst-sec-1', ...base })).resolves.toMatchObject({ ok: true });
    const list = await mock.instance.list();
    expect(list.find((i) => i.id === 'inst-sec-1')?.accessToken).toBe('******');
  });

  it('新建远端实例无 token 仍拒绝', async () => {
    const mock = createMockServices();
    await expect(mock.instance.save({ id: 'inst-sec-2', ...base })).rejects.toThrow(/access_token/);
  });
});
