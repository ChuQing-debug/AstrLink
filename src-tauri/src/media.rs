//! 媒体 I/O 薄壳（D13：D1 的业务逻辑在 TS，媒体字节读写因 WebView CSP 不放开
//! http/fs 权限而落在 Rust 侧最小命令面）。
//!
//! 职责：
//! - `media_resolve(app, source, kind, max_bytes, allow_file_path, progress_key)`：三源取字节
//!   （base64:// 手写解码、http(s):// reqwest 流式下载封顶、file:// 仅显式允许时读本地绝对路径），
//!   http(s) 支持 Range 断点续传（`<app_cache_dir>/astrlink-media/partial/<sha256>.part`）；
//!   魔数嗅探 MIME（位图/音频白名单），SHA-256 内容寻址缓存到应用缓存目录
//!   `<app_cache_dir>/astrlink-media/<hash>.<ext>`（原子写 .tmp 后改名），返回完整文件信息；
//! - `media_read_base64(app, path)`：仅允许读缓存目录内文件，base64 编码返回；
//! - `media_save_copy(app, src_path, dest_path)`：图片另存为——把缓存目录内的媒体复制到用户
//!   经系统保存对话框选定的绝对目标路径（仅副本写入用户目录，缓存原件保留）；
//! - `media_clear_cache(app)`：删空缓存目录全部文件（含 partial/）并尽量删目录。

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};
use tokio::fs;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const USER_AGENT: &str = "AstrLink-Media/1.0 (+https://github.com/ChuQing-debug/AstrLink)";
const MAX_DEFALT_BYTES: u64 = 10 * 1024 * 1024;
const MAX_READ_BYTES: u64 = 10 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const CACHE_DIR_NAME: &str = "astrlink-media";
const PARTIAL_DIR_NAME: &str = "partial";
const EXPORT_DIR_NAME: &str = "exports";
const MEDIA_PROGRESS_EVENT: &str = "media://progress";
const PROGRESS_EMIT_INTERVAL_MS: u64 = 150;

const RANGE_ACT_APPEND: u8 = 0;
const RANGE_ACT_RESTART: u8 = 1;
const RANGE_ACT_RETRY: u8 = 2;
const RANGE_ACT_FAILED: u8 = 3;

/// base64 字母表（标准 RFC 4648 字母表，无换行）
const BASE64_ALPHABET: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// 解析结果（TS 侧按字段组装 data URL）
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub status: String,
    pub kind: String,
    pub path: String,
    pub mime: String,
    pub size: u64,
    pub hash: String,
}

/// 本地拖入文件读取结果（base64 内联 + 魔数分类；kind=image/record/file）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LocalFileInfo {
    pub kind: String,
    pub mime: String,
    pub size: u64,
    pub file_name: String,
    pub base64: String,
}

/// 拖出导出结果（导出副本位于缓存目录 exports/ 下，绝对路径交给系统拖放）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExportInfo {
    pub path: String,
    pub file_name: String,
}

/// 媒体下载进度事件载荷（camelCase 序列化，不含源地址/令牌）
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaProgressPayload {
    key: String,
    downloaded: u64,
    total: Option<u64>,
}

/// 解析后的 Content-Range：`bytes <start>-<end>/<total>`
#[derive(Clone, Copy, Debug, PartialEq)]
struct ContentRangeInfo {
    start: u64,
    end: Option<u64>,
    total: Option<u64>,
}

/// Range 响应决策结果
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct RangeAction {
    kind: u8,
    total: Option<u64>,
}

// ---------------------------------------------------------------------------
// base64 编解码（手写，不依赖第三方）
// ---------------------------------------------------------------------------

fn base64_val(code: u8) -> Option<u8> {
    if code.is_ascii_uppercase() {
        Some(code - b'A')
    } else if code.is_ascii_lowercase() {
        Some(code - b'a' + 26)
    } else if code.is_ascii_digit() {
        Some(code - b'0' + 52)
    } else if code == b'+' {
        Some(62)
    } else if code == b'/' {
        Some(63)
    } else {
        None
    }
}

fn base64_char(index: usize) -> &'static str {
    &BASE64_ALPHABET[index..index + 1]
}

fn base64_decode(source: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    let bytes = source.as_bytes();
    // 长度封顶：base64 字符数上限（避免超大串先全部入内存）
    let max_chars = ((max_bytes / 3) + 1) * 4 + 64;
    if bytes.len() as u64 > max_chars {
        return Err("媒体体积超过上限".to_string());
    }
    let mut sextets: Vec<u8> = Vec::new();
    let mut padding = false;
    let mut pad_count = 0;
    for code in bytes {
        if matches!(*code, b' ' | b'\n' | b'\r' | b'\t') {
            continue;
        }
        if *code == b'=' {
            padding = true;
            pad_count += 1;
            if pad_count > 2 {
                return Err("base64 内容非法".to_string());
            }
            continue;
        }
        if padding {
            return Err("base64 内容非法".to_string());
        }
        let _ = base64_val(*code).ok_or_else(|| "base64 内容非法".to_string())?;
        sextets.push(*code);
    }
    if sextets.is_empty() {
        return Err("媒体内容为空".to_string());
    }
    if sextets.len() % 4 == 1 {
        return Err("base64 内容非法".to_string());
    }
    let mut data: Vec<u8> = Vec::new();
    let mut acc: u32 = 0;
    let mut bits: u32 = 0;
    for code in sextets {
        let Some(val) = base64_val(code) else {
            return Err("base64 内容非法".to_string());
        };
        acc = (acc << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            data.push(((acc >> bits) & 0xff) as u8);
            acc &= (1_u32 << bits) - 1;
            if data.len() as u64 > max_bytes {
                return Err("媒体体积超过上限".to_string());
            }
        }
    }
    if data.is_empty() {
        return Err("媒体内容为空".to_string());
    }
    Ok(data)
}

