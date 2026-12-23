//! 应用内自研更新器（面向 GitHub Releases + Windows Inno Setup 安装包）。
//!
//! 职责边界：
//! - `update_check(channel)`：请求 GitHub Releases API，按渠道选最大 semver，校验资产与官方
//!   `digest`（sha256），把候选资产缓存到后端状态，返回元数据给前端；
//! - `update_download()`：仅下载后端缓存的候选资产，不接受前端传 URL；
//! - `update_cancel()`：中断在途下载并清理 `.part` 半成品；
//! - `update_install()`：只执行后端已校验的本地文件（路径不得由前端指定）；
//! - `update_adopt(channel)` / `update_cleanup(keepVersion)`：仅凭后端自维护的 `pending.json`
//!   恢复待安装状态与清理旧缓存，不信任前端传入的哈希或路径。
//!
//! 安全边界：
//! - 下载地址只允许本仓库的 `https://github.com/ChuQing-debug/AstrLink/releases/download/`；
//! - 重定向限制为最多 5 跳、强制 HTTPS 且仅允许 GitHub 资产域名白名单；
//! - 安装包文件名强制精确匹配 `AstrLink_<version>_x64-setup.exe`；
//! - 流式下载实时强制体积上限，先落 `.part` 校验 SHA-256 与精确字节数后再原子重命名；
//! - GitHub 资产 `digest`（sha256）缺失时失败关闭，不降级信任；
//! - 所有命令返回结构化错误码，由前端按当前界面语言本地化展示。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Mutex;

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/ChuQing-debug/AstrLink/releases/latest";
const RELEASES_API: &str = "https://api.github.com/repos/ChuQing-debug/AstrLink/releases?per_page=30";
const RELEASES_PAGE: &str = "https://github.com/ChuQing-debug/AstrLink/releases";
const ASSET_PATH_PREFIX: &str = "/ChuQing-debug/AstrLink/releases/download/";
const RELEASE_PATH_PREFIX: &str = "/ChuQing-debug/AstrLink/releases";
const USER_AGENT: &str = "AstrLink-Updater/1.0 (+https://github.com/ChuQing-debug/AstrLink)";
const PROGRESS_EVENT: &str = "update://progress";
const PENDING_MANIFEST_FILE: &str = "pending.json";
const PENDING_MANIFEST_TMP: &str = "pending.json.tmp";
const MAX_NOTES_CHARS: usize = 8000;
const MAX_INSTALLER_BYTES: u64 = 256 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;

/// 结构化更新器错误（稳定 code 由前端映射到多语文案，detail 仅作技术补充）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterError {
    pub code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl UpdaterError {
    fn code(code: &'static str) -> Self {
        Self { code, detail: None }
    }

    fn with_detail(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: Some(detail.into()),
        }
    }
}

/// 更新渠道：stable 只看正式版；beta 允许预发布。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Channel {
    Stable,
    Beta,
}

impl Channel {
    fn parse(raw: &str) -> Result<Self, UpdaterError> {
        match raw {
            "stable" => Ok(Self::Stable),
            "beta" => Ok(Self::Beta),
            _ => Err(UpdaterError::with_detail("INVALID_CHANNEL", raw)),
        }
    }

    fn allows(self, release: &GitHubRelease, version: &Version) -> bool {
        if release.draft {
            return false;
        }
        match self {
            Self::Stable => !release.prerelease && version.pre.is_empty(),
            Self::Beta => true,
        }
    }
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    html_url: String,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    size: u64,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
}

/// 后端持久化待安装清单（仅由后端在校验通过后原子写入，重启恢复以此为准，不信任前端状态）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingManifest {
    version: String,
    file_name: String,
    size: u64,
    sha256: String,
    channel: Channel,
}

/// 已缓存到后端、等待下载的候选更新（前端拿不到 URL，避免任意地址下载）。
#[derive(Clone)]
struct Candidate {
    version: String,
    channel: Channel,
    asset_name: String,
    asset_url: String,
    asset_size: u64,
    digest: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedInfo {
    pub version: String,
    pub file_name: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Clone)]
struct Downloaded {
    info: DownloadedInfo,
    path: PathBuf,
}

#[derive(Default)]
struct Inner {
    candidate: Option<Candidate>,
    downloaded: Option<Downloaded>,
    cancel: Arc<AtomicBool>,
    downloading: bool,
}

