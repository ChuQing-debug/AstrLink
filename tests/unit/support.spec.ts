/**
 * 反馈渠道单测（2026-12-14 用户指定）：
 * - 展示群号与入群链接一致（链接 busi_data 里的 groupCode 解码后必须等于 SUPPORT_GROUP_ID）；
 * - 前端常量与 Rust 后端常量不漂移（桌面端真正打开的是 Rust 侧 URL）；
 * - Rust 命令已注册（lib.rs 的 generate_handler 列表包含 support::open_support_group）。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { SUPPORT_GROUP_ID, SUPPORT_GROUP_URL } from '@/lib/support';

const repoRoot = path.resolve(__dirname, '../..');

/** 取 URL 查询参数（不依赖 URLSearchParams 对已编码值的二次处理） */
function queryParam(url: string, key: string): string | null {
  const query = url.split('?')[1] ?? '';
  for (const pair of query.split('&')) {
    const [k, v = ''] = pair.split('=');
    if (k === key) return v;
  }
  return null;
}

describe('反馈群常量', () => {
  it('群号为 10 位纯数字', () => {
    expect(SUPPORT_GROUP_ID).toMatch(/^\d{10}$/);
  });

  it('入群链接指向 qun.qq.com 分享页，且 busi_data 里的 groupCode 与展示群号一致', () => {
    expect(SUPPORT_GROUP_URL.startsWith('https://qun.qq.com/universal-share/share?')).toBe(true);
    expect(queryParam(SUPPORT_GROUP_URL, 'ac')).toBe('1');
    const busiData = queryParam(SUPPORT_GROUP_URL, 'busi_data');
    expect(busiData).toBeTruthy();
    const decoded = JSON.parse(Buffer.from(decodeURIComponent(busiData!), 'base64').toString('utf8')) as {
      groupCode?: string;
    };
    expect(decoded.groupCode).toBe(SUPPORT_GROUP_ID);
  });

  it('Rust 端 SUPPORT_GROUP_URL 与前端常量完全一致（防两处硬编码漂移）', () => {
    const rust = readFileSync(path.join(repoRoot, 'src-tauri/src/support.rs'), 'utf8');
    expect(rust).toContain(SUPPORT_GROUP_URL);
    // 固定链接 + 命令不接受前端 URL 参数（安全边界：不放宽 opener 作用域）
    expect(rust).toContain('pub fn open_support_group(app: tauri::AppHandle) -> Result<(), String>');
  });

  it('命令已注册进 invoke_handler', () => {
    const lib = readFileSync(path.join(repoRoot, 'src-tauri/src/lib.rs'), 'utf8');
    expect(lib).toContain('support::open_support_group');
  });
});