fn base64_encode(data: &[u8]) -> String {
    let mut out = String::new();
    let mut i: usize = 0;
    while i < data.len() {
        let b0 = data[i] as u32;
        let has1 = i + 1 < data.len();
        let has2 = i + 2 < data.len();
        let b1 = if has1 { data[i + 1] as u32 } else { 0 };
        let b2 = if has2 { data[i + 2] as u32 } else { 0 };
        out.push_str(base64_char(((b0 >> 2) & 63) as usize));
        out.push_str(base64_char((((b0 & 0x03) << 4) | (b1 >> 4)) as usize));
        if has1 {
            out.push_str(base64_char((((b1 & 0x0f) << 2) | (b2 >> 6)) as usize));
        } else {
            out.push('=');
        }
        if has2 {
            out.push_str(base64_char((b2 & 0x3f) as usize));
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

// ---------------------------------------------------------------------------
// 魔数嗅探 / MIME 白名单
// ---------------------------------------------------------------------------

fn matches_at(head: &[u8], offset: usize, magic: &[u8]) -> bool {
    offset + magic.len() <= head.len() && &head[offset..offset + magic.len()] == magic
}

/// 嗅探前 32 字节魔数：返回 (mime, ext)；未知返回 None
fn sniffer_mime(head: &[u8]) -> Option<(&'static str, &'static str)> {
    if head.len() >= 4 && head[0] == 0x89 && matches_at(head, 1, b"PNG") {
        return Some(("image/png", "png"));
    }
    if head.len() >= 3 && head[0] == 0xff && head[1] == 0xd8 && head[2] == 0xff {
        return Some(("image/jpeg", "jpg"));
    }
    if matches_at(head, 0, b"GIF8") {
        return Some(("image/gif", "gif"));
    }
    if head.len() >= 12 && matches_at(head, 0, b"RIFF") {
        if matches_at(head, 8, b"WEBP") {
            return Some(("image/webp", "webp"));
        }
        if matches_at(head, 8, b"WAVE") {
            return Some(("audio/wav", "wav"));
        }
    }
    if matches_at(head, 4, b"ftyp") && (matches_at(head, 8, b"avif") || matches_at(head, 8, b"avis")) {
        return Some(("image/avif", "avif"));
    }
    if matches_at(head, 0, b"ID3") {
        return Some(("audio/mp3", "mp3"));
    }
    // MP3 帧同步字（11 位全 1）；排除 ADTS AAC（0xFFF1 一类），与前端 sniffMime 同口径
    if head.len() >= 2 && head[0] == 0xff && (head[1] & 0xe0) == 0xe0 {
        if (head[1] & 0xf6) == 0xf0 {
            return None;
        }
        return Some(("audio/mp3", "mp3"));
    }
    // silk：可选首字节 0x02/0x03 后跟 #!SILK
    if head.len() >= 7 && (head[0] == 0x02 || head[0] == 0x03) && matches_at(head, 1, b"#!SILK") {
        return Some(("audio/silk", "silk"));
    }
    if matches_at(head, 0, b"#!SILK") {
        return Some(("audio/silk", "silk"));
    }
    None
}

fn ext_for_mime(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/avif" => "avif",
        "audio/mp3" => "mp3",
        "audio/wav" => "wav",
        "audio/silk" => "silk",
        _ => "bin",
    }
}

fn validate_kind_mime(kind: &str, mime: &str) -> bool {
    match kind {
        "image" | "avatar" => mime.starts_with("image/"),
        "record" => mime.starts_with("audio/"),
        "other" => mime.starts_with("image/") || mime.starts_with("audio/"),
        _ => false,
    }
}

// ---------------------------------------------------------------------------
// 来源分流 / file:// 路径
// ---------------------------------------------------------------------------

fn parse_source_kind(source: &str) -> Result<&'static str, String> {
    if source.starts_with("base64://") {
        Ok("base64")
    } else if source.starts_with("http://") || source.starts_with("https://") {
        Ok("http")
    } else if source.starts_with("file://") {
        Ok("file")
    } else {
        Err("不支持的媒体来源".to_string())
    }
}

fn hex_digit(code: u8) -> Option<u8> {
    if code.is_ascii_digit() {
        Some(code - b'0')
    } else if matches!(code, b'a' | b'b' | b'c' | b'd' | b'e' | b'f') {
        Some(code - b'a' + 10)
    } else if matches!(code, b'A' | b'B' | b'C' | b'D' | b'E' | b'F') {
        Some(code - b'A' + 10)
    } else {
        None
    }
}

fn percent_decode(raw: &str) -> Result<String, String> {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i: usize = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("file:// 路径编码非法".to_string());
            }
            let Some(hi) = hex_digit(bytes[i + 1]) else {
                return Err("file:// 路径编码非法".to_string());
            };
            let Some(lo) = hex_digit(bytes[i + 2]) else {
                return Err("file:// 路径编码非法".to_string());
            };
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "file:// 路径编码非法".to_string())
}

/// 解析 file:// 本地绝对路径（支持 file:///C:/... 与 file://C:/...，percent-decode）
fn parse_file_url(source: &str) -> Result<String, String> {
    let Some(rest) = source.strip_prefix("file://") else {
        return Err("不支持的媒体来源".to_string());
    };
    let decoded = percent_decode(rest)?;
    let mut path = decoded;
    let bytes = path.as_bytes();
    if bytes.len() >= 4 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b':' {
        path = path[1..].to_string();
    }
    if path.is_empty() {
        return Err("file:// 路径不能为空".to_string());
    }
    let pbytes = path.as_bytes();
    let has_drive = pbytes.len() >= 3
        && pbytes[0].is_ascii_alphabetic()
        && pbytes[1] == b':'
        && (pbytes[2] == b'/' || pbytes[2] == b'\\');
    let starts_slash = !pbytes.is_empty() && pbytes[0] == b'/';
    if !has_drive && !starts_slash {
        return Err("file:// 必须为绝对路径".to_string());
    }
    Ok(path)
}

// ---------------------------------------------------------------------------
// 取字节：http(s) 流式下载 / 本地文件读入
// ---------------------------------------------------------------------------

fn http_client() -> Result<reqwest::Client, String> {
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            return attempt.error("too many redirects");
        }
        let url = attempt.url();
        let schem = url.scheme();
        if schem != "http" && schem != "https" {
            return attempt.error("redirect target not allowed");
        }
        attempt.follow()
    });
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(30))
        .redirect(policy)
        .build()
        .map_err(|_| "创建媒体下载客户端失败".to_string())
}

fn download_lock(source: &str) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|err| err.into_inner());
    guard
        .entry(source.to_string())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

