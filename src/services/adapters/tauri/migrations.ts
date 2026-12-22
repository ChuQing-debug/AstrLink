/**
 * SQLite 迁移 DDL（阶段二 TauriAdapter 执行；本文件仅声明，不含执行逻辑）。
 *
 * 约定（ARCH §5 / §5.1 + 内部规格）：
 * - 单库 + instance_id 隔离多实例数据（D3）；全部外键 instance_id → instances(id) ON DELETE CASCADE。
 * - V1 一次性建全 ARCHITECTURE §5 的 10 张表 + message_id_map（含 M2/M3/M5 预留表），
 *   后续变更一律新增迁移文件，禁止破坏性重建。
 * - 所有 OneBot ID（user_id/group_id/message_id）存 TEXT（int64 → string，JS Number 精度）。
 * - 消息内容统一段数组 JSON（content_json），CQ 码在解析层归一化后才入库。
 * - 凭据仅存 instances.access_token（D7），UI 永不明文回显，日志脱敏；本文件不含任何真实凭据。
 * - 执行注意：tauri-plugin-sql 打开连接后需先 `PRAGMA foreign_keys = ON` 才启用外键级联。
 */
import { PERSONA_PEER_ID } from '@/services/contacts';
import { deriveBotSelfId } from '@/services/utils';

/** 当前 schema 版本 */
export const SCHEMA_VERSION = 11;

