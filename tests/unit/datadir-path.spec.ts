/**
 * 数据根目录（0.5.7）纯函数单测：库加载路径解析。
 *
 * 覆盖口径（对齐 datadir.ts 的 resolveDbLoadPath 契约）：
 * - 无信息（命令失败/测试注入）→ 相对名（与历史版本行为一致）；
 * - 默认目录 → 相对名（plugin-sql 自行拼 App 配置目录）；
 * - 自定义目录且可用 → 绝对路径（plugin-sql path_mapper 对绝对路径整体替换）；
 * - 自定义目录但不可用（回退）→ 独立回退库相对名（不打开默认目录旧 astrlink.db 备份）。
 */
import { describe, expect, it } from 'vitest';

import { resolveDbLoadPath, type DataDirInfo } from '@/services/adapters/tauri/datadir';

function makeInfo(overrides: Partial<DataDirInfo>): DataDirInfo {
  return {
    root: 'C:\\Users\\test\\AppData\\Roaming\\com.astrlink.desktop',
    isDefault: true,
    dbFile: 'C:\\Users\\test\\AppData\\Roaming\\com.astrlink.desktop\\astrlink.db',
    defaultRoot: 'C:\\Users\\test\\AppData\\Roaming\\com.astrlink.desktop',
    ...overrides,
  };
}

describe('resolveDbLoadPath', () => {
  it('信息缺失时回落相对名（历史行为不变）', () => {
    expect(resolveDbLoadPath(null, 'astrlink.db')).toBe('sqlite:astrlink.db');
    expect(resolveDbLoadPath(undefined, 'astrlink.db')).toBe('sqlite:astrlink.db');
  });

  it('默认目录时用相对名', () => {
    expect(resolveDbLoadPath(makeInfo({ isDefault: true }), 'astrlink.db')).toBe('sqlite:astrlink.db');
  });

  it('自定义目录可用时用绝对路径', () => {
    const info = makeInfo({
      root: 'D:\\AstrLinkData',
      isDefault: false,
      dbFile: 'D:\\AstrLinkData\\astrlink.db',
    });
    expect(resolveDbLoadPath(info, 'astrlink.db')).toBe('sqlite:D:\\AstrLinkData\\astrlink.db');
  });

  it('自定义目录不可用（回退告警）时用独立回退库，不打开默认目录旧备份', () => {
    const info = makeInfo({
      root: 'D:\\AstrLinkData',
      isDefault: true,
      dbFile: 'D:\\AstrLinkData\\astrlink.db',
      unavailable: '配置的数据目录不可用，已回退默认目录',
    });
    expect(resolveDbLoadPath(info, 'astrlink.db')).toBe('sqlite:astrlink-fallback.db');
  });

  it('自定义目录但库路径为空时回落相对名（防御）', () => {
    const info = makeInfo({ isDefault: false, dbFile: '' });
    expect(resolveDbLoadPath(info, 'astrlink.db')).toBe('sqlite:astrlink.db');
  });

  it('自定义 dbFile 名与覆盖路径互不干扰', () => {
    const info = makeInfo({ isDefault: false, dbFile: 'E:\\Data\\astrlink.db' });
    expect(resolveDbLoadPath(info, 'backup.db')).toBe('sqlite:E:\\Data\\astrlink.db');
  });

  it('路径含 % / # / ? 等 URI 特殊字符时安全编码', () => {
    const info = makeInfo({
      isDefault: false,
      dbFile: 'D:\\100%#data?dir\\astrlink.db',
    });
    expect(resolveDbLoadPath(info, 'astrlink.db')).toBe('sqlite:D:\\100%25%23data%3Fdir\\astrlink.db');
  });
});
