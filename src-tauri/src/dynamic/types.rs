//! 动态后端：API DTO / 内部模型 / 错误码（与 TS 契约 `src/types/feed.ts`、`src/services/dynamic.ts` 对齐）。
//!
//! 契约约定：
//! - 所有 DTO 字段 camelCase（Serde `rename_all = "camelCase"`），可选字段缺省时省略（`parentId` 例外，恒输出 `null`）；
//! - 错误统一 `FeedError { code, message }`，`Display` 输出 `"<code>: <message>"`（供 Tauri IPC / HTTP 共用），
//!   文案统一中文安全文案，不含任何令牌、凭据、Cookie；
//! - 时间戳一律 Unix 秒。

use std::fmt;

use serde::{Deserialize, Serialize};

/// 本地 HTTP 服务默认端口（任务书 §8）
pub const FEED_SERVICE_DEFAULT_PORT: u16 = 18765;
/// 单张图片上限（2 MiB，与前端选图上限一致）
pub const FEED_MEDIA_MAX_BYTES: usize = 2 * 1024 * 1024;
/// 单条动态图片上限（9 张）
pub const FEED_MAX_IMAGES: usize = 9;
/// 列表默认 / 最大分页大小（与 Mock 契约一致）
pub const FEED_DEFAULT_LIMIT: u32 = 10;
pub const FEED_MAX_LIMIT: u32 = 50;
/// 正文 / 评论长度上限（字符数）
pub const FEED_MAX_POST_CHARS: usize = 5000;
pub const FEED_MAX_COMMENT_CHARS: usize = 1000;

/// 统一领域错误：code 为稳定错误码，message 为面向用户的中文安全文案。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeedError {
    pub code: &'static str,
    pub message: String,
}

impl FeedError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new("unauthorized", message)
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new("forbidden", message)
    }

    pub fn read_only(message: impl Into<String>) -> Self {
        Self::new("read_only", message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new("not_found", message)
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self::new("validation", message)
    }

    #[allow(dead_code)]
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new("conflict", message)
    }

    #[allow(dead_code)]
    pub fn network(message: impl Into<String>) -> Self {
        Self::new("network", message)
    }

    pub fn legacy_auth_failed(message: impl Into<String>) -> Self {
        Self::new("legacy_auth_failed", message)
    }

    pub fn legacy_unavailable(message: impl Into<String>) -> Self {
        Self::new("legacy_unavailable", message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("internal", message)
    }
}

impl fmt::Display for FeedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for FeedError {}

impl From<sqlx::Error> for FeedError {
    fn from(_err: sqlx::Error) -> Self {
        // 不向调用方回显底层 SQL 细节（防止泄露表结构/内部信息）
        Self::internal("数据库操作失败")
    }
}

/// 系统凭据库抽象（生产走 OS 凭据库；单元测试注入内存实现，不依赖系统 keyring）。
pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, value: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// 当前调用者身份（用户=虚拟身份；实例=实例 ID；匿名=None）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Viewer {
    /// `user` | `instance`
    pub kind: String,
    pub id: String,
    pub nickname: String,
    pub avatar: String,
}

impl Viewer {
    pub fn user(id: impl Into<String>, nickname: impl Into<String>, avatar: impl Into<String>) -> Self {
        Self {
            kind: "user".to_string(),
            id: id.into(),
            nickname: nickname.into(),
            avatar: avatar.into(),
        }
    }

    pub fn instance(id: impl Into<String>, nickname: impl Into<String>, avatar: impl Into<String>) -> Self {
        Self {
            kind: "instance".to_string(),
            id: id.into(),
            nickname: nickname.into(),
            avatar: avatar.into(),
        }
    }
}