async fn fetch_http(
    app: &AppHandle,
    source: &str,
    max_bytes: u64,
    progress_key: &Option<String>,
) -> Result<(Vec<u8>, PathBuf), String> {
    // 同一源串行下载：并发请求共享同一个 `.part` 续传文件，必须避免互相覆盖/截断
    let lock = download_lock(source);
    let _guard = lock.lock().await;
    fetch_http_inner(app, source, max_bytes, progress_key).await
}

async fn fetch_http_inner(
    app: &AppHandle,
    source: &str,
    max_bytes: u64,
    progress_key: &Option<String>,
) -> Result<(Vec<u8>, PathBuf), String> {
    let Ok(url) = reqwest::Url::parse(source) else {
        return Err("媒体地址格式无效".to_string());
    };
    let schem = url.scheme();
    if schem != "http" && schem != "https" {
        return Err("不支持的媒体来源".to_string());
    }
    let part_dir = partial_dir(app)?;
    fs::create_dir_all(&part_dir)
        .await
        .map_err(|_| "无法创建媒体缓存目录".to_string())?;
    let part_path = part_dir.join(part_file_name(source));
    let mut existing_len: u64 = match fs::metadata(&part_path).await {
        Ok(meta) if !meta.is_dir() => meta.len(),
        _ => 0,
    };
    if let Some(key) = progress_key {
        emit_media_progress(app, key.as_str(), existing_len, None);
    }
    let mut retried_without_range = false;
    loop {
        let use_range = existing_len > 0 && !retried_without_range;
        let client = http_client()?;
        let mut request = client.get(source).header("Accept", "*/*");
        if use_range {
            request = request.header("Range", range_header(existing_len));
        }
        let response = request
            .send()
            .await
            .map_err(|_| "媒体下载失败".to_string())?;
        let status = response.status().as_u16();
        let content_range_raw: Option<String> = match response.headers().get("content-range") {
            Some(value) => match value.to_str() {
                Ok(text) => Some(text.to_string()),
                Err(_) => None,
            },
            None => None,
        };
        let content_range_ref: Option<&str> = match content_range_raw.as_ref() {
            Some(text) => Some(text.as_str()),
            None => None,
        };
        let content_length = response.content_length();
        let action = decide_range_action(status, existing_len, content_range_ref, content_length);
        if action.kind == RANGE_ACT_RETRY {
            drop(response);
            let _ = fs::remove_file(&part_path).await;
            existing_len = 0;
            if retried_without_range {
                return Err(format!("媒体下载失败（HTTP {}）", status));
            }
            retried_without_range = true;
            continue;
        }
        if action.kind == RANGE_ACT_FAILED {
            return Err(format!("媒体下载失败（HTTP {}）", status));
        }
        let appending = action.kind == RANGE_ACT_APPEND;
        let start_len = if appending { existing_len } else { 0 };
        if let Some(full_total) = action.total && full_total > max_bytes {
            let _ = fs::remove_file(&part_path).await;
            return Err("媒体体积超过上限".to_string());
        }
        if let Some(len) = content_length && !within_size_limit(start_len, len, max_bytes) {
            let _ = fs::remove_file(&part_path).await;
            return Err("媒体体积超过上限".to_string());
        }
        let file_result = if appending {
            let mut options = fs::File::options();
            options.write(true);
            options.append(true);
            options.create(true);
            options.open(&part_path).await
        } else {
            fs::File::create(&part_path).await
        };
        let mut file = match file_result {
            Ok(value) => value,
            Err(_) => return Err("写入媒体缓存失败".to_string()),
        };
        let mut stream = response.bytes_stream();
        let mut downloaded: u64 = start_len;
        let mut last_emit = Instant::now();
        while let Some(chunk) = stream.next().await {
            let chunk = match chunk {
                Ok(bytes) => bytes,
                Err(_) => {
                    let _ = file.flush().await;
                    drop(file);
                    return Err("媒体下载失败".to_string());
                }
            };
            let chunk_len = chunk.len() as u64;
            let next_size = downloaded.saturating_add(chunk_len);
            if next_size > max_bytes {
                drop(file);
                let _ = fs::remove_file(&part_path).await;
                return Err("媒体体积超过上限".to_string());
            }
            if file.write_all(&chunk).await.is_err() {
                let _ = file.flush().await;
                drop(file);
                return Err("写入媒体缓存失败".to_string());
            }
            downloaded = next_size;
            if let Some(key) = progress_key
                && last_emit.elapsed() >= Duration::from_millis(PROGRESS_EMIT_INTERVAL_MS)
            {
                emit_media_progress(app, key.as_str(), downloaded, action.total);
                last_emit = Instant::now();
            }
        }
        if file.flush().await.is_err() {
            drop(file);
            return Err("写入媒体缓存失败".to_string());
        }
        drop(file);
        // 完整性校验：已知总大小（Content-Length / Content-Range）时必须精确下载完成，
        // 提前断流但未抛错的响应不能当作完整文件写入缓存。
        if let Some(total) = action.total
            && downloaded != total
        {
            if downloaded > total || total > max_bytes {
                let _ = fs::remove_file(&part_path).await;
            }
            return Err("媒体下载不完整，请重试".to_string());
        }
        let bytes = match read_local_file(&part_path, max_bytes).await {
            Ok(data) => data,
            Err(err) => return Err(err),
        };
        let size = bytes.len() as u64;
        if let Some(key) = progress_key {
            emit_media_progress(app, key.as_str(), size, Some(size));
        }
        return Ok((bytes, part_path));
    }
}

async fn read_local_file(path: &Path, max_bytes: u64) -> Result<Vec<u8>, String> {
    let Ok(meta) = fs::metadata(path).await else {
        return Err("本地媒体文件不存在".to_string());
    };
    if meta.is_dir() {
        return Err("本地媒体路径不是文件".to_string());
    }
    if meta.len() > max_bytes {
        return Err("媒体体积超过上限".to_string());
    }
    let mut file = fs::File::open(path)
        .await
        .map_err(|_| "读取本地媒体文件失败".to_string())?;
    let mut data: Vec<u8> = Vec::new();
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .await
            .map_err(|_| "读取本地媒体文件失败".to_string())?;
        if read == 0 {
            break;
        }
        if data.len() as u64 + read as u64 > max_bytes {
            return Err("媒体体积超过上限".to_string());
        }
        let mut i: usize = 0;
        while i < read {
            data.push(buffer[i]);
            i += 1;
        }
    }
    if data.is_empty() {
        return Err("媒体内容为空".to_string());
    }
    Ok(data)
}