/** V1 迁移语句（按序执行；全部幂等 IF NOT EXISTS，便于半途失败重放） */
export const MIGRATION_V1_STATEMENTS: readonly string[] = [
  // ---- 实例配置（多实例接入，内部规格 §3.1；远端强制 token 由服务层校验）----
  `CREATE TABLE IF NOT EXISTS instances (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    ws_url             TEXT NOT NULL,
    access_token       TEXT,
    heartbeat_interval INTEGER NOT NULL DEFAULT 15,
    enabled            INTEGER NOT NULL DEFAULT 1,
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL
  )`,

  // ---- 虚拟身份（全局单行，向导产出；self_id/昵称/头像，内部规格 §3.1）----
  `CREATE TABLE IF NOT EXISTS virtual_identity (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    qq_number   TEXT NOT NULL,
    nickname    TEXT NOT NULL,
    avatar_path TEXT,
    updated_at  INTEGER NOT NULL
  )`,

  // ---- 会话（private=peer 存对方 user_id；group=peer 存 group_id）----
  `CREATE TABLE IF NOT EXISTS sessions (
    id                TEXT PRIMARY KEY,
    instance_id       TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    type              TEXT NOT NULL CHECK (type IN ('private', 'group')),
    peer_id           TEXT NOT NULL,
    title             TEXT NOT NULL DEFAULT '',
    unread            INTEGER NOT NULL DEFAULT 0,
    last_msg_preview  TEXT NOT NULL DEFAULT '',
    last_msg_time     INTEGER NOT NULL DEFAULT 0,
    updated_at        INTEGER NOT NULL DEFAULT 0,
    UNIQUE (instance_id, type, peer_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_instance_updated ON sessions(instance_id, updated_at DESC)`,

  // ---- 消息主体（content_json = Segment[] JSON；status: pending/sent/failed）----
  `CREATE TABLE IF NOT EXISTS messages (
    id              TEXT PRIMARY KEY,
    instance_id     TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    session_id      TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    direction       TEXT NOT NULL CHECK (direction IN ('send', 'receive')),
    sender_user_id  TEXT NOT NULL DEFAULT '',
    sender_nickname TEXT NOT NULL DEFAULT '',
    sender_card     TEXT,
    time            INTEGER NOT NULL,
    content_json    TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    reply_to        TEXT,
    message_id      TEXT,
    created_at      INTEGER NOT NULL
  )`,
  // session+time 索引（ARCH §5）与会话内分页（向上翻页按 time/localId 游标）
  `CREATE INDEX IF NOT EXISTS idx_messages_session_time ON messages(session_id, time, id)`,
  // message_id 反查索引：插件生态引用（reply 段 / get_msg / delete_msg）按 AstrLink ID 空间回查
  `CREATE INDEX IF NOT EXISTS idx_messages_message_id ON messages(instance_id, message_id)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(instance_id, status)`,

  // ---- message_id 双向映射（ARCH §5.1 预留表）----
  // AstrLink 声明并上报的 message_id ↔ 本地消息行（messages.message_id 列已可直接反查，
  // 本表为正向 message_id → local 的高频查询路径；并为未来"远端真实 message_id 兼容"
  // （如合并转发引用外部消息）预留 remote_message_id 扩展列，落定前不建该列。
  `CREATE TABLE IF NOT EXISTS message_id_map (
    instance_id      TEXT NOT NULL,
    message_id       TEXT NOT NULL,
    local_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    created_at       INTEGER NOT NULL,
    PRIMARY KEY (instance_id, message_id)
  )`,

  // ---- 合并转发存档（AstrLink 发出的 forward_id → get_forward_msg 回查，内部规格 §4.3，M2 启用）----
  `CREATE TABLE IF NOT EXISTS forwards (
    id          TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    nodes_json  TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  )`,

  // ---- 联系人/群（M3 扩展群成员；kind: friend/group/stranger，ARCH §5）----
  `CREATE TABLE IF NOT EXISTS contacts (
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    remote_id   TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('friend', 'group', 'stranger')),
    name        TEXT NOT NULL DEFAULT '',
    remark      TEXT NOT NULL DEFAULT '',
    avatar_file TEXT,
    updated_at  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (instance_id, kind, remote_id)
  )`,

  // ---- 动态流（M5 自有扩展，内部规格 §4.9；数据来自伴随插件上报 + 手动发布）----
  `CREATE TABLE IF NOT EXISTS dynamic_posts (
    id                 TEXT PRIMARY KEY,
    instance_id        TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    author_user_id     TEXT NOT NULL DEFAULT '',
    author_nickname    TEXT NOT NULL DEFAULT '',
    author_avatar_path TEXT,
    content            TEXT NOT NULL DEFAULT '',
    media_json         TEXT NOT NULL DEFAULT '[]',
    source             TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'plugin')),
    stats_json         TEXT NOT NULL DEFAULT '{}',
    created_at         INTEGER NOT NULL,
    posted_at          INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_dynamic_posts_time ON dynamic_posts(instance_id, posted_at DESC)`,

  // ---- 群管日志（插件群管 action 静默兜底留痕 + M3/M5 用户真实群管操作，内部规格 §4.7）----
  `CREATE TABLE IF NOT EXISTS admin_log (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    instance_id    TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    group_id       TEXT NOT NULL,
    action         TEXT NOT NULL,
    target_user_id TEXT,
    source         TEXT NOT NULL DEFAULT '',
    detail_json    TEXT,
    created_at     INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_admin_log_group ON admin_log(instance_id, group_id, created_at DESC)`,

  // ---- 媒体缓存（内容寻址，内部规格 §4.4；hash 为内容摘要）----
  `CREATE TABLE IF NOT EXISTS media_cache (
    hash       TEXT PRIMARY KEY,
    path       TEXT NOT NULL,
    size       INTEGER NOT NULL DEFAULT 0,
    mime       TEXT,
    source     TEXT,
    fetched_at INTEGER NOT NULL
  )`,

  // ---- 应用设置（输出模式/历史聚合窗口/主题等，值统一 JSON 编码，内部规格 §4.8）----
  `CREATE TABLE IF NOT EXISTS app_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
];

/** 迁移清单（阶段二执行器按 version 顺序应用，仅前进不回退） */
export interface Migration {
  version: number;
  statements: readonly string[];
  /**
   * 需要 TS 计算的迁移步骤（如按实例派生机器人 ID 重键数据行）：在 statements 全部执行后、
   * 版本水位写入前调用；失败即中断升级（整体回滚由调用方事务/幂等重放保障）。
   */
  post?: (driver: MigrationDriver) => Promise<void>;
}

/** 迁移驱动最小接口（与 db.ts 的 SqlDriver 结构兼容；只声明迁移用到的两法，避免循环依赖） */
export interface MigrationDriver {
  execute(sql: string, params?: unknown[]): Promise<{ rowsAffected: number; lastInsertId?: number }>;
  select<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

/**
 * V2 迁移（M1 阶段二追加）：messages.recalled 撤回标记列。
 * 背景：delete_msg 真实档联动要求"标记本地消息已撤回 + 上报 friend_recall/group_recall"
 * （任务 C 项）；mock 适配器的"删除即撤回"语义不足以支撑 UI 撤回占位与 get_msg 回查，
 * 故以追加列实现标记（行保留，查询可过滤）。仅前进不回退（铁律）。
 */
export const MIGRATION_V2_STATEMENTS: readonly string[] = [
  `ALTER TABLE messages ADD COLUMN recalled INTEGER NOT NULL DEFAULT 0`,
];

/**
 * V3 迁移（M4 多实例拉通追加）：实例显示昵称/头像列。
 * 背景：多实例聚合会话列表中各实例的 AstrBot 会话同名同首字母头像，不易区分；
 * 以可选 display_name/avatar_path（dataURL）覆盖该实例 AstrBot 会话的展示（仅展示层，
 * 不改 sessions.title 落库口径）。仅前进不回退（铁律）。
 */
export const MIGRATION_V3_STATEMENTS: readonly string[] = [
  `ALTER TABLE instances ADD COLUMN display_name TEXT`,
  `ALTER TABLE instances ADD COLUMN avatar_path TEXT`,
];

/**
 * V4 迁移（M3a 联系人基座追加）：群成员表 group_members。
 * 背景：群成员是 (群, 人) 二维关系，contacts 主键 (instance_id, kind, remote_id) 无 group 维度；
 * 新建独立表承载（决策 #21：改 contacts 主键需整表重建，新表迁移零风险）。
 * 成员资料（nickname/card/role）为群维度快照，与好友表冗余分离——好友改名经服务层联动刷新
 * nickname（card 为群名片，群维度独立资料不联动）。按 user_id 的跨群查询
 * （get_stranger_info / 消息头像解析）建 idx_group_members_user 索引。
 * 仅前进不回退（铁律）；IF NOT EXISTS 幂等。
 */
export const MIGRATION_V4_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS group_members (
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    group_id    TEXT NOT NULL,
    user_id     TEXT NOT NULL,
    nickname    TEXT NOT NULL DEFAULT '',
    card        TEXT NOT NULL DEFAULT '',
    role        TEXT NOT NULL DEFAULT 'member',
    avatar_file TEXT,
    updated_at  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (instance_id, group_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(instance_id, user_id)`,
];

