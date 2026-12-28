//! 动态 Tauri IPC 命令（前端 `TauriDynamicService` 调用；全部错误统一 `FeedError` 字符串 `code: message`）。
//!
//! 身份约定：
//! - 用户通道（Tauri IPC）：查看者为 `virtual_identity`（用户本人）；未配置身份时写操作返回 `unauthorized`，
//!   读取/只读状态仍可用；
//! - 请求体不接受作者字段（`FeedPostInput` 仅有 content/media）；
//! - 实例通道见 `http_server`（令牌解析实例身份）。

use std::sync::Arc;

use tauri::State;

use super::legacy_source;
use super::runtime::ServiceRuntime;
use super::service::DynamicService;
use super::types::{
    FeedComment, FeedError, FeedInstanceCredentials, FeedLegacySource, FeedLegacySourceInput, FeedListPage,
    FeedListQuery, FeedPost, FeedPostDetail, FeedPostInput, FeedStatus, LocalServiceInfo, MediaDataUrl,
};

/// Tauri State 聚合：动态服务 + HTTP 运行时状态。
pub struct DynamicState {
    pub service: DynamicService,
    pub runtime: Arc<ServiceRuntime>,
}

type CmdResult<T> = Result<T, String>;

fn map_err(err: FeedError) -> String {
    err.to_string()
}

async fn current_user(service: &DynamicService) -> Result<super::types::Viewer, FeedError> {
    service
        .user_viewer()
        .await?
        .ok_or_else(|| FeedError::unauthorized("请先配置虚拟身份"))
}

async fn feed_status(state: &DynamicState) -> Result<FeedStatus, FeedError> {
    let sources = state.service.get_legacy_source_settings().await?;
    state
        .service
        .status(state.runtime.service_info(), sources)
        .await
}