/// 更新器进程级状态（Tauri manage）。
#[derive(Default)]
pub struct UpdateState {
    inner: Mutex<Inner>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
    pub prerelease: bool,
    pub release_url: String,
    /// 不可更新时的稳定原因码：up_to_date / no_release / no_asset / no_digest
    pub reason: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload {
    downloaded: u64,
    total: Option<u64>,
}

/// 检查更新：stable 优先拉取 `/releases/latest` 避免被预发布挤出分页；beta 拉取列表选最大 semver。
#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    state: State<'_, UpdateState>,
    channel: String,
) -> Result<UpdateCheckResult, UpdaterError> {
    let channel = Channel::parse(&channel)?;
    let current_version = app.package_info().version.to_string();
    let current = Version::parse(&current_version)
        .map_err(|err| UpdaterError::with_detail("INVALID_VERSION", format!("{current_version}: {err}")))?;

    {
        let mut inner = state.inner.lock().await;
        if inner.downloading {
            return Err(UpdaterError::code("ALREADY_DOWNLOADING"));
        }
        // 先清空旧候选：检查失败时也不能让上一次的候选被误下载。
        inner.candidate = None;
    }

    let selected: Option<(Version, GitHubRelease)> = match channel {
        Channel::Stable => match fetch_latest_stable().await? {
            Some(release) => {
                let version = parse_tag(&release.tag_name);
                match version {
                    Some(ver) if channel.allows(&release, &ver) => Some((ver, release)),
                    _ => None,
                }
            }
            None => None,
        },
        Channel::Beta => {
            let releases = fetch_releases().await?;
            select_latest(&releases, channel).map(|(ver, rel)| {
                (
                    ver,
                    GitHubRelease {
                        tag_name: rel.tag_name.clone(),
                        body: rel.body.clone(),
                        draft: rel.draft,
                        prerelease: rel.prerelease,
                        html_url: rel.html_url.clone(),
                        assets: rel
                            .assets
                            .iter()
                            .map(|a| GitHubAsset {
                                name: a.name.clone(),
                                size: a.size,
                                browser_download_url: a.browser_download_url.clone(),
                                digest: a.digest.clone(),
                            })
                            .collect(),
                    },
                )
            })
        }
    };

    let mut inner = state.inner.lock().await;
    if inner.downloading {
        return Err(UpdaterError::code("ALREADY_DOWNLOADING"));
    }
    inner.candidate = None;

    let Some((latest_version, release)) = selected else {
        return Ok(UpdateCheckResult {
            available: false,
            current_version,
            latest_version: None,
            notes: None,
            prerelease: false,
            release_url: RELEASES_PAGE.to_string(),
            reason: Some("no_release".to_string()),
        });
    };

    let latest_text = latest_version.to_string();
    // 新版候选与已下载待安装版本不同：清掉旧版待安装状态与清单，避免界面同时展示两个版本
    if inner
        .downloaded
        .as_ref()
        .is_some_and(|d| d.info.version != latest_text)
    {
        inner.downloaded = None;
        if let Ok(base) = updates_dir(&app) {
            let _ = tokio::fs::remove_file(base.join(PENDING_MANIFEST_FILE)).await;
        }
    }
    let release_url = sanitize_release_url(&release.html_url);
    let base = UpdateCheckResult {
        available: false,
        current_version,
        latest_version: Some(latest_text.clone()),
        notes: None,
        prerelease: release.prerelease,
        release_url,
        reason: None,
    };

    if latest_version <= current {
        return Ok(UpdateCheckResult {
            reason: Some("up_to_date".to_string()),
            ..base
        });
    }

    let Some(asset) = select_asset(&release, &latest_text) else {
        return Ok(UpdateCheckResult {
            reason: Some("no_asset".to_string()),
            ..base
        });
    };

    let Some(digest) = parse_digest(asset.digest.as_deref()) else {
        return Ok(UpdateCheckResult {
            reason: Some("no_digest".to_string()),
            ..base
        });
    };

    if !is_allowed_asset_url(&asset.browser_download_url) {
        return Ok(UpdateCheckResult {
            reason: Some("no_asset".to_string()),
            ..base
        });
    }

    let notes = truncate_notes(release.body.as_deref().unwrap_or_default());
    inner.candidate = Some(Candidate {
        version: latest_text,
        channel,
        asset_name: asset.name.clone(),
        asset_url: asset.browser_download_url.clone(),
        asset_size: asset.size,
        digest,
    });

    Ok(UpdateCheckResult {
        available: true,
        notes: Some(notes),
        ..base
    })
}