/**
 * V5 迁移（INC-1 v0.3.0 实例资料联动追加）：contacts 条目来源（origin）与手改标记（dirty）列。
 * 背景：实例 profile（显示昵称/头像）需联动覆盖到由实例派生的好友条目（origin='instance'），
 * 用户手动编辑过昵称或头像的条目（dirty=1）豁免后续同步。两列均带常量默认值——SQLite 支持
 * 带常量默认值的 ADD COLUMN NOT NULL（V2 recalled 列同先例）；存量行落 manual/0，即永不参与
 * 同步，旧数据与旧调用方零感知（向后兼容）。新列仅入领域模型（contacts 表），不进 OneBot
 * wire（协议层 get_friend_list 等映射显式取列，不受影响）。仅前进不回退（铁律）。
 */
export const MIGRATION_V5_STATEMENTS: readonly string[] = [
  `ALTER TABLE contacts ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual'`,
  `ALTER TABLE contacts ADD COLUMN dirty INTEGER NOT NULL DEFAULT 0`,
];

/**
 * V6 迁移（INC-2 v0.3.0 bind 模式退役，方案 A 实例条目一体化）：清理存量实例派生好友行。
 * 背景：bind 模式整体退役——persona 合成条目与 bind 创建的 origin='instance' 好友身份重复，
 * 且与聊天列表的实例资料覆盖口径不一致；实例资料同步机制全部移除，实例条目回归一体化。
 * 数据清理仅删 friend 且 origin='instance' 的行（绑定条目由实例
 * 资料派生、无独立价值）；manual 好友、stranger、group 行与 dirty 状态位均不受影响；
 * origin/dirty 两列保留为预留状态位（恢复绑定的 schema 钩子），不回退 V5。仅前进不回退（铁律）。
 */
