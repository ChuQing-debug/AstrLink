//! 本地 HTTP 服务（供新 Zone 插件调用；只监听 127.0.0.1）。
//!
//! 端点（任务书 §8）：
//! - `GET /v1/health` 无鉴权（仅版本/端口，不泄露敏感信息）；
//! - 除 health 外全部要求 `Authorization: Bearer <instance_token>` 或 `X-Instance-Token`；
//! - 实例身份由令牌解析，写操作作者固定为该实例，请求体不接受作者字段；
//! - 响应统一 `{ok:true,data}` 封套；错误 `{ok:false,code,message,error:{code,message}}`，
//!   文案统一中文安全文案（不含令牌/凭据）；
//! - 安全：请求体上限 32 MiB（够 9 张 ≤2MB 图片的 base64 JSON）、请求超时 30s、
//!   无 CORS 通配、无任意地址转发；日志不输出令牌。

use std::collections::HashMap;
use std::time::Duration;

use axum::body::Body;
use axum::extract::rejection::JsonRejection;
use axum::extract::DefaultBodyLimit;
use axum::extract::{Extension, Path, Query, Request, State};
use axum::http::header::{AUTHORIZATION, CONTENT_TYPE, HOST};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use tower_http::timeout::TimeoutLayer;

use super::runtime::ServiceRuntime;
use super::service::DynamicService;
use super::store;
use super::types::{
    FEED_SERVICE_DEFAULT_PORT, FeedError, FeedListQuery, FeedPostInput, HeartbeatResponse, LocalServiceInfo, Viewer,
};
use super::legacy_source;

/// 发帖/编辑请求体上限：32 MiB（9×2MiB 图片 base64 约 24MiB + JSON 余量）。
const MAX_HTTP_BODY_BYTES: usize = 32 * 1024 * 1024;
/// 心跳请求体上限：4 KiB。
const MAX_HEARTBEAT_BODY_BYTES: usize = 4 * 1024;
/// 评论与常规小请求体上限：64 KiB。
const MAX_SMALL_BODY_BYTES: usize = 64 * 1024;
/// 请求处理超时。
const REQUEST_TIMEOUT_SECS: u64 = 30;
/// app_settings 端口键（与 TS APP_SETTING_KEYS.FEED_SERVICE_PORT 一致）。
pub const FEED_SERVICE_PORT_KEY: &str = "feed_service_port";

#[derive(Clone)]
pub struct HttpState {
    pub service: DynamicService,
    pub runtime: std::sync::Arc<ServiceRuntime>,
}

#[derive(Clone)]
struct AuthContext {
    instance_id: String,
    viewer: Viewer,
}

fn ok_json<T: serde::Serialize>(data: T) -> Response {
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "data": data })),
    )
        .into_response()
}

fn err_json(err: FeedError) -> Response {
    let status = match err.code {
        "unauthorized" | "legacy_auth_failed" => StatusCode::UNAUTHORIZED,
        "forbidden" | "read_only" => StatusCode::FORBIDDEN,
        "not_found" => StatusCode::NOT_FOUND,
        "validation" => StatusCode::BAD_REQUEST,
        "conflict" => StatusCode::CONFLICT,
        "network" | "legacy_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (
        status,
        Json(json!({
            "ok": false,
            "code": err.code,
            "message": err.message,
            "error": { "code": err.code, "message": err.message }
        })),
    )
        .into_response()
}

fn parse_json<T>(payload: Result<Json<T>, JsonRejection>) -> Result<T, FeedError> {
    match payload {
        Ok(Json(value)) => Ok(value),
        Err(rejection) => {
            let status = rejection.status();
            if status == StatusCode::PAYLOAD_TOO_LARGE {
                Err(FeedError::validation("请求体过大"))
            } else {
                Err(FeedError::validation("请求体格式无效"))
            }
        }
    }
}

/// 提取请求令牌：Authorization: Bearer <token> 优先，兼容 X-Instance-Token。
pub fn extract_token(headers: &HeaderMap) -> Option<String> {
    if let Some(raw) = headers.get(AUTHORIZATION).and_then(|value| value.to_str().ok()) {
        let trimmed = raw.trim();
        if let Some(rest) = trimmed.strip_prefix("Bearer ").or_else(|| trimmed.strip_prefix("bearer ")) {
            let token = rest.trim();
            if !token.is_empty() {
                return Some(token.to_string());
            }
        }
    }
    if let Some(raw) = headers.get("x-instance-token").and_then(|value| value.to_str().ok()) {
        let token = raw.trim();
        if !token.is_empty() {
            return Some(token.to_string());
        }
    }
    None
}