/// 下载当前候选更新，完成后原子写入后端 `pending.json` 并返回本地文件信息。
#[tauri::command]
pub async fn update_download(
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<DownloadedInfo, UpdaterError> {
    let (candidate, cancel) = {
        let mut inner = state.inner.lock().await;
        if inner.downloading {
            return Err(UpdaterError::code("ALREADY_DOWNLOADING"));
        }
        let candidate = inner
            .candidate
            .clone()
            .ok_or_else(|| UpdaterError::code("NO_CANDIDATE"))?;
        inner.downloading = true;
        inner.cancel.store(false, Ordering::SeqCst);
        (candidate, inner.cancel.clone())
    };

    let result = download_candidate(&app, &candidate, cancel).await;

    let mut inner = state.inner.lock().await;
    inner.downloading = false;
    match result {
        Ok(downloaded) => {
            let info = downloaded.info.clone();
            inner.downloaded = Some(downloaded);
            Ok(info)
        }
        Err(err) => Err(err),
    }
}

/// 取消在途下载（幂等）；下载循环会在下一个分片检查点退出并删除 `.part` 半成品。
#[tauri::command]
pub async fn update_cancel(state: State<'_, UpdateState>) -> Result<(), UpdaterError> {
    let inner = state.inner.lock().await;
    inner.cancel.store(true, Ordering::SeqCst);
    Ok(())
}

/// 重启后恢复已下载更新：仅读取后端自维护的 `pending.json`，校验版本、渠道、精确文件名、
/// 体积与 SHA-256，不接受前端传入任何版本或哈希值。
#[tauri::command]
pub async fn update_adopt(
    app: AppHandle,
    state: State<'_, UpdateState>,
    channel: Option<String>,
) -> Result<Option<DownloadedInfo>, UpdaterError> {
    let expected_channel = match channel.as_deref() {
        Some(raw) => Some(Channel::parse(raw)?),
        None => None,
    };

    let base = updates_dir(&app)?;
    let manifest_path = base.join(PENDING_MANIFEST_FILE);
    let raw = match tokio::fs::read_to_string(&manifest_path).await {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            let _ = tokio::fs::remove_file(&manifest_path).await;
            return Ok(None);
        }
    };

    let manifest: PendingManifest = match serde_json::from_str(&raw) {
        Ok(parsed) => parsed,
        Err(_) => {
            let _ = tokio::fs::remove_file(&manifest_path).await;
            return Ok(None);
        }
    };

    let Ok(version) = parse_directory_version(&manifest.version) else {
        invalidate_pending(&state, &manifest_path).await;
        return Ok(None);
    };
    let Ok(parsed_ver) = Version::parse(&version) else {
        invalidate_pending(&state, &manifest_path).await;
        return Ok(None);
    };
    if parsed_ver <= app.package_info().version {
        invalidate_pending(&state, &manifest_path).await;
        return Ok(None);
    }
    if expected_channel.is_some_and(|ch| ch != manifest.channel) {
        invalidate_pending(&state, &manifest_path).await;
        return Ok(None);
    }

    let expected_name = expected_installer_name(&version);
    let expected_sha = manifest.sha256.to_ascii_lowercase();
    if manifest.file_name != expected_name
        || !is_safe_file_name(&manifest.file_name)
        || !is_sha256_hex(&expected_sha)
        || manifest.size == 0
        || manifest.size > MAX_INSTALLER_BYTES
    {
        invalidate_pending(&state, &manifest_path).await;
        return Ok(None);
    }

    let dir = base.join(&version);
    let path = dir.join(&manifest.file_name);
    if !path.starts_with(&base) || !path.is_file() {
        invalidate_pending(&state, &manifest_path).await;
        return Ok(None);
    }

    let Ok(meta) = tokio::fs::metadata(&path).await else {
        invalidate_pending(&state, &manifest_path).await;
        return Ok(None);
    };
    if meta.len() != manifest.size {
        let _ = tokio::fs::remove_dir_all(&dir).await;
        invalidate_pending(&state, &manifest_path).await;
        return Ok(None);
    }

    let Ok(actual) = sha256_file(&path).await else {
        invalidate_pending(&state, &manifest_path).await;
        return Ok(None);
    };
    if actual != expected_sha {
        let _ = tokio::fs::remove_dir_all(&dir).await;
        invalidate_pending(&state, &manifest_path).await;
        return Ok(None);
    }

    let info = DownloadedInfo {
        version,
        file_name: manifest.file_name,
        size: manifest.size,
        sha256: actual,
    };

    state.inner.lock().await.downloaded = Some(Downloaded {
        info: info.clone(),
        path,
    });
    Ok(Some(info))
}

