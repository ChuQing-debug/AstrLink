//! 动态 SQLite 持久化层（与 TS 迁移 V11 的 DDL 完全一致，幂等建表）。
//!
//! 约定：
//! - 复用应用同一 astrlink.db（路径由 `datadir::resolve_db_file_path` 解析）；
//! - 打开连接启用 WAL / busy_timeout / foreign_keys=ON，与 tauri-plugin-sql 连接池并存；
//! - 所有 SQL 参数一律 `?` 绑定（动态 SQL 仅拼接静态片段，不拼接任何用户输入）；
//! - 旧 `dynamic_posts` 表不读写、不修改；新功能全部使用 `feed_*` 表。

use std::path::Path;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions};
use sqlx::{AssertSqlSafe, Row};
use uuid::Uuid;

use super::types::{FeedError, NormalizedFeedQuery};

/// 动态媒体目录名（位于数据根目录下）
pub const FEED_MEDIA_DIR: &str = "feed-media";

/// 与 TS `MIGRATION_V11_STATEMENTS` 逐条一致的幂等 DDL。
pub const FEED_DDL: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS feed_posts (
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
  )",
    "CREATE INDEX IF NOT EXISTS idx_feed_posts_deleted_created ON feed_posts(deleted_at, created_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_feed_posts_origin_created ON feed_posts(origin, created_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_feed_posts_author_created ON feed_posts(author_kind, author_id, created_at DESC)",
    "CREATE TABLE IF NOT EXISTS feed_comments (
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
  )",
    "CREATE INDEX IF NOT EXISTS idx_feed_comments_post_created ON feed_comments(post_id, created_at)",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_feed_comments_remote ON feed_comments(post_id, remote_ref)",
    "CREATE TABLE IF NOT EXISTS feed_likes (
    post_id TEXT NOT NULL REFERENCES feed_posts(id) ON DELETE CASCADE,
    actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'instance')),
    actor_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (post_id, actor_kind, actor_id)
  )",
    "CREATE TABLE IF NOT EXISTS feed_sources (
    instance_id TEXT PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 0,
    dashboard_base_url TEXT NOT NULL DEFAULT '',
    bound_account_id TEXT,
    last_sync_at INTEGER,
    last_sync_status TEXT NOT NULL DEFAULT 'disabled',
    last_sync_error TEXT
  )",
    "CREATE TABLE IF NOT EXISTS feed_plugin_clients (
    instance_id TEXT PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
    plugin_version TEXT,
    last_seen_at INTEGER,
    last_error TEXT
  )",
];

/// 打开动态数据库连接池（与 plugin-sql 共用同一库文件；WAL + busy_timeout + 外键）。
pub async fn open_pool(db_path: &Path) -> Result<SqlitePool, FeedError> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| FeedError::internal("无法准备数据目录"))?;
    }
    let wal_options = SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(5))
        .foreign_keys(true);
    match SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(wal_options)
        .await
    {
        Ok(pool) => Ok(pool),
        Err(_) => {
            // 兼容旧连接持有导致 WAL 切换失败：回退默认日志模式（仍保持 busy_timeout 与外键）
            let fallback = SqliteConnectOptions::new()
                .filename(db_path)
                .create_if_missing(true)
                .busy_timeout(Duration::from_secs(5))
                .foreign_keys(true);
            SqlitePoolOptions::new()
                .max_connections(4)
                .connect_with(fallback)
                .await
                .map_err(|_| FeedError::internal("无法打开动态数据库"))
        }
    }
}

/// 幂等确保 feed_* 表存在（后端启动时先于 TS 侧打开库也安全）。
pub async fn ensure_schema(pool: &SqlitePool) -> Result<(), FeedError> {
    for stmt in FEED_DDL {
        sqlx::query(*stmt)
            .execute(pool)
            .await
            .map_err(|_| FeedError::internal("初始化动态数据表失败"))?;
    }
    Ok(())
}

/// 基础表是否已由 TS 迁移建立（全新库首次启动时可能尚未建立）。
pub async fn table_exists(pool: &SqlitePool, table: &str) -> Result<bool, FeedError> {
    let rows = sqlx::query("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = ?")
        .bind(table)
        .fetch_all(pool)
        .await
        .map_err(FeedError::from)?;
    let count: i64 = rows.first().and_then(|row| row.try_get("c").ok()).unwrap_or(0);
    Ok(count > 0)
}

// ---------------------------------------------------------------------------
// 行模型
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct PostRecord {
    pub id: String,
    pub origin: String,
    pub author_kind: String,
    pub author_id: String,
    pub author_nickname: String,
    pub author_avatar: String,
    pub content: String,
    pub media_json: String,
    pub created_at: i64,
    pub edited_at: Option<i64>,
    pub source_instance_id: Option<String>,
    pub external_stats_json: Option<String>,
    pub likes_count: i64,
    pub comments_count: i64,
    pub liked_by_me: bool,
}

