//! 旧版外部动态插件（astrbot_plugin_qzone）只读读取与缓存。
//!
//! 只读边界（任务书 §9）：
//! - 只访问设置页配置的 `dashboard_base_url` + 固定只读路径：
//!   `page/status`、`page/feed?scope=self&limit=10`、`page/detail?id=<id>`；
//! - 禁止调用 publish / like / comment / reply / delete / upload-media；
//! - 不直接请求外部平台，不保存任何外部平台会话凭据；
//! - 访问凭据仅来自系统凭据库（`feed:legacy_credential:<instanceId>`），通过
//!   `Authorization: ApiKey <key>` 注入，绝不写入日志或错误文本；
//! - 不跟随重定向（API 调用 `redirect::Policy::none()`）；图片下载仅允许 http/https 且最多 3 跳、
//!   目标主机必须与原始图片 URL 同主机，大小封顶 2 MiB；
//! - 远端条目不再返回时**不删除本地历史**；图片下载失败保留失败占位；
//! - 旧插件统计字段为占位值时按原值保存（`external_stats_json`）。

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{ACCEPT, AUTHORIZATION};
use serde_json::Value;

use super::service::{
    DynamicService, QzonePostSnapshot, build_sync_comment, build_sync_post,
    validate_dashboard_base_url,
};
use super::store;
use super::types::{FeedError, FeedMedia};

const LEGACY_STATUS_PATH: &str = "/api/v1/plugins/extensions/astrbot_plugin_qzone/page/status";
const LEGACY_FEED_PATH: &str = "/api/v1/plugins/extensions/astrbot_plugin_qzone/page/feed";
const LEGACY_DETAIL_PATH: &str = "/api/v1/plugins/extensions/astrbot_plugin_qzone/page/detail";
const MAX_LEGACY_IMAGES: usize = 9;
const MAX_IMAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_API_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_IMAGE_REDIRECTS: usize = 3;
const MAX_AVATAR_SNAPSHOT_BYTES: usize = 256 * 1024;
const ALLOWED_AVATAR_PREFIXES: &[&str] = &[
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/jpg;base64,",
    "data:image/gif;base64,",
    "data:image/webp;base64,",
    "data:image/avif;base64,",
];

fn is_restricted_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || (o[0] == 100 && (64..=127).contains(&o[1]))
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_restricted_ip(IpAddr::V4(v4));
            }
            let s0 = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s0 & 0xfe00) == 0xfc00
                || (s0 & 0xffc0) == 0xfe80
        }
    }
}