/// 清理旧更新缓存；`keep_version` 为需要保留的待安装版本（None 表示清空全部缓存与待安装清单）。
#[tauri::command]
pub async fn update_cleanup(
    app: AppHandle,
    state: State<'_, UpdateState>,
    keep_version: Option<String>,
) -> Result<(), UpdaterError> {
    let keep = match keep_version {
        Some(raw) => Some(parse_directory_version(&raw)?),
        None => None,
    };

    {
        let mut inner = state.inner.lock().await;
        let matches_keep = inner
            .downloaded
            .as_ref()
            .is_some_and(|d| keep.as_deref() == Some(d.info.version.as_str()));
        if !matches_keep {
            inner.downloaded = None;
        }
    }

    let base = updates_dir(&app)?;
    if !base.is_dir() {
        return Ok(());
    }

    let manifest_matches_keep = match keep.as_deref() {
        Some(keep_ver) => read_pending_version(&base).await.as_deref() == Some(keep_ver),
        None => false,
    };

    let mut entries = tokio::fs::read_dir(&base)
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?
    {
        let name = entry.file_name().to_string_lossy().to_string();
        if keep.as_deref() == Some(name.as_str()) {
            continue;
        }
        if manifest_matches_keep && name == PENDING_MANIFEST_FILE {
            continue;
        }
        let path = entry.path();
        let is_dir = entry
            .file_type()
            .await
            .map(|kind| kind.is_dir())
            .unwrap_or(false);
        if is_dir {
            let _ = tokio::fs::remove_dir_all(path).await;
        } else {
            let _ = tokio::fs::remove_file(path).await;
        }
    }
    Ok(())
}

/// 当前会话内已下载的更新信息（刷新页面/重进设置页用）。
#[tauri::command]
pub async fn update_status(state: State<'_, UpdateState>) -> Result<Option<DownloadedInfo>, UpdaterError> {
    Ok(state
        .inner
        .lock()
        .await
        .downloaded
        .as_ref()
        .map(|downloaded| downloaded.info.clone()))
}

/// 拉起 Inno 安装器并退出应用；安装器以 `[Run]` 在完成后重启 AstrLink。
#[tauri::command]
pub async fn update_install(app: AppHandle, state: State<'_, UpdateState>) -> Result<(), UpdaterError> {
    let downloaded = {
        let inner = state.inner.lock().await;
        inner
            .downloaded
            .clone()
            .ok_or_else(|| UpdaterError::code("NO_DOWNLOADED_UPDATE"))?
    };

    let base = updates_dir(&app)?;
    let expected_name = expected_installer_name(&downloaded.info.version);
    let expected_path = base.join(&downloaded.info.version).join(&expected_name);
    if downloaded.path != expected_path
        || !downloaded.path.starts_with(&base)
        || !downloaded.path.is_file()
    {
        let _ = tokio::fs::remove_file(base.join(PENDING_MANIFEST_FILE)).await;
        state.inner.lock().await.downloaded = None;
        return Err(UpdaterError::code("FILE_MISSING"));
    }

    let actual = sha256_file(&downloaded.path).await?;
    if actual != downloaded.info.sha256 {
        let _ = tokio::fs::remove_dir_all(base.join(&downloaded.info.version)).await;
        let _ = tokio::fs::remove_file(base.join(PENDING_MANIFEST_FILE)).await;
        state.inner.lock().await.downloaded = None;
        return Err(UpdaterError::code("HASH_MISMATCH"));
    }

    std::process::Command::new(&downloaded.path)
        .args([
            "/VERYSILENT",
            "/SUPPRESSMSGBOXES",
            "/NORESTART",
            "/CLOSEAPPLICATIONS",
            "/SP-",
        ])
        .spawn()
        .map_err(|err| UpdaterError::with_detail("INSTALL_LAUNCH_FAILED", err.to_string()))?;

    // 安装器已独立运行；退出当前进程避免文件占用。
    app.exit(0);
    Ok(())
}