#[derive(Debug, Clone)]
pub struct CommentRecord {
    pub id: String,
    pub post_id: String,
    pub origin: String,
    pub author_kind: String,
    pub author_id: String,
    pub author_nickname: String,
    pub author_avatar: String,
    pub content: String,
    pub parent_id: Option<String>,
    pub created_at: i64,
    #[allow(dead_code)]
    pub remote_ref: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SourceRecord {
    pub instance_id: String,
    pub enabled: bool,
    pub dashboard_base_url: String,
    pub bound_account_id: Option<String>,
    pub last_sync_at: Option<i64>,
    pub last_sync_status: String,
    pub last_sync_error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct InstanceRecord {
    pub id: String,
    pub name: String,
    pub display_name: Option<String>,
    pub avatar_path: Option<String>,
    pub ws_url: String,
}

#[derive(Debug, Clone)]
pub struct InstanceSourceRow {
    pub instance: InstanceRecord,
    pub source: Option<SourceRecord>,
}

#[derive(Debug, Clone)]
pub struct PluginClientRecord {
    pub instance_id: String,
    pub plugin_version: Option<String>,
    pub last_seen_at: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct UserStatsRecord {
    pub posts: i64,
    pub likes_received: i64,
    pub comments_received: i64,
}

#[derive(Debug, Clone)]
pub struct SyncPost {
    pub source_instance_id: String,
    pub author_id: String,
    pub author_nickname: String,
    pub author_avatar: String,
    pub content: String,
    pub media_json: String,
    pub created_at: i64,
    pub remote_ref: String,
    pub remote_unique_key: String,
    pub external_stats_json: String,
}

#[derive(Debug, Clone)]
pub struct SyncComment {
    pub remote_ref: String,
    pub author_id: String,
    pub author_nickname: String,
    pub content: String,
    pub created_at: i64,
    pub parent_remote_ref: Option<String>,
}

/// 帖子查询公共投影：附带点赞数 / 评论数 / 当前查看者是否已赞（前两个 `?` 为 viewer kind/id）。
const POST_SELECT: &str = "SELECT p.id, p.origin, p.author_kind, p.author_id, p.author_nickname, p.author_avatar, p.content, p.media_json, p.created_at, p.edited_at, p.source_instance_id, p.external_stats_json, (SELECT COUNT(*) FROM feed_likes l WHERE l.post_id = p.id) AS likes_count, (SELECT COUNT(*) FROM feed_comments c WHERE c.post_id = p.id AND c.deleted_at IS NULL) AS comments_count, EXISTS(SELECT 1 FROM feed_likes l2 WHERE l2.post_id = p.id AND l2.actor_kind = ? AND l2.actor_id = ?) AS liked_by_me FROM feed_posts p";

fn map_post(row: &sqlx::sqlite::SqliteRow) -> Result<PostRecord, sqlx::Error> {
    Ok(PostRecord {
        id: row.try_get("id")?,
        origin: row.try_get("origin")?,
        author_kind: row.try_get("author_kind")?,
        author_id: row.try_get("author_id")?,
        author_nickname: row.try_get("author_nickname")?,
        author_avatar: row.try_get("author_avatar")?,
        content: row.try_get("content")?,
        media_json: row.try_get("media_json")?,
        created_at: row.try_get("created_at")?,
        edited_at: row.try_get("edited_at")?,
        source_instance_id: row.try_get("source_instance_id")?,
        external_stats_json: row.try_get("external_stats_json")?,
        likes_count: row.try_get("likes_count")?,
        comments_count: row.try_get("comments_count")?,
        liked_by_me: row.try_get::<i64, _>("liked_by_me")? != 0,
    })
}

fn map_comment(row: &sqlx::sqlite::SqliteRow) -> Result<CommentRecord, sqlx::Error> {
    Ok(CommentRecord {
        id: row.try_get("id")?,
        post_id: row.try_get("post_id")?,
        origin: row.try_get("origin")?,
        author_kind: row.try_get("author_kind")?,
        author_id: row.try_get("author_id")?,
        author_nickname: row.try_get("author_nickname")?,
        author_avatar: row.try_get("author_avatar")?,
        content: row.try_get("content")?,
        parent_id: row.try_get("parent_id")?,
        created_at: row.try_get("created_at")?,
        remote_ref: row.try_get("remote_ref")?,
    })
}

// ---------------------------------------------------------------------------
// 动态查询
// ---------------------------------------------------------------------------

/// 按归一化查询列出动态（最多返回 `limit + 1` 行，由调用方判断 hasMore）。
pub async fn list_posts(
    pool: &SqlitePool,
    viewer: Option<(&str, &str)>,
    query: &NormalizedFeedQuery,
) -> Result<Vec<PostRecord>, FeedError> {
    let (viewer_kind, viewer_id) = viewer.unwrap_or(("", ""));
    let mut sql = format!("{POST_SELECT} WHERE p.deleted_at IS NULL");
    let mut binds: Vec<String> = vec![viewer_kind.to_string(), viewer_id.to_string()];

    match (query.view.as_str(), query.actor_kind.as_deref()) {
        ("public", _) => match query.origin.as_str() {
            "local" => {
                sql.push_str(" AND p.origin = 'local'");
            }
            "qzone" => {
                sql.push_str(
                    " AND p.origin = 'qzone' AND p.source_instance_id IN (SELECT fs.instance_id FROM feed_sources fs WHERE fs.enabled = 1)",
                );
            }
            _ => {
                sql.push_str(
                    " AND (p.origin = 'local' OR (p.origin = 'qzone' AND p.source_instance_id IN (SELECT fs.instance_id FROM feed_sources fs WHERE fs.enabled = 1)))",
                );
            }
        },
        ("actor", Some("user")) => {
            if query.origin == "qzone" {
                return Ok(Vec::new());
            }
            sql.push_str(" AND p.origin = 'local' AND p.author_kind = 'user' AND p.author_id = ?");
            binds.push(query.actor_id.clone().unwrap_or_default());
        }
        ("actor", Some("instance")) => {
            let actor_id = query.actor_id.clone().unwrap_or_default();
            match query.origin.as_str() {
                "local" => {
                    sql.push_str(" AND p.origin = 'local' AND p.author_kind = 'instance' AND p.author_id = ?");
                    binds.push(actor_id);
                }
                "qzone" => {
                    sql.push_str(
                        " AND p.origin = 'qzone' AND p.source_instance_id = ? AND EXISTS(SELECT 1 FROM feed_sources fs WHERE fs.instance_id = p.source_instance_id AND fs.enabled = 1)",
                    );
                    binds.push(actor_id);
                }
                _ => {
                    sql.push_str(
                        " AND ((p.origin = 'local' AND p.author_kind = 'instance' AND p.author_id = ?) OR (p.origin = 'qzone' AND p.source_instance_id = ? AND EXISTS(SELECT 1 FROM feed_sources fs WHERE fs.instance_id = p.source_instance_id AND fs.enabled = 1)))",
                    );
                    binds.push(actor_id.clone());
                    binds.push(actor_id);
                }
            }
        }
        _ => return Ok(Vec::new()),
    }

    let limit = i64::from(query.limit) + 1;
    let rows = if let Some((cursor_ts, ref cursor_id)) = query.cursor_key {
        sql.push_str(" AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?)) ORDER BY p.created_at DESC, p.id DESC LIMIT ?");
        let mut statement = sqlx::query(AssertSqlSafe(sql));
        for value in &binds {
            statement = statement.bind(value.as_str());
        }
        statement
            .bind(cursor_ts)
            .bind(cursor_ts)
            .bind(cursor_id.as_str())
            .bind(limit)
            .fetch_all(pool)
    } else {
        sql.push_str(" ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?");
        let offset = query.cursor_offset as i64;
        let mut statement = sqlx::query(AssertSqlSafe(sql));
        for value in &binds {
            statement = statement.bind(value.as_str());
        }
        statement
            .bind(limit)
            .bind(offset)
            .fetch_all(pool)
    }
        .await
        .map_err(FeedError::from)?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        out.push(map_post(row).map_err(FeedError::from)?);
    }
    Ok(out)
}

/// 按 ID 读取未删除动态（含统计与查看者点赞态）。
pub async fn get_post(
    pool: &SqlitePool,
    viewer: Option<(&str, &str)>,
    post_id: &str,
) -> Result<Option<PostRecord>, FeedError> {
    let (viewer_kind, viewer_id) = viewer.unwrap_or(("", ""));
    let sql = format!("{POST_SELECT} WHERE p.id = ? AND p.deleted_at IS NULL");
    let rows = sqlx::query(AssertSqlSafe(sql))
        .bind(viewer_kind)
        .bind(viewer_id)
        .bind(post_id)
        .fetch_all(pool)
        .await
        .map_err(FeedError::from)?;
    match rows.first() {
        Some(row) => Ok(Some(map_post(row).map_err(FeedError::from)?)),
        None => Ok(None),
    }
}

#[derive(Debug, Clone)]
pub struct NewLocalPost {
    pub id: String,
    pub author_kind: String,
    pub author_id: String,
    pub author_nickname: String,
    pub author_avatar: String,
    pub content: String,
    pub media_json: String,
    pub created_at: i64,
    pub source_instance_id: Option<String>,
}

pub async fn insert_local_post(pool: &SqlitePool, post: &NewLocalPost) -> Result<(), FeedError> {
    sqlx::query(
        "INSERT INTO feed_posts (id, origin, author_kind, author_id, author_nickname, author_avatar, content, media_json, created_at, edited_at, deleted_at, source_instance_id, remote_ref, remote_unique_key, external_stats_json) VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, NULL)",
    )
    .bind(&post.id)
    .bind(&post.author_kind)
    .bind(&post.author_id)
    .bind(&post.author_nickname)
    .bind(&post.author_avatar)
    .bind(&post.content)
    .bind(&post.media_json)
    .bind(post.created_at)
    .bind(post.source_instance_id.as_deref())
    .execute(pool)
    .await
    .map_err(FeedError::from)?;
    Ok(())
}

pub async fn update_local_post(
    pool: &SqlitePool,
    post_id: &str,
    content: &str,
    media_json: &str,
    edited_at: i64,
) -> Result<(), FeedError> {
    sqlx::query("UPDATE feed_posts SET content = ?, media_json = ?, edited_at = ? WHERE id = ? AND origin = 'local' AND deleted_at IS NULL")
        .bind(content)
        .bind(media_json)
        .bind(edited_at)
        .bind(post_id)
        .execute(pool)
        .await
        .map_err(FeedError::from)?;
    Ok(())
}

pub async fn soft_delete_post(pool: &SqlitePool, post_id: &str, deleted_at: i64) -> Result<(), FeedError> {
    // 软删除动态时同步清理其评论（软删）与点赞（硬删），避免删除后残留不可见的孤立关联行。
    let mut tx = pool.begin().await.map_err(FeedError::from)?;
    sqlx::query("UPDATE feed_posts SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL")
        .bind(deleted_at)
        .bind(post_id)
        .execute(&mut *tx)
        .await
        .map_err(FeedError::from)?;
    sqlx::query("UPDATE feed_comments SET deleted_at = ? WHERE post_id = ? AND deleted_at IS NULL")
        .bind(deleted_at)
        .bind(post_id)
        .execute(&mut *tx)
        .await
        .map_err(FeedError::from)?;
    sqlx::query("DELETE FROM feed_likes WHERE post_id = ?")
        .bind(post_id)
        .execute(&mut *tx)
        .await
        .map_err(FeedError::from)?;
    tx.commit().await.map_err(FeedError::from)?;
    Ok(())
}

pub async fn insert_like(
    pool: &SqlitePool,
    post_id: &str,
    actor_kind: &str,
    actor_id: &str,
    created_at: i64,
) -> Result<(), FeedError> {
    sqlx::query("INSERT OR IGNORE INTO feed_likes (post_id, actor_kind, actor_id, created_at) VALUES (?, ?, ?, ?)")
        .bind(post_id)
        .bind(actor_kind)
        .bind(actor_id)
        .bind(created_at)
        .execute(pool)
        .await
        .map_err(FeedError::from)?;
    Ok(())
}

pub async fn delete_like(
    pool: &SqlitePool,
    post_id: &str,
    actor_kind: &str,
    actor_id: &str,
) -> Result<(), FeedError> {
    sqlx::query("DELETE FROM feed_likes WHERE post_id = ? AND actor_kind = ? AND actor_id = ?")
        .bind(post_id)
        .bind(actor_kind)
        .bind(actor_id)
        .execute(pool)
        .await
        .map_err(FeedError::from)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 评论
// ---------------------------------------------------------------------------

pub async fn list_comments(pool: &SqlitePool, post_id: &str) -> Result<Vec<CommentRecord>, FeedError> {
    let rows = sqlx::query(
        "SELECT id, post_id, origin, author_kind, author_id, author_nickname, author_avatar, content, parent_id, created_at, remote_ref FROM feed_comments WHERE post_id = ? AND deleted_at IS NULL ORDER BY created_at ASC, id ASC",
    )
    .bind(post_id)
    .fetch_all(pool)
    .await
    .map_err(FeedError::from)?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        out.push(map_comment(row).map_err(FeedError::from)?);
    }
    Ok(out)
}

pub async fn get_comment(pool: &SqlitePool, comment_id: &str) -> Result<Option<CommentRecord>, FeedError> {
    let rows = sqlx::query(
        "SELECT id, post_id, origin, author_kind, author_id, author_nickname, author_avatar, content, parent_id, created_at, remote_ref FROM feed_comments WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(comment_id)
    .fetch_all(pool)
    .await
    .map_err(FeedError::from)?;
    match rows.first() {
        Some(row) => Ok(Some(map_comment(row).map_err(FeedError::from)?)),
        None => Ok(None),
    }
}

#[derive(Debug, Clone)]
pub struct NewLocalComment {
    pub id: String,
    pub post_id: String,
    pub author_kind: String,
    pub author_id: String,
    pub author_nickname: String,
    pub author_avatar: String,
    pub content: String,
    pub parent_id: Option<String>,
    pub created_at: i64,
}

pub async fn insert_comment(pool: &SqlitePool, comment: &NewLocalComment) -> Result<(), FeedError> {
    sqlx::query(
        "INSERT INTO feed_comments (id, post_id, origin, author_kind, author_id, author_nickname, author_avatar, content, parent_id, created_at, deleted_at, remote_ref) VALUES (?, ?, 'local', ?, ?, ?, ?, ?, ?, ?, NULL, NULL)",
    )
    .bind(&comment.id)
    .bind(&comment.post_id)
    .bind(&comment.author_kind)
    .bind(&comment.author_id)
    .bind(&comment.author_nickname)
    .bind(&comment.author_avatar)
    .bind(&comment.content)
    .bind(comment.parent_id.as_deref())
    .bind(comment.created_at)
    .execute(pool)
    .await
    .map_err(FeedError::from)?;
    Ok(())
}

/// 统计未删除动态中引用指定媒体 ID 的条数（用于删除/编辑后清理孤儿媒体文件）。
pub async fn count_posts_referencing_media(pool: &SqlitePool, media_id: &str) -> Result<i64, FeedError> {
    let pattern = format!("%\"{media_id}\"%");
    let rows = sqlx::query(
        "SELECT COUNT(*) AS c FROM feed_posts WHERE deleted_at IS NULL AND media_json LIKE ?",
    )
    .bind(pattern)
    .fetch_all(pool)
    .await
    .map_err(FeedError::from)?;
    Ok(rows.first().and_then(|row| row.try_get("c").ok()).unwrap_or(0))
}

/// 软删除评论；若为主评论（parent_id 为空），同帖其下回复一并软删除。
pub async fn soft_delete_comment(pool: &SqlitePool, comment: &CommentRecord, deleted_at: i64) -> Result<(), FeedError> {
    let mut tx = pool.begin().await.map_err(FeedError::from)?;
    sqlx::query("UPDATE feed_comments SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL")
        .bind(deleted_at)
        .bind(&comment.id)
        .execute(&mut *tx)
        .await
        .map_err(FeedError::from)?;
    if comment.parent_id.is_none() {
        sqlx::query("UPDATE feed_comments SET deleted_at = ? WHERE post_id = ? AND parent_id = ? AND deleted_at IS NULL")
            .bind(deleted_at)
            .bind(&comment.post_id)
            .bind(&comment.id)
            .execute(&mut *tx)
            .await
            .map_err(FeedError::from)?;
    }
    tx.commit().await.map_err(FeedError::from)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 旧外部来源同步写入
// ---------------------------------------------------------------------------

/// 按 remote_unique_key 幂等 upsert 外部来源动态（存在则更新正文/媒体/统计/资料快照；不删除历史）。
pub async fn upsert_qzone_post(pool: &SqlitePool, post: &SyncPost) -> Result<String, FeedError> {
    let new_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO feed_posts (id, origin, author_kind, author_id, author_nickname, author_avatar, content, media_json, created_at, edited_at, deleted_at, source_instance_id, remote_ref, remote_unique_key, external_stats_json) VALUES (?, 'qzone', 'qzone', ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?) ON CONFLICT(remote_unique_key) DO UPDATE SET author_nickname = excluded.author_nickname, author_avatar = excluded.author_avatar, content = excluded.content, media_json = excluded.media_json, external_stats_json = excluded.external_stats_json",
    )
    .bind(&new_id)
    .bind(&post.author_id)
    .bind(&post.author_nickname)
    .bind(&post.author_avatar)
    .bind(&post.content)
    .bind(&post.media_json)
    .bind(post.created_at)
    .bind(&post.source_instance_id)
    .bind(&post.remote_ref)
    .bind(&post.remote_unique_key)
    .bind(&post.external_stats_json)
    .execute(pool)
    .await
    .map_err(FeedError::from)?;
    let rows = sqlx::query("SELECT id FROM feed_posts WHERE remote_unique_key = ?")
        .bind(&post.remote_unique_key)
        .fetch_all(pool)
        .await
        .map_err(FeedError::from)?;
    let id: String = rows
        .first()
        .and_then(|row| row.try_get("id").ok())
        .ok_or_else(|| FeedError::internal("保存外部动态失败"))?;
    Ok(id)
}

/// 批量幂等 upsert 外部来源评论（一层回复通过 parent_remote_ref 解析为本帖主评论本地 ID）。
pub async fn upsert_qzone_comments(
    pool: &SqlitePool,
    post_id: &str,
    comments: &[SyncComment],
) -> Result<(), FeedError> {
    if comments.is_empty() {
        return Ok(());
    }
    let mut tx = pool.begin().await.map_err(FeedError::from)?;
    for comment in comments {
        let new_id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO feed_comments (id, post_id, origin, author_kind, author_id, author_nickname, author_avatar, content, parent_id, created_at, deleted_at, remote_ref) VALUES (?, ?, 'qzone', 'qzone', ?, ?, '', ?, NULL, ?, NULL, ?) ON CONFLICT(post_id, remote_ref) DO UPDATE SET author_nickname = excluded.author_nickname, content = excluded.content, created_at = excluded.created_at, deleted_at = NULL",
        )
        .bind(&new_id)
        .bind(post_id)
        .bind(&comment.author_id)
        .bind(&comment.author_nickname)
        .bind(&comment.content)
        .bind(comment.created_at)
        .bind(&comment.remote_ref)
        .execute(&mut *tx)
        .await
        .map_err(FeedError::from)?;
    }
    for comment in comments {
        let Some(parent_ref) = comment.parent_remote_ref.as_deref() else {
            sqlx::query("UPDATE feed_comments SET parent_id = NULL WHERE post_id = ? AND remote_ref = ?")
                .bind(post_id)
                .bind(&comment.remote_ref)
                .execute(&mut *tx)
                .await
                .map_err(FeedError::from)?;
            continue;
        };
        if parent_ref == comment.remote_ref {
            continue;
        }
        sqlx::query(
            "UPDATE feed_comments SET parent_id = (SELECT id FROM feed_comments WHERE post_id = ? AND remote_ref = ?) WHERE post_id = ? AND remote_ref = ?",
        )
        .bind(post_id)
        .bind(parent_ref)
        .bind(post_id)
        .bind(&comment.remote_ref)
        .execute(&mut *tx)
        .await
        .map_err(FeedError::from)?;
    }
    tx.commit().await.map_err(FeedError::from)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 实例 / 来源配置 / 插件心跳 / 身份与统计
// ---------------------------------------------------------------------------

fn map_instance(row: &sqlx::sqlite::SqliteRow) -> Result<InstanceRecord, sqlx::Error> {
    Ok(InstanceRecord {
        id: row.try_get("id")?,
        name: row.try_get("name")?,
        display_name: row.try_get("display_name")?,
        avatar_path: row.try_get("avatar_path")?,
        ws_url: row.try_get("ws_url")?,
    })
}

fn map_source(row: &sqlx::sqlite::SqliteRow) -> Result<Option<SourceRecord>, sqlx::Error> {
    let instance_id: Option<String> = row.try_get("s_instance_id")?;
    let Some(instance_id) = instance_id else {
        return Ok(None);
    };
    let enabled: i64 = row.try_get("enabled").unwrap_or(0);
    Ok(Some(SourceRecord {
        instance_id,
        enabled: enabled != 0,
        dashboard_base_url: row.try_get("dashboard_base_url").unwrap_or_default(),
        bound_account_id: row.try_get("bound_account_id")?,
        last_sync_at: row.try_get("last_sync_at")?,
        last_sync_status: row.try_get("last_sync_status").unwrap_or_else(|_| "disabled".to_string()),
        last_sync_error: row.try_get("last_sync_error")?,
    }))
}

pub async fn list_instance_sources(pool: &SqlitePool) -> Result<Vec<InstanceSourceRow>, FeedError> {
    if !table_exists(pool, "instances").await? {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        "SELECT i.id, i.name, i.display_name, i.avatar_path, i.ws_url, s.instance_id AS s_instance_id, s.enabled AS enabled, s.dashboard_base_url AS dashboard_base_url, s.bound_account_id AS bound_account_id, s.last_sync_at AS last_sync_at, s.last_sync_status AS last_sync_status, s.last_sync_error AS last_sync_error FROM instances i LEFT JOIN feed_sources s ON s.instance_id = i.id ORDER BY i.created_at ASC, i.id ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(FeedError::from)?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        let instance = map_instance(row).map_err(FeedError::from)?;
        let source = map_source(row).map_err(FeedError::from)?;
        out.push(InstanceSourceRow { instance, source });
    }
    Ok(out)
}

pub async fn list_instances(pool: &SqlitePool) -> Result<Vec<InstanceRecord>, FeedError> {
    if !table_exists(pool, "instances").await? {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        "SELECT id, name, display_name, avatar_path, ws_url FROM instances ORDER BY created_at ASC, id ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(FeedError::from)?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        out.push(map_instance(row).map_err(FeedError::from)?);
    }
    Ok(out)
}

pub async fn get_instance(pool: &SqlitePool, instance_id: &str) -> Result<Option<InstanceRecord>, FeedError> {
    if !table_exists(pool, "instances").await? {
        return Ok(None);
    }
    let rows = sqlx::query("SELECT id, name, display_name, avatar_path, ws_url FROM instances WHERE id = ?")
        .bind(instance_id)
        .fetch_all(pool)
        .await
        .map_err(FeedError::from)?;
    match rows.first() {
        Some(row) => Ok(Some(map_instance(row).map_err(FeedError::from)?)),
        None => Ok(None),
    }
}

pub async fn get_source(pool: &SqlitePool, instance_id: &str) -> Result<Option<SourceRecord>, FeedError> {
    let rows = sqlx::query(
        "SELECT instance_id, enabled, dashboard_base_url, bound_account_id, last_sync_at, last_sync_status, last_sync_error FROM feed_sources WHERE instance_id = ?",
    )
    .bind(instance_id)
    .fetch_all(pool)
    .await
    .map_err(FeedError::from)?;
    let Some(row) = rows.first() else {
        return Ok(None);
    };
    let enabled: i64 = row.try_get("enabled").unwrap_or(0);
    Ok(Some(SourceRecord {
        instance_id: row.try_get("instance_id").map_err(FeedError::from)?,
        enabled: enabled != 0,
        dashboard_base_url: row.try_get("dashboard_base_url").unwrap_or_default(),
        bound_account_id: row.try_get("bound_account_id").map_err(FeedError::from)?,
        last_sync_at: row.try_get("last_sync_at").map_err(FeedError::from)?,
        last_sync_status: row
            .try_get("last_sync_status")
            .unwrap_or_else(|_| "disabled".to_string()),
        last_sync_error: row.try_get("last_sync_error").map_err(FeedError::from)?,
    }))
}

/// 保存来源配置（保留既有 bound_account_id / last_sync_at；重置状态与错误）。
pub async fn upsert_source_config(
    pool: &SqlitePool,
    instance_id: &str,
    enabled: bool,
    dashboard_base_url: &str,
    sync_status: &str,
) -> Result<(), FeedError> {
    sqlx::query(
        "INSERT INTO feed_sources (instance_id, enabled, dashboard_base_url, bound_account_id, last_sync_at, last_sync_status, last_sync_error) VALUES (?, ?, ?, NULL, NULL, ?, NULL) ON CONFLICT(instance_id) DO UPDATE SET enabled = excluded.enabled, dashboard_base_url = excluded.dashboard_base_url, last_sync_status = excluded.last_sync_status, last_sync_error = NULL",
    )
    .bind(instance_id)
    .bind(if enabled { 1_i64 } else { 0_i64 })
    .bind(dashboard_base_url)
    .bind(sync_status)
    .execute(pool)
    .await
    .map_err(FeedError::from)?;
    Ok(())
}

pub async fn delete_source(pool: &SqlitePool, instance_id: &str) -> Result<(), FeedError> {
    sqlx::query("DELETE FROM feed_sources WHERE instance_id = ?")
        .bind(instance_id)
        .execute(pool)
        .await
        .map_err(FeedError::from)?;
    Ok(())
}

pub async fn update_source_bound(pool: &SqlitePool, instance_id: &str, bound_account_id: &str) -> Result<(), FeedError> {
    sqlx::query("UPDATE feed_sources SET bound_account_id = ? WHERE instance_id = ?")
        .bind(bound_account_id)
        .bind(instance_id)
        .execute(pool)
        .await
        .map_err(FeedError::from)?;
    Ok(())
}

pub async fn update_source_status(
    pool: &SqlitePool,
    instance_id: &str,
    status: &str,
    error: Option<&str>,
    last_sync_at: Option<i64>,
) -> Result<(), FeedError> {
    sqlx::query(
        "UPDATE feed_sources SET last_sync_status = ?, last_sync_error = ?, last_sync_at = COALESCE(?, last_sync_at) WHERE instance_id = ?",
    )
    .bind(status)
    .bind(error)
    .bind(last_sync_at)
    .bind(instance_id)
    .execute(pool)
    .await
    .map_err(FeedError::from)?;
    Ok(())
}

pub async fn upsert_plugin_client(
    pool: &SqlitePool,
    instance_id: &str,
    plugin_version: Option<&str>,
    last_seen_at: i64,
) -> Result<(), FeedError> {
    sqlx::query(
        "INSERT INTO feed_plugin_clients (instance_id, plugin_version, last_seen_at, last_error) VALUES (?, ?, ?, NULL) ON CONFLICT(instance_id) DO UPDATE SET plugin_version = COALESCE(excluded.plugin_version, feed_plugin_clients.plugin_version), last_seen_at = excluded.last_seen_at, last_error = NULL",
    )
    .bind(instance_id)
    .bind(plugin_version)
    .bind(last_seen_at)
    .execute(pool)
    .await
    .map_err(FeedError::from)?;
    Ok(())
}

pub async fn list_plugin_clients(pool: &SqlitePool) -> Result<Vec<PluginClientRecord>, FeedError> {
    let rows = sqlx::query(
        "SELECT instance_id, plugin_version, last_seen_at FROM feed_plugin_clients ORDER BY last_seen_at DESC, instance_id ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(FeedError::from)?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        out.push(PluginClientRecord {
            instance_id: row.try_get("instance_id").map_err(FeedError::from)?,
            plugin_version: row.try_get("plugin_version").map_err(FeedError::from)?,
            last_seen_at: row.try_get("last_seen_at").map_err(FeedError::from)?,
        });
    }
    Ok(out)
}

pub async fn get_virtual_identity(pool: &SqlitePool) -> Result<Option<(String, String, Option<String>)>, FeedError> {
    if !table_exists(pool, "virtual_identity").await? {
        return Ok(None);
    }
    let rows = sqlx::query("SELECT qq_number, nickname, avatar_path FROM virtual_identity WHERE id = 1")
        .fetch_all(pool)
        .await
        .map_err(FeedError::from)?;
    let Some(row) = rows.first() else {
        return Ok(None);
    };
    Ok(Some((
        row.try_get("qq_number").map_err(FeedError::from)?,
        row.try_get("nickname").map_err(FeedError::from)?,
        row.try_get("avatar_path").map_err(FeedError::from)?,
    )))
}

pub async fn get_user_stats(pool: &SqlitePool, user_id: &str) -> Result<UserStatsRecord, FeedError> {
    let rows = sqlx::query(
        "SELECT (SELECT COUNT(*) FROM feed_posts WHERE origin = 'local' AND author_kind = 'user' AND author_id = ? AND deleted_at IS NULL) AS posts, (SELECT COUNT(*) FROM feed_likes l JOIN feed_posts p ON p.id = l.post_id WHERE p.origin = 'local' AND p.author_kind = 'user' AND p.author_id = ? AND p.deleted_at IS NULL) AS likes_received, (SELECT COUNT(*) FROM feed_comments c JOIN feed_posts p ON p.id = c.post_id WHERE p.origin = 'local' AND p.author_kind = 'user' AND p.author_id = ? AND p.deleted_at IS NULL AND c.deleted_at IS NULL) AS comments_received",
    )
    .bind(user_id)
    .bind(user_id)
    .bind(user_id)
    .fetch_all(pool)
    .await
    .map_err(FeedError::from)?;
    let row = rows.first().ok_or_else(|| FeedError::internal("统计查询失败"))?;
    Ok(UserStatsRecord {
        posts: row.try_get("posts").map_err(FeedError::from)?,
        likes_received: row.try_get("likes_received").map_err(FeedError::from)?,
        comments_received: row.try_get("comments_received").map_err(FeedError::from)?,
    })
}

/// 读取 app_settings JSON 值（表缺失/不存在/损坏一律返回 None）。
pub async fn read_app_setting(pool: &SqlitePool, key: &str) -> Result<Option<serde_json::Value>, FeedError> {
    if !table_exists(pool, "app_settings").await? {
        return Ok(None);
    }
    let rows = sqlx::query("SELECT value FROM app_settings WHERE key = ?")
        .bind(key)
        .fetch_all(pool)
        .await
        .map_err(FeedError::from)?;
    let Some(row) = rows.first() else {
        return Ok(None);
    };
    let raw: String = row.try_get("value").map_err(FeedError::from)?;
    Ok(serde_json::from_str(&raw).ok())
}

/// 写入 app_settings JSON 值（键名由调用方给定常量；表缺失时按 V1 幂等补建）。
pub async fn write_app_setting(pool: &SqlitePool, key: &str, value: serde_json::Value) -> Result<(), FeedError> {
    if !table_exists(pool, "app_settings").await? {
        sqlx::query("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(pool)
            .await
            .map_err(FeedError::from)?;
    }
    sqlx::query(
        "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value.to_string())
    .execute(pool)
    .await
    .map_err(FeedError::from)?;
    Ok(())
}


/// 测试用内存连接池（禁用 WAL：内存库 WAL 无意义且会报错）。
#[cfg(test)]
pub async fn open_memory_pool() -> Result<SqlitePool, FeedError> {
    let opts = SqliteConnectOptions::new()
        .filename(":memory:")
        .create_if_missing(true)
        .foreign_keys(true);
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(opts)
        .await
        .map_err(|_| FeedError::internal("无法打开内存测试库"))
}