async fn resolve_public_image_addr(original_url: &str) -> Result<(String, SocketAddr), FeedError> {
    let parsed = reqwest::Url::parse(original_url)
        .map_err(|_| FeedError::validation("图片地址格式无效"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(FeedError::validation("图片地址仅支持 http:// 或 https://"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(FeedError::validation("图片地址不允许包含凭据信息"));
    }
    let host = parsed
        .host_str()
        .map(|h| h.trim().to_ascii_lowercase())
        .filter(|h| !h.is_empty())
        .ok_or_else(|| FeedError::validation("图片地址格式无效"))?;
    let host_unbracketed = host.trim_start_matches('[').trim_end_matches(']');
    if host_unbracketed == "localhost"
        || host_unbracketed.ends_with(".localhost")
        || host_unbracketed.ends_with(".local")
    {
        return Err(FeedError::validation("图片地址不允许访问本机或内网主机"));
    }
    let port = parsed.port_or_known_default().unwrap_or(80);
    if let Ok(ip) = host_unbracketed.parse::<IpAddr>() {
        if is_restricted_ip(ip) {
            return Err(FeedError::validation("图片地址不允许访问本机、内网或保留地址"));
        }
        return Ok((host_unbracketed.to_string(), SocketAddr::new(ip, port)));
    }
    let addrs = tokio::net::lookup_host((host_unbracketed, port))
        .await
        .map_err(|_| FeedError::legacy_unavailable("图片主机解析失败"))?;
    let mut selected: Option<SocketAddr> = None;
    for addr in addrs {
        if is_restricted_ip(addr.ip()) {
            return Err(FeedError::validation("图片地址不允许访问本机、内网或保留地址"));
        }
        if selected.is_none() {
            selected = Some(addr);
        }
    }
    let safe_addr = selected.ok_or_else(|| FeedError::legacy_unavailable("图片主机解析失败"))?;
    Ok((host_unbracketed.to_string(), safe_addr))
}

fn api_client() -> Result<reqwest::Client, FeedError> {
    reqwest::Client::builder()
        .user_agent("AstrLink-Feed/1.0")
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| FeedError::legacy_unavailable("旧来源服务暂不可用，请稍后重试"))
}

/// 图片下载客户端：固定已校验公网 IP，仅允许 http/https，最多 3 跳且重定向必须同主机。
async fn image_client(original_url: &str) -> Result<reqwest::Client, FeedError> {
    let (pinned_host, pinned_addr) = resolve_public_image_addr(original_url).await?;
    let original_host = reqwest::Url::parse(original_url)
        .ok()
        .and_then(|url| url.host_str().map(|h| h.to_ascii_lowercase()))
        .ok_or_else(|| FeedError::validation("图片地址格式无效"))?;
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= MAX_IMAGE_REDIRECTS {
            return attempt.error("too many redirects");
        }
        let next = attempt.url();
        if next.scheme() != "http" && next.scheme() != "https" {
            return attempt.error("redirect scheme not allowed");
        }
        let same_host = next
            .host_str()
            .map(|h| h.eq_ignore_ascii_case(&original_host))
            .unwrap_or(false);
        if !same_host {
            return attempt.error("redirect host not allowed");
        }
        attempt.follow()
    });
    reqwest::Client::builder()
        .user_agent("AstrLink-Feed/1.0")
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(20))
        .resolve(&pinned_host, pinned_addr)
        .redirect(policy)
        .build()
        .map_err(|_| FeedError::legacy_unavailable("旧来源服务暂不可用，请稍后重试"))
}

fn normalize_base(base_url: &str) -> String {
    base_url.trim().trim_end_matches('/').to_string()
}

/// 校验并解析旧插件基址（复用 service::validate_dashboard_base_url 单一规则）。
fn validate_base_url(base_url: &str) -> Result<String, FeedError> {
    let trimmed = normalize_base(base_url);
    validate_dashboard_base_url(&trimmed)?;
    Ok(trimmed)
}

