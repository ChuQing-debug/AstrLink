/**
 * IDataService：本地数据管理（设置页「数据管理」区块的数据面）。
 *
 * 口径（2026-11-30 用户拍板）：
 * - 运行缓存 = 媒体/图片缓存（media_cache 表；M2 落盘媒体文件后由实现层一并清理）；
 * - 聊天记录 = 消息、会话、message_id_map、合并转发存档、群管日志；
 * - 联系人数据 = 好友/陌生人、群、群成员（会话与历史保留，标题沿用落库值）；
 * - 重置应用 = 清空数据库全部表（保留库文件与表结构）+ 上层编排清理本地偏好与内存态。
 *
 * 实现层约束：只做持久化清理，不触碰 localStorage / store（跨层编排见 stores/index.ts），
 * 所有方法幂等（重复调用无副作用），失败以异常上抛由 UI toast。
 */

/** 可单独清理的数据类别（重置应用走独立方法，不在本联合类型内） */
export type LocalDataCategory = 'cache' | 'chat' | 'contacts';

/** 各类可清理数据的规模统计（设置页展示；字节数仅运行缓存有意义） */
export interface DataStats {
  /** 运行缓存（媒体/图片缓存）：条目数与总字节数 */
  cache: { entryCount: number; sizeBytes: number };
  /** 聊天记录：消息数与会话数 */
  chat: { messageCount: number; sessionCount: number };
  /** 联系人：好友+陌生人数、群数、群成员数 */
  contacts: { contactCount: number; groupCount: number; memberCount: number };
}

/** 本地数据管理服务接口（Tauri / Mock 双适配器同构） */
export interface IDataService {
  /** 读取各类可清理数据的规模（设置页进入时与每次清理后调用） */
  getStats(): Promise<DataStats>;
  /** 清空运行缓存（media_cache 表；未来含落盘媒体文件） */
  clearCache(): Promise<void>;
  /** 清空聊天记录（保留实例、联系人、虚拟身份、缓存与应用设置） */
  clearChatHistory(): Promise<void>;
  /** 清空联系人数据（保留会话与历史、实例、虚拟身份） */
  clearContacts(): Promise<void>;
  /**
   * 重置应用数据：清空数据库全部业务表与 app_settings。
   * 保留 astrlink.db 文件与表结构（user_version 不回退，迁移不重放）；
   * localStorage 偏好与内存 store 由 stores/index.ts 的 resetApplication 编排清理。
   */
  resetApp(): Promise<void>;
  /** 优雅关闭本地数据库连接（例如自动更新重启前刷盘 WAL） */
  close(): Promise<void>;
}