// ---------------------------------------------------------------------------
// 纯逻辑（可单测）
// ---------------------------------------------------------------------------

fn parse_tag(tag: &str) -> Option<Version> {
    Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok()
}

fn select_latest(releases: &[GitHubRelease], channel: Channel) -> Option<(Version, &GitHubRelease)> {
    releases
        .iter()
        .filter_map(|release| {
            let version = parse_tag(&release.tag_name)?;
            if channel.allows(release, &version) {
                Some((version, release))
            } else {
                None
            }
        })
        .max_by(|left, right| left.0.cmp(&right.0))
}

fn expected_installer_name(version: &str) -> String {
    format!("AstrLink_{version}_x64-setup.exe")
}

fn select_asset<'a>(release: &'a GitHubRelease, version: &str) -> Option<&'a GitHubAsset> {
    let expected = expected_installer_name(version);
    release.assets.iter().find(|asset| {
        asset.name == expected
            && is_safe_file_name(&asset.name)
            && asset.size > 0
            && asset.size <= MAX_INSTALLER_BYTES
    })
}

fn parse_digest(raw: Option<&str>) -> Option<String> {
    let value = raw?.trim().to_ascii_lowercase();
    let hex = value.strip_prefix("sha256:")?;
    if is_sha256_hex(hex) {
        Some(hex.to_string())
    } else {
        None
    }
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.chars().all(|ch| ch.is_ascii_hexdigit())
}

fn is_allowed_asset_url(raw: &str) -> bool {
    match reqwest::Url::parse(raw) {
        Ok(url) => {
            url.scheme() == "https"
                && url
                    .host_str()
                    .is_some_and(|host| host.eq_ignore_ascii_case("github.com"))
                && url.path().starts_with(ASSET_PATH_PREFIX)
        }
        Err(_) => false,
    }
}

fn sanitize_release_url(raw: &str) -> String {
    match reqwest::Url::parse(raw) {
        Ok(url)
            if url.scheme() == "https"
                && url
                    .host_str()
                    .is_some_and(|host| host.eq_ignore_ascii_case("github.com"))
                && (url.path() == RELEASE_PATH_PREFIX
                    || url.path().starts_with(&format!("{RELEASE_PATH_PREFIX}/"))) =>
        {
            raw.to_string()
        }
        _ => RELEASES_PAGE.to_string(),
    }
}

fn is_allowed_redirect_url(url: &reqwest::Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    url.host_str().is_some_and(|host| {
        host.eq_ignore_ascii_case("github.com")
            || host.eq_ignore_ascii_case("objects.githubusercontent.com")
            || host.eq_ignore_ascii_case("release-assets.githubusercontent.com")
    })
}

fn is_safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && !name.starts_with('.')
        && !name.contains("..")
        && name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
}

fn parse_directory_version(raw: &str) -> Result<String, UpdaterError> {
    Version::parse(raw.strip_prefix('v').unwrap_or(raw))
        .map(|version| version.to_string())
        .map_err(|err| UpdaterError::with_detail("INVALID_VERSION", format!("{raw}: {err}")))
}

fn truncate_notes(body: &str) -> String {
    if body.chars().count() <= MAX_NOTES_CHARS {
        return body.to_string();
    }
    let mut truncated: String = body.chars().take(MAX_NOTES_CHARS).collect();
    truncated.push_str("\n…");
    truncated
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

// ---------------------------------------------------------------------------
// 网络 / 文件
// ---------------------------------------------------------------------------

fn http_client(timeout: Duration) -> Result<reqwest::Client, UpdaterError> {
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            return attempt.error("too many redirects");
        }
        if !is_allowed_redirect_url(attempt.url()) {
            return attempt.error("redirect target not allowed");
        }
        attempt.follow()
    });

    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(15))
        .timeout(timeout)
        .redirect(policy)
        .build()
        .map_err(|err| UpdaterError::with_detail("HTTP_CLIENT_INIT", err.to_string()))
}