export const MIGRATION_V6_STATEMENTS: readonly string[] = [
  `DELETE FROM contacts WHERE kind = 'friend' AND origin = 'instance'`,
];

/**
 * V7 迁移（身份拆分 2026-11-30）：instances.bot_self_id（机器人账号 ID）。
 * 背景：AstrBot 反向 WS 的 X-Self-ID/lifecycle self_id 表示「机器人账号」；此前与虚拟身份
 * （用户账号）共用，AstrBot 把机器人当用户。拆分为：虚拟身份=用户，实例=机器人。
 * bot_self_id 可空（空则连接层由实例 id 派生 9 位数字兜底，存量实例零配置可用）；
 * 配置后须全局唯一且 ≠ 虚拟身份（服务层校验）。仅前进不回退（铁律）。
 */
export const MIGRATION_V7_STATEMENTS: readonly string[] = [
  `ALTER TABLE instances ADD COLUMN bot_self_id TEXT`,
];

/**
 * V8 迁移（好友列表绑定实例名单，2026-12-03）：contacts 落库每实例一条内置好友行。
 * 背景：此前 persona 好友（remote_id='10000'）由 listFriends 头部合成、不落库，实例无法作为
 * 可自定义头像/昵称的好友条目存在，聊天列表与联系人列表也无法共用同一份资料。现改为：
 * 每个已配置实例在 contacts 表恒有一条 kind='friend'、remote_id='10000'、origin='instance'
 * 的绑定行；name/avatar_file 为可自定义资料（默认取实例 display_name/avatar_path）。
 * 语句：
 * 1) 归一化历史遗留的非内置 origin='instance' 行（V5 bind 产物若残留，回 manual，防误判内置）；
 * 2) 清理非内置的 remote_id='10000' 行（该 ID 为 persona 保留值，正常校验下不可手动占用）；
 * 3) 为全部存量实例补插内置好友行（name 默认 display_name trim 非空，否则实例 name；
 *    avatar 默认实例 avatar_path；dirty=0 表示仍跟随实例资料）。
 * 幂等守卫按 origin='instance'（V9 起内置行 remote_id 为实例派生 ID，不再固定 '10000'）：
 * 实例已有内置行即不再补插，重放零副作用。仅前进不回退（铁律）。
 */
export const MIGRATION_V8_STATEMENTS: readonly string[] = [
  `UPDATE contacts SET origin = 'manual', dirty = 0
   WHERE origin = 'instance' AND NOT (kind = 'friend' AND remote_id = '10000')`,
  `DELETE FROM contacts WHERE kind = 'friend' AND remote_id = '10000' AND origin <> 'instance'`,
  `INSERT INTO contacts (instance_id, remote_id, kind, name, remark, avatar_file, updated_at, origin, dirty)
   SELECT i.id, '10000', 'friend',
          COALESCE(NULLIF(TRIM(i.display_name), ''), NULLIF(TRIM(i.name), ''), '未命名实例'),
          '', i.avatar_path, CAST(strftime('%s', 'now') AS INTEGER), 'instance', 0
   FROM instances i
   WHERE NOT EXISTS (
     SELECT 1 FROM contacts c
     WHERE c.instance_id = i.id AND c.kind = 'friend' AND c.origin = 'instance'
   )`,
];

/**
 * V9 迁移（内置机器人身份按实例轮换，2026-12-14）：contacts 内置行的 remote_id 由常量 '10000'
 * 改为该实例的机器人派生 ID（deriveBotSelfId(instanceId)，与连接层 wire self_id 同源）。
 * 背景：V8 让每个实例都有一条 remote_id='10000' 的内置好友行，多实例下机器人联系人/群成员同号，
 * 无法区分来源实例；群成员里还会与连接层合成的派生 ID 机器人条目并存（同群两个 bot 身份）。
 * 现改为「一个实例一个机器人 ID」：内置行、群成员、发送者、get_login_info 全部同号。
 * 实现：派生值需 JS 计算（SQL 无法哈希），故以 post 步骤按实例重键——
 * 1) 清掉同 ID 的手动/陌生人占位行（机器人账号本不可作为好友）；
 * 2) 内置 friend 行 '10000' → 派生 ID（目标已有行则跳过）；
 * 3) 清理残留的 '10000' 内置行（步骤 2 被冲突跳过时）；
 * 4) group_members 中机器人成员 '10000' → 派生 ID（幂等 + 冲突保护）。
 * 全部幂等；历史消息的 sender_user_id 保留 '10000'（展示层兼容旧值，无需重写大表）。仅前进不回退。
 */