#[tauri::command]
pub async fn dynamic_get_status(state: State<'_, DynamicState>) -> CmdResult<FeedStatus> {
    feed_status(&state).await.map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_list_feed(
    state: State<'_, DynamicState>,
    query: FeedListQuery,
) -> CmdResult<FeedListPage> {
    async {
        let viewer = state.service.user_viewer().await?;
        state.service.list_feed(viewer.as_ref(), &query).await
    }
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_get_post(
    state: State<'_, DynamicState>,
    post_id: String,
) -> CmdResult<FeedPostDetail> {
    async {
        let viewer = state.service.user_viewer().await?;
        state.service.get_post_detail(viewer.as_ref(), &post_id).await
    }
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_publish_post(
    state: State<'_, DynamicState>,
    input: FeedPostInput,
) -> CmdResult<FeedPost> {
    async {
        let viewer = current_user(&state.service).await?;
        state.service.publish_post(&viewer, &input).await
    }
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_edit_post(
    state: State<'_, DynamicState>,
    post_id: String,
    input: FeedPostInput,
) -> CmdResult<FeedPost> {
    async {
        let viewer = current_user(&state.service).await?;
        state.service.edit_post(&viewer, &post_id, &input).await
    }
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_delete_post(state: State<'_, DynamicState>, post_id: String) -> CmdResult<()> {
    async {
        let viewer = current_user(&state.service).await?;
        state.service.delete_post(&viewer, &post_id).await
    }
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_like_post(state: State<'_, DynamicState>, post_id: String) -> CmdResult<()> {
    async {
        let viewer = current_user(&state.service).await?;
        state.service.like_post(&viewer, &post_id).await
    }
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_unlike_post(state: State<'_, DynamicState>, post_id: String) -> CmdResult<()> {
    async {
        let viewer = current_user(&state.service).await?;
        state.service.unlike_post(&viewer, &post_id).await
    }
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_create_comment(
    state: State<'_, DynamicState>,
    post_id: String,
    content: String,
    parent_id: Option<String>,
) -> CmdResult<FeedComment> {
    async {
        let viewer = current_user(&state.service).await?;
        state
            .service
            .create_comment(&viewer, &post_id, &content, parent_id.as_deref())
            .await
    }
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_delete_comment(
    state: State<'_, DynamicState>,
    comment_id: String,
) -> CmdResult<()> {
    async {
        let viewer = current_user(&state.service).await?;
        state.service.delete_comment(&viewer, &comment_id).await
    }
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_resolve_media(
    state: State<'_, DynamicState>,
    media_id: String,
) -> CmdResult<MediaDataUrl> {
    state.service.resolve_media(&media_id).await.map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_get_legacy_sources(
    state: State<'_, DynamicState>,
) -> CmdResult<Vec<FeedLegacySource>> {
    state.service.get_legacy_source_settings().await.map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_set_legacy_source(
    state: State<'_, DynamicState>,
    input: FeedLegacySourceInput,
) -> CmdResult<Vec<FeedLegacySource>> {
    state.service.set_legacy_source(&input).await.map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_remove_legacy_source(
    state: State<'_, DynamicState>,
    instance_id: String,
) -> CmdResult<()> {
    state
        .service
        .remove_legacy_source(&instance_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_sync_legacy_source(
    state: State<'_, DynamicState>,
    instance_id: Option<String>,
) -> CmdResult<FeedStatus> {
    let only = instance_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(id) = only {
        let targets = state.service.legacy_source_targets().await.map_err(map_err)?;
        if !targets.iter().any(|target| target.instance_id == id) {
            // 实例不存在 → not_found；未启用/未配置来源 → 保持当前状态（不报错）
            if super::store::get_instance(&state.service.pool, id)
                .await
                .map_err(map_err)?
                .is_none()
            {
                return Err(FeedError::not_found("实例不存在").to_string());
            }
            return feed_status(&state).await.map_err(map_err);
        }
        legacy_source::sync_instance(&state.service, id)
            .await
            .map_err(map_err)?;
    } else {
        let _ = legacy_source::sync_all(&state.service, None).await;
    }
    feed_status(&state).await.map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_get_instance_credentials(
    state: State<'_, DynamicState>,
    instance_id: String,
) -> CmdResult<FeedInstanceCredentials> {
    state
        .service
        .get_instance_credentials(&instance_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_reset_instance_token(
    state: State<'_, DynamicState>,
    instance_id: String,
) -> CmdResult<FeedInstanceCredentials> {
    state
        .service
        .reset_instance_token(&instance_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn dynamic_get_local_service_info(
    state: State<'_, DynamicState>,
) -> CmdResult<LocalServiceInfo> {
    Ok(state.runtime.info())
}


/// 设置本地 HTTP 服务端口（写 app_settings 并重启监听；端口冲突时状态可见、不崩溃）。
#[tauri::command]
pub async fn dynamic_set_service_port(
    state: State<'_, DynamicState>,
    port: u16,
) -> CmdResult<LocalServiceInfo> {
    super::http_server::restart_with_port(state.service.clone(), state.runtime.clone(), port)
        .await
        .map_err(map_err)
}

/// 清空动态媒体目录（`<数据根>/feed-media/`；重置应用时与 feed_* 表清理配套调用）。
#[tauri::command]
pub async fn dynamic_clear_feed_media(state: State<'_, DynamicState>) -> CmdResult<()> {
    let dir = state.service.media_dir();
    match tokio::fs::remove_dir_all(&dir).await {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(FeedError::internal("清理动态媒体目录失败").to_string()),
    }
}

/// 清理实例关联的动态凭据（`feed:legacy_credential:*` / `feed:instance_token:*`），
/// 供删除实例与重置应用调用（避免系统凭据库残留旧凭据）。
#[tauri::command]
pub async fn dynamic_clear_instance_secrets(
    state: State<'_, DynamicState>,
    instance_ids: Vec<String>,
) -> CmdResult<()> {
    for instance_id in instance_ids {
        let id = instance_id.trim();
        if id.is_empty() {
            continue;
        }
        let _ = state
            .service
            .secrets
            .delete(&super::service::legacy_credential_account(id));
        let _ = state
            .service
            .secrets
            .delete(&super::service::instance_token_account(id));
    }
    state.service.invalidate_token_cache();
    Ok(())
}

/// 数据根目录迁移前静默动态后端：停止本地 HTTP 服务并关闭动态 SQLite 连接池，
/// 避免复制 `astrlink.db` + WAL 期间仍有动态写入。迁移完成/失败后前端都会重启应用。
#[tauri::command]
pub async fn dynamic_shutdown_for_migration(state: State<'_, DynamicState>) -> CmdResult<()> {
    state.runtime.request_shutdown();
    let pool = state.service.pool.clone();
    pool.close().await;
    Ok(())
}