async fn fetch_latest_stable() -> Result<Option<GitHubRelease>, UpdaterError> {
    let client = http_client(Duration::from_secs(20))?;
    let response = client
        .get(LATEST_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|err| UpdaterError::with_detail("NETWORK_ERROR", err.to_string()))?;

    let status = response.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(UpdaterError::code("RATE_LIMITED"));
    }
    if !status.is_success() {
        return Err(UpdaterError::with_detail("HTTP_ERROR", status.as_u16().to_string()));
    }

    response
        .json::<GitHubRelease>()
        .await
        .map(Some)
        .map_err(|err| UpdaterError::with_detail("PARSE_ERROR", err.to_string()))
}

async fn fetch_releases() -> Result<Vec<GitHubRelease>, UpdaterError> {
    let client = http_client(Duration::from_secs(20))?;
    let response = client
        .get(RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|err| UpdaterError::with_detail("NETWORK_ERROR", err.to_string()))?;

    let status = response.status();
    if status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(UpdaterError::code("RATE_LIMITED"));
    }
    if !status.is_success() {
        return Err(UpdaterError::with_detail("HTTP_ERROR", status.as_u16().to_string()));
    }

    response
        .json::<Vec<GitHubRelease>>()
        .await
        .map_err(|err| UpdaterError::with_detail("PARSE_ERROR", err.to_string()))
}

fn updates_dir(app: &AppHandle) -> Result<PathBuf, UpdaterError> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join("updates"))
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))
}

async fn invalidate_pending(state: &UpdateState, manifest_path: &Path) {
    let _ = tokio::fs::remove_file(manifest_path).await;
    state.inner.lock().await.downloaded = None;
}

async fn read_pending_version(base: &Path) -> Option<String> {
    let raw = tokio::fs::read_to_string(base.join(PENDING_MANIFEST_FILE))
        .await
        .ok()?;
    let manifest: PendingManifest = serde_json::from_str(&raw).ok()?;
    parse_directory_version(&manifest.version).ok()
}

async fn write_pending_manifest(base: &Path, manifest: &PendingManifest) -> Result<(), UpdaterError> {
    let data = serde_json::to_vec_pretty(manifest)
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?;
    let tmp_path = base.join(PENDING_MANIFEST_TMP);
    let final_path = base.join(PENDING_MANIFEST_FILE);
    tokio::fs::write(&tmp_path, data)
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?;
    let _ = tokio::fs::remove_file(&final_path).await;
    tokio::fs::rename(&tmp_path, &final_path)
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))
}