/// 读取 JSON 响应并校验 `{ok:true,data}` 封套（兼容直接返回数据体）；
/// 错误文本统一脱敏/截断，绝不回显访问凭据。
async fn read_json_response(
    response: reqwest::Response,
    credential: Option<&str>,
) -> Result<Value, FeedError> {
    let status = response.status();
    if !status.is_success() {
        return Err(match status.as_u16() {
            401 | 403 => FeedError::legacy_auth_failed("旧来源访问凭据无效或已失效，请检查配置"),
            404 => FeedError::legacy_unavailable("旧来源接口不可用，请确认旧插件版本与配置"),
            _ => FeedError::legacy_unavailable("旧来源服务暂不可用，请稍后重试"),
        });
    }
    // 流式读取并在读取过程中强制 2MiB 上限，避免异常/恶意响应先整包进内存
    let mut stream = response.bytes_stream();
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| FeedError::legacy_unavailable("旧来源服务暂不可用，请稍后重试"))?;
        if bytes.len().saturating_add(chunk.len()) > MAX_API_BODY_BYTES {
            return Err(FeedError::legacy_unavailable("旧来源返回内容过大"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let payload: Value = serde_json::from_slice(&bytes)
        .map_err(|_| FeedError::legacy_unavailable("旧来源返回了无法解析的数据"))?;
    let _ = credential; // 错误信息只使用固定安全文案，绝不复述响应内容中的敏感字段
    unwrap_legacy_envelope(payload)
}

fn unwrap_legacy_envelope(payload: Value) -> Result<Value, FeedError> {
    if let Some(obj) = payload.as_object() {
        if obj.get("ok").and_then(Value::as_bool) == Some(false) {
            let message = obj
                .get("message")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if message.contains("无效")
                || message.contains("token")
                || message.contains("unauthorized")
                || message.contains("auth")
            {
                return Err(FeedError::legacy_auth_failed("旧来源访问凭据无效或已失效，请检查配置"));
            }
            return Err(FeedError::legacy_unavailable("旧来源服务暂不可用，请稍后重试"));
        }
        if obj.get("ok").and_then(Value::as_bool) == Some(true)
            && let Some(data) = obj.get("data")
        {
            return Ok(data.clone());
        }
    }
    Ok(payload)
}

fn legacy_get(
    client: &reqwest::Client,
    base_url: &str,
    path: &str,
    query: &[(&str, &str)],
    credential: Option<&str>,
) -> impl std::future::Future<Output = Result<Value, FeedError>> + Send + 'static {
    let url = format!("{base_url}{path}");
    let client = client.clone();
    let owned_query: Vec<(String, String)> = query
        .iter()
        .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
        .collect();
    let credential = credential.map(str::to_string);
    async move {
        let mut request = client.get(&url);
        if !owned_query.is_empty() {
            request = request.query(&owned_query);
        }
        request = request.header(ACCEPT, "application/json");
        if let Some(key) = credential.as_deref().filter(|k| !k.is_empty()) {
            request = request.header(AUTHORIZATION, format!("ApiKey {key}"));
        }
        let response = request.send().await.map_err(|err| {
            if err.is_timeout() {
                FeedError::legacy_unavailable("旧来源服务响应超时，请稍后重试")
            } else {
                FeedError::legacy_unavailable("旧来源服务暂不可用，请稍后重试")
            }
        })?;
        read_json_response(response, credential.as_deref()).await
    }
}

/// 从 JSON 值提取数字或字符串形式的账号标识。
fn value_to_id(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() || trimmed == "0" {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Number(num) => {
            if let Some(n) = num.as_i64() {
                if n == 0 {
                    None
                } else {
                    Some(n.to_string())
                }
            } else if let Some(n) = num.as_u64() {
                if n == 0 { None } else { Some(n.to_string()) }
            } else {
                None
            }
        }
        _ => None,
    }
}

fn value_as_i64(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::Number(num)) => num
            .as_i64()
            .or_else(|| num.as_f64().map(|f| f as i64))
            .unwrap_or(0),
        Some(Value::String(text)) => text.trim().parse::<i64>().unwrap_or(0),
        _ => 0,
    }
}

fn value_as_string(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(num)) => num.to_string(),
        _ => String::new(),
    }
}