// ---------------------------------------------------------------------------
// 缓存目录
// ---------------------------------------------------------------------------

fn media_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join(CACHE_DIR_NAME))
        .map_err(|_| "无法定位应用缓存目录".to_string())
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9；按扩展名前主名判定）
fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim();
    let upper = stem.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && matches!(upper.as_bytes()[3], b'1'..=b'9'))
}

/// 导出文件名净化：去目录、替换 Windows 非法字符/控制字符、去首尾空格点号、避让保留设备名、
/// 超长截断并保留扩展名
fn sanitize_export_file_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let mut cleaned = String::new();
    for ch in base.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            cleaned.push('_');
        } else {
            cleaned.push(ch);
        }
    }
    let mut trimmed = cleaned.trim_matches(|c: char| c == ' ' || c == '.').to_string();
    if trimmed.is_empty() {
        return "file".to_string();
    }
    if is_windows_reserved_name(&trimmed) {
        trimmed.insert(0, '_');
    }
    let max_chars = 120usize;
    if trimmed.chars().count() <= max_chars {
        return trimmed;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if let Some(dot) = trimmed.rfind('.') {
        let ext: String = trimmed[dot..].chars().take(17).collect();
        let ext_len = ext.chars().count();
        let keep = max_chars.saturating_sub(ext_len);
        let head: String = chars.iter().take(keep).copied().collect();
        let head = head.trim_end_matches([' ', '.']);
        if !head.is_empty() {
            return format!("{head}{ext}");
        }
    }
    chars.into_iter().take(max_chars).collect()
}

// ---------------------------------------------------------------------------
// Range 断点续传辅助（纯逻辑，可单测）
// ---------------------------------------------------------------------------

fn range_header(offset: u64) -> String {
    format!("bytes={offset}-")
}

fn parse_content_range(raw: &str) -> Option<ContentRangeInfo> {
    let text = raw.trim();
    let rest = text.strip_prefix("bytes ")?;
    let bytes = rest.as_bytes();
    let mut i: usize = 0;
    let mut start: u64 = 0;
    let mut start_digits: usize = 0;
    while i < bytes.len() && bytes[i] != b'-' {
        if !bytes[i].is_ascii_digit() {
            return None;
        }
        start = start * 10 + (bytes[i] - b'0') as u64;
        start_digits += 1;
        i += 1;
    }
    if start_digits == 0 || i >= bytes.len() {
        return None;
    }
    i += 1;
    let mut end: u64 = 0;
    let mut end_digits: usize = 0;
    while i < bytes.len() && bytes[i] != b'/' {
        if !bytes[i].is_ascii_digit() {
            return None;
        }
        end = end * 10 + (bytes[i] - b'0') as u64;
        end_digits += 1;
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    i += 1;
    let mut total: Option<u64> = None;
    if i < bytes.len() {
        if bytes[i] == b'*' {
            if i + 1 != bytes.len() {
                return None;
            }
        } else {
            let mut total_value: u64 = 0;
            let mut total_digits: usize = 0;
            while i < bytes.len() {
                if !bytes[i].is_ascii_digit() {
                    return None;
                }
                total_value = total_value * 10 + (bytes[i] - b'0') as u64;
                total_digits += 1;
                i += 1;
            }
            if total_digits == 0 {
                return None;
            }
            total = Some(total_value);
        }
    }
    let end_opt = if end_digits > 0 { Some(end) } else { None };
    Some(ContentRangeInfo {
        start,
        end: end_opt,
        total,
    })
}

fn decide_range_action(
    status: u16,
    existing_len: u64,
    content_range: Option<&str>,
    content_length: Option<u64>,
) -> RangeAction {
    if status == 206 {
        // 206 必须带 Content-Range 且起始偏移与本地已下载长度一致，否则无法确认续传位置，重下
        let Some(raw) = content_range else {
            return RangeAction {
                kind: RANGE_ACT_RETRY,
                total: None,
            };
        };
        let Some(info) = parse_content_range(raw) else {
            return RangeAction {
                kind: RANGE_ACT_RETRY,
                total: None,
            };
        };
        if info.start != existing_len {
            return RangeAction {
                kind: RANGE_ACT_RETRY,
                total: None,
            };
        }
        let mut total = info.total;
        if let Some(len) = content_length && total.is_none() {
            total = Some(existing_len.saturating_add(len));
        }
        return RangeAction {
            kind: RANGE_ACT_APPEND,
            total,
        };
    }
    if status == 416 {
        return RangeAction {
            kind: RANGE_ACT_RETRY,
            total: None,
        };
    }
    if (200..=299).contains(&status) {
        if existing_len > 0 {
            return RangeAction {
                kind: RANGE_ACT_RESTART,
                total: content_length,
            };
        }
        return RangeAction {
            kind: RANGE_ACT_APPEND,
            total: content_length,
        };
    }
    RangeAction {
        kind: RANGE_ACT_FAILED,
        total: None,
    }
}

fn within_size_limit(existing: u64, incoming: u64, max_bytes: u64) -> bool {
    existing.saturating_add(incoming) <= max_bytes
}

fn part_file_name(source: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(source.as_bytes());
    format!("{}.part", to_hex(&hasher.finalize()[..]))
}

fn partial_dir(app: &AppHandle) -> Result<PathBuf, String> {
    media_cache_dir(app).map(|dir| dir.join(PARTIAL_DIR_NAME))
}

fn emit_media_progress(app: &AppHandle, key: &str, downloaded: u64, total: Option<u64>) {
    let _ = app.emit(
        MEDIA_PROGRESS_EVENT,
        MediaProgressPayload {
            key: key.to_string(),
            downloaded,
            total,
        },
    );
}

async fn clean_partial(part_path: &Option<PathBuf>) {
    if let Some(path) = part_path {
        let _ = fs::remove_file(path).await;
    }
}

// ---------------------------------------------------------------------------
// 命令实现
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn media_resolve(
    app: AppHandle,
    source: String,
    kind: String,
    max_bytes: Option<u64>,
    allow_file_path: Option<bool>,
    progress_key: Option<String>,
) -> Result<MediaInfo, String> {
    let kind_trim = kind.trim().to_string();
    if !matches!(kind_trim.as_str(), "image" | "record" | "avatar" | "other") {
        return Err("不支持的媒体类型".to_string());
    }
    let mut limit: u64 = MAX_DEFALT_BYTES;
    if let Some(value) = max_bytes {
        if value == 0 {
            return Err("媒体大小上限无效".to_string());
        }
        limit = if value > MAX_READ_BYTES { MAX_READ_BYTES } else { value };
    }
    let progress_key_trimmed: Option<String> = match progress_key {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() { None } else { Some(trimmed) }
        }
        None => None,
    };
    let src = source.trim().to_string();
    if src.is_empty() {
        return Err("不支持的媒体来源".to_string());
    }
    let source_kind = parse_source_kind(&src)?;

    let mut part_path: Option<PathBuf> = None;
    let bytes: Vec<u8> = if source_kind == "base64" {
        base64_decode(&src[9..], limit)?
    } else if source_kind == "http" {
        let (fetched, path) = fetch_http(&app, &src, limit, &progress_key_trimmed).await?;
        part_path = Some(path);
        fetched
    } else if source_kind == "file" {
        if allow_file_path != Some(true) {
            return Err("不允许读取本地文件".to_string());
        }
        let file_path = parse_file_url(&src)?;
        read_local_file(&PathBuf::from(&file_path), limit).await?
    } else {
        return Err("不支持的媒体来源".to_string());
    };

    let head_len = if bytes.len() > 32 { 32 } else { bytes.len() };
    let Some((mime, ext)) = sniffer_mime(&bytes[..head_len]) else {
        clean_partial(&part_path).await;
        return Err("无法识别的媒体格式".to_string());
    };
    if !validate_kind_mime(&kind_trim, mime) {
        clean_partial(&part_path).await;
        return Err("不支持的媒体类型".to_string());
    }
    let ext = if ext.is_empty() { ext_for_mime(mime) } else { ext };

    let mut hasher = Sha256::new();
    hasher.update(&bytes[..]);
    let hash = to_hex(&hasher.finalize()[..]);

    let dir = media_cache_dir(&app)?;
    fs::create_dir_all(&dir)
        .await
        .map_err(|_| "无法创建媒体缓存目录".to_string())?;
    let file_name = format!("{hash}.{ext}");
    let final_path = dir.join(&file_name);
    let path_str = final_path.to_string_lossy().into_owned();
    let size = bytes.len() as u64;
    if !final_path.exists() {
        // 临时文件名带进程内序号：并发解析相同内容时不共享同一个 .tmp
        static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
        let seq = TMP_SEQ.fetch_add(1, Ordering::SeqCst);
        let tmp_path = dir.join(format!("{file_name}.{}-{seq}.tmp", std::process::id()));
        if fs::write(&tmp_path, &bytes[..]).await.is_err() {
            let _ = fs::remove_file(&tmp_path).await;
            return Err("写入媒体缓存失败".to_string());
        }
        if fs::rename(&tmp_path, &final_path).await.is_err() {
            let _ = fs::remove_file(&tmp_path).await;
            // 并发同内容写入时目标可能已由另一请求落位：存在即视为成功
            if !final_path.exists() {
                return Err("写入媒体缓存失败".to_string());
            }
        }
    }
    clean_partial(&part_path).await;

    Ok(MediaInfo {
        status: "resolved".to_string(),
        kind: kind_trim,
        path: path_str,
        mime: mime.to_string(),
        size,
        hash,
    })
}

