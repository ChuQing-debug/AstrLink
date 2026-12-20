//! 媒体 I/O 薄壳（D13：D1 的业务逻辑在 TS，媒体字节读写因 WebView CSP 不放开
//! http/fs 权限而落在 Rust 侧最小命令面）。
//!
//! 职责：
//! - `media_resolve(app, source, kind, max_bytes, allow_file_path)`：三源取字节
//!   （base64:// 手写解码、http(s):// reqwest 流式下载封顶、file:// 仅显式允许时读本地绝对路径），
//!   魔数嗅探 MIME（位图/音频白名单），SHA-256 内容寻址缓存到应用缓存目录
//!   `<app_cache_dir>/astrlink-media/<hash>.<ext>`（原子写 .tmp 后改名），返回完整文件信息；
//! - `media_read_base64(app, path)`：仅允许读缓存目录内文件，base64 编码返回；
//! - `media_clear_cache(app)`：删空缓存目录全部文件并尽量删目录。
//!
//! 安全边界：
//! - 仅接受 base64/http/https/file 前缀（file 须 `allow_file_path == Some(true)`）；
//! - 重定向 ≤ 5 跳且目标仍为 http/https；流式读实时封顶（缺省 10 MiB）；
//! - 错误文案中文且绝不携带 URL/令牌；不打印媒体内容（大串只记长度）。

use std::path::{Path, PathBuf};
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tokio::fs;
use tokio::io::AsyncReadExt;

const USER_AGENT: &str = "AstrLink-Media/1.0 (+https://github.com/ChuQing-debug/AstrLink)";
const MAX_DEFALT_BYTES: u64 = 10 * 1024 * 1024;
const MAX_READ_BYTES: u64 = 10 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const CACHE_DIR_NAME: &str = "astrlink-media";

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
    if head.len() >= 2 && head[0] == 0xff && head[1] == 0xfb {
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

async fn fetch_http(source: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    let Ok(url) = reqwest::Url::parse(source) else {
        return Err("媒体地址格式无效".to_string());
    };
    let schem = url.scheme();
    if schem != "http" && schem != "https" {
        return Err("不支持的媒体来源".to_string());
    }
    let client = http_client()?;
    let response = client
        .get(source)
        .header("Accept", "*/*")
        .send()
        .await
        .map_err(|_| "媒体下载失败".to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("媒体下载失败（HTTP {}）", status.as_u16()));
    }
    if let Some(len) = response.content_length() && len > max_bytes {
        return Err("媒体体积超过上限".to_string());
    }
    let mut stream = response.bytes_stream();
    let mut data: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "媒体下载失败".to_string())?;
        let chunk_len = chunk.len() as u64;
        if data.len() as u64 + chunk_len > max_bytes {
            return Err("媒体体积超过上限".to_string());
        }
        for byte in chunk.into_iter() {
            data.push(byte);
        }
    }
    if data.is_empty() {
        return Err("媒体内容为空".to_string());
    }
    Ok(data)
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
    let src = source.trim().to_string();
    if src.is_empty() {
        return Err("不支持的媒体来源".to_string());
    }
    let source_kind = parse_source_kind(&src)?;

    let bytes: Vec<u8> = if source_kind == "base64" {
        base64_decode(&src[9..], limit)?
    } else if source_kind == "http" {
        fetch_http(&src, limit).await?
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
        return Err("无法识别的媒体格式".to_string());
    };
    if !validate_kind_mime(&kind_trim, mime) {
        return Err("不支持的媒体类型".to_string());
    }
    let ext = if ext.is_empty() { ext_for_mime(mime) } else { ext };

    let mut hasher = Sha256::new();
    hasher.update(&bytes[..]);
    let hash = to_hex(hasher.finalize().as_slice());

    let dir = media_cache_dir(&app)?;
    fs::create_dir_all(&dir)
        .await
        .map_err(|_| "无法创建媒体缓存目录".to_string())?;
    let file_name = format!("{hash}.{ext}");
    let final_path = dir.join(&file_name);
    let path_str = final_path.to_string_lossy().into_owned();
    let size = bytes.len() as u64;
    if !final_path.exists() {
        let tmp_path = dir.join(format!("{file_name}.tmp"));
        if fs::write(&tmp_path, &bytes[..]).await.is_err() {
            let _ = fs::remove_file(&tmp_path).await;
            return Err("写入媒体缓存失败".to_string());
        }
        if fs::rename(&tmp_path, &final_path).await.is_err() {
            let _ = fs::remove_file(&tmp_path).await;
            return Err("写入媒体缓存失败".to_string());
        }
    }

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
}
