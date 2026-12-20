/**
 * 数据根目录前端门面（0.5.7）：包装 Rust datadir 三条命令 + 库路径解析纯函数。
 *
 * 分层约定：
 * - 指针文件的读写与数据迁移全部在后端（datadir.rs）完成——迁移目标目录是用户任意
 *   路径，走 plugin-fs 需要放开全盘 scope，安全不可接受；
 * - 本模块只做 IPC 转发与路径拼接；`resolveDbLoadPath` 为纯函数（db.ts 启动与单测共用）；
 * - mock（纯浏览器）环境不 import 本模块的命令包装（UI 层已按运行时探测隐藏入口）。
 */

import { invoke } from '@tauri-apps/api/core';

/** 指针目录不可用时使用的独立回退库文件名（相对默认 App 配置目录；不碰旧 astrlink.db 备份） */
export const FALLBACK_DB_FILE = 'astrlink-fallback.db';

/** 数据目录信息（对齐 Rust DataDirInfo；camelCase 序列化） */
export interface DataDirInfo {
  /** 当前数据根目录（绝对路径） */
  root: string;
  /** 是否默认目录（未自定义） */
  isDefault: boolean;
  /** 库文件完整路径 */
  dbFile: string;
  /** 默认 App 配置目录（恢复默认时的目标；展示用） */
  defaultRoot: string;
  /** 指针目录不可用时的回退告警（回退默认目录的独立回退库） */
  unavailable?: string;
}

/** 查询当前数据目录（指针目录不可用时回退默认并带 unavailable 告警） */
export function getDataDirInfo(): Promise<DataDirInfo> {
  return invoke<DataDirInfo>('data_dir_current');
}

/** 应用目录变更（后端复制迁移 + 写指针；调用前必须先关闭数据库连接） */
export function changeDataDir(newRoot: string): Promise<DataDirInfo> {
  return invoke<DataDirInfo>('data_dir_change', { newRoot });
}

/** 恢复默认数据目录（复制回默认目录 + 删除指针；调用前必须先关闭数据库连接） */
export function resetDataDir(): Promise<DataDirInfo> {
  return invoke<DataDirInfo>('data_dir_reset');
}

/**
 * 解析库加载路径（纯函数）：
 * - 覆盖目录可用 → `sqlite:<绝对路径>`（plugin-sql path_mapper 对绝对路径整体替换；
 *   % # ? 做百分号编码，sqlx-sqlite 的 `SqliteConnectOptions::from_str` 会 percent-decode 还原）；
 * - 指针存在但目标目录不可用（回退）→ `sqlite:<独立回退库名>`（相对默认 App 配置目录，
 *   不打开迁移前留在默认目录的旧 astrlink.db 备份，也不与旧备份混写）；
 * - 无覆盖 / 信息缺失 → `sqlite:<dbFile>`（相对名，plugin-sql 拼 App 配置目录，
 *   与历史版本行为完全一致）。
 */
function encodeSqliteUriPath(filePath: string): string {
  return filePath.replace(/%/g, '%25').replace(/#/g, '%23').replace(/\?/g, '%3F');
}

export function resolveDbLoadPath(info: DataDirInfo | null | undefined, dbFile: string): string {
  if (info && info.unavailable) {
    return `sqlite:${FALLBACK_DB_FILE}`;
  }
  if (info && !info.isDefault && info.dbFile) {
    return `sqlite:${encodeSqliteUriPath(info.dbFile)}`;
  }
  return `sqlite:${dbFile}`;
}
