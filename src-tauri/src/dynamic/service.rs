//! 动态业务服务层：权限校验、时间线合并查询、发布/编辑/删除、点赞、评论、统计、来源配置与实例凭据。
//!
//! 权限规则（任务书 §3）：
//! - 本地动态（origin=local）：用户本人 / 实例作者本人可编辑/删除；所有本地角色（user/instance）可点赞/评论/回复；
//! - 外部来源动态（origin=qzone）全部只读：DTO 强制 canEdit/canDelete/canLike/canComment/likedByMe=false，
//!   写请求返回 `read_only`；
//! - 评论：评论作者可删自己的评论；动态作者可删自己动态下的任意评论；外部来源评论只读；
//! - 作者身份来自调用上下文（Tauri 用户身份 / 实例令牌解析），请求体不接受作者字段。
//!
//! 媒体存储：
//! - 媒体字节不落 SQLite；`<数据根>/feed-media/` 按 sha256 摘要命名；
//! - 媒体 ID = 内容摘要（sha256 十六进制 64 位），与磁盘文件名同源（同内容自动去重）；
//! - 媒体 ID 解析时校验 64 位十六进制摘要防路径穿越，读盘返回 data URL 或原始字节；
//! - 外部来源图片下载失败时保留失败占位（不可解析的摘要串），解析返回 not_found。

use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use uuid::Uuid;

use super::store::{self, CommentRecord, PostRecord, SyncComment, SyncPost};
use super::types::{
    FEED_MAX_IMAGES, FEED_MAX_POST_CHARS, FeedAuthor, FeedComment, FeedError, FeedInstanceCredentials,
    FeedLegacySource, FeedLegacySourceInput, FeedListPage, FeedListQuery, FeedMedia, FeedPost,
    FeedPostDetail, FeedPostInput, FeedStats, FeedStatus, MediaDataUrl, NormalizedFeedQuery, PluginClientStatus,
    SecretStore, ServiceInfo, UserStats, Viewer, normalize_feed_query,
};

const LEGACY_CREDENTIAL_PREFIX: &str = "feed:legacy_credential:";
const INSTANCE_TOKEN_PREFIX: &str = "feed:instance_token:";
const TOKEN_CACHE_TTL: Duration = Duration::from_secs(30);
const TOKEN_MISS_REFRESH_COOLDOWN: Duration = Duration::from_secs(5);

#[derive(Default)]
struct TokenCache {
    /// 缓存条目：`(instance_id, sha256_hex(token))`（仅保存摘要，不保留明文）。
    entries: Vec<(String, String)>,
    refreshed_at: Option<Instant>,
}

/// 校验并确保动态数据表存在（与 TS V11 DDL 一致）。
pub async fn init_schema(pool: &SqlitePool) -> Result<(), FeedError> {
    store::ensure_schema(pool).await
}

/// 当前 Unix 秒。
pub fn now_sec() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 脱敏展示：长值仅保留前 4 后 4，短值全掩码（与前端 maskCredential 同语义；仅展示用）。
pub fn mask_secret(value: &str) -> String {
    let text = value.trim();
    if text.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= 10 {
        return "••••••••".to_string();
    }
    let head: String = chars.iter().take(4).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}••••••{tail}")
}

pub fn legacy_credential_account(instance_id: &str) -> String {
    format!("{LEGACY_CREDENTIAL_PREFIX}{instance_id}")
}

pub fn instance_token_account(instance_id: &str) -> String {
    format!("{INSTANCE_TOKEN_PREFIX}{instance_id}")
}

/// 动态服务核心（持有连接池、凭据库、数据根目录；注册为 Tauri State 与 HTTP 服务共享）。
#[derive(Clone)]
pub struct DynamicService {
    pub pool: SqlitePool,
    pub secrets: Arc<dyn SecretStore>,
    pub data_root: PathBuf,
    token_cache: Arc<RwLock<TokenCache>>,
}

/// 旧外部来源同步目标（凭据仅在 Rust 内部使用，绝不序列化返回前端）。
#[derive(Debug, Clone)]
pub struct LegacyTarget {
    pub instance_id: String,
    pub dashboard_base_url: String,
    pub credential: Option<String>,
}

/// 校验通过后的发布/编辑输入（内容 + 待存媒体字节）。
struct ValidatedPostInput {
    content: String,
    media: Vec<ParsedMedia>,
}

struct ParsedMedia {
    mime: String,
    bytes: Vec<u8>,
    width: Option<u32>,
    height: Option<u32>,
}

impl DynamicService {
    pub fn new(pool: SqlitePool, secrets: Arc<dyn SecretStore>, data_root: PathBuf) -> Self {
        Self {
            pool,
            secrets,
            data_root,
            token_cache: Arc::new(RwLock::new(TokenCache::default())),
        }
    }

    /// 使内存中的实例令牌摘要缓存失效（创建、重置或清理实例凭据时调用）。
    pub fn invalidate_token_cache(&self) {
        let mut cache = self
            .token_cache
            .write()
            .unwrap_or_else(|err| err.into_inner());
        cache.entries.clear();
        cache.refreshed_at = None;
    }

    pub fn media_dir(&self) -> PathBuf {
        self.data_root.join(store::FEED_MEDIA_DIR)
    }

    /// 校验调用者身份：用户必须是已配置的虚拟身份本人；实例必须是已配置实例。
    async fn ensure_viewer(&self, viewer: &Viewer) -> Result<(), FeedError> {
        match viewer.kind.as_str() {
            "user" => {
                if viewer.id.trim().is_empty() {
                    return Err(FeedError::unauthorized("缺少身份信息"));
                }
                let identity = store::get_virtual_identity(&self.pool).await?;
                match identity {
                    Some((qq, _, _)) if qq == viewer.id => Ok(()),
                    _ => Err(FeedError::unauthorized("请先配置虚拟身份")),
                }
            }
            "instance" => {
                if viewer.id.trim().is_empty() {
                    return Err(FeedError::unauthorized("缺少身份信息"));
                }
                if store::get_instance(&self.pool, &viewer.id).await?.is_some() {
                    Ok(())
                } else {
                    Err(FeedError::unauthorized("实例身份无效"))
                }
            }
            _ => Err(FeedError::unauthorized("无效的调用身份")),
        }
    }

    // -----------------------------------------------------------------------
    // 查看者身份
    // -----------------------------------------------------------------------