#[tauri::command]
pub async fn media_read_base64(app: AppHandle, path: String) -> Result<String, String> {
    let cache_dir = media_cache_dir(&app)?;
    let Ok(cache_canon) = std::fs::canonicalize(&cache_dir) else {
        return Err("不在缓存目录内".to_string());
    };
    let path_buf = PathBuf::from(&path);
    let Ok(canon) = std::fs::canonicalize(&path_buf) else {
        return Err("媒体文件不存在".to_string());
    };
    if !canon.starts_with(&cache_canon)
        || canon.to_string_lossy().into_owned() == cache_canon.to_string_lossy().into_owned()
    {
        return Err("不在缓存目录内".to_string());
    }
    let Ok(meta) = fs::metadata(&canon).await else {
        return Err("媒体文件不存在".to_string());
    };
    if meta.is_dir() {
        return Err("不在缓存目录内".to_string());
    }
    if meta.len() > MAX_READ_BYTES {
        return Err("媒体文件超过读取上限".to_string());
    }
    let data = read_local_file(&canon, MAX_READ_BYTES).await?;
    Ok(base64_encode(&data[..]))
}

/// 读取用户拖入的本地文件（绝对路径、常规文件、≤ 上限）：魔数分类 image/record/file，
/// 返回 base64 供前端暂存与发送（图片/音频走 base64:// 内联，其他文件走 file 段）。
const MAX_DROPPED_ALLOWLIST: usize = 256;

fn dropped_allowlist() -> &'static Mutex<VecDeque<PathBuf>> {
    static ALLOWED: OnceLock<Mutex<VecDeque<PathBuf>>> = OnceLock::new();
    ALLOWED.get_or_init(|| Mutex::new(VecDeque::new()))
}

fn normalize_allowlist_path(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// 由窗口原生拖放事件登记用户显式拖入的本地文件路径，限制 `media_read_local_file` 仅可读取白名单路径。
pub fn allow_dropped_paths(paths: &[PathBuf]) {
    let mut guard = dropped_allowlist()
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    for path in paths {
        if !path.is_absolute() {
            continue;
        }
        let normalized = normalize_allowlist_path(path);
        if guard.iter().any(|existing| same_allowlist_path(existing, &normalized)) {
            continue;
        }
        if guard.len() >= MAX_DROPPED_ALLOWLIST {
            guard.pop_front();
        }
        guard.push_back(normalized);
    }
}

fn same_allowlist_path(a: &Path, b: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
    }
    #[cfg(not(target_os = "windows"))]
    {
        a == b
    }
}

fn is_allowed_dropped_path(path: &Path) -> bool {
    let normalized = normalize_allowlist_path(path);
    let guard = dropped_allowlist()
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    guard.iter().any(|existing| same_allowlist_path(existing, &normalized))
}