// ---------------------------------------------------------------------------
// 响应 DTO
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedAuthor {
    pub kind: String,
    pub id: String,
    pub nickname: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedMedia {
    pub id: String,
    pub kind: String,
    pub mime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedStats {
    pub likes: i64,
    pub comments: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedPost {
    pub id: String,
    pub origin: String,
    pub author: FeedAuthor,
    pub content: String,
    pub media: Vec<FeedMedia>,
    pub created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edited_at: Option<i64>,
    pub stats: FeedStats,
    pub liked_by_me: bool,
    pub can_edit: bool,
    pub can_delete: bool,
    pub can_like: bool,
    pub can_comment: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_instance_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedComment {
    pub id: String,
    pub post_id: String,
    pub parent_id: Option<String>,
    pub origin: String,
    pub author: FeedAuthor,
    pub content: String,
    pub created_at: i64,
    pub can_delete: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedPostDetail {
    #[serde(flatten)]
    pub post: FeedPost,
    pub comments: Vec<FeedComment>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedListPage {
    pub items: Vec<FeedPost>,
    pub next_cursor: Option<String>,
    pub has_more: bool,
}

/// 本地服务对外状态（含可选的启动/运行错误文案，供前端展示与排查）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceInfo {
    pub running: bool,
    pub base_url: String,
    pub port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServiceInfo {
    pub running: bool,
    pub port: u16,
    pub base_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl Default for LocalServiceInfo {
    fn default() -> Self {
        Self {
            running: false,
            port: FEED_SERVICE_DEFAULT_PORT,
            base_url: format!("http://127.0.0.1:{FEED_SERVICE_DEFAULT_PORT}"),
            error: None,
        }
    }
}

impl LocalServiceInfo {
    pub fn service_info(&self) -> ServiceInfo {
        ServiceInfo {
            running: self.running,
            base_url: self.base_url.clone(),
            port: self.port,
            error: self.error.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserStats {
    pub posts: i64,
    pub likes_received: i64,
    pub comments_received: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedLegacySource {
    pub instance_id: String,
    pub enabled: bool,
    pub credential_configured: bool,
    pub dashboard_base_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bound_account_id: Option<String>,
    pub sync_status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_sync_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginClientStatus {
    pub instance_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plugin_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedStatus {
    pub service: ServiceInfo,
    pub user_stats: UserStats,
    pub legacy_sources: Vec<FeedLegacySource>,
    pub plugin_clients: Vec<PluginClientStatus>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedInstanceCredentials {
    pub instance_id: String,
    pub token: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub masked_token: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDataUrl {
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeartbeatResponse {
    pub ok: bool,
    pub instance_id: String,
    pub service: ServiceInfo,
}

// ---------------------------------------------------------------------------
// 请求输入
// ---------------------------------------------------------------------------

/// 列表查询（Tauri IPC 入参；HTTP 侧解析 query 参数后同样归一为此结构）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedListQuery {
    pub view: Option<String>,
    pub actor_kind: Option<String>,
    pub actor_id: Option<String>,
    pub origin: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<u32>,
}

/// 归一后的列表查询（已通过校验）。
#[derive(Debug, Clone)]
pub struct NormalizedFeedQuery {
    pub view: String,
    pub actor_kind: Option<String>,
    pub actor_id: Option<String>,
    pub origin: String,
    pub cursor_offset: usize,
    /// 键集游标 `(created_at, id)`，格式 `k:<created_at>:<id>`；优先于 `cursor_offset`。
    pub cursor_key: Option<(i64, String)>,
    pub limit: u32,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedMediaInput {
    pub data_url: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedPostInput {
    pub content: String,
    pub media: Option<Vec<FeedMediaInput>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedLegacySourceInput {
    #[serde(default)]
    pub instance_id: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub dashboard_base_url: String,
    #[serde(default)]
    pub credential: Option<String>,
}

/// 校验并归一列表查询参数（公共/作者视图、来源过滤、游标、分页上限）。
pub fn normalize_feed_query(raw: &FeedListQuery) -> Result<NormalizedFeedQuery, FeedError> {
    let view = raw.view.as_deref().unwrap_or("").trim().to_ascii_lowercase();
    if view != "public" && view != "actor" {
        return Err(FeedError::validation("view 必须为 public 或 actor"));
    }
    let origin = raw.origin.as_deref().unwrap_or("all").trim().to_ascii_lowercase();
    let origin = if origin.is_empty() { "all".to_string() } else { origin };
    if origin != "all" && origin != "local" && origin != "qzone" {
        return Err(FeedError::validation("origin 必须为 all、local 或 qzone"));
    }
    let (actor_kind, actor_id) = if view == "actor" {
        let kind = raw.actor_kind.as_deref().unwrap_or("").trim().to_ascii_lowercase();
        if kind != "user" && kind != "instance" {
            return Err(FeedError::validation("view=actor 时 actorKind 必须为 user 或 instance"));
        }
        let id = raw.actor_id.as_deref().unwrap_or("").trim().to_string();
        if id.is_empty() {
            return Err(FeedError::validation("view=actor 时 actorId 不能为空"));
        }
        (Some(kind), Some(id))
    } else {
        (None, None)
    };
    let limit = raw.limit.unwrap_or(FEED_DEFAULT_LIMIT).clamp(1, FEED_MAX_LIMIT);
    let trimmed_cursor = raw.cursor.as_deref().map(str::trim).unwrap_or("");
    let (cursor_offset, cursor_key) = if let Some(rest) = trimmed_cursor.strip_prefix("k:") {
        let parsed = rest.split_once(':').and_then(|(ts, id)| {
            let created_at = ts.parse::<i64>().ok()?;
            let id_trimmed = id.trim();
            if id_trimmed.is_empty() {
                None
            } else {
                Some((created_at, id_trimmed.to_string()))
            }
        });
        (0, parsed)
    } else {
        (trimmed_cursor.parse::<usize>().unwrap_or(0), None)
    };
    Ok(NormalizedFeedQuery {
        view,
        actor_kind,
        actor_id,
        origin,
        cursor_offset,
        cursor_key,
        limit,
    })
}

/// HTTP GET /v1/feed 查询参数（同时兼容 camelCase 与 snake_case 别名；含重复键取先命中）。
pub fn parse_http_list_query(params: &std::collections::HashMap<String, String>) -> Result<FeedListQuery, FeedError> {
    let pick = |keys: &[&str]| -> Option<String> {
        for key in keys {
            if let Some(value) = params.get(*key) {
                let trimmed = value.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
        None
    };
    let limit = match pick(&["limit"]) {
        Some(text) => {
            let parsed: u32 = text
                .parse()
                .map_err(|_| FeedError::validation("limit 必须是正整数"))?;
            Some(parsed)
        }
        None => None,
    };
    Ok(FeedListQuery {
        view: pick(&["view"]),
        actor_kind: pick(&["actorKind", "actor_kind"]),
        actor_id: pick(&["actorId", "actor_id"]),
        origin: pick(&["origin"]),
        cursor: pick(&["cursor", "nextCursor", "next_cursor"]),
        limit,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_query_defaults_and_clamps() {
        let raw = FeedListQuery {
            view: Some("public".to_string()),
            ..Default::default()
        };
        let q = normalize_feed_query(&raw).unwrap();
        assert_eq!(q.view, "public");
        assert_eq!(q.origin, "all");
        assert_eq!(q.limit, FEED_DEFAULT_LIMIT);
        assert_eq!(q.cursor_offset, 0);

        let clamped = normalize_feed_query(&FeedListQuery {
            view: Some("public".to_string()),
            limit: Some(999),
            origin: Some("LOCAL".to_string()),
            cursor: Some("12".to_string()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(clamped.limit, FEED_MAX_LIMIT);
        assert_eq!(clamped.origin, "local");
        assert_eq!(clamped.cursor_offset, 12);
        assert_eq!(clamped.cursor_key, None);
        let keyset = normalize_feed_query(&FeedListQuery {
            view: Some("public".to_string()),
            cursor: Some("k:1735300000:post-9".to_string()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(keyset.cursor_offset, 0);
        assert_eq!(keyset.cursor_key, Some((1735300000, "post-9".to_string())));
    }

    #[test]
    fn normalize_query_rejects_invalid() {
        assert_eq!(
            normalize_feed_query(&FeedListQuery::default()).unwrap_err().code,
            "validation"
        );
        assert_eq!(
            normalize_feed_query(&FeedListQuery {
                view: Some("actor".to_string()),
                actor_kind: Some("user".to_string()),
                ..Default::default()
            })
            .unwrap_err()
            .code,
            "validation"
        );
        assert_eq!(
            normalize_feed_query(&FeedListQuery {
                view: Some("public".to_string()),
                origin: Some("friends".to_string()),
                ..Default::default()
            })
            .unwrap_err()
            .code,
            "validation"
        );
    }

    #[test]
    fn parse_http_query_accepts_aliases() {
        let mut map = std::collections::HashMap::new();
        map.insert("view".to_string(), "actor".to_string());
        map.insert("actorKind".to_string(), "instance".to_string());
        map.insert("actor_kind".to_string(), "instance".to_string());
        map.insert("actorId".to_string(), "inst-1".to_string());
        map.insert("limit".to_string(), "5".to_string());
        let q = parse_http_list_query(&map).unwrap();
        assert_eq!(q.view.as_deref(), Some("actor"));
        assert_eq!(q.actor_kind.as_deref(), Some("instance"));
        assert_eq!(q.actor_id.as_deref(), Some("inst-1"));
        assert_eq!(q.limit, Some(5));
    }
}