async fn authenticate(
    state: &HttpState,
    headers: &HeaderMap,
) -> Result<(String, Viewer), FeedError> {
    let token = extract_token(headers).ok_or_else(|| FeedError::unauthorized("缺少实例访问令牌"))?;
    let instance_id = state
        .service
        .resolve_instance_token(&token)
        .await?
        .ok_or_else(|| FeedError::unauthorized("实例访问令牌无效或已失效"))?;
    let viewer = state
        .service
        .instance_viewer(&instance_id)
        .await?
        .ok_or_else(|| FeedError::unauthorized("实例访问令牌无效或已失效"))?;
    Ok((instance_id, viewer))
}

fn is_allowed_loopback_host(raw_host: &str) -> bool {
    let trimmed = raw_host.trim();
    if trimmed.is_empty() {
        return false;
    }
    let host_only = if let Some(rest) = trimmed.strip_prefix('[') {
        match rest.split_once(']') {
            Some((ipv6, port_part)) => {
                if !port_part.is_empty() && !port_part.starts_with(':') {
                    return false;
                }
                ipv6
            }
            None => return false,
        }
    } else if let Some((h, _port)) = trimmed.rsplit_once(':') {
        h
    } else {
        trimmed
    };
    matches!(
        host_only.to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    )
}

/// 拦截非环回 Host 头，防范浏览器 DNS 重绑定探测本机服务。
async fn require_loopback_host_middleware(request: Request, next: Next) -> Response {
    if let Some(host_val) = request.headers().get(HOST) {
        let allowed = host_val
            .to_str()
            .map(is_allowed_loopback_host)
            .unwrap_or(false);
        if !allowed {
            return err_json(FeedError::forbidden("不允许的 Host 请求头"));
        }
    }
    next.run(request).await
}

/// 在读取/反序列化请求体之前执行令牌鉴权，避免未鉴权请求消耗大内存缓冲。
async fn require_auth_middleware(
    State(state): State<HttpState>,
    mut request: Request,
    next: Next,
) -> Response {
    match authenticate(&state, request.headers()).await {
        Ok((instance_id, viewer)) => {
            request
                .extensions_mut()
                .insert(AuthContext { instance_id, viewer });
            next.run(request).await
        }
        Err(err) => err_json(err),
    }
}

// ---------------------------------------------------------------------------
// 处理器
// ---------------------------------------------------------------------------

async fn health(State(state): State<HttpState>) -> Response {
    let info = state.runtime.info();
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "data": {
                "status": "ok",
                "version": env!("CARGO_PKG_VERSION"),
                "port": info.port,
                "baseUrl": info.base_url,
                "running": info.running
            }
        })),
    )
        .into_response()
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeartbeatBody {
    #[serde(default, alias = "plugin_version")]
    plugin_version: Option<String>,
}

/// 心跳请求体可空；解析失败按空体处理（仍要求令牌有效），仅读取 pluginVersion 字段。
fn parse_heartbeat_body(bytes: &[u8]) -> HeartbeatBody {
    if bytes.is_empty() {
        return HeartbeatBody::default();
    }
    serde_json::from_slice::<HeartbeatBody>(bytes).unwrap_or_default()
}

async fn heartbeat(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
    body_bytes: axum::body::Bytes,
) -> Response {
    let result = async {
        let instance_id = auth.instance_id;
        let body = parse_heartbeat_body(&body_bytes);
        let version = body
            .plugin_version
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        state
            .service
            .record_heartbeat(&instance_id, version.as_deref())
            .await?;
        Ok::<HeartbeatResponse, FeedError>(HeartbeatResponse {
            ok: true,
            instance_id,
            service: state.runtime.info().service_info(),
        })
    }
    .await;
    match result {
        Ok(data) => ok_json(data),
        Err(err) => err_json(err),
    }
}

async fn status(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
) -> Response {
    let result = async {
        let (instance_id, viewer) = (auth.instance_id, auth.viewer);
        Ok::<_, FeedError>(json!({
            "instanceId": instance_id,
            "instance": {
                "id": viewer.id,
                "nickname": viewer.nickname,
                "avatar": if viewer.avatar.is_empty() { None } else { Some(viewer.avatar) }
            },
            "service": state.runtime.info().service_info(),
            "capabilities": {
                "read": true,
                "write": true,
                "media": true,
                "localFeedOnly": true,
                "externalSourceReadOnly": true
            }
        }))
    }
    .await;
    match result {
        Ok(data) => ok_json(data),
        Err(err) => err_json(err),
    }
}

