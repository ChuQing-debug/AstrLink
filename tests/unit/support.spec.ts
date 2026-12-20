/**
 * 反馈渠道单测：
 * - 展示群号为 10 位纯数字；
 * - 源码与 Rust 后端不得再硬编码包含个人 uin / authKey / token / busi_data 的分享链接；
 * - Rust 命令固定公开页面且不接受前端传入 URL，并已注册进 invoke_handler。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { SUPPORT_GROUP_ID } from '@/lib/support';

const repoRoot = path.resolve(__dirname, '../..');

describe('反馈群常量与隐私边界', () => {
  it('群号为 10 位纯数字', () => {
    expect(SUPPORT_GROUP_ID).toMatch(/^\d{10}$/);
  });

  it('前后端源码不包含含个人 uin/authKey/token 的分享链接参数', () => {
    const rust = readFileSync(path.join(repoRoot, 'src-tauri/src/support.rs'), 'utf8');
    const ts = readFileSync(path.join(repoRoot, 'src/lib/support.ts'), 'utf8');
    for (const content of [rust, ts]) {
      expect(content).not.toContain('busi_data=');
      expect(content).not.toContain('authKey=');
      expect(content).not.toContain('3257897325');
    }
    expect(rust).toContain('pub const SUPPORT_PAGE_URL: &str = "https://github.com/ChuQing-debug/AstrLink/issues";');
    expect(rust).toContain('pub fn open_support_group(app: tauri::AppHandle) -> Result<(), String>');
  });

  it('命令已注册进 invoke_handler', () => {
    const lib = readFileSync(path.join(repoRoot, 'src-tauri/src/lib.rs'), 'utf8');
    expect(lib).toContain('support::open_support_group');
  });
});
