//! 应用内更新（完全自研）：GitHub Releases 查版本 → 流式下载 → SHA-256 校验 → 拉起 Inno 安装器。
//!
//! 契约（前端 `src/services/update.ts`）：
//! - `update_check(channel)`：按渠道（stable/beta）选最新 Release，缓存候选资产到后端状态；
//! - `update_download()`：只下载后端缓存的候选资产，不接受前端传 URL；
//! - `update_cancel()`：中断在途下载并清理半成品；
//! - `update_install()`：只执行后端已校验的本地文件（路径不得由前端指定）；
//! - `update_adopt(version, sha256)` / `update_cleanup(keepVersion)`：重启后恢复已下载状态与清理旧缓存。
//!
//! 安全边界：
//! - 下载地址只允许 github.com；安装包文件名白名单字符；下载目录固定到 app local data；
//! - GitHub 资产 `digest`（sha256）缺失时失败关闭，不降级信任；
//! - 安装前再次计算本地文件 SHA-256，防止下载后文件被替换。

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

const RELEASES_API: &str = "https://api.github.com/repos/ChuQing-debug/AstrLink/releases?per_page=20";
const RELEASES_PAGE: &str = "https://github.com/ChuQing-debug/AstrLink/releases";
const USER_AGENT: &str = "AstrLink-Updater/1.0 (+https://github.com/ChuQing-debug/AstrLink)";
const PROGRESS_EVENT: &str = "update://progress";
const MAX_NOTES_CHARS: usize = 8000;

/// 更新渠道：stable 只看正式版；beta 允许预发布。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Channel {
    Stable,
    Beta,
}