export const MIGRATION_V9_STATEMENTS: readonly string[] = [];

/** V9 post 步骤（TS 计算派生 ID 后重键；与 TauriInstanceService 保存路径同口径） */
export const MIGRATION_V9_POST = async (driver: MigrationDriver): Promise<void> => {
  const identityRows = await driver.select<{ qq_number: string }>(
    'SELECT qq_number FROM virtual_identity WHERE id = 1',
  );
  const selfId = identityRows[0]?.qq_number ?? '';
  const exclusion = [selfId, PERSONA_PEER_ID].filter((x): x is string => Boolean(x));
  const instances = await driver.select<{ id: string }>('SELECT id FROM instances');
  for (const inst of instances) {
    const botId = deriveBotSelfId(inst.id, exclusion);
    // 1) 机器人账号不得作为虚拟好友/陌生人：同 ID 占位行让位（内置行不受影响）
    //    占位符统一用 `?`：迁移 post 可能跑在 node:sqlite（测试驱动/无 $N 重写）与 sqlx 上，
    //    两者都支持位置占位符，避免 `$N` 在 node:sqlite 下被当成命名参数报 index out of range。
    await driver.execute(
      `DELETE FROM contacts
       WHERE instance_id = ? AND remote_id = ? AND kind IN ('friend', 'stranger')
         AND COALESCE(origin, 'manual') <> 'instance'`,
      [inst.id, botId],
    );
    // 2) 内置好友行 v8 常量 ID → 派生 ID（目标已存在同键行时跳过，避免主键冲突）
    await driver.execute(
      `UPDATE contacts SET remote_id = ?
       WHERE instance_id = ? AND kind = 'friend' AND origin = 'instance' AND remote_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM contacts c WHERE c.instance_id = ? AND c.kind = 'friend' AND c.remote_id = ?
         )`,
      [botId, inst.id, PERSONA_PEER_ID, inst.id, botId],
    );
    // 3) 兜底：步骤 2 被冲突跳过后仍残留的旧内置行（内置条目以派生 ID 那份为准）
    await driver.execute(
      "DELETE FROM contacts WHERE instance_id = ? AND kind = 'friend' AND origin = 'instance' AND remote_id = ?",
      [inst.id, PERSONA_PEER_ID],
    );
    // 4) 群成员：机器人成员 10000 → 派生 ID（同群已有同 ID 成员则跳过并清理旧行）
    await driver.execute(
      `UPDATE group_members SET user_id = ?
       WHERE instance_id = ? AND user_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM group_members g
           WHERE g.instance_id = ? AND g.group_id = group_members.group_id AND g.user_id = ?
         )`,
      [botId, inst.id, PERSONA_PEER_ID, inst.id, botId],
    );
    await driver.execute('DELETE FROM group_members WHERE instance_id = ? AND user_id = ?', [
      inst.id,
      PERSONA_PEER_ID,
    ]);
  }
};

/**
 * V10 迁移（操作持久化，2026-12-21）：contact_tombstones 墓碑表。
 * 背景：删除好友/解散群聊后，协议自动登记（upsertStranger）与跨实例机器人入群
 * （ensureMirrorGroup）会让已删条目复活；墓碑把「删除/解散」操作落库，后续自动登记/
 * 镜像重建跳过该对象，重启后仍保持删除态；用户显式重建同名条目时清除墓碑。
 * 主键 (instance_id, kind, remote_id)；kind 仅 'friend'（好友/陌生人）| 'group'（群聊）。
 * instance_id 外键随实例级联删除。仅前进不回退（铁律）；IF NOT EXISTS 幂等。
 */