async fn download_candidate(
    app: &AppHandle,
    candidate: &Candidate,
    cancel: Arc<AtomicBool>,
) -> Result<Downloaded, UpdaterError> {
    if candidate.asset_name != expected_installer_name(&candidate.version)
        || !is_safe_file_name(&candidate.asset_name)
    {
        return Err(UpdaterError::code("INVALID_ASSET_NAME"));
    }
    if !is_allowed_asset_url(&candidate.asset_url) {
        return Err(UpdaterError::code("INVALID_ASSET_URL"));
    }
    if candidate.asset_size == 0 || candidate.asset_size > MAX_INSTALLER_BYTES {
        return Err(UpdaterError::code("SIZE_EXCEEDED"));
    }

    let base = updates_dir(app)?;
    let _ = cleanup_except(app, &candidate.version).await;
    let dir = base.join(&candidate.version);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?;
    let final_path = dir.join(&candidate.asset_name);
    let part_path = dir.join(format!("{}.part", candidate.asset_name));

    let client = http_client(Duration::from_secs(600))?;
    let response = client
        .get(&candidate.asset_url)
        .header("Accept", "application/octet-stream")
        .send()
        .await
        .map_err(|err| UpdaterError::with_detail("DOWNLOAD_ERROR", err.to_string()))?;

    let status = response.status();
    if !status.is_success() {
        return Err(UpdaterError::with_detail("HTTP_ERROR", status.as_u16().to_string()));
    }
    if let Some(content_len) = response.content_length()
        && (content_len > candidate.asset_size || content_len > MAX_INSTALLER_BYTES)
    {
        return Err(UpdaterError::code("SIZE_EXCEEDED"));
    }
    let total = Some(candidate.asset_size);

    let _ = app.emit(
        PROGRESS_EVENT,
        ProgressPayload {
            downloaded: 0,
            total,
        },
    );

    let mut file = tokio::fs::File::create(&part_path)
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?;
    let mut hasher = Sha256::new();
    let mut stream = response.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();

    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::SeqCst) {
            drop(file);
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(UpdaterError::code("CANCELLED"));
        }
        let chunk = match chunk {
            Ok(bytes) => bytes,
            Err(err) => {
                drop(file);
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err(UpdaterError::with_detail("DOWNLOAD_INTERRUPTED", err.to_string()));
            }
        };
        let next_size = downloaded.saturating_add(chunk.len() as u64);
        if next_size > candidate.asset_size || next_size > MAX_INSTALLER_BYTES {
            drop(file);
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(UpdaterError::code("SIZE_EXCEEDED"));
        }
        hasher.update(&chunk);
        if let Err(err) = file.write_all(&chunk).await {
            drop(file);
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(UpdaterError::with_detail("IO_ERROR", err.to_string()));
        }
        downloaded = next_size;
        if last_emit.elapsed() >= Duration::from_millis(150) {
            let _ = app.emit(
                PROGRESS_EVENT,
                ProgressPayload { downloaded, total },
            );
            last_emit = Instant::now();
        }
    }

    if let Err(err) = file.flush().await {
        drop(file);
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(UpdaterError::with_detail("IO_ERROR", err.to_string()));
    }
    drop(file);

    if cancel.load(Ordering::SeqCst) {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(UpdaterError::code("CANCELLED"));
    }

    let actual = to_hex(&hasher.finalize()[..]);
    let size = tokio::fs::metadata(&part_path)
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?
        .len();

    if actual != candidate.digest {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(UpdaterError::code("HASH_MISMATCH"));
    }
    if size != candidate.asset_size {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(UpdaterError::code("SIZE_MISMATCH"));
    }

    let _ = tokio::fs::remove_file(&final_path).await;
    tokio::fs::rename(&part_path, &final_path)
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?;

    let manifest = PendingManifest {
        version: candidate.version.clone(),
        file_name: candidate.asset_name.clone(),
        size,
        sha256: actual.clone(),
        channel: candidate.channel,
    };
    write_pending_manifest(&base, &manifest).await?;

    let _ = app.emit(
        PROGRESS_EVENT,
        ProgressPayload {
            downloaded: size,
            total: Some(size),
        },
    );

    Ok(Downloaded {
        info: DownloadedInfo {
            version: candidate.version.clone(),
            file_name: candidate.asset_name.clone(),
            size,
            sha256: actual,
        },
        path: final_path,
    })
}

async fn cleanup_except(app: &AppHandle, keep_version: &str) -> Result<(), UpdaterError> {
    let base = updates_dir(app)?;
    if !base.is_dir() {
        return Ok(());
    }
    let mut entries = tokio::fs::read_dir(&base)
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?
    {
        let name = entry.file_name().to_string_lossy().to_string();
        if name == keep_version || name == PENDING_MANIFEST_FILE {
            continue;
        }
        let path = entry.path();
        if entry
            .file_type()
            .await
            .map(|kind| kind.is_dir())
            .unwrap_or(false)
        {
            let _ = tokio::fs::remove_dir_all(path).await;
        } else {
            let _ = tokio::fs::remove_file(path).await;
        }
    }
    Ok(())
}