impl Channel {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "stable" => Ok(Self::Stable),
            "beta" => Ok(Self::Beta),
            _ => Err(format!("未知更新渠道：{raw}")),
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

/// 已缓存到后端、等待下载的候选更新（前端拿不到 URL，避免任意地址下载）。
#[derive(Clone)]
struct Candidate {
    version: String,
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

/// 检查更新：选渠道内 semver 最大的 Release，并缓存可下载候选。
#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    state: State<'_, UpdateState>,
    channel: String,
) -> Result<UpdateCheckResult, String> {
    let channel = Channel::parse(&channel)?;
    let current_version = app.package_info().version.to_string();
    let current = Version::parse(&current_version)
        .map_err(|err| format!("当前版本号无法解析：{current_version}（{err}）"))?;

    // 先清空旧候选：检查失败时也不能让上一次的候选被误下载。
    state.inner.lock().await.candidate = None;

    let releases = fetch_releases().await?;
    let latest = select_latest(&releases, channel);

    let mut inner = state.inner.lock().await;
    inner.candidate = None;

    let Some((latest_version, release)) = latest else {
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
    let base = UpdateCheckResult {
        available: false,
        current_version,
        latest_version: Some(latest_text.clone()),
        notes: None,
        prerelease: release.prerelease,
        release_url: release.html_url.clone(),
        reason: None,
    };

    if latest_version <= current {
        return Ok(UpdateCheckResult {
            reason: Some("up_to_date".to_string()),
            ..base
        });
    }

    let Some(asset) = select_asset(release) else {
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
        version: latest_text.clone(),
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

/// 下载当前候选更新，完成后返回本地文件信息（含 sha256，供重启后恢复校验）。
#[tauri::command]
pub async fn update_download(
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<DownloadedInfo, String> {
    let (candidate, cancel) = {
        let mut inner = state.inner.lock().await;
        if inner.downloading {
            return Err("已有更新包正在下载".to_string());
        }
        let candidate = inner
            .candidate
            .clone()
            .ok_or_else(|| "没有待下载的更新，请先检查更新".to_string())?;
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
        Err(err) => {
            // 取消/中断/校验失败：清理该版本目录下的半成品，避免下次误用。
            if let Ok(base) = updates_dir(&app) {
                let _ = tokio::fs::remove_dir_all(base.join(&candidate.version)).await;
            }
            Err(err)
        }
    }
}

/// 取消在途下载（幂等）；下载循环会在下一个分片检查点退出并删除半成品。
#[tauri::command]
pub async fn update_cancel(state: State<'_, UpdateState>) -> Result<(), String> {
    let inner = state.inner.lock().await;
    inner.cancel.store(true, Ordering::SeqCst);
    Ok(())
}

/// 恢复重启前已下载的更新：校验版本目录、文件名与 SHA-256 后才登记为可安装。
#[tauri::command]
pub async fn update_adopt(
    app: AppHandle,
    state: State<'_, UpdateState>,
    version: String,
    sha256: String,
) -> Result<Option<DownloadedInfo>, String> {
    let version = parse_directory_version(&version)?;
    // 已安装到当前（或更新）版本时，旧待安装包一律视为过期，避免重启后误装旧版。
    if Version::parse(&version)
        .map_err(|err| format!("版本号无效：{version}（{err}）"))?
        <= app.package_info().version
    {
        return Ok(None);
    }
    let expected = sha256.to_ascii_lowercase();
    if !is_sha256_hex(&expected) {
        return Ok(None);
    }

    let dir = updates_dir(&app)?.join(&version);
    if !dir.is_dir() {
        return Ok(None);
    }

    let Some(path) = first_exe_in_dir(&dir).await? else {
        return Ok(None);
    };
    let actual = sha256_file(&path).await?;
    if actual != expected {
        let _ = tokio::fs::remove_dir_all(&dir).await;
        return Ok(None);
    }

    let size = tokio::fs::metadata(&path)
        .await
        .map_err(|err| format!("读取更新包大小失败：{err}"))?
        .len();
    let info = DownloadedInfo {
        version: version.clone(),
        file_name: path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| "AstrLink-setup.exe".to_string()),
        size,
        sha256: actual,
    };

    state.inner.lock().await.downloaded = Some(Downloaded {
        info: info.clone(),
        path,
    });
    Ok(Some(info))
}

/// 启动时清理旧更新缓存；`keep_version` 为需要保留的待安装版本。
#[tauri::command]
pub async fn update_cleanup(
    app: AppHandle,
    keep_version: Option<String>,
) -> Result<(), String> {
    let base = updates_dir(&app)?;
    if !base.is_dir() {
        return Ok(());
    }
    let keep = match keep_version {
        Some(raw) => Some(parse_directory_version(&raw)?),
        None => None,
    };
    let mut entries = tokio::fs::read_dir(&base)
        .await
        .map_err(|err| format!("读取更新缓存目录失败：{err}"))?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|err| format!("读取更新缓存目录失败：{err}"))?
    {
        let name = entry.file_name().to_string_lossy().to_string();
        if keep.as_deref() == Some(name.as_str()) {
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
pub async fn update_status(state: State<'_, UpdateState>) -> Result<Option<DownloadedInfo>, String> {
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
pub async fn update_install(app: AppHandle, state: State<'_, UpdateState>) -> Result<(), String> {
    let downloaded = {
        let inner = state.inner.lock().await;
        inner
            .downloaded
            .clone()
            .ok_or_else(|| "没有已下载的更新包".to_string())?
    };

    // 路径必须在受控更新目录内，且安装前重新校验哈希（防下载后被替换）。
    let base = updates_dir(&app)?;
    if !downloaded.path.starts_with(&base) || !downloaded.path.is_file() {
        return Err("更新包路径无效或文件已丢失，请重新下载".to_string());
    }
    let actual = sha256_file(&downloaded.path).await?;
    if actual != downloaded.info.sha256 {
        let _ = tokio::fs::remove_dir_all(base.join(&downloaded.info.version)).await;
        state.inner.lock().await.downloaded = None;
        return Err("更新包校验失败，已删除损坏文件，请重新下载".to_string());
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
        .map_err(|err| format!("启动安装程序失败：{err}"))?;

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

fn select_latest<'a>(releases: &'a [GitHubRelease], channel: Channel) -> Option<(Version, &'a GitHubRelease)> {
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

fn select_asset(release: &GitHubRelease) -> Option<&GitHubAsset> {
    release.assets.iter().find(|asset| {
        asset.name.starts_with("AstrLink_")
            && asset.name.ends_with("_x64-setup.exe")
            && !asset.name.to_ascii_lowercase().contains(".msi")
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
                && url.host_str().is_some_and(|host| host.eq_ignore_ascii_case("github.com"))
        }
        Err(_) => false,
    }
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

fn parse_directory_version(raw: &str) -> Result<String, String> {
    Version::parse(raw.strip_prefix('v').unwrap_or(raw))
        .map(|version| version.to_string())
        .map_err(|err| format!("版本号无效：{raw}（{err}）"))
}

fn truncate_notes(body: &str) -> String {
    if body.chars().count() <= MAX_NOTES_CHARS {
        return body.to_string();
    }
    let mut truncated: String = body.chars().take(MAX_NOTES_CHARS).collect();
    truncated.push_str("\n…（更新说明过长已截断）");
    truncated
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

// ---------------------------------------------------------------------------
// 网络 / 文件
// ---------------------------------------------------------------------------

fn http_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(15))
        .timeout(timeout)
        .build()
        .map_err(|err| format!("初始化网络客户端失败：{err}"))
}

async fn fetch_releases() -> Result<Vec<GitHubRelease>, String> {
    let client = http_client(Duration::from_secs(20))?;
    let response = client
        .get(RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|err| format!("无法连接 GitHub：{err}"))?;

    let status = response.status();
    if status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("GitHub API 请求受限（可能触发限流），请稍后再试，或打开发布页手动下载".to_string());
    }
    if !status.is_success() {
        return Err(format!("GitHub API 返回错误（HTTP {}）", status.as_u16()));
    }

    response
        .json::<Vec<GitHubRelease>>()
        .await
        .map_err(|err| format!("解析 GitHub 版本信息失败：{err}"))
}

fn updates_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join("updates"))
        .map_err(|err| format!("无法定位应用数据目录：{err}"))
}

async fn download_candidate(
    app: &AppHandle,
    candidate: &Candidate,
    cancel: Arc<AtomicBool>,
) -> Result<Downloaded, String> {
    if !is_safe_file_name(&candidate.asset_name) {
        return Err("更新包文件名不合法".to_string());
    }
    if !is_allowed_asset_url(&candidate.asset_url) {
        return Err("更新包下载地址不在允许范围内".to_string());
    }

    let base = updates_dir(app)?;
    let _ = cleanup_except(app, &candidate.version).await;
    let dir = base.join(&candidate.version);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|err| format!("创建更新缓存目录失败：{err}"))?;
    let path = dir.join(&candidate.asset_name);

    let client = http_client(Duration::from_secs(600))?;
    let response = client
        .get(&candidate.asset_url)
        .header("Accept", "application/octet-stream")
        .send()
        .await
        .map_err(|err| format!("下载更新包失败：{err}"))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("下载更新包失败（HTTP {}）", status.as_u16()));
    }
    let total = response.content_length().or(Some(candidate.asset_size));

    let _ = app.emit(
        PROGRESS_EVENT,
        ProgressPayload {
            downloaded: 0,
            total,
        },
    );

    let mut file = tokio::fs::File::create(&path)
        .await
        .map_err(|err| format!("创建更新包文件失败：{err}"))?;
    let mut hasher = Sha256::new();
    let mut stream = response.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();

    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::SeqCst) {
            drop(file);
            let _ = tokio::fs::remove_file(&path).await;
            return Err("已取消下载".to_string());
        }
        let chunk = chunk.map_err(|err| {
            // 半成品由调用方按路径清理；此处保留错误上下文
            format!("下载更新包中断：{err}")
        })?;
        hasher.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|err| format!("写入更新包失败：{err}"))?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(150) {
            let _ = app.emit(
                PROGRESS_EVENT,
                ProgressPayload { downloaded, total },
            );
            last_emit = Instant::now();
        }
    }