async fn list_feed(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let result = async {
        let viewer = auth.viewer;
        let query: FeedListQuery = super::types::parse_http_list_query(&params)?;
        let page = state.service.list_feed(Some(&viewer), &query).await?;
        Ok::<_, FeedError>(page)
    }
    .await;
    match result {
        Ok(page) => ok_json(page),
        Err(err) => err_json(err),
    }
}

async fn get_post(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
    Path(post_id): Path<String>,
) -> Response {
    let result = async {
        let viewer = auth.viewer;
        let detail = state.service.get_post_detail(Some(&viewer), &post_id).await?;
        Ok::<_, FeedError>(detail)
    }
    .await;
    match result {
        Ok(detail) => ok_json(detail),
        Err(err) => err_json(err),
    }
}

async fn publish_post(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
    payload: Result<Json<FeedPostInput>, JsonRejection>,
) -> Response {
    let result = async {
        let viewer = auth.viewer;
        let input = parse_json(payload)?;
        let post = state.service.publish_post(&viewer, &input).await?;
        Ok::<_, FeedError>(post)
    }
    .await;
    match result {
        Ok(post) => ok_json(post),
        Err(err) => err_json(err),
    }
}

async fn edit_post(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
    Path(post_id): Path<String>,
    payload: Result<Json<FeedPostInput>, JsonRejection>,
) -> Response {
    let result = async {
        let viewer = auth.viewer;
        let input = parse_json(payload)?;
        let post = state.service.edit_post(&viewer, &post_id, &input).await?;
        Ok::<_, FeedError>(post)
    }
    .await;
    match result {
        Ok(post) => ok_json(post),
        Err(err) => err_json(err),
    }
}

async fn delete_post(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
    Path(post_id): Path<String>,
) -> Response {
    let result = async {
        let viewer = auth.viewer;
        state.service.delete_post(&viewer, &post_id).await?;
        Ok::<_, FeedError>(json!({ "deleted": true, "postId": post_id }))
    }
    .await;
    match result {
        Ok(data) => ok_json(data),
        Err(err) => err_json(err),
    }
}

async fn like_post(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
    Path(post_id): Path<String>,
) -> Response {
    let result = async {
        let (instance_id, viewer) = (auth.instance_id, auth.viewer);
        state.service.like_post(&viewer, &post_id).await?;
        Ok::<_, FeedError>(json!({ "postId": post_id, "liked": true, "instanceId": instance_id }))
    }
    .await;
    match result {
        Ok(data) => ok_json(data),
        Err(err) => err_json(err),
    }
}