async fn sha256_file(path: &Path) -> Result<String, UpdaterError> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .await
            .map_err(|err| UpdaterError::with_detail("IO_ERROR", err.to_string()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(to_hex(&hasher.finalize()[..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(name: &str, digest: Option<&str>) -> GitHubAsset {
        GitHubAsset {
            name: name.to_string(),
            size: 4_000_000,
            browser_download_url: format!("https://github.com/ChuQing-debug/AstrLink/releases/download/v0.5.0/{name}"),
            digest: digest.map(str::to_string),
        }
    }

    fn release(tag: &str, prerelease: bool, assets: Vec<GitHubAsset>) -> GitHubRelease {
        GitHubRelease {
            tag_name: tag.to_string(),
            body: Some("notes".to_string()),
            draft: false,
            prerelease,
            html_url: "https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.5.0".to_string(),
            assets,
        }
    }

    #[test]
    fn parses_semver_tags_with_optional_v_prefix() {
        assert_eq!(parse_tag("v0.5.0"), Some(Version::new(0, 5, 0)));
        assert_eq!(
            parse_tag("0.5.0-beta.1"),
            Some(Version::parse("0.5.0-beta.1").unwrap())
        );
        assert!(parse_tag("release-2025").is_none());
    }

    #[test]
    fn stable_channel_ignores_prerelease_and_draft() {
        let releases = vec![
            release("v0.5.0-beta.2", true, vec![]),
            release("v0.4.9", false, vec![]),
        ];
        let (version, _) = select_latest(&releases, Channel::Stable).unwrap();
        assert_eq!(version, Version::new(0, 4, 9));

        let (version, _) = select_latest(&releases, Channel::Beta).unwrap();
        assert_eq!(version, Version::parse("0.5.0-beta.2").unwrap());
    }

    #[test]
    fn selects_only_exact_version_inno_setup_asset() {
        let rel = release(
            "v0.5.0",
            false,
            vec![
                asset("AstrLink_0.5.0_x64_en-US.msi", None),
                asset("AstrLink_0.4.9_x64-setup.exe", Some(&format!("sha256:{}", "b".repeat(64)))),
                asset("AstrLink_0.5.0_x64-setup.exe", Some(&format!("sha256:{}", "a".repeat(64)))),
            ],
        );
        let picked = select_asset(&rel, "0.5.0").unwrap();
        assert_eq!(picked.name, "AstrLink_0.5.0_x64-setup.exe");
    }

    #[test]
    fn digest_requires_sha256_prefix_and_hex() {
        let valid = format!("sha256:{}", "A1".repeat(32));
        assert_eq!(parse_digest(Some(&valid)), Some("a1".repeat(32)));
        assert_eq!(parse_digest(Some("md5:abc")), None);
        assert_eq!(parse_digest(Some("sha256:short")), None);
        assert_eq!(parse_digest(None), None);
    }

    #[test]
    fn asset_url_only_allows_repo_releases_download_https() {
        assert!(is_allowed_asset_url(
            "https://github.com/ChuQing-debug/AstrLink/releases/download/v0.5.0/AstrLink_0.5.0_x64-setup.exe"
        ));
        assert!(!is_allowed_asset_url("https://github.com/other/repo/releases/download/v0.5.0/a.exe"));
        assert!(!is_allowed_asset_url("http://github.com/ChuQing-debug/AstrLink/releases/download/v0.5.0/a.exe"));
        assert!(!is_allowed_asset_url("https://example.com/a.exe"));
    }

    #[test]
    fn redirect_url_enforces_https_and_github_asset_hosts() {
        assert!(is_allowed_redirect_url(
            &reqwest::Url::parse("https://objects.githubusercontent.com/github-production-release-asset-123").unwrap()
        ));
        assert!(is_allowed_redirect_url(
            &reqwest::Url::parse("https://release-assets.githubusercontent.com/file").unwrap()
        ));
        assert!(!is_allowed_redirect_url(
            &reqwest::Url::parse("http://objects.githubusercontent.com/file").unwrap()
        ));
        assert!(!is_allowed_redirect_url(
            &reqwest::Url::parse("https://evil.example.com/file").unwrap()
        ));
    }

    #[test]
    fn sanitizes_release_page_url() {
        assert_eq!(
            sanitize_release_url("https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.5.0"),
            "https://github.com/ChuQing-debug/AstrLink/releases/tag/v0.5.0"
        );
        assert_eq!(
            sanitize_release_url("https://github.com/ChuQing-debug/AstrLink/releases-evil"),
            RELEASES_PAGE
        );
        assert_eq!(sanitize_release_url("https://evil.example.com/"), RELEASES_PAGE);
    }

    #[test]
    fn rejects_unsafe_file_names() {
        assert!(is_safe_file_name("AstrLink_0.5.0_x64-setup.exe"));
        assert!(!is_safe_file_name("../evil.exe"));
        assert!(!is_safe_file_name("a/b.exe"));
        assert!(!is_safe_file_name(".hidden.exe"));
    }
}