    file.flush()
        .await
        .map_err(|err| format!("写入更新包失败：{err}"))?;
    drop(file);

    if cancel.load(Ordering::SeqCst) {
        let _ = tokio::fs::remove_file(&path).await;
        return Err("已取消下载".to_string());
    }

    let actual = to_hex(hasher.finalize().as_slice());
    let size = tokio::fs::metadata(&path)
        .await
        .map_err(|err| format!("读取更新包大小失败：{err}"))?
        .len();

    if actual != candidate.digest {
        let _ = tokio::fs::remove_file(&path).await;
        return Err("更新包 SHA-256 校验失败，已删除下载文件".to_string());
    }
    if size != candidate.asset_size {
        let _ = tokio::fs::remove_file(&path).await;
        return Err("更新包大小与发布信息不一致，已删除下载文件".to_string());
    }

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
        path,
    })
}

async fn cleanup_except(app: &AppHandle, keep_version: &str) -> Result<(), String> {
    let base = updates_dir(app)?;
    if !base.is_dir() {
        return Ok(());
    }
    let mut entries = tokio::fs::read_dir(&base)
        .await
        .map_err(|err| format!("读取更新缓存目录失败：{err}"))?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|err| format!("读取更新缓存目录失败：{err}"))?
    {
        if entry.file_name().to_string_lossy() == keep_version {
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

async fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|err| format!("打开更新包失败：{err}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .await
            .map_err(|err| format!("读取更新包失败：{err}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(to_hex(hasher.finalize().as_slice()))
}

async fn first_exe_in_dir(dir: &Path) -> Result<Option<PathBuf>, String> {
    let mut entries = tokio::fs::read_dir(dir)
        .await
        .map_err(|err| format!("读取更新缓存目录失败：{err}"))?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|err| format!("读取更新缓存目录失败：{err}"))?
    {
        let path = entry.path();
        if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            return Ok(Some(path));
        }
    }
    Ok(None)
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
            html_url: "https://github.com/ChuQing-debug/AstrLink/releases".to_string(),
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

        let beta = Channel::Beta;
        let (version, _) = select_latest(&releases, beta).unwrap();
        assert_eq!(version, Version::parse("0.5.0-beta.2").unwrap());
    }

    #[test]
    fn selects_only_inno_setup_asset() {
        let rel = release(
            "v0.5.0",
            false,
            vec![
                asset("AstrLink_0.5.0_x64_en-US.msi", None),
                asset("AstrLink_0.5.0_x64-setup.exe", Some(&format!("sha256:{}", "a".repeat(64)))),
            ],
        );
        let picked = select_asset(&rel).unwrap();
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
    fn asset_url_only_allows_github_https() {
        assert!(is_allowed_asset_url(
            "https://github.com/ChuQing-debug/AstrLink/releases/download/v0.5.0/a.exe"
        ));
        assert!(!is_allowed_asset_url("http://github.com/a.exe"));
        assert!(!is_allowed_asset_url("https://example.com/a.exe"));
    }

    #[test]
    fn rejects_unsafe_file_names() {
        assert!(is_safe_file_name("AstrLink_0.5.0_x64-setup.exe"));
        assert!(!is_safe_file_name("../evil.exe"));
        assert!(!is_safe_file_name("a/b.exe"));
        assert!(!is_safe_file_name(".hidden.exe"));
    }
}