    /// 用户身份查看者（Tauri IPC：用户本人）。未配置虚拟身份时返回 None（写操作 unauthorized，只读流仍可用）。
    pub async fn user_viewer(&self) -> Result<Option<Viewer>, FeedError> {
        let identity = store::get_virtual_identity(&self.pool).await?;
        Ok(identity.map(|(qq, nickname, avatar)| {
            Viewer::user(qq, nickname, avatar.unwrap_or_default())
        }))
    }

    /// 实例令牌查看者（HTTP：令牌解析出的实例 ID → 实例资料快照）。
    pub async fn instance_viewer(&self, instance_id: &str) -> Result<Option<Viewer>, FeedError> {
        let Some(instance) = store::get_instance(&self.pool, instance_id).await? else {
            return Ok(None);
        };
        let nickname = instance
            .display_name
            .clone()
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| instance.name.clone());
        Ok(Some(Viewer::instance(
            instance.id,
            nickname,
            instance.avatar_path.unwrap_or_default(),
        )))
    }

    // -----------------------------------------------------------------------
    // 状态与统计
    // -----------------------------------------------------------------------

    pub async fn status(
        &self,
        service_info: ServiceInfo,
        legacy_sources: Vec<FeedLegacySource>,
    ) -> Result<FeedStatus, FeedError> {
        let user_stats = match self.user_viewer().await? {
            Some(viewer) => {
                let stats = store::get_user_stats(&self.pool, &viewer.id).await?;
                UserStats {
                    posts: stats.posts,
                    likes_received: stats.likes_received,
                    comments_received: stats.comments_received,
                }
            }
            None => UserStats {
                posts: 0,
                likes_received: 0,
                comments_received: 0,
            },
        };
        let clients = store::list_plugin_clients(&self.pool).await?;
        let plugin_clients = clients
            .into_iter()
            .map(|c| PluginClientStatus {
                instance_id: c.instance_id,
                plugin_version: c.plugin_version,
                last_seen_at: c.last_seen_at,
            })
            .collect();
        Ok(FeedStatus {
            service: service_info,
            user_stats,
            legacy_sources,
            plugin_clients,
        })
    }

    // -----------------------------------------------------------------------
    // 时间线 / 详情
    // -----------------------------------------------------------------------

    pub async fn list_feed(
        &self,
        viewer: Option<&Viewer>,
        query: &FeedListQuery,
    ) -> Result<FeedListPage, FeedError> {
        let normalized = normalize_feed_query(query)?;
        self.list_feed_normalized(viewer, &normalized).await
    }

    pub async fn list_feed_normalized(
        &self,
        viewer: Option<&Viewer>,
        query: &NormalizedFeedQuery,
    ) -> Result<FeedListPage, FeedError> {
        let viewer_ref = viewer.map(|v| (v.kind.as_str(), v.id.as_str()));
        let mut rows = store::list_posts(&self.pool, viewer_ref, query).await?;
        let has_more = rows.len() > query.limit as usize;
        if has_more {
            rows.truncate(query.limit as usize);
        }
        let next_cursor = if has_more {
            rows.last()
                .map(|row| format!("k:{}:{}", row.created_at, row.id))
        } else {
            None
        };
        let items: Vec<FeedPost> = rows.iter().map(|row| to_post_dto(viewer, row)).collect();
        Ok(FeedListPage {
            items,
            next_cursor,
            has_more,
        })
    }

    pub async fn get_post_detail(&self, viewer: Option<&Viewer>, post_id: &str) -> Result<FeedPostDetail, FeedError> {
        let id = post_id.trim();
        if id.is_empty() {
            return Err(FeedError::not_found("动态不存在或已删除"));
        }
        let viewer_ref = viewer.map(|v| (v.kind.as_str(), v.id.as_str()));
        let record = store::get_post(&self.pool, viewer_ref, id)
            .await?
            .ok_or_else(|| FeedError::not_found("动态不存在或已删除"))?;
        let comments = store::list_comments(&self.pool, &record.id).await?;
        let post = to_post_dto(viewer, &record);
        let comment_dtos = comments
            .iter()
            .map(|comment| to_comment_dto(viewer, &record, comment))
            .collect();
        Ok(FeedPostDetail {
            post,
            comments: comment_dtos,
        })
    }

    async fn require_visible_post(&self, post_id: &str) -> Result<PostRecord, FeedError> {
        let id = post_id.trim();
        if id.is_empty() {
            return Err(FeedError::not_found("动态不存在或已删除"));
        }
        store::get_post(&self.pool, None, id)
            .await?
            .ok_or_else(|| FeedError::not_found("动态不存在或已删除"))
    }

    // -----------------------------------------------------------------------
    // 发布 / 编辑 / 删除
    // -----------------------------------------------------------------------

    fn validate_post_input(input: &FeedPostInput) -> Result<ValidatedPostInput, FeedError> {
        let content = input.content.trim().to_string();
        if content.chars().count() > FEED_MAX_POST_CHARS {
            return Err(FeedError::validation("动态正文不能超过 5000 字符"));
        }
        let media_input = input.media.as_deref().unwrap_or(&[]);
        if media_input.len() > FEED_MAX_IMAGES {
            return Err(FeedError::validation("最多上传 9 张图片"));
        }
        let mut media = Vec::with_capacity(media_input.len());
        for item in media_input {
            let (_declared_mime, payload) = parse_image_data_url(item.data_url.trim())?;
            let bytes = B64
                .decode(payload.as_bytes())
                .map_err(|_| FeedError::validation("图片数据格式无效"))?;
            if bytes.is_empty() {
                return Err(FeedError::validation("图片数据不能为空"));
            }
            if bytes.len() > super::types::FEED_MEDIA_MAX_BYTES {
                return Err(FeedError::validation("单张图片不能超过 2MB"));
            }
            let Some(sniffed) = sniff_bitmap_mime(&bytes) else {
                return Err(FeedError::validation("仅支持 PNG/JPG/WebP/GIF/AVIF 位图图片"));
            };
            let mime = sniffed.to_string();
            let (width, height) = sniff_image_dimensions(&bytes, &mime);
            media.push(ParsedMedia {
                mime,
                bytes,
                width,
                height,
            });
        }
        if content.is_empty() && media.is_empty() {
            return Err(FeedError::validation("动态内容不能为空"));
        }
        Ok(ValidatedPostInput { content, media })
    }

    /// 发布本地动态（用户或实例；作者由查看者上下文决定）。
    pub async fn publish_post(&self, viewer: &Viewer, input: &FeedPostInput) -> Result<FeedPost, FeedError> {
        self.ensure_viewer(viewer).await?;
        let validated = Self::validate_post_input(input)?;
        let now = now_sec();
        let media_metas = self.store_media(&validated.media, now).await?;
        let media_json = serde_json::to_string(&media_metas).unwrap_or_else(|_| "[]".to_string());
        let id = Uuid::new_v4().to_string();
        let source_instance_id = if viewer.kind == "instance" {
            Some(viewer.id.clone())
        } else {
            None
        };
        let new_post = store::NewLocalPost {
            id: id.clone(),
            author_kind: viewer.kind.clone(),
            author_id: viewer.id.clone(),
            author_nickname: viewer.nickname.clone(),
            author_avatar: viewer.avatar.clone(),
            content: validated.content,
            media_json,
            created_at: now,
            source_instance_id,
        };
        store::insert_local_post(&self.pool, &new_post).await?;
        self.post_after_write(viewer, &id).await
    }

    /// 编辑自己的本地动态（发布时间不变，记录 edited_at）。
    pub async fn edit_post(
        &self,
        viewer: &Viewer,
        post_id: &str,
        input: &FeedPostInput,
    ) -> Result<FeedPost, FeedError> {
        self.ensure_viewer(viewer).await?;
        let record = self.require_visible_post(post_id).await?;
        if record.origin != "local" {
            return Err(FeedError::read_only("外部来源动态只读"));
        }
        if record.author_kind != viewer.kind || record.author_id != viewer.id {
            return Err(FeedError::forbidden("只能编辑自己的动态"));
        }
        // PATCH 语义：media 缺省（None）= 保留原图片；显式数组（含空数组）= 替换
        let content = input.content.trim().to_string();
        if content.chars().count() > FEED_MAX_POST_CHARS {
            return Err(FeedError::validation("动态正文不能超过 5000 字符"));
        }
        let existing_media: Vec<FeedMedia> = serde_json::from_str(&record.media_json).unwrap_or_default();
        let (effective_media_json, has_media, replaced_media) = match &input.media {
            None => (record.media_json.clone(), !existing_media.is_empty(), false),
            Some(items) => {
                let media_input = FeedPostInput {
                    content: content.clone(),
                    media: Some(items.clone()),
                };
                let validated = Self::validate_post_input(&media_input)?;
                let now = now_sec();
                let media_metas = self.store_media(&validated.media, now).await?;
                let json = serde_json::to_string(&media_metas).unwrap_or_else(|_| "[]".to_string());
                (json, !media_metas.is_empty(), true)
            }
        };
        if content.is_empty() && !has_media {
            return Err(FeedError::validation("动态内容不能为空"));
        }
        let now = now_sec();
        store::update_local_post(&self.pool, &record.id, &content, &effective_media_json, now).await?;
        if replaced_media {
            let next_media: Vec<FeedMedia> = serde_json::from_str(&effective_media_json).unwrap_or_default();
            let next_ids: std::collections::HashSet<&str> = next_media.iter().map(|m| m.id.as_str()).collect();
            let removed: Vec<String> = existing_media
                .iter()
                .filter(|m| !next_ids.contains(m.id.as_str()))
                .map(|m| m.id.clone())
                .collect();
            self.cleanup_orphan_media(removed).await;
        }
        self.post_after_write(viewer, &record.id).await
    }

    /// 删除自己的本地动态（软删除）。
    pub async fn delete_post(&self, viewer: &Viewer, post_id: &str) -> Result<(), FeedError> {
        self.ensure_viewer(viewer).await?;
        let record = self.require_visible_post(post_id).await?;
        if record.origin != "local" {
            return Err(FeedError::read_only("外部来源动态只读"));
        }
        if record.author_kind != viewer.kind || record.author_id != viewer.id {
            return Err(FeedError::forbidden("只能删除自己的动态"));
        }
        let removed: Vec<String> = serde_json::from_str::<Vec<FeedMedia>>(&record.media_json)
            .unwrap_or_default()
            .into_iter()
            .map(|m| m.id)
            .collect();
        store::soft_delete_post(&self.pool, &record.id, now_sec()).await?;
        self.cleanup_orphan_media(removed).await;
        Ok(())
    }

    /// 清理不再被任何未删除动态引用的动态媒体文件（内容寻址去重：仍被引用的保留）。
    async fn cleanup_orphan_media(&self, ids: Vec<String>) {
        for id in ids {
            if !is_safe_media_name(&id) {
                continue;
            }
            let referenced = store::count_posts_referencing_media(&self.pool, &id)
                .await
                .unwrap_or(1);
            if referenced == 0 {
                let _ = tokio::fs::remove_file(self.media_dir().join(&id)).await;
            }
        }
    }

    async fn post_after_write(&self, viewer: &Viewer, post_id: &str) -> Result<FeedPost, FeedError> {
        let record = store::get_post(&self.pool, Some((&viewer.kind, &viewer.id)), post_id)
            .await?
            .ok_or_else(|| FeedError::not_found("动态不存在或已删除"))?;
        Ok(to_post_dto(Some(viewer), &record))
    }

    // -----------------------------------------------------------------------
    // 点赞
    // -----------------------------------------------------------------------

    pub async fn like_post(&self, viewer: &Viewer, post_id: &str) -> Result<(), FeedError> {
        self.ensure_viewer(viewer).await?;
        let record = self.require_visible_post(post_id).await?;
        if record.origin != "local" {
            return Err(FeedError::read_only("外部来源动态只读"));
        }
        store::insert_like(&self.pool, &record.id, &viewer.kind, &viewer.id, now_sec()).await?;
        Ok(())
    }

    pub async fn unlike_post(&self, viewer: &Viewer, post_id: &str) -> Result<(), FeedError> {
        self.ensure_viewer(viewer).await?;
        let record = self.require_visible_post(post_id).await?;
        if record.origin != "local" {
            return Err(FeedError::read_only("外部来源动态只读"));
        }
        store::delete_like(&self.pool, &record.id, &viewer.kind, &viewer.id).await?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // 评论
    // -----------------------------------------------------------------------

    pub async fn create_comment(
        &self,
        viewer: &Viewer,
        post_id: &str,
        content: &str,
        parent_id: Option<&str>,
    ) -> Result<FeedComment, FeedError> {
        self.ensure_viewer(viewer).await?;
        let record = self.require_visible_post(post_id).await?;
        if record.origin != "local" {
            return Err(FeedError::read_only("外部来源动态只读"));
        }
        let text = content.trim();
        if text.is_empty() {
            return Err(FeedError::validation("评论内容不能为空"));
        }
        if text.chars().count() > super::types::FEED_MAX_COMMENT_CHARS {
            return Err(FeedError::validation("评论内容不能超过 1000 字符"));
        }
        let parent = match parent_id.map(str::trim).filter(|id| !id.is_empty()) {
            Some(parent_id) => {
                let parent = store::get_comment(&self.pool, parent_id)
                    .await?
                    .ok_or_else(|| FeedError::not_found("回复的评论不存在"))?;
                if parent.post_id != record.id {
                    return Err(FeedError::not_found("回复的评论不存在"));
                }
                if parent.parent_id.is_some() {
                    return Err(FeedError::validation("仅支持一层回复"));
                }
                Some(parent.id)
            }
            None => None,
        };
        let comment_id = Uuid::new_v4().to_string();
        let new_comment = store::NewLocalComment {
            id: comment_id.clone(),
            post_id: record.id.clone(),
            author_kind: viewer.kind.clone(),
            author_id: viewer.id.clone(),
            author_nickname: viewer.nickname.clone(),
            author_avatar: viewer.avatar.clone(),
            content: text.to_string(),
            parent_id: parent,
            created_at: now_sec(),
        };
        store::insert_comment(&self.pool, &new_comment).await?;
        let created = store::get_comment(&self.pool, &comment_id)
            .await?
            .ok_or_else(|| FeedError::internal("评论保存失败"))?;
        Ok(to_comment_dto(Some(viewer), &record, &created))
    }

    pub async fn delete_comment(&self, viewer: &Viewer, comment_id: &str) -> Result<(), FeedError> {
        self.ensure_viewer(viewer).await?;
        let id = comment_id.trim();
        let comment = store::get_comment(&self.pool, id)
            .await?
            .ok_or_else(|| FeedError::not_found("评论不存在或已删除"))?;
        if comment.origin != "local" {
            return Err(FeedError::read_only("外部来源评论只读"));
        }
        let post = store::get_post(&self.pool, None, &comment.post_id)
            .await?
            .ok_or_else(|| FeedError::not_found("动态不存在或已删除"))?;
        let is_comment_author = comment.author_kind == viewer.kind && comment.author_id == viewer.id;
        let is_post_author = post.origin == "local" && post.author_kind == viewer.kind && post.author_id == viewer.id;
        if !is_comment_author && !is_post_author {
            return Err(FeedError::forbidden("无权删除该评论"));
        }
        store::soft_delete_comment(&self.pool, &comment, now_sec()).await?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // 媒体存储与解析
    // -----------------------------------------------------------------------

    async fn store_media(&self, parsed: &[ParsedMedia], _now: i64) -> Result<Vec<FeedMedia>, FeedError> {
        if parsed.is_empty() {
            return Ok(Vec::new());
        }
        let dir = self.media_dir();
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|_| FeedError::internal("无法准备动态媒体目录"))?;
        let mut out = Vec::with_capacity(parsed.len());
        for media in parsed {
            let digest = sha256_hex(&media.bytes);
            if !is_safe_media_name(&digest) {
                return Err(FeedError::internal("媒体摘要计算失败"));
            }
            let file_path = dir.join(&digest);
            if !file_path.exists() {
                let tmp = dir.join(format!("{digest}.tmp-{}", Uuid::new_v4().simple()));
                if tokio::fs::write(&tmp, &media.bytes).await.is_err() {
                    let _ = tokio::fs::remove_file(&tmp).await;
                    return Err(FeedError::internal("无法写入动态媒体文件"));
                }
                if tokio::fs::rename(&tmp, &file_path).await.is_err() {
                    let _ = tokio::fs::remove_file(&tmp).await;
                    if !file_path.exists() {
                        return Err(FeedError::internal("无法保存动态媒体文件"));
                    }
                }
            }
            // 媒体 ID = 内容摘要（sha256 十六进制 64 位，与文件名同源）：同内容自动去重
            out.push(FeedMedia {
                id: digest,
                kind: "image".to_string(),
                mime: media.mime.clone(),
                width: media.width,
                height: media.height,
                size: Some(media.bytes.len() as u64),
            });
        }
        Ok(out)
    }

    /// 按媒体 ID 解析 data URL（路径白名单防穿越；数据库无记录或文件缺失 → not_found）。
    pub async fn resolve_media(&self, media_id: &str) -> Result<MediaDataUrl, FeedError> {
        let (bytes, mime) = self.read_media_bytes(media_id).await?;
        let encoded = B64.encode(&bytes);
        Ok(MediaDataUrl {
            data_url: format!("data:{mime};base64,{encoded}"),
        })
    }

    /// 按媒体 ID（内容摘要）读取原始字节与 MIME（本地 HTTP GET /v1/media/{mediaId} 用）。
    pub async fn read_media_bytes(&self, media_id: &str) -> Result<(Vec<u8>, String), FeedError> {
        let id = media_id.trim();
        if id.is_empty() || !is_safe_media_name(id) {
            return Err(FeedError::not_found("媒体不存在"));
        }
        let bytes = tokio::fs::read(self.media_dir().join(id))
            .await
            .map_err(|_| FeedError::not_found("媒体文件不可用"))?;
        let mime = sniff_bitmap_mime(&bytes)
            .ok_or_else(|| FeedError::not_found("媒体文件不可用"))?;
        Ok((bytes, mime.to_string()))
    }

    /// 为外部来源媒体登记本地文件（下载字节 → 内容寻址落盘 → 返回 FeedMedia）。
    pub async fn store_external_media(&self, bytes: &[u8]) -> Result<FeedMedia, FeedError> {
        if bytes.is_empty() || bytes.len() > super::types::FEED_MEDIA_MAX_BYTES {
            return Err(FeedError::validation("媒体文件大小不符合要求"));
        }
        let Some(mime) = sniff_bitmap_mime(bytes) else {
            return Err(FeedError::validation("下载到的内容不是受支持的图片格式"));
        };
        let (width, height) = sniff_image_dimensions(bytes, mime);
        let parsed = ParsedMedia {
            mime: mime.to_string(),
            bytes: bytes.to_vec(),
            width,
            height,
        };
        let media = self.store_media(&[parsed], now_sec()).await?.into_iter().next();
        media.ok_or_else(|| FeedError::internal("媒体保存失败"))
    }

    /// 外部来源图片下载失败时的占位媒体：保留占位/失败标记（id 为不可解析的摘要串，
    /// 不保存外链，前端 resolveMedia 返回 not_found 后展示失败占位可重试）。
    pub fn failed_external_media(hint: &str) -> FeedMedia {
        FeedMedia {
            id: sha256_hex(format!("feed-missing:{hint}").as_bytes()),
            kind: "image".to_string(),
            mime: "image/jpeg".to_string(),
            width: None,
            height: None,
            size: None,
        }
    }

    // -----------------------------------------------------------------------
    // 旧外部来源配置（设置页）+ 实例插件凭据
    // -----------------------------------------------------------------------

    pub async fn get_legacy_source_settings(&self) -> Result<Vec<FeedLegacySource>, FeedError> {
        let rows = store::list_instance_sources(&self.pool).await?;
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let instance = row.instance;
            let default_url = default_dashboard_base_url(&instance.ws_url);
            let credential_configured = self
                .secrets
                .get(&legacy_credential_account(&instance.id))
                .ok()
                .flatten()
                .map(|value| !value.is_empty())
                .unwrap_or(false);
            match row.source {
                Some(src) => {
                    let sync_status = if !src.enabled {
                        "disabled".to_string()
                    } else if src.last_sync_status.trim().is_empty() {
                        "idle".to_string()
                    } else {
                        src.last_sync_status
                    };
                    out.push(FeedLegacySource {
                        instance_id: instance.id,
                        enabled: src.enabled,
                        credential_configured,
                        dashboard_base_url: if src.dashboard_base_url.trim().is_empty() {
                            default_url
                        } else {
                            src.dashboard_base_url
                        },
                        bound_account_id: src.bound_account_id,
                        sync_status,
                        last_sync_at: src.last_sync_at,
                        last_error: src.last_sync_error,
                    });
                }
                None => out.push(FeedLegacySource {
                    instance_id: instance.id,
                    enabled: false,
                    credential_configured,
                    dashboard_base_url: default_url,
                    bound_account_id: None,
                    sync_status: "disabled".to_string(),
                    last_sync_at: None,
                    last_error: None,
                }),
            }
        }
        Ok(out)
    }

    pub async fn set_legacy_source(&self, input: &FeedLegacySourceInput) -> Result<Vec<FeedLegacySource>, FeedError> {
        let instance_id = input.instance_id.trim();
        if instance_id.is_empty() {
            return Err(FeedError::validation("实例 ID 不能为空"));
        }
        if store::get_instance(&self.pool, instance_id).await?.is_none() {
            return Err(FeedError::not_found("实例不存在"));
        }
        let base_url = input.dashboard_base_url.trim().trim_end_matches('/').to_string();
        validate_dashboard_base_url(&base_url)?;
        let credential = input.credential.as_deref().map(str::trim).filter(|t| !t.is_empty());
        let already_configured = self
            .secrets
            .get(&legacy_credential_account(instance_id))
            .ok()
            .flatten()
            .map(|v| !v.is_empty())
            .unwrap_or(false);
        if input.enabled && !already_configured && credential.is_none() {
            return Err(FeedError::validation("启用旧来源前请填写访问凭据"));
        }
        if let Some(cred) = credential {
            self.secrets
                .set(&legacy_credential_account(instance_id), cred)
                .map_err(|_| FeedError::internal("保存旧来源凭据失败"))?;
        }
        let status = if input.enabled { "idle" } else { "disabled" };
        store::upsert_source_config(&self.pool, instance_id, input.enabled, &base_url, status).await?;
        self.get_legacy_source_settings().await
    }

    pub async fn remove_legacy_source(&self, instance_id: &str) -> Result<(), FeedError> {
        let id = instance_id.trim();
        if id.is_empty() {
            return Err(FeedError::validation("实例 ID 不能为空"));
        }
        if store::get_instance(&self.pool, id).await?.is_none() {
            return Err(FeedError::not_found("实例不存在"));
        }
        store::delete_source(&self.pool, id).await?;
        let _ = self.secrets.delete(&legacy_credential_account(id));
        Ok(())
    }

    /// 读取旧来源配置与凭据（legacy_source 同步模块用；凭据仅内部使用，不返回前端）。
    pub async fn legacy_source_targets(&self) -> Result<Vec<LegacyTarget>, FeedError> {
        let rows = store::list_instance_sources(&self.pool).await?;
        let mut out = Vec::new();
        for row in rows {
            if let Some(src) = row.source
                && src.enabled
            {
                let credential = self
                    .secrets
                    .get(&legacy_credential_account(&src.instance_id))
                    .ok()
                    .flatten()
                    .filter(|value| !value.is_empty());
                let base_url = if src.dashboard_base_url.trim().is_empty() {
                    default_dashboard_base_url(&row.instance.ws_url)
                } else {
                    src.dashboard_base_url.clone()
                };
                out.push(LegacyTarget {
                    instance_id: src.instance_id,
                    dashboard_base_url: base_url,
                    credential,
                });
            }
        }
        Ok(out)
    }

    pub async fn get_instance_credentials(&self, instance_id: &str) -> Result<FeedInstanceCredentials, FeedError> {
        let id = instance_id.trim();
        if id.is_empty() {
            return Err(FeedError::validation("实例 ID 不能为空"));
        }
        if store::get_instance(&self.pool, id).await?.is_none() {
            return Err(FeedError::not_found("实例不存在"));
        }
        let account = instance_token_account(id);
        let existing = self.secrets.get(&account).ok().flatten().filter(|v| !v.is_empty());
        let token = match existing {
            Some(token) => token,
            None => {
                let fresh = new_instance_token();
                self.secrets
                    .set(&account, &fresh)
                    .map_err(|_| FeedError::internal("保存实例令牌失败"))?;
                self.invalidate_token_cache();
                fresh
            }
        };
        Ok(FeedInstanceCredentials {
            instance_id: id.to_string(),
            masked_token: Some(mask_secret(&token)),
            token,
        })
    }

    pub async fn reset_instance_token(&self, instance_id: &str) -> Result<FeedInstanceCredentials, FeedError> {
        let id = instance_id.trim();
        if id.is_empty() {
            return Err(FeedError::validation("实例 ID 不能为空"));
        }
        if store::get_instance(&self.pool, id).await?.is_none() {
            return Err(FeedError::not_found("实例不存在"));
        }
        let fresh = new_instance_token();
        self.secrets
            .set(&instance_token_account(id), &fresh)
            .map_err(|_| FeedError::internal("重置实例令牌失败"))?;
        // 旧令牌立即失效：覆盖凭据库并同步清空内存摘要缓存
        self.invalidate_token_cache();
        Ok(FeedInstanceCredentials {
            instance_id: id.to_string(),
            masked_token: Some(mask_secret(&fresh)),
            token: fresh,
        })
    }

    async fn refresh_token_cache(&self) -> Result<Vec<(String, String)>, FeedError> {
        let rows = store::list_instances(&self.pool).await?;
        let mut entries = Vec::with_capacity(rows.len());
        for instance in rows {
            if let Ok(Some(stored)) = self.secrets.get(&instance_token_account(&instance.id))
                && !stored.is_empty()
            {
                entries.push((instance.id, sha256_hex(stored.as_bytes())));
            }
        }
        let mut cache = self
            .token_cache
            .write()
            .unwrap_or_else(|err| err.into_inner());
        cache.entries = entries.clone();
        cache.refreshed_at = Some(Instant::now());
        Ok(entries)
    }

    /// HTTP 鉴权：按 Bearer token 解析实例 ID（内存摘要缓存 + 凭据库刷新冷却，避免频繁读取系统凭据库）。
    pub async fn resolve_instance_token(&self, token: &str) -> Result<Option<String>, FeedError> {
        let candidate = token.trim();
        if candidate.is_empty() || candidate.len() > 512 {
            return Ok(None);
        }
        let candidate_hash = sha256_hex(candidate.as_bytes());
        let (cached_match, age) = {
            let cache = self
                .token_cache
                .read()
                .unwrap_or_else(|err| err.into_inner());
            let age = cache.refreshed_at.map(|ts| ts.elapsed());
            let matched = if age.map(|d| d < TOKEN_CACHE_TTL).unwrap_or(false) {
                cache
                    .entries
                    .iter()
                    .find(|(_, hash)| constant_time_eq(hash, &candidate_hash))
                    .map(|(id, _)| id.clone())
            } else {
                None
            };
            (matched, age)
        };
        if cached_match.is_some() {
            return Ok(cached_match);
        }
        if age.map(|d| d < TOKEN_MISS_REFRESH_COOLDOWN).unwrap_or(false) {
            return Ok(None);
        }
        let fresh = self.refresh_token_cache().await?;
        Ok(fresh
            .into_iter()
            .find(|(_, hash)| constant_time_eq(hash, &candidate_hash))
            .map(|(id, _)| id))
    }

    pub async fn record_heartbeat(&self, instance_id: &str, plugin_version: Option<&str>) -> Result<(), FeedError> {
        store::upsert_plugin_client(&self.pool, instance_id, plugin_version, now_sec()).await?;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// DTO 投影（纯函数，权限字段由 viewer 上下文推导）
// ---------------------------------------------------------------------------


fn to_post_dto(viewer: Option<&Viewer>, row: &PostRecord) -> FeedPost {
    let is_local = row.origin == "local";
    let is_author = is_local
        && viewer
            .map(|v| v.kind == row.author_kind && v.id == row.author_id)
            .unwrap_or(false);
    let media: Vec<FeedMedia> = serde_json::from_str(&row.media_json).unwrap_or_default();
    let liked_by_me = is_local && viewer.map(|_| row.liked_by_me).unwrap_or(false);
    let (stats_likes, stats_comments) = if is_local {
        (row.likes_count, row.comments_count)
    } else {
        // 外部来源：按旧插件返回的统计快照原值展示（占位 0 也保留原值，不伪造真实计数）
        let snapshot: Option<serde_json::Value> = row
            .external_stats_json
            .as_deref()
            .and_then(|raw| serde_json::from_str(raw).ok());
        let pick = |key: &str| -> Option<i64> {
            snapshot
                .as_ref()
                .and_then(|value| value.get(key))
                .and_then(|v| v.as_i64())
        };
        (
            pick("likes").unwrap_or(row.likes_count),
            pick("comments").unwrap_or(row.comments_count),
        )
    };
    FeedPost {
        id: row.id.clone(),
        origin: row.origin.clone(),
        author: FeedAuthor {
            kind: row.author_kind.clone(),
            id: row.author_id.clone(),
            nickname: row.author_nickname.clone(),
            avatar: if row.author_avatar.trim().is_empty() {
                None
            } else {
                Some(row.author_avatar.clone())
            },
        },
        content: row.content.clone(),
        media,
        created_at: row.created_at,
        edited_at: row.edited_at,
        stats: FeedStats {
            likes: stats_likes,
            comments: stats_comments,
        },
        liked_by_me,
        can_edit: is_author,
        can_delete: is_author,
        can_like: is_local && viewer.is_some(),
        can_comment: is_local && viewer.is_some(),
        source_instance_id: row.source_instance_id.clone(),
    }
}

fn to_comment_dto(viewer: Option<&Viewer>, post: &PostRecord, comment: &CommentRecord) -> FeedComment {
    let is_local = comment.origin == "local";
    let is_post_author = post.origin == "local"
        && viewer
            .map(|v| v.kind == post.author_kind && v.id == post.author_id)
            .unwrap_or(false);
    let is_comment_author = is_local
        && viewer
            .map(|v| v.kind == comment.author_kind && v.id == comment.author_id)
            .unwrap_or(false);
    FeedComment {
        id: comment.id.clone(),
        post_id: comment.post_id.clone(),
        parent_id: comment.parent_id.clone(),
        origin: comment.origin.clone(),
        author: FeedAuthor {
            kind: comment.author_kind.clone(),
            id: comment.author_id.clone(),
            nickname: comment.author_nickname.clone(),
            avatar: if comment.author_avatar.trim().is_empty() {
                None
            } else {
                Some(comment.author_avatar.clone())
            },
        },
        content: comment.content.clone(),
        created_at: comment.created_at,
        can_delete: is_local && (is_comment_author || is_post_author),
    }
}

// ---------------------------------------------------------------------------
// 媒体/URL 校验与纯函数
// ---------------------------------------------------------------------------

/// 校验媒体摘要名：64 位十六进制（杜绝任何路径成分）。
pub fn is_safe_media_name(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..ab.len() {
        diff |= ab[i] ^ bb[i];
    }
    diff == 0
}

fn new_instance_token() -> String {
    format!("astrlink-{}-{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

/// 解析位图 data URL（仅 PNG/JPEG/WebP/GIF/AVIF + base64；字节数与大小上限由调用方校验）。
fn parse_image_data_url(raw: &str) -> Result<(String, String), FeedError> {
    let Some(rest) = raw.strip_prefix("data:") else {
        return Err(FeedError::validation("仅支持 PNG/JPG/WebP/GIF/AVIF 位图图片"));
    };
    let Some((meta, payload)) = rest.split_once(',') else {
        return Err(FeedError::validation("图片数据格式无效"));
    };
    let mut parts = meta.split(';');
    let mime = parts.next().unwrap_or("").trim().to_ascii_lowercase();
    let is_base64 = parts.any(|part| part.trim().eq_ignore_ascii_case("base64"));
    if !is_base64
        || !matches!(
            mime.as_str(),
            "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/avif"
        )
    {
        return Err(FeedError::validation("仅支持 PNG/JPG/WebP/GIF/AVIF 位图图片"));
    }
    let payload = payload.trim();
    if payload.is_empty()
        || !payload
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
    {
        return Err(FeedError::validation("图片数据格式无效"));
    }
    Ok((mime, payload.to_string()))
}

/// 嗅探可能来自外部的图片 MIME（位图 + 常见变体；仅用于媒体解析时的 MIME 回填）。
/// 魔数嗅探位图 MIME（AVIF 等容器按 ftyp 品牌判断；与插件端一致包含 BMP）。
pub fn sniff_bitmap_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff {
        return Some("image/jpeg");
    }
    if bytes.len() >= 6 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis") {
        return Some("image/avif");
    }
    if bytes.len() >= 2 && bytes[0] == 0x42 && bytes[1] == 0x4d {
        return Some("image/bmp");
    }
    None
}

/// 识别尺寸：PNG（IHDR 大端）、GIF（逻辑屏幕小端）、JPEG（SOF 段大端）；无法识别返回 (None, None)。
fn sniff_image_dimensions(bytes: &[u8], mime: &str) -> (Option<u32>, Option<u32>) {
    let be16 = |b: &[u8], off: usize| -> Option<u32> {
        if b.len() >= off + 2 {
            Some(u32::from(b[off]) << 8 | u32::from(b[off + 1]))
        } else {
            None
        }
    };
    let le16 = |b: &[u8], off: usize| -> Option<u32> {
        if b.len() >= off + 2 {
            Some(u32::from(b[off]) | (u32::from(b[off + 1]) << 8))
        } else {
            None
        }
    };
    match mime {
        "image/png" => {
            if bytes.len() >= 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
                let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
                (Some(w), Some(h))
            } else {
                (None, None)
            }
        }
        "image/gif" => (le16(bytes, 6), le16(bytes, 8)),
        "image/jpeg" => {
            let mut i = 2usize;
            while i + 8 < bytes.len() {
                if bytes[i] != 0xff {
                    break;
                }
                let marker = bytes[i + 1];
                if marker == 0xd8 || marker == 0xd9 || (0xd0..=0xd7).contains(&marker) {
                    i += 2;
                    continue;
                }
                let Some(len) = be16(bytes, i + 2) else { break };
                if len < 2 {
                    break;
                }
                let is_sof = (0xc0..=0xc3).contains(&marker)
                    || (0xc5..=0xc7).contains(&marker)
                    || (0xc9..=0xcb).contains(&marker);
                if is_sof {
                    let h = be16(bytes, i + 5);
                    let w = be16(bytes, i + 7);
                    return (w, h);
                }
                i += 2 + len as usize;
            }
            (None, None)
        }
        _ => (None, None),
    }
}