async fn unlike_post(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
    Path(post_id): Path<String>,
) -> Response {
    let result = async {
        let (instance_id, viewer) = (auth.instance_id, auth.viewer);
        state.service.unlike_post(&viewer, &post_id).await?;
        Ok::<_, FeedError>(json!({ "postId": post_id, "liked": false, "instanceId": instance_id }))
    }
    .await;
    match result {
        Ok(data) => ok_json(data),
        Err(err) => err_json(err),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommentBody {
    #[serde(default)]
    content: String,
    #[serde(default, alias = "parent_id")]
    parent_id: Option<String>,
}

async fn create_comment(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
    Path(post_id): Path<String>,
    payload: Result<Json<CommentBody>, JsonRejection>,
) -> Response {
    let result = async {
        let viewer = auth.viewer;
        let body = parse_json(payload)?;
        let comment = state
            .service
            .create_comment(&viewer, &post_id, &body.content, body.parent_id.as_deref())
            .await?;
        Ok::<_, FeedError>(comment)
    }
    .await;
    match result {
        Ok(comment) => ok_json(comment),
        Err(err) => err_json(err),
    }
}

async fn delete_comment(
    State(state): State<HttpState>,
    Extension(auth): Extension<AuthContext>,
    Path(comment_id): Path<String>,
) -> Response {
    let result = async {
        let viewer = auth.viewer;
        state.service.delete_comment(&viewer, &comment_id).await?;
        Ok::<_, FeedError>(json!({ "deleted": true, "commentId": comment_id }))
    }
    .await;
    match result {
        Ok(data) => ok_json(data),
        Err(err) => err_json(err),
    }
}

async fn get_media(
    State(state): State<HttpState>,
    Extension(_auth): Extension<AuthContext>,
    Path(media_id): Path<String>,
) -> Response {
    let result = async {
        state.service.read_media_bytes(&media_id).await
    }
    .await;
    match result {
        Ok((bytes, mime)) => match Response::builder()
            .status(StatusCode::OK)
            .header(CONTENT_TYPE, mime)
            .body(Body::from(bytes))
        {
            Ok(response) => response,
            Err(_) => err_json(FeedError::internal("媒体响应构造失败")),
        },
        Err(err) => err_json(err),
    }
}

// ---------------------------------------------------------------------------
// Router / 启动 / 重启用端口
// ---------------------------------------------------------------------------

pub fn build_router(service: DynamicService, runtime: std::sync::Arc<ServiceRuntime>) -> Router {
    let state = HttpState { service, runtime };
    let feed_route = get(list_feed).merge(
        post(publish_post).layer(DefaultBodyLimit::max(MAX_HTTP_BODY_BYTES)),
    );
    let feed_item_route = get(get_post)
        .delete(delete_post)
        .merge(patch(edit_post).layer(DefaultBodyLimit::max(MAX_HTTP_BODY_BYTES)));
    let authed_routes = Router::new()
        .route(
            "/v1/plugin/heartbeat",
            post(heartbeat).layer(DefaultBodyLimit::max(MAX_HEARTBEAT_BODY_BYTES)),
        )
        .route("/v1/status", get(status))
        .route("/v1/feed", feed_route)
        .route("/v1/feed/{post_id}", feed_item_route)
        .route(
            "/v1/feed/{post_id}/like",
            post(like_post).delete(unlike_post),
        )
        .route(
            "/v1/feed/{post_id}/comments",
            post(create_comment).layer(DefaultBodyLimit::max(MAX_SMALL_BODY_BYTES)),
        )
        .route("/v1/comments/{comment_id}", delete(delete_comment))
        .route("/v1/media/{media_id}", get(get_media))
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY_BYTES))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            require_auth_middleware,
        ));
    Router::new()
        .route("/v1/health", get(health))
        .merge(authed_routes)
        .layer(middleware::from_fn(require_loopback_host_middleware))
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            Duration::from_secs(REQUEST_TIMEOUT_SECS),
        ))
        .with_state(state)
}

/// 读取配置端口（app_settings `feed_service_port`，缺省 18765；非法回落默认）。
pub async fn configured_port(service: &DynamicService) -> u16 {
    match store::read_app_setting(&service.pool, FEED_SERVICE_PORT_KEY).await {
        Ok(Some(value)) => {
            let parsed = value.as_u64().or_else(|| value.as_str().and_then(|t| t.trim().parse::<u64>().ok()));
            match parsed {
                Some(port) if (1..=65535).contains(&port) => port as u16,
                _ => FEED_SERVICE_DEFAULT_PORT,
            }
        }
        _ => FEED_SERVICE_DEFAULT_PORT,
    }
}

fn base_url_for(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

/// 在指定端口监听并服务（端口冲突时把错误写进 ServiceRuntime 状态，不崩溃）。
pub async fn serve_on_port(service: DynamicService, runtime: std::sync::Arc<ServiceRuntime>, port: u16) {
    let epoch = runtime.next_epoch();
    let (shutdown_tx, mut shutdown_rx) = tokio::sync::watch::channel(false);
    runtime.set_shutdown(shutdown_tx);
    runtime.set_info_for(
        epoch,
        LocalServiceInfo {
            running: false,
            port,
            base_url: base_url_for(port),
            error: None,
        },
    );
    let listener = match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
        Ok(listener) => listener,
        Err(_) => {
            runtime.set_info_for(
                epoch,
                LocalServiceInfo {
                    running: false,
                    port,
                    base_url: base_url_for(port),
                    error: Some(format!(
                        "本地动态服务端口 {port} 被占用或不可用，请更换端口"
                    )),
                },
            );
            return;
        }
    };
    runtime.set_info_for(
        epoch,
        LocalServiceInfo {
            running: true,
            port,
            base_url: base_url_for(port),
            error: None,
        },
    );
    let router = build_router(service, runtime.clone());
    let server = axum::serve(listener, router).with_graceful_shutdown(async move {
        while !*shutdown_rx.borrow() {
            if shutdown_rx.changed().await.is_err() {
                break;
            }
        }
    });
    if server.await.is_err() {
        runtime.set_info_for(
            epoch,
            LocalServiceInfo {
                running: false,
                port,
                base_url: base_url_for(port),
                error: Some("本地动态服务异常停止，请稍后重试".to_string()),
            },
        );
    } else {
        // 主动关闭（端口切换/应用退出）：仅当前代次且仍是本端口时回落 running=false
        let current = runtime.info();
        if current.port == port && current.running {
            runtime.set_info_for(
                epoch,
                LocalServiceInfo {
                    running: false,
                    port,
                    base_url: base_url_for(port),
                    error: None,
                },
            );
        }
    }
}