/// 安全头像快照：仅保留限定体积内的位图 data URL（拒绝 SVG 等可脚本化类型与外链）。
fn safe_avatar_snapshot(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_AVATAR_SNAPSHOT_BYTES {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    if ALLOWED_AVATAR_PREFIXES.iter().any(|prefix| lower.starts_with(prefix)) {
        trimmed.to_string()
    } else {
        String::new()
    }
}

/// 解析 status 响应：返回绑定账号 uin（取不到 / 未绑定 → legacy_auth_failed）。
pub fn parse_bound_account(status_data: &Value) -> Result<String, FeedError> {
    let login = status_data.get("login");
    let bound = login
        .and_then(|l| l.get("bound"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let uin = value_to_id(login.and_then(|l| l.get("uin")));
    match (bound, uin) {
        (true, Some(uin)) => Ok(uin),
        _ => Err(FeedError::legacy_auth_failed(
            "旧来源访问凭据无效或未绑定账号，请检查配置",
        )),
    }
}

/// 归一化后的外部来源动态（过滤前）。
pub struct NormalizedQzonePost {
    pub author_id: String,
    pub author_nickname: String,
    pub author_avatar: String,
    pub content: String,
    pub created_at: i64,
    pub remote_ref: String,
    pub images: Vec<String>,
    pub external_stats_json: String,
}

/// 校验并归一化 feed 响应条目：只保留作者 uin == 绑定账号的条目，返回 (保留条目, 过滤数)。
pub fn normalize_feed_items(
    feed_data: &Value,
    bound_uin: &str,
) -> (Vec<NormalizedQzonePost>, usize) {
    let items = feed_data
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut kept = Vec::new();
    let mut filtered = 0usize;
    for item in items {
        let author = item.get("author");
        let author_id = value_to_id(author.and_then(|a| a.get("uin")));
        if author_id.as_deref() != Some(bound_uin) {
            filtered += 1;
            continue;
        }
        let Some(author_id) = author_id else {
            filtered += 1;
            continue;
        };
        let remote_ref = value_as_string(item.get("id")).trim().to_string();
        if remote_ref.is_empty() {
            filtered += 1;
            continue;
        }
        let nickname = {
            let raw = value_as_string(author.and_then(|a| a.get("nickname")));
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() { author_id.clone() } else { trimmed }
        };
        let images: Vec<String> = item
            .get("images")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .take(MAX_LEGACY_IMAGES)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        let stats_json = item
            .get("stats")
            .cloned()
            .filter(|v| v.is_object())
            .unwrap_or_else(|| serde_json::json!({ "likes": 0, "comments": 0 }));
        kept.push(NormalizedQzonePost {
            author_id,
            author_nickname: nickname,
            author_avatar: safe_avatar_snapshot(&value_as_string(author.and_then(|a| a.get("avatar")))),
            content: value_as_string(item.get("content")).trim().to_string(),
            created_at: value_as_i64(item.get("created_at")),
            remote_ref,
            images,
            external_stats_json: serde_json::to_string(&stats_json).unwrap_or_else(|_| "{}".to_string()),
        });
    }
    (kept, filtered)
}

/// 旧插件评论归一化（详情内 `comments` 数组）→ 同步评论（parent_remote_ref 为一层回复的父评论 tid）。
pub fn normalize_detail_comments(detail_data: &Value) -> Vec<super::store::SyncComment> {
    let post = detail_data.get("post").unwrap_or(detail_data);
    let comments = post
        .get("comments")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::with_capacity(comments.len());
    for (index, comment) in comments.into_iter().enumerate() {
        let remote_ref = {
            let raw = value_as_string(comment.get("id")).trim().to_string();
            if raw.is_empty() {
                format!("local-{}", index + 1)
            } else {
                raw
            }
        };
        let parent_remote_ref = {
            let raw = value_as_string(comment.get("parent_id")).trim().to_string();
            if raw.is_empty() || raw == "null" {
                None
            } else {
                Some(raw)
            }
        };
        let author = comment.get("author");
        let author_id = value_to_id(author.and_then(|a| a.get("uin"))).unwrap_or_default();
        let nickname = {
            let raw = value_as_string(author.and_then(|a| a.get("nickname")));
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() { author_id.clone() } else { trimmed }
        };
        out.push(build_sync_comment(
            remote_ref,
            author_id,
            nickname,
            value_as_string(comment.get("content")).trim().to_string(),
            value_as_i64(comment.get("created_at")),
            parent_remote_ref,
        ));
    }
    out
}

/// 解析图片源并落盘到本地媒体目录；失败返回占位媒体（不保存外链）。
async fn download_and_store_image(service: &DynamicService, source: &str, hint: &str) -> FeedMedia {
    let trimmed = source.trim();
    let bytes_result: Result<Vec<u8>, FeedError> = if let Some(payload) = trimmed.strip_prefix("base64://") {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD
            .decode(payload.trim().as_bytes())
            .map_err(|_| FeedError::validation("图片数据格式无效"))
    } else if trimmed.starts_with("data:image/") {
        match trimmed.split_once(',') {
            Some((meta, payload)) if meta.contains(";base64") => {
                use base64::Engine;
                base64::engine::general_purpose::STANDARD
                    .decode(payload.trim().as_bytes())
                    .map_err(|_| FeedError::validation("图片数据格式无效"))
            }
            _ => Err(FeedError::validation("图片数据格式无效")),
        }
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        fetch_image_bytes(trimmed).await
    } else {
        Err(FeedError::validation("不支持的图片地址"))
    };

    match bytes_result {
        Ok(bytes) if !bytes.is_empty() && bytes.len() <= MAX_IMAGE_BYTES => {
            match service.store_external_media(&bytes).await {
                Ok(media) => media,
                Err(_) => service_failed_placeholder(hint),
            }
        }
        _ => service_failed_placeholder(hint),
    }
}

fn service_failed_placeholder(hint: &str) -> FeedMedia {
    DynamicService::failed_external_media(hint)
}

async fn fetch_image_bytes(url: &str) -> Result<Vec<u8>, FeedError> {
    let client = image_client(url).await?;
    let response = client
        .get(url)
        .header(ACCEPT, "image/*")
        .send()
        .await
        .map_err(|_| FeedError::legacy_unavailable("图片下载失败"))?;
    if !response.status().is_success() {
        return Err(FeedError::legacy_unavailable("图片下载失败"));
    }
    if let Some(len) = response.content_length()
        && len > MAX_IMAGE_BYTES as u64
    {
        return Err(FeedError::validation("图片超过 2MB 上限"));
    }
    let mut stream = response.bytes_stream();
    let mut out: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| FeedError::legacy_unavailable("图片下载失败"))?;
        if out.len() + chunk.len() > MAX_IMAGE_BYTES {
            return Err(FeedError::validation("图片超过 2MB 上限"));
        }
        out.extend_from_slice(&chunk);
    }
    if out.is_empty() {
        return Err(FeedError::validation("图片内容为空"));
    }
    Ok(out)
}

async fn sync_one_target(
    service: &DynamicService,
    instance_id: &str,
    base_url: &str,
    credential: Option<&str>,
) -> Result<(), FeedError> {
    let base = validate_base_url(base_url)?;
    let Some(credential) = credential.filter(|value| !value.trim().is_empty()) else {
        return Err(FeedError::legacy_auth_failed(
            "旧来源访问凭据无效或已失效，请检查配置",
        ));
    };
    store::update_source_status(&service.pool, instance_id, "syncing", None, None).await?;
    let client = api_client()?;

    // 1) status：读取绑定账号 uin（取不到 → legacy_auth_failed）
    let status_data = legacy_get(&client, &base, LEGACY_STATUS_PATH, &[], Some(credential)).await?;
    let bound_uin = parse_bound_account(&status_data)?;

    // 2) feed?scope=self&limit=10：只保留作者 == 绑定账号的条目
    let feed_data = legacy_get(
        &client,
        &base,
        LEGACY_FEED_PATH,
        &[("scope", "self"), ("limit", "10")],
        Some(credential),
    )
    .await?;
    let (items, _filtered) = normalize_feed_items(&feed_data, &bound_uin);

    // 3) 逐条归一化媒体 + upsert 动态 + 拉详情评论（详情失败不影响动态入库）
    for item in items {
        let mut media_metas: Vec<FeedMedia> = Vec::new();
        for (idx, image) in item.images.iter().enumerate() {
            let hint = format!("{}-{}-{idx}", instance_id, item.remote_ref);
            media_metas.push(download_and_store_image(service, image, &hint).await);
        }
        let media_json = serde_json::to_string(&media_metas).unwrap_or_else(|_| "[]".to_string());
        let sync_post = build_sync_post(
            instance_id.to_string(),
            QzonePostSnapshot {
                author_id: item.author_id.clone(),
                author_nickname: item.author_nickname.clone(),
                author_avatar: item.author_avatar.clone(),
                content: item.content.clone(),
                media_json,
                created_at: item.created_at,
                remote_ref: item.remote_ref.clone(),
                external_stats_json: item.external_stats_json.clone(),
            },
        );
        let post_id = store::upsert_qzone_post(&service.pool, &sync_post).await?;

        // 详情（含评论）——仅只读路径；失败静默保留已有快照
        if let Ok(detail_data) = legacy_get(
            &client,
            &base,
            LEGACY_DETAIL_PATH,
            &[("id", item.remote_ref.as_str())],
            Some(credential),
        )
        .await
        {
            let comments = normalize_detail_comments(&detail_data);
            let _ = store::upsert_qzone_comments(&service.pool, &post_id, &comments).await;
        }
    }

    // 4) 更新绑定账号与同步状态（历史条目不删除）
    store::update_source_bound(&service.pool, instance_id, &bound_uin).await?;
    store::update_source_status(
        &service.pool,
        instance_id,
        "ok",
        None,
        Some(super::service::now_sec()),
    )
    .await?;
    Ok(())
}

fn safe_error_text(err: &FeedError) -> String {
    // message 本身已是固定安全文案；防御性截断保证不写入过长/异常内容
    let text = err.message.trim();
    if text.is_empty() {
        err.code.to_string()
    } else {
        text.chars().take(200).collect()
    }
}

/// 同步全部启用来源（或指定实例）：失败写入 feed_sources 状态（不抛出，单源互不影响）。
/// 返回同步成功的来源数量。
pub async fn sync_all(service: &DynamicService, only_instance: Option<&str>) -> usize {
    let targets = match service.legacy_source_targets().await {
        Ok(targets) => targets,
        Err(_) => return 0,
    };
    let mut ok_count = 0usize;
    for target in targets {
        if let Some(only) = only_instance
            && target.instance_id != only
        {
            continue;
        }
        match sync_one_target(
            service,
            &target.instance_id,
            &target.dashboard_base_url,
            target.credential.as_deref(),
        )
        .await
        {
            Ok(()) => ok_count += 1,
            Err(err) => {
                let message = safe_error_text(&err);
                let _ = store::update_source_status(
                    &service.pool,
                    &target.instance_id,
                    "error",
                    Some(&message),
                    None,
                )
                .await;
            }
        }
    }
    ok_count
}

/// 单实例同步入口（供命令按 instanceId 触发；禁用来源视为无需同步）。
pub async fn sync_instance(service: &DynamicService, instance_id: &str) -> Result<(), FeedError> {
    let Some(source) = store::get_source(&service.pool, instance_id).await? else {
        return Ok(());
    };
    if !source.enabled {
        return Ok(());
    }
    let base_url = if source.dashboard_base_url.trim().is_empty() {
        let Some(instance) = store::get_instance(&service.pool, instance_id).await? else {
            return Err(FeedError::not_found("实例不存在"));
        };
        super::service::default_dashboard_base_url(&instance.ws_url)
    } else {
        source.dashboard_base_url
    };
    let credential = service
        .secrets
        .get(&super::service::legacy_credential_account(instance_id))
        .ok()
        .flatten();
    let result = sync_one_target(service, instance_id, &base_url, credential.as_deref()).await;
    if let Err(err) = &result {
        let message = safe_error_text(err);
        let _ = store::update_source_status(
            &service.pool,
            instance_id,
            "error",
            Some(&message),
            None,
        )
        .await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parse_bound_account_requires_bound_and_uin() {
        let ok = json!({"login":{"bound":true,"uin":123456,"nickname":"n"}});
        assert_eq!(parse_bound_account(&ok).unwrap(), "123456");
        let str_uin = json!({"login":{"bound":true,"uin":"10001"}});
        assert_eq!(parse_bound_account(&str_uin).unwrap(), "10001");
        let not_bound = json!({"login":{"bound":false,"uin":123456}});
        assert_eq!(parse_bound_account(&not_bound).unwrap_err().code, "legacy_auth_failed");
        let zero = json!({"login":{"bound":true,"uin":0}});
        assert_eq!(parse_bound_account(&zero).unwrap_err().code, "legacy_auth_failed");
        let empty = json!({});
        assert_eq!(parse_bound_account(&empty).unwrap_err().code, "legacy_auth_failed");
    }

    #[test]
    fn normalize_feed_filters_to_bound_account_only() {
        let feed = json!({
            "items": [
                {"id":"10001:1","author":{"uin":10001,"nickname":"me","avatar":"https://x/a.png"},"content":"mine","created_at":100,"stats":{"likes":0,"comments":2},"images":["https://x/1.png"]},
                {"id":"20002:2","author":{"uin":20002,"nickname":"friend"},"content":"friend","created_at":200,"stats":{"likes":0,"comments":0},"images":[]},
                {"id":"10001:3","author":{"uin":10001,"nickname":"me"},"content":"mine2","created_at":50,"stats":{"likes":7,"comments":0},"images":[]}
            ]
        });
        let (kept, filtered) = normalize_feed_items(&feed, "10001");
        assert_eq!(filtered, 1);
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].remote_ref, "10001:1");
        assert_eq!(kept[0].author_id, "10001");
        assert_eq!(kept[0].author_nickname, "me");
        // 外链头像不入快照（前端只渲染安全位图/本地路径）
        assert_eq!(kept[0].author_avatar, "");
        assert_eq!(kept[0].external_stats_json, "{\"comments\":2,\"likes\":0}");
        assert_eq!(kept[1].external_stats_json, "{\"comments\":0,\"likes\":7}");
        assert_eq!(kept[1].created_at, 50);
    }

    #[test]
    fn normalize_feed_accepts_string_uin_and_limits_images() {
        let images: Vec<String> = (0..12).map(|i| format!("https://x/{i}.png")).collect();
        let feed = json!({
            "items": [{
                "id":"10001:9",
                "author":{"uin":"10001","nickname":""},
                "content":"c",
                "created_at":1,
                "stats":{"likes":0,"comments":0},
                "images": images
            }]
        });
        let (kept, filtered) = normalize_feed_items(&feed, "10001");
        assert_eq!(filtered, 0);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].images.len(), 9);
        assert_eq!(kept[0].author_nickname, "10001");
    }

    #[test]
    fn normalize_detail_comments_builds_parent_links() {
        let detail = json!({
            "post": {
                "id": "10001:1",
                "comments": [
                    {"id":"c1","author":{"uin":20001,"nickname":"甲"},"content":"root","created_at":10,"parent_id":null},
                    {"id":"c2","author":{"uin":20002,"nickname":"乙"},"content":"reply","created_at":11,"parent_id":"c1"},
                    {"author":{"uin":20003,"nickname":"丙"},"content":"anon","created_at":12}
                ]
            }
        });
        let comments = normalize_detail_comments(&detail);
        assert_eq!(comments.len(), 3);
        assert_eq!(comments[0].remote_ref, "c1");
        assert_eq!(comments[0].parent_remote_ref, None);
        assert_eq!(comments[1].parent_remote_ref.as_deref(), Some("c1"));
        assert_eq!(comments[1].author_id, "20002");
        assert_eq!(comments[2].remote_ref, "local-3");
    }

    #[test]
    fn envelope_unwrap_maps_errors_safely() {
        let ok = unwrap_legacy_envelope(json!({"ok":true,"data":{"login":{"bound":true,"uin":1}}})).unwrap();
        assert_eq!(ok["login"]["uin"], 1);
        let auth = unwrap_legacy_envelope(json!({"ok":false,"message":"token 无效"})).unwrap_err();
        assert_eq!(auth.code, "legacy_auth_failed");
        let down = unwrap_legacy_envelope(json!({"ok":false,"message":"boom"})).unwrap_err();
        assert_eq!(down.code, "legacy_unavailable");
        let direct = unwrap_legacy_envelope(json!({"port":18765})).unwrap();
        assert_eq!(direct["port"], 18765);
    }

    #[test]
    fn base_url_validation_blocks_non_http() {
        assert!(validate_base_url("http://127.0.0.1:6185/").is_ok());
        assert!(validate_base_url("https://bot.example.com/prefix/").is_ok());
        assert_eq!(validate_base_url("").unwrap_err().code, "validation");
        assert_eq!(validate_base_url("ftp://x").unwrap_err().code, "validation");
        assert_eq!(validate_base_url("not a url").unwrap_err().code, "validation");
        assert_eq!(normalize_base("http://127.0.0.1:6185///"), "http://127.0.0.1:6185");
    }

    #[test]
    fn safe_avatar_snapshot_blocks_svg_and_oversize() {
        assert_eq!(safe_avatar_snapshot("data:image/svg+xml;base64,PHN2Zz4="), "");
        assert_eq!(safe_avatar_snapshot("data:image/png;charset=utf-8,raw"), "");
        let ok = "data:image/png;base64,iVBORw0KGgo=";
        assert_eq!(safe_avatar_snapshot(ok), ok);
        let huge = format!("data:image/png;base64,{}", "A".repeat(MAX_AVATAR_SNAPSHOT_BYTES + 1));
        assert_eq!(safe_avatar_snapshot(&huge), "");
    }

    #[test]
    fn restricted_ip_blocks_loopback_private_and_metadata() {
        assert!(is_restricted_ip("127.0.0.1".parse().unwrap()));
        assert!(is_restricted_ip("10.0.0.1".parse().unwrap()));
        assert!(is_restricted_ip("169.254.169.254".parse().unwrap()));
        assert!(is_restricted_ip("100.64.0.1".parse().unwrap()));
        assert!(is_restricted_ip("::1".parse().unwrap()));
        assert!(!is_restricted_ip("93.184.216.34".parse().unwrap()));
    }
}