/// ws(s)://host:port → http(s)://host:port（默认 Dashboard 基址，与前端 defaultDashboardBaseUrl 同口径）。
pub fn default_dashboard_base_url(ws_url: &str) -> String {
    let text = ws_url.trim();
    if let Some(rest) = text.strip_prefix("wss://") {
        let host = rest.split('/').next().unwrap_or(rest);
        format!("https://{host}")
    } else if let Some(rest) = text.strip_prefix("ws://") {
        let host = rest.split('/').next().unwrap_or(rest);
        format!("http://{host}")
    } else {
        "http://127.0.0.1:6185".to_string()
    }
}

/// 校验 Dashboard 基址：严格通过 URL 解析，仅允许无凭据/查询/片段的 http(s) 地址。
pub fn validate_dashboard_base_url(url: &str) -> Result<(), FeedError> {
    if url.is_empty() {
        return Err(FeedError::validation("Dashboard Base URL 不能为空"));
    }
    if url.chars().any(|ch| ch.is_whitespace()) {
        return Err(FeedError::validation("Dashboard Base URL 格式无效"));
    }
    // WHATWG URL 会把 `http:///path` 规范化为主机 `path`，故先检查原始前缀与主机起始字符。
    let lower = url.to_ascii_lowercase();
    let rest = if let Some(rest) = lower.strip_prefix("http://") {
        rest
    } else if let Some(rest) = lower.strip_prefix("https://") {
        rest
    } else {
        return Err(FeedError::validation(
            "Dashboard Base URL 必须以 http:// 或 https:// 开头",
        ));
    };
    if rest.is_empty() || rest.starts_with('/') || rest.starts_with('\\') {
        return Err(FeedError::validation("Dashboard Base URL 格式无效"));
    }
    let parsed = reqwest::Url::parse(url)
        .map_err(|_| FeedError::validation("Dashboard Base URL 格式无效"))?;
    if (parsed.scheme() != "http" && parsed.scheme() != "https") || parsed.host_str().is_none() {
        return Err(FeedError::validation(
            "Dashboard Base URL 必须以 http:// 或 https:// 开头",
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(FeedError::validation("Dashboard Base URL 不允许包含凭据信息"));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(FeedError::validation("Dashboard Base URL 不允许包含查询参数或片段"));
    }
    Ok(())
}

/// 规范化外部来源动态（legacy_source 用；远程引用 `{authorId}:{itemId}`，去重键 `source:author:remote_ref`）。
pub fn build_sync_post(source_instance_id: String, post: QzonePostSnapshot) -> SyncPost {
    let remote_unique_key = format!("{source_instance_id}:{}:{}", post.author_id, post.remote_ref);
    SyncPost {
        source_instance_id,
        author_id: post.author_id,
        author_nickname: post.author_nickname,
        author_avatar: post.author_avatar,
        content: post.content,
        media_json: post.media_json,
        created_at: post.created_at,
        remote_ref: post.remote_ref,
        remote_unique_key,
        external_stats_json: post.external_stats_json,
    }
}

/// 外部来源动态快照（legacy_source 归一化产物）。
#[derive(Debug, Clone)]
pub struct QzonePostSnapshot {
    pub author_id: String,
    pub author_nickname: String,
    pub author_avatar: String,
    pub content: String,
    pub media_json: String,
    pub created_at: i64,
    pub remote_ref: String,
    pub external_stats_json: String,
}

/// 规范化外部来源评论（legacy_source 用）。
pub fn build_sync_comment(
    remote_ref: String,
    author_id: String,
    author_nickname: String,
    content: String,
    created_at: i64,
    parent_remote_ref: Option<String>,
) -> SyncComment {
    SyncComment {
        remote_ref,
        author_id,
        author_nickname,
        content,
        created_at,
        parent_remote_ref,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_secret_masks_short_and_keeps_edges() {
        assert_eq!(mask_secret(""), "");
        assert_eq!(mask_secret("short"), "••••••••");
        assert_eq!(mask_secret("1234567890"), "••••••••");
        assert_eq!(mask_secret("abcdefghijklmnop"), "abcd••••••mnop");
    }

    #[test]
    fn media_name_guard_blocks_traversal() {
        assert!(is_safe_media_name(&"a".repeat(64)));
        assert!(!is_safe_media_name(&"a".repeat(63)));
        assert!(!is_safe_media_name("../etc/passwd"));
        assert!(!is_safe_media_name(&"g".repeat(64)));
    }

    #[test]
    fn image_data_url_validation() {
        assert!(parse_image_data_url("data:image/png;base64,AAAA").is_ok());
        assert!(parse_image_data_url("data:image/jpeg;base64,AAAA").is_ok());
        assert!(parse_image_data_url("data:image/webp;base64,AAAA").is_ok());
        assert!(parse_image_data_url("data:image/gif;base64,AAAA").is_ok());
        assert!(parse_image_data_url("data:image/avif;base64,AAAA").is_ok());
        assert!(parse_image_data_url("data:image/svg+xml;base64,AAAA").is_err());
        assert!(parse_image_data_url("data:text/html;base64,AAAA").is_err());
        assert!(parse_image_data_url("https://example.com/a.png").is_err());
        assert!(parse_image_data_url("data:image/png;base64,").is_err());
    }

    #[test]
    fn bitmap_mime_sniff() {
        assert_eq!(sniff_bitmap_mime(b"\x89PNG\r\n\x1a\nxxxx"), Some("image/png"));
        assert_eq!(sniff_bitmap_mime(b"\xff\xd8\xff\xe0"), Some("image/jpeg"));
        assert_eq!(sniff_bitmap_mime(b"GIF89a...."), Some("image/gif"));
        assert_eq!(sniff_bitmap_mime(b"RIFF____WEBP"), Some("image/webp"));
        assert_eq!(sniff_bitmap_mime(b"____ftypavif"), Some("image/avif"));
        assert_eq!(sniff_bitmap_mime(b"BM\x00\x00\x00\x00"), Some("image/bmp"));
        assert_eq!(sniff_bitmap_mime(b"not an image"), None);
    }

    #[test]
    fn image_dimensions_png_gif_jpeg() {
        let mut png = vec![0u8; 24];
        png[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        png[16..20].copy_from_slice(&3u32.to_be_bytes());
        png[20..24].copy_from_slice(&2u32.to_be_bytes());
        assert_eq!(sniff_image_dimensions(&png, "image/png"), (Some(3), Some(2)));

        let mut gif = vec![0u8; 10];
        gif[..6].copy_from_slice(b"GIF89a");
        gif[6] = 4;
        gif[8] = 5;
        assert_eq!(sniff_image_dimensions(&gif, "image/gif"), (Some(4), Some(5)));

        // JPEG: SOI + SOF0 (len=8, precision, h=2, w=3)
        let jpeg = [
            0xff, 0xd8, 0xff, 0xc0, 0x00, 0x08, 0x08, 0x00, 0x02, 0x00, 0x03, 0x01, 0x01, 0x11, 0x00,
        ];
        assert_eq!(sniff_image_dimensions(&jpeg, "image/jpeg"), (Some(3), Some(2)));
    }

    #[test]
    fn dashboard_url_validation_and_derivation() {
        assert_eq!(
            default_dashboard_base_url("ws://127.0.0.1:6199/ws"),
            "http://127.0.0.1:6199"
        );
        assert_eq!(
            default_dashboard_base_url("wss://bot.example.com:443/ws"),
            "https://bot.example.com:443"
        );
        assert_eq!(default_dashboard_base_url("bad"), "http://127.0.0.1:6185");

        assert!(validate_dashboard_base_url("http://127.0.0.1:6185").is_ok());
        assert!(validate_dashboard_base_url("https://bot.example.com").is_ok());
        assert!(validate_dashboard_base_url("ftp://x").is_err());
        assert!(validate_dashboard_base_url("http://").is_err());
        assert!(validate_dashboard_base_url("http:///path").is_err());
        assert!(validate_dashboard_base_url("http://\\path").is_err());
        assert!(validate_dashboard_base_url("http://a b").is_err());
        assert!(validate_dashboard_base_url("http://user:pass@127.0.0.1:6185").is_err());
        assert!(validate_dashboard_base_url("http://127.0.0.1:6185?a=1").is_err());
        assert!(validate_dashboard_base_url("http://127.0.0.1:6185#frag").is_err());
    }

    #[test]
    fn sync_post_dedup_key_shape() {
        let post = build_sync_post(
            "inst-1".to_string(),
            QzonePostSnapshot {
                author_id: "10001".to_string(),
                author_nickname: "n".to_string(),
                author_avatar: String::new(),
                content: "c".to_string(),
                media_json: "[]".to_string(),
                created_at: 1,
                remote_ref: "10001:abc".to_string(),
                external_stats_json: "{}".to_string(),
            },
        );
        assert_eq!(post.remote_unique_key, "inst-1:10001:10001:abc");
    }
}