/// 应用启动时按配置端口启动 HTTP 服务（含一次旧来源同步由 mod 负责）。
pub async fn start_configured(service: DynamicService, runtime: std::sync::Arc<ServiceRuntime>) {
    let port = configured_port(&service).await;
    serve_on_port(service, runtime, port).await;
}

/// 更换端口：写 app_settings，通知旧服务关闭后在新端口启动（旧端口释放失败时状态可见）。
pub async fn restart_with_port(
    service: DynamicService,
    runtime: std::sync::Arc<ServiceRuntime>,
    port: u16,
) -> Result<LocalServiceInfo, FeedError> {
    static RESTART_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = RESTART_LOCK.lock().await;
    if port == 0 {
        return Err(FeedError::validation("端口必须在 1-65535 之间"));
    }
    store::write_app_setting(&service.pool, FEED_SERVICE_PORT_KEY, serde_json::json!(port)).await?;
    runtime.request_shutdown();
    // 等待旧监听释放（最多 1s），避免同端口重启时 bind 抢占失败
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        if !runtime.info().running {
            break;
        }
    }
    let runtime_task = runtime.clone();
    let service_task = service.clone();
    tokio::spawn(async move {
        serve_on_port(service_task, runtime_task, port).await;
    });
    // 等待新任务绑定完成（running=true 或 error 已写入），返回最新状态
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(25)).await;
        let info = runtime.info();
        if info.port == port && (info.running || info.error.is_some()) {
            return Ok(info);
        }
    }
    Ok(runtime.info())
}

/// 后台旧来源定时同步（启动后立即一次；间隔读取 app_settings `feed_legacy_sync_interval_sec` 默认 300s）。
pub async fn legacy_sync_loop(service: DynamicService, _runtime: std::sync::Arc<ServiceRuntime>) {
    tokio::time::sleep(Duration::from_secs(1)).await;
    let _ = legacy_source::sync_all(&service, None).await;
    loop {
        let interval = match store::read_app_setting(&service.pool, "feed_legacy_sync_interval_sec").await {
            Ok(Some(value)) => value
                .as_u64()
                .or_else(|| value.as_str().and_then(|t| t.trim().parse::<u64>().ok()))
                .unwrap_or(300)
                .clamp(30, 3600),
            _ => 300,
        };
        tokio::time::sleep(Duration::from_secs(interval)).await;
        let _ = legacy_source::sync_all(&service, None).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn extract_token_prefers_bearer_and_supports_legacy_header() {
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, HeaderValue::from_static("Bearer abc"));
        assert_eq!(extract_token(&headers).as_deref(), Some("abc"));

        let mut headers = HeaderMap::new();
        headers.insert("x-instance-token", HeaderValue::from_static("xyz"));
        assert_eq!(extract_token(&headers).as_deref(), Some("xyz"));

        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, HeaderValue::from_static("ApiKey nope"));
        assert_eq!(extract_token(&headers), None);

        assert_eq!(extract_token(&HeaderMap::new()), None);
    }

    #[test]
    fn error_status_mapping_covers_all_codes() {
        let cases = [
            ("unauthorized", 401u16),
            ("forbidden", 403),
            ("read_only", 403),
            ("not_found", 404),
            ("validation", 400),
            ("conflict", 409),
            ("network", 503),
            ("legacy_auth_failed", 401),
            ("legacy_unavailable", 503),
            ("internal", 500),
        ];
        for (code, expected) in cases {
            let response = err_json(FeedError {
                code,
                message: "m".to_string(),
            });
            assert_eq!(response.status().as_u16(), expected, "code={code}");
        }
    }

    #[test]
    fn loopback_host_allowlist_blocks_rebinding_hosts() {
        assert!(is_allowed_loopback_host("127.0.0.1:18765"));
        assert!(is_allowed_loopback_host("localhost:18765"));
        assert!(is_allowed_loopback_host("[::1]:18765"));
        assert!(is_allowed_loopback_host("127.0.0.1"));
        assert!(!is_allowed_loopback_host("evil.example.com:18765"));
        assert!(!is_allowed_loopback_host("127.0.0.1.evil.com"));
        assert!(!is_allowed_loopback_host(""));
    }
}