#[tauri::command]
pub async fn media_read_local_file(
    path: String,
    max_bytes: Option<u64>,
) -> Result<LocalFileInfo, String> {
    let raw = path.trim().to_string();
    if raw.is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    let path_buf = PathBuf::from(&raw);
    if !path_buf.is_absolute() {
        return Err("文件路径必须为绝对路径".to_string());
    }
    let mut limit: u64 = MAX_READ_BYTES;
    if let Some(value) = max_bytes {
        if value == 0 {
            return Err("文件大小上限无效".to_string());
        }
        limit = if value > MAX_READ_BYTES { MAX_READ_BYTES } else { value };
    }
    if !is_allowed_dropped_path(&path_buf) {
        return Err("仅允许读取通过拖放选择的本地文件".to_string());
    }
    let meta = fs::symlink_metadata(&path_buf)
        .await
        .map_err(|_| "本地文件不存在".to_string())?;
    if meta.file_type().is_symlink() {
        return Err("不支持读取符号链接文件".to_string());
    }
    if meta.is_dir() {
        return Err("不能发送文件夹".to_string());
    }
    if !meta.file_type().is_file() {
        return Err("本地路径不是常规文件".to_string());
    }
    if meta.len() == 0 {
        return Err("文件内容为空".to_string());
    }
    if meta.len() > limit {
        return Err("文件体积超过上限".to_string());
    }
    let bytes = read_local_file(&path_buf, limit).await?;
    let head_len = if bytes.len() > 32 { 32 } else { bytes.len() };
    let (kind, mime) = match sniffer_mime(&bytes[..head_len]) {
        Some((mime, _)) if mime.starts_with("image/") => ("image", mime),
        Some((mime, _)) if mime.starts_with("audio/") => ("record", mime),
        _ => ("file", "application/octet-stream"),
    };
    let file_name = path_buf
        .file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "file".to_string());
    Ok(LocalFileInfo {
        kind: kind.to_string(),
        mime: mime.to_string(),
        size: bytes.len() as u64,
        file_name,
        base64: base64_encode(&bytes[..]),
    })
}

/// 拖出保存：把缓存目录内的媒体文件复制为净化后的展示文件名（缓存目录 exports/ 下），
/// 返回绝对路径供系统拖放（Explorer 拖到桌面即按该文件名落盘）。
#[tauri::command]
pub async fn media_export_copy(
    app: AppHandle,
    src_path: String,
    file_name: String,
) -> Result<ExportInfo, String> {
    let cache_dir = media_cache_dir(&app)?;
    let Ok(cache_canon) = std::fs::canonicalize(&cache_dir) else {
        return Err("媒体缓存不存在".to_string());
    };
    let Ok(canon) = std::fs::canonicalize(PathBuf::from(src_path.trim())) else {
        return Err("媒体文件不存在".to_string());
    };
    if !canon.starts_with(&cache_canon)
        || canon.to_string_lossy().into_owned() == cache_canon.to_string_lossy().into_owned()
    {
        return Err("不在缓存目录内".to_string());
    }
    let Ok(meta) = fs::metadata(&canon).await else {
        return Err("媒体文件不存在".to_string());
    };
    if meta.is_dir() || meta.len() > MAX_READ_BYTES {
        return Err("媒体文件不可导出".to_string());
    }
    let safe_name = sanitize_export_file_name(&file_name);
    let export_dir = cache_dir.join(EXPORT_DIR_NAME);
    fs::create_dir_all(&export_dir)
        .await
        .map_err(|_| "无法创建导出目录".to_string())?;
    let dest = export_dir.join(&safe_name);
    fs::copy(&canon, &dest)
        .await
        .map_err(|_| "复制导出文件失败".to_string())?;
    Ok(ExportInfo {
        path: dest.to_string_lossy().into_owned(),
        file_name: safe_name,
    })
}

/// 校验另存为目标路径：非空、绝对路径、带文件名（目录形态不接受）。
fn validate_save_destination(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("保存路径不能为空".to_string());
    }
    if trimmed.ends_with('/') || trimmed.ends_with('\\') {
        return Err("保存路径无效".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("保存路径必须为绝对路径".to_string());
    }
    match path.file_name() {
        Some(name) if !name.is_empty() => {}
        _ => return Err("保存路径无效".to_string()),
    }
    Ok(path)
}

/// 图片另存为：把缓存目录内的媒体文件复制到用户经系统保存对话框选定的绝对目标路径。
/// 源必须位于缓存目录内且非目录；目标父目录必须已存在且不是目录；拒绝覆盖缓存原件。
#[tauri::command]
pub async fn media_save_copy(
    app: AppHandle,
    src_path: String,
    dest_path: String,
) -> Result<ExportInfo, String> {
    let cache_dir = media_cache_dir(&app)?;
    let Ok(cache_canon) = std::fs::canonicalize(&cache_dir) else {
        return Err("媒体缓存不存在".to_string());
    };
    let Ok(canon) = std::fs::canonicalize(PathBuf::from(src_path.trim())) else {
        return Err("媒体文件不存在".to_string());
    };
    if !canon.starts_with(&cache_canon)
        || canon.to_string_lossy().into_owned() == cache_canon.to_string_lossy().into_owned()
    {
        return Err("不在缓存目录内".to_string());
    }
    let Ok(meta) = fs::metadata(&canon).await else {
        return Err("媒体文件不存在".to_string());
    };
    if meta.is_dir() || meta.len() > MAX_READ_BYTES {
        return Err("媒体文件不可导出".to_string());
    }
    let dest = validate_save_destination(&dest_path)?;
    let Some(parent) = dest.parent() else {
        return Err("保存路径无效".to_string());
    };
    let parent_meta = fs::metadata(parent)
        .await
        .map_err(|_| "目标文件夹不存在".to_string())?;
    if !parent_meta.is_dir() {
        return Err("目标文件夹不存在".to_string());
    }
    if let Ok(existing) = fs::metadata(&dest).await
        && existing.is_dir()
    {
        return Err("保存路径不能是文件夹".to_string());
    }
    if let Ok(dest_canon) = std::fs::canonicalize(&dest)
        && dest_canon == canon
    {
        return Err("不能覆盖缓存中的原文件".to_string());
    }
    fs::copy(&canon, &dest)
        .await
        .map_err(|_| "保存文件失败".to_string())?;
    let file_name = dest
        .file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "file".to_string());
    Ok(ExportInfo {
        path: dest.to_string_lossy().into_owned(),
        file_name,
    })
}