export const MIGRATION_V10_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS contact_tombstones (
    instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('friend', 'group')),
    remote_id   TEXT NOT NULL,
    deleted_at  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (instance_id, kind, remote_id)
  )`,
];

/**
 * V11 迁移（动态流后端，2026-12-22）：feed_* 本地动态流表。
 * 背景：M5 动态流后端需要本地持久化动态、评论、点赞、旧外部来源配置与插件心跳；
 * 旧 `dynamic_posts` 表保留不动（不迁移、不删除、不重建），新功能全部使用 `feed_*` 新表。
 * 表结构（与 Rust 侧 `src-tauri/src/dynamic/store.rs` 的幂等 DDL 完全一致，供后端在
 * TS 尚未打开数据库前先建表）：
 * - feed_posts：本地动态 + 旧外部来源只读条目快照（remote_unique_key 去重）；
 * - feed_comments：评论（一层回复 parent_id 指向主评论；remote_ref 为外部来源评论去重键）；
 * - feed_likes：(post_id, actor_kind, actor_id) 主键唯一约束防重复赞；
 * - feed_sources：每实例旧外部来源配置（凭据不落库明文，存系统凭据库）；
 * - feed_plugin_clients：插件心跳（最近版本与在线时间）。
 * 仅前进不回退（铁律）；IF NOT EXISTS 幂等。
 */
export const MIGRATION_V11_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS feed_posts (
    id TEXT PRIMARY KEY,
    origin TEXT NOT NULL CHECK (origin IN ('local', 'qzone')),
    author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'instance', 'qzone')),
    author_id TEXT NOT NULL,
    author_nickname TEXT NOT NULL DEFAULT '',
    author_avatar TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    media_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    edited_at INTEGER,
    deleted_at INTEGER,
    source_instance_id TEXT,
    remote_ref TEXT,
    remote_unique_key TEXT UNIQUE,
    external_stats_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_feed_posts_deleted_created ON feed_posts(deleted_at, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_feed_posts_origin_created ON feed_posts(origin, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_feed_posts_author_created ON feed_posts(author_kind, author_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS feed_comments (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL REFERENCES feed_posts(id) ON DELETE CASCADE,
    origin TEXT NOT NULL CHECK (origin IN ('local', 'qzone')),
    author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'instance', 'qzone')),
    author_id TEXT NOT NULL,
    author_nickname TEXT NOT NULL DEFAULT '',
    author_avatar TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    parent_id TEXT,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER,
    remote_ref TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_feed_comments_post_created ON feed_comments(post_id, created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_feed_comments_remote ON feed_comments(post_id, remote_ref)`,
  `CREATE TABLE IF NOT EXISTS feed_likes (
    post_id TEXT NOT NULL REFERENCES feed_posts(id) ON DELETE CASCADE,
    actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'instance')),
    actor_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (post_id, actor_kind, actor_id)
  )`,
  `CREATE TABLE IF NOT EXISTS feed_sources (
    instance_id TEXT PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 0,
    dashboard_base_url TEXT NOT NULL DEFAULT '',
    bound_account_id TEXT,
    last_sync_at INTEGER,
    last_sync_status TEXT NOT NULL DEFAULT 'disabled',
    last_sync_error TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS feed_plugin_clients (
    instance_id TEXT PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
    plugin_version TEXT,
    last_seen_at INTEGER,
    last_error TEXT
  )`,
];

/** 全部迁移（V1 全量建表；V2 起为追加式变更；后续版本继续追加） */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, statements: MIGRATION_V1_STATEMENTS },
  { version: 2, statements: MIGRATION_V2_STATEMENTS },
  { version: 3, statements: MIGRATION_V3_STATEMENTS },
  { version: 4, statements: MIGRATION_V4_STATEMENTS },
  { version: 5, statements: MIGRATION_V5_STATEMENTS },
  { version: 6, statements: MIGRATION_V6_STATEMENTS },
  { version: 7, statements: MIGRATION_V7_STATEMENTS },
  { version: 8, statements: MIGRATION_V8_STATEMENTS },
  { version: 9, statements: MIGRATION_V9_STATEMENTS, post: MIGRATION_V9_POST },
  { version: 10, statements: MIGRATION_V10_STATEMENTS },
  { version: 11, statements: MIGRATION_V11_STATEMENTS },
];