#[tauri::command]
pub async fn media_clear_cache(app: AppHandle) -> Result<u64, String> {
    let dir = media_cache_dir(&app)?;
    if !dir.is_dir() {
        return Ok(0);
    }
    let mut entries = fs::read_dir(&dir)
        .await
        .map_err(|_| "读取媒体缓存目录失败".to_string())?;
    let mut count: u64 = 0;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|_| "读取媒体缓存目录失败".to_string())?
    {
        let entry_path = entry.path();
        let is_dir = entry
            .file_type()
            .await
            .map(|kind| kind.is_dir())
            .unwrap_or(false);
        if is_dir {
            let _ = fs::remove_dir_all(entry_path).await;
        } else if fs::remove_file(entry_path).await.is_ok() {
            count += 1;
        }
    }
    let _ = fs::remove_dir_all(&dir).await;
    Ok(count)
}

// ---------------------------------------------------------------------------
// 单测（纯逻辑：base64、嗅探、MIME→ext、来源/路径校验、封顶）
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn hex_bytes(hex: &str) -> Vec<u8> {
        let mut out: Vec<u8> = Vec::new();
        let bytes = hex.as_bytes();
        let mut i: usize = 0;
        while i + 1 < bytes.len() {
            let Some(hi) = hex_digit(bytes[i]) else { break; };
            let Some(lo) = hex_digit(bytes[i + 1]) else { break; };
            out.push((hi << 4) | lo);
            i += 2;
        }
        out
    }

    #[test]
    fn base64_encodes_and_decodes_roundtrip() {
        let input = b"hello media bytes\x00\xff";
        let encoded = base64_encode(input);
        assert_eq!(encoded, "aGVsbG8gbWVkaWEgYnl0ZXMA/w==");
        let decoded = base64_decode(&encoded, 1024).unwrap();
        assert_eq!(&decoded[..], input);
    }

    #[test]
    fn base64_decodes_with_whitespace_and_missing_padding() {
        let decoded = base64_decode("aGVs bG8g\nbWVk aWE=", 1024).unwrap();
        assert_eq!(&decoded[..], b"hello media");
        let missing = base64_decode("aGVsbG8", 1024).unwrap();
        assert_eq!(&missing[..], b"hello");
    }

    #[test]
    fn base64_rejects_invalid_and_oversize() {
        assert!(base64_decode("!!!!", 1024).is_err());
        assert!(base64_decode("a", 1024).is_err());
        assert!(base64_decode("aGVs=bG8=", 1024).is_err());
        assert!(base64_decode("", 1024).is_err());
        let big = base64_encode(&[1_u8; 64]);
        assert!(base64_decode(&big, 16).is_err());
    }

    #[test]
    fn sniffer_detects_image_and_audio_magics() {
        let png = hex_bytes("89504e470d0a1a0a0000000d494844520000");
        assert_eq!(sniffer_mime(&png), Some(("image/png", "png")));
        let jpg = hex_bytes("ffd8ffe000104a46494600");
        assert_eq!(sniffer_mime(&jpg), Some(("image/jpeg", "jpg")));
        let gif = b"GIF89a\x01\x00\x01\x00";
        assert_eq!(sniffer_mime(gif), Some(("image/gif", "gif")));
        let webp = b"RIFF\x20\x00\x00\x00WEBPVP8 ";
        assert_eq!(sniffer_mime(webp), Some(("image/webp", "webp")));
        let avif = b"\x20\x00\x00\x00ftypavifmif1";
        assert_eq!(sniffer_mime(avif), Some(("image/avif", "avif")));
        let wav = b"RIFF\x24\x00\x00\x00WAVEfmt ";
        assert_eq!(sniffer_mime(wav), Some(("audio/wav", "wav")));
        let mp3id3 = b"ID3\x04\x00\x00\x00\x00\x00\x00\x00";
        assert_eq!(sniffer_mime(mp3id3), Some(("audio/mp3", "mp3")));
        let mp3ff = hex_bytes("fffb9064");
        assert_eq!(sniffer_mime(&mp3ff), Some(("audio/mp3", "mp3")));
        let mp3ff3 = hex_bytes("fff39064");
        assert_eq!(sniffer_mime(&mp3ff3), Some(("audio/mp3", "mp3")));
        // ADTS AAC（0xFFF1）不在白名单
        let aac = hex_bytes("fff15080");
        assert_eq!(sniffer_mime(&aac), None);
        let silk = b"#!SILK\x02\x00";
        assert_eq!(sniffer_mime(silk), Some(("audio/silk", "silk")));
        let silk2 = b"\x02#!SILK\x02\x00";
        assert_eq!(sniffer_mime(silk2), Some(("audio/silk", "silk")));
    }

    #[test]
    fn sniffer_rejects_unknown_magic() {
        assert_eq!(sniffer_mime(b"not media at all"), None);
        assert_eq!(sniffer_mime(b"RIFF\x00\x00\x00\x00XXXX"), None);
        assert_eq!(sniffer_mime(b""), None);
    }

    #[test]
    fn mime_ext_mapping_and_kind_whitelist() {
        assert_eq!(ext_for_mime("image/png"), "png");
        assert_eq!(ext_for_mime("image/jpeg"), "jpg");
        assert_eq!(ext_for_mime("audio/silk"), "silk");
        assert_eq!(ext_for_mime("unknown/type"), "bin");
        assert!(validate_kind_mime("image", "image/png"));
        assert!(validate_kind_mime("avatar", "image/avif"));
        assert!(validate_kind_mime("record", "audio/mp3"));
        assert!(!validate_kind_mime("image", "audio/wav"));
        assert!(!validate_kind_mime("record", "image/png"));
        assert!(!validate_kind_mime("other", "text/plain"));
        assert!(validate_kind_mime("other", "audio/wav"));
    }

    #[test]
    fn export_file_name_is_sanitized_and_keeps_extension() {
        assert_eq!(sanitize_export_file_name("a/b\\c:d*e?.png"), "c_d_e_.png");
        assert_eq!(sanitize_export_file_name("  ..  "), "file");
        assert_eq!(sanitize_export_file_name(""), "file");
        assert_eq!(sanitize_export_file_name("报告.pdf"), "报告.pdf");
        assert_eq!(sanitize_export_file_name("CON.png"), "_CON.png");
        assert_eq!(sanitize_export_file_name("com1"), "_com1");
        assert_eq!(sanitize_export_file_name("console.txt"), "console.txt");
        let long = format!("{}.png", "a".repeat(200));
        let name = sanitize_export_file_name(&long);
        assert!(name.ends_with(".png"));
        assert!(name.chars().count() <= 120);
    }

    #[test]
    fn save_destination_requires_absolute_path_and_file_name() {
        assert_eq!(validate_save_destination("").unwrap_err(), "保存路径不能为空");
        assert_eq!(validate_save_destination("   ").unwrap_err(), "保存路径不能为空");
        assert_eq!(validate_save_destination("relative/a.png").unwrap_err(), "保存路径必须为绝对路径");
        let trailing = format!("{}/", std::env::temp_dir().display());
        assert_eq!(validate_save_destination(&trailing).unwrap_err(), "保存路径无效");
        let ok = validate_save_destination(&std::env::temp_dir().join("shot.png").to_string_lossy()).unwrap();
        assert!(ok.is_absolute());
        assert_eq!(ok.file_name().and_then(|n| n.to_str()), Some("shot.png"));
    }

    #[test]
    fn source_kind_rejects_unsupported_prefix() {
        assert_eq!(parse_source_kind("base64://AAAA"), Ok("base64"));
        assert_eq!(parse_source_kind("http://example.com/a.png"), Ok("http"));
        assert_eq!(parse_source_kind("https://example.com/a.png"), Ok("http"));
        assert_eq!(parse_source_kind("file://C:/a.png"), Ok("file"));
        assert!(parse_source_kind("ftp://example.com/a.png").is_err());
        assert!(parse_source_kind("data:image/png;base64,AAAA").is_err());
        assert_eq!(parse_source_kind("ftp://x").unwrap_err().as_str(), "不支持的媒体来源");
    }

    #[test]
    fn file_url_parses_drive_and_percent_escapes() {
        assert_eq!(parse_file_url("file://C:/media/my file.png").unwrap(), "C:/media/my file.png");
        assert_eq!(parse_file_url("file:///C:/media/a.png").unwrap(), "C:/media/a.png");
        assert_eq!(parse_file_url("file://D:/media/a%20b.png").unwrap(), "D:/media/a b.png");
        assert_eq!(percent_decode("a%2Fb").unwrap(), "a/b");
        assert!(parse_file_url("file://relative/a.png").is_err());
        assert!(parse_file_url("file://C:relative.png").is_err());
        assert!(parse_file_url("file://C:/bad%ZZ.png").is_err());
        assert!(parse_file_url("http://example.com/a.png").is_err());
    }

    #[test]
    fn part_file_name_is_stable_and_hides_source() {
        let source = "https://cdn.example.com/api/file/secrit-token-123/pic.png";
        let a = part_file_name(source);
        let b = part_file_name(source);
        let c = part_file_name("https://cdn.example.com/api/file/other-token-456/pic.png");
        assert_eq!(a, b);
        assert!(a != c);
        assert_eq!(a.len(), 64 + 5);
        assert!(a.contains(".part"));
        assert!(!a.contains("secrit"));
        assert!(!a.contains("example.com"));
        assert!(!a.contains("https"));
    }

    #[test]
    fn range_header_is_bytes_offset() {
        assert_eq!(range_header(0), "bytes=0-");
        assert_eq!(range_header(1024), "bytes=1024-");
    }

    #[test]
    fn content_range_parses_start_end_total() {
        let plain = parse_content_range("bytes 0-99/1000").unwrap();
        assert_eq!(plain.start, 0);
        assert_eq!(plain.end, Some(99));
        assert_eq!(plain.total, Some(1000));
        let wildcard = parse_content_range("bytes 1024-2047/*").unwrap();
        assert_eq!(wildcard.start, 1024);
        assert_eq!(wildcard.end, Some(2047));
        assert_eq!(wildcard.total, None);
        let open_end = parse_content_range("bytes 42-/500").unwrap();
        assert_eq!(open_end.start, 42);
        assert_eq!(open_end.end, None);
        assert_eq!(open_end.total, Some(500));
        assert!(parse_content_range("bytes bad").is_none());
        assert!(parse_content_range("bytes x-y/z").is_none());
        assert!(parse_content_range("items 0-1/2").is_none());
    }

    #[test]
    fn range_decisions_cover_200_206_416_and_errors() {
        let restarted = decide_range_action(200, 50, None, Some(100));
        assert_eq!(restarted.kind, RANGE_ACT_RESTART);
        assert_eq!(restarted.total, Some(100));
        let fresh = decide_range_action(200, 0, None, Some(100));
        assert_eq!(fresh.kind, RANGE_ACT_APPEND);
        assert_eq!(fresh.total, Some(100));
        let appending = decide_range_action(206, 50, Some("bytes 50-99/100"), Some(50));
        assert_eq!(appending.kind, RANGE_ACT_APPEND);
        assert_eq!(appending.total, Some(100));
        let without_range_header = decide_range_action(206, 50, None, Some(50));
        assert_eq!(without_range_header.kind, RANGE_ACT_RETRY);
        assert_eq!(without_range_header.total, None);
        let wildcard_total = decide_range_action(206, 50, Some("bytes 50-99/*"), Some(50));
        assert_eq!(wildcard_total.kind, RANGE_ACT_APPEND);
        assert_eq!(wildcard_total.total, Some(100));
        let mismatched = decide_range_action(206, 50, Some("bytes 0-49/100"), Some(50));
        assert_eq!(mismatched.kind, RANGE_ACT_RETRY);
        let malformed = decide_range_action(206, 50, Some("bytes nope"), None);
        assert_eq!(malformed.kind, RANGE_ACT_RETRY);
        let gone = decide_range_action(416, 50, None, None);
        assert_eq!(gone.kind, RANGE_ACT_RETRY);
        let failed = decide_range_action(404, 50, None, None);
        assert_eq!(failed.kind, RANGE_ACT_FAILED);
    }

    #[test]
    fn size_limit_counts_existing_and_incoming() {
        assert!(within_size_limit(0, 100, 100));
        assert!(within_size_limit(40, 60, 100));
        assert!(!within_size_limit(40, 61, 100));
        assert!(!within_size_limit(101, 0, 100));
    }
}
