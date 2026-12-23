//! 数据根目录管理（0.5.7）：支持把 `astrlink.db`（+wal/shm）整体迁移到用户指定目录。
//!
//! 指针文件 `data-root.json` 恒存于默认 App 配置目录（否则「改路径」自身也会被一起搬走，
//! 形成鸡生蛋问题）：
//! - 无指针 → 库落默认目录，行为与历史版本完全一致；
//! - 有指针 → 前端 db.ts 以 `sqlite:<绝对路径>` 打开（plugin-sql 的 path_mapper 用
//!   `PathBuf::push`，绝对路径会整体替换基础路径，2.6.0 源码已验证）。
//!
//! 迁移语义（用户 2026-12-14 拍板）：**复制不移动** + **改完由前端自动重启**。
//! 旧目录数据原样保留作备份；目标目录若已有 `astrlink.db`（如历史备份），先改名为
//! `astrlink.db.bak-<时间戳>` 再复制，任何路径都不丢数据。
//!
//! 错误处理：命令返回 `Err(String)`（中文文案，前端 toast 直接展示）；本模块不做任何
//! 破坏性删除——备份文件与旧目录数据均不自动清理。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use tauri::Manager;
use tokio::fs;
use tokio::io::AsyncReadExt;

/// 指针文件名（存于默认 App 配置目录）
const POINTER_FILE: &str = "data-root.json";
/// 库文件名（与前端 DEFAULT_DB_FILE 保持一致）
const DB_FILE: &str = "astrlink.db";
/// 回退库文件名（指针指向的目录不可用时前端按 unavailable 打开的独立库；
/// 与 src/services/adapters/tauri/datadir.ts 的 FALLBACK_DB_FILE 保持一致）
const FALLBACK_DB_FILE: &str = "astrlink-fallback.db";
/// 库伴生文件后缀（WAL 模式）
const DB_SIDE_SUFFIXES: [&str; 2] = ["-wal", "-shm"];
/// 写入探针文件名（校验目标目录可写）
const WRITE_PROBE: &str = ".astrlink-write-probe";

/// 数据目录信息（前端展示与 db.ts 打开路径共用）
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DataDirInfo {
    /// 当前数据根目录（绝对路径）
    pub root: String,
    /// 是否默认目录（未自定义）
    pub is_default: bool,
    /// 库文件完整路径（前端拼 `sqlite:` 直接打开）
    pub db_file: String,
    /// 默认 App 配置目录（恢复默认时的目标；展示用）
    pub default_root: String,
    /// 指针目录不可用时的回退说明（回退默认目录，非空即告警）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<String>,
}

/// 指针文件结构（version 预留后续升级）
#[derive(Serialize, Deserialize, Debug)]
struct DataRootFile {
    version: u32,
    path: String,
}

/// 默认 App 配置目录（历史上库文件所在处）
fn default_config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|_| "无法定位应用配置目录".to_string())
}

/// 读取指针文件（不存在/损坏一律视为「未自定义」）
fn read_pointer(app: &AppHandle) -> Option<String> {
    let file = default_config_dir(app).ok()?.join(POINTER_FILE);
    let raw = std::fs::read_to_string(file).ok()?;
    let parsed: DataRootFile = serde_json::from_str(&raw).ok()?;
    let path = parsed.path.trim().to_string();
    if path.is_empty() {
        None
    } else {
        Some(path)
    }
}

/// 组装目录信息（root 为已存在的覆盖目录时 is_default=false）
fn make_info(root: PathBuf, is_default: bool, unavailable: Option<String>, default_root: &Path) -> DataDirInfo {
    let db_file = root.join(DB_FILE);
    DataDirInfo {
        root: root.to_string_lossy().into_owned(),
        is_default,
        db_file: db_file.to_string_lossy().into_owned(),
        default_root: default_root.to_string_lossy().into_owned(),
        unavailable,
    }
}

/// 查询当前数据目录（永不硬失败：指针目录不可用时回退默认并带上告警；
/// 回退期前端按 unavailable 使用独立回退库，不打开默认目录旧 astrlink.db 备份）。
#[tauri::command]
pub async fn data_dir_current(app: AppHandle) -> Result<DataDirInfo, String> {
    let config_dir = default_config_dir(&app)?;

    if let Some(override_path) = read_pointer(&app) {
        let root = PathBuf::from(&override_path);
        // 指针指向默认配置目录本身等同默认目录（避免“恢复默认”时把唯一库改名为 .bak）
        if same_path(&root, &config_dir) {
            let default_root = default_config_dir(&app)?;
            return Ok(make_info(config_dir, true, None, &default_root));
        }
        // 不对缺失的自定义目录自动 create_dir_all：若用户移动了目录或外置盘断开，
        // 静默补建会生成空数据库并误导用户以为数据丢失。
        match fs::metadata(&root).await {
            Ok(meta) if meta.is_dir() => {
                return Ok(make_info(root, false, None, &config_dir));
            }
            Ok(_) => {
                return Ok(make_info(
                    config_dir.clone(),
                    true,
                    Some("配置的数据目录不是有效文件夹，已回退默认目录（使用独立回退库，原目录恢复后重启即可回到原数据）".to_string()),
                    &config_dir,
                ));
            }
            Err(err) => {
                return Ok(make_info(
                    config_dir.clone(),
                    true,
                    Some(format!("配置的数据目录不存在或不可用（{err}），已回退默认目录（使用独立回退库，原目录恢复后重启即可回到原数据）")),
                    &config_dir,
                ));
            }
        }
    }

    Ok(make_info(config_dir, true, None, &default_config_dir(&app)?))
}

/// 解析当前生效的数据库文件绝对路径（与前端 plugin-sql 加载路径同源，供 Rust 动态后端共用同一库）：
/// - 无指针/指针损坏 → `<默认配置目录>/astrlink.db`；
/// - 有指针且目标目录可用 → `<自定义目录>/astrlink.db`；
/// - 有指针但目标目录不可用（回退态）→ `<默认配置目录>/astrlink-fallback.db`
///   （对齐前端 `resolveDbLoadPath` 的独立回退库，不碰旧默认库备份）。
pub async fn resolve_db_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let default_dir = default_config_dir(app)?;
    let pointer = read_pointer(app);
    let custom_ok = if pointer.is_some() {
        let root = PathBuf::from(pointer.as_deref().unwrap_or_default());
        matches!(fs::metadata(&root).await, Ok(meta) if meta.is_dir())
    } else {
        false
    };
    Ok(resolve_db_file_path_parts(&default_dir, pointer.as_deref(), custom_ok))
}

/// 纯函数版库路径解析（供单元测试；语义与 `resolve_db_file_path` 完全一致）
fn resolve_db_file_path_parts(default_dir: &Path, pointer: Option<&str>, custom_ok: bool) -> PathBuf {
    match pointer {
        Some(path) if custom_ok => PathBuf::from(path).join(DB_FILE),
        Some(_) => default_dir.join(FALLBACK_DB_FILE),
        None => default_dir.join(DB_FILE),
    }
}

/// 生成备份文件名后缀（astrlink.db → astrlink.db.bak-20261214-070000）
fn backup_suffix() -> String {
    let now = chrono_like_timestamp();
    format!(".bak-{now}")
}

/// UTC 时间戳 YYYYMMDD-HHMMSS（不为备份命名引入 chrono 依赖；仅用于区分新旧备份，无时区语义）
fn chrono_like_timestamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (y, m, d) = civil_from_days(days as i64);
    format!("{y:04}{m:02}{d:02}-{:02}{:02}{:02}", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// 天数 → 公历年月日（Howard Hinnant 算法）
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 规范化路径文本用于安全检查（统一分隔符、去除 \\?\ 前缀、折叠 . 与 ..）
fn normalize_lexical(path: &Path) -> String {
    let mut raw = path.to_string_lossy().replace('/', "\\");
    if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
        raw = format!(r"\\{stripped}");
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        raw = stripped.to_string();
    }
    let has_drive = raw.len() >= 2 && raw.as_bytes()[0].is_ascii_alphabetic() && raw.as_bytes()[1] == b':';
    let leading_sep = raw.starts_with('\\');
    let mut prefix = String::new();
    let rest = if has_drive {
        prefix = raw[..2].to_ascii_lowercase();
        raw[2..].trim_start_matches('\\')
    } else if leading_sep {
        prefix = "\\".to_string();
        raw.trim_start_matches('\\')
    } else {
        raw.as_str()
    };

    let mut stack: Vec<String> = Vec::new();
    for seg in rest.split('\\') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            stack.pop();
        } else {
            stack.push(seg.to_ascii_lowercase());
        }
    }
    if has_drive {
        if stack.is_empty() {
            format!("{prefix}\\")
        } else {
            format!("{prefix}\\{}", stack.join("\\"))
        }
    } else if leading_sep {
        format!("/{}", stack.join("/"))
    } else {
        stack.join("\\")
    }
}

/// 解析目标路径用于比较（若目录尚未创建，则对其最近已存在父目录 canonicalize 后拼回尾部）
fn resolve_for_compare(path: &Path) -> String {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return normalize_lexical(&canon);
    }
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = path;
    while let Some(name) = cursor.file_name() {
        tail.push(name.to_os_string());
        if let Some(parent) = cursor.parent() {
            if let Ok(canon) = std::fs::canonicalize(parent) {
                let mut combined = canon;
                for part in tail.into_iter().rev() {
                    combined.push(part);
                }
                return normalize_lexical(&combined);
            }
            cursor = parent;
        } else {
            break;
        }
    }
    normalize_lexical(path)
}

/// 判断两路径是否互为父子嵌套（不含完全相同）
fn is_nested_path(a: &Path, b: &Path) -> bool {
    let a = resolve_for_compare(a);
    let b = resolve_for_compare(b);
    let sep_a = if a.starts_with('/') { '/' } else { '\\' };
    let sep_b = if b.starts_with('/') { '/' } else { '\\' };
    let a_child_of_b = a != b && a.starts_with(&format!("{b}{sep_b}"));
    let b_child_of_a = a != b && b.starts_with(&format!("{a}{sep_a}"));
    a_child_of_b || b_child_of_a
}

/// 目标目录黑名单：系统敏感位置（抵御斜杠、\\?\ 前缀、.. 跳转与非 C 盘系统目录）。
/// 同时用 canonicalize 后与词法规范形式判定：Windows 上 `/etc/x` 的父级 `/` 会被
/// canonicalize 成当前盘根，只看 canonicalize 会漏掉 Unix 规则。
fn is_system_dir(path: &Path) -> bool {
    let win_hits = ["windows", "program files", "program files (x86)", "programdata"];
    let unix_hits = ["/etc", "/usr", "/bin", "/sbin", "/lib", "/var", "/proc", "/sys", "/dev", "/system"];

    let probes: Vec<String> = vec![resolve_for_compare(path), normalize_lexical(path)];

    for probe in probes {
        // Windows: 任意盘符的系统目录（如 c:\windows / d:\program files）
        if probe.len() >= 3 && probe.as_bytes()[0].is_ascii_alphabetic() && &probe[1..3] == ":\\" {
            let rest = &probe[3..];
            if win_hits.iter().any(|hit| rest == *hit || rest.starts_with(&format!("{hit}\\"))) {
                return true;
            }
        }
        // Unix: 系统根目录
        if unix_hits.iter().any(|hit| probe == *hit || probe.starts_with(&format!("{hit}/"))) {
            return true;
        }
    }
    false
}

/// 校验 SQLite 主库文件头（至少 16 字节时匹配 "SQLite format 3\0"）
fn is_valid_sqlite_header(bytes: &[u8]) -> bool {
    const SQLITE_MAGIC: &[u8] = b"SQLite format 3\0";
    bytes.len() >= SQLITE_MAGIC.len() && &bytes[..SQLITE_MAGIC.len()] == SQLITE_MAGIC
}

/// 只读前 16 字节校验 SQLite 主库魔数（不把整库读入内存；短于 16 字节判失败）
async fn has_valid_sqlite_header(path: &Path) -> bool {
    let mut file = match fs::File::open(path).await {
        Ok(file) => file,
        Err(_) => return false,
    };
    let mut head = [0_u8; 16];
    let mut got = 0;
    while got < 16 {
        let read = match file.read(&mut head[got..]).await {
            Ok(n) => n,
            Err(_) => return false,
        };
        if read == 0 {
            break;
        }
        got += read;
    }
    is_valid_sqlite_header(&head[..got])
}

/// 判断路径自身是否为符号链接 / 重解析点
fn is_symlink_path(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_symlink())
        .unwrap_or(false)
}

/// 迁移源库文件名：回退态下当前生效的是默认配置目录里的独立回退库
/// （不得拿同目录里迁移前留下的旧 astrlink.db 备份冒充当前数据）
fn migration_source_db(fallback: bool) -> &'static str {
    if fallback { FALLBACK_DB_FILE } else { DB_FILE }
}

/// 应用目录变更（复制迁移 + 写指针）。调用前**必须**已关闭前端数据库连接（WAL 一致性）。
#[tauri::command]
pub async fn data_dir_change(app: AppHandle, new_root: String) -> Result<DataDirInfo, String> {
    let candidate = new_root.trim().to_string();
    if candidate.is_empty() {
        return Err("目录路径不能为空".to_string());
    }
    let candidate = PathBuf::from(&candidate);
    if !candidate.is_absolute() {
        return Err("目录路径必须是绝对路径".to_string());
    }
    // 磁盘根目录（如 D:\）：Parent 为 None 时拒绝，提示建子目录
    if candidate.parent().is_none() {
        return Err("不能直接使用磁盘根目录，请新建一个子目录存放数据".to_string());
    }
    if is_symlink_path(&candidate) {
        return Err("不能使用符号链接或目录联接作为数据根目录".to_string());
    }
    if is_system_dir(&candidate) {
        return Err("不能使用系统目录（Windows / Program Files / ProgramData）存放数据".to_string());
    }

    // 先做路径关系校验，再创建目标目录（避免校验失败时留下空目录副作用）
    let current = data_dir_current(app.clone()).await?;
    // 默认配置目录只通过「恢复默认路径」进入；直接把默认目录设为自定义根会导致
    // 指针与默认目录重合（后续恢复默认会误删/误改名唯一数据库）。
    let config_dir = default_config_dir(&app)?;
    if same_path(&candidate, &config_dir) {
        return Err("不能将默认配置目录直接设为数据根目录；如需回到默认路径请使用「恢复默认路径」".to_string());
    }
    // 回退态（指针在、目标目录不可用）：当前生效库是独立回退库，迁移源取它
    let fallback = current.unavailable.is_some();
    let from_db = migration_source_db(fallback);
    let current_root = PathBuf::from(&current.root);
    if same_path(&candidate, &current_root) {
        return Err("新目录与当前数据根目录相同".to_string());
    }
    if is_nested_path(&candidate, &current_root) {
        return Err("不能将新目录设为当前数据根目录的子目录或父目录".to_string());
    }

    // 目录存在或可建
    fs::create_dir_all(&candidate)
        .await
        .map_err(|err| format!("目录不存在且无法创建（{err}）"))?;

    // 可写探针
    let probe = candidate.join(WRITE_PROBE);
    fs::write(&probe, b"probe").await.map_err(|err| format!("目录不可写（{err}）"))?;
    let _ = fs::remove_file(&probe).await;

    // 目标已有库文件（历史备份/他处数据）：连伴生文件一并改名保留，失败时回滚。
    // 回退态例外：目标已有 astrlink.db 时拒绝——用户可能刚把原磁盘插回并重选了原目录，
    // 此时把该库改名成 .bak 再用回退库顶替会让真实数据看起来丢失。
    let target_db = candidate.join(DB_FILE);
    if fallback && target_db.exists() {
        return Err("目标目录已有 astrlink.db：当前处于回退状态（原数据目录不可用）。请先恢复原数据目录并重启，或选择空目录存放数据".to_string());
    }
    // 复制迁移（暂存文件 → 校验三件套与文件头 → 原子落位；失败则回滚备份）
    // 源库不存在（全新安装尚无库）时不改名目标已有库：保留目标数据作为新数据根。
    let source_db = current_root.join(from_db);
    let source_exists = source_db.exists();
    let backups = if source_exists && target_db.exists() {
        rename_existing_db_set(&candidate).await?
    } else {
        Vec::new()
    };
    if source_exists {
        if let Err(err) = copy_db_set(&current_root, from_db, &candidate).await {
            rollback_db_renames(&backups).await;
            return Err(err);
        }
        if let Err(err) = copy_feed_media_dir(&current_root, &candidate).await {
            rollback_db_renames(&backups).await;
            return Err(err);
        }
    }

    // 写指针（确保默认配置目录存在 → 临时文件 + 原子改名）
    fs::create_dir_all(&config_dir)
        .await
        .map_err(|err| format!("无法准备应用配置目录（{err}）"))?;
    let pointer = config_dir.join(POINTER_FILE);
    let pointer_tmp = pointer.with_extension("json.tmp");
    let payload = serde_json::to_string(&DataRootFile {
        version: 1,
        path: candidate.to_string_lossy().into_owned(),
    })
    .map_err(|err| format!("指针序列化失败（{err}）"))?;
    fs::write(&pointer_tmp, payload.as_bytes())
        .await
        .map_err(|err| format!("写入数据目录配置失败（{err}）"))?;
    fs::rename(&pointer_tmp, &pointer)
        .await
        .map_err(|err| format!("更新数据目录配置失败（{err}）"))?;

    Ok(make_info(candidate, false, None, &default_config_dir(&app)?))
}

/// 恢复默认目录：把当前自定义目录的数据复制回默认目录，并删除指针。
#[tauri::command]
pub async fn data_dir_reset(app: AppHandle) -> Result<DataDirInfo, String> {
    let current = data_dir_current(app.clone()).await?;
    // 回退态（指针在、目标目录不可用）也允许「恢复默认」：把回退库转正为默认库并删指针，
    // 给回退期一条安全出口（否则告警页上没有回到默认数据的路）
    let fallback = current.unavailable.is_some();
    if current.is_default && !fallback {
        return Err("当前已是默认数据目录".to_string());
    }
    let custom_root = PathBuf::from(&current.root);
    let default_dir = default_config_dir(&app)?;
    if same_path(&custom_root, &default_dir) {
        return Err("当前数据目录已是默认目录".to_string());
    }
    fs::create_dir_all(&default_dir)
        .await
        .map_err(|err| format!("默认目录不可用（{err}）"))?;

    // 仅当源库存在时才备份默认目录残留旧库；源缺失时不动默认库，
    // 避免把唯一数据库改名成 .bak 后以空库启动。
    let from_db = migration_source_db(fallback);
    let source_db = custom_root.join(from_db);
    let source_exists = source_db.exists();
    let default_db = default_dir.join(DB_FILE);
    let backups = if source_exists && default_db.exists() {
        rename_existing_db_set(&default_dir).await?
    } else {
        Vec::new()
    };

    if source_exists {
        if let Err(err) = copy_db_set(&custom_root, from_db, &default_dir).await {
            rollback_db_renames(&backups).await;
            return Err(err);
        }
    }
    if let Err(err) = copy_feed_media_dir(&custom_root, &default_dir).await {
        rollback_db_renames(&backups).await;
        return Err(err);
    }

    // 删除指针 → 回默认（显式检查删除结果，仅忽略 NotFound）
    let pointer = default_config_dir(&app)?.join(POINTER_FILE);
    match fs::remove_file(&pointer).await {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(format!("删除数据目录指针失败（{err}）")),
    }

    Ok(make_info(default_dir.clone(), true, None, &default_dir))
}

/// 递归复制目录内容（仅常规文件/目录；符号链接跳过）。
fn copy_dir_recursive(from: &Path, to: &Path) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|err| format!("无法创建动态媒体目录（{err}）"))?;
    let entries = std::fs::read_dir(from).map_err(|err| format!("读取动态媒体目录失败（{err}）"))?;
    for entry in entries {
        let entry = entry.map_err(|err| format!("读取动态媒体目录失败（{err}）"))?;
        let file_type = entry.file_type().map_err(|err| format!("读取动态媒体文件信息失败（{err}）"))?;
        if file_type.is_symlink() {
            continue;
        }
        let src = entry.path();
        let dst = to.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&src, &dst)?;
        } else if file_type.is_file() {
            std::fs::copy(&src, &dst).map_err(|err| format!("复制动态媒体文件失败（{err}）"))?;
        }
    }
    Ok(())
}

/// 复制迁移动态媒体目录（`<数据根>/feed-media/`）；源目录不存在视为无媒体，直接成功。
async fn copy_feed_media_dir(from_root: &Path, to_root: &Path) -> Result<(), String> {
    let from = from_root.join("feed-media");
    if !from.is_dir() {
        return Ok(());
    }
    let to = to_root.join("feed-media");
    copy_dir_recursive(&from, &to)
}

/// 复制库三件套（源名 from_db 及其伴生 → 目标 astrlink.db 及其伴生；先落暂存名 →
/// 校验大小与 SQLite 文件头 → 再重命名落位）。回退态 from_db 为 astrlink-fallback.db。
async fn copy_db_set(from: &Path, from_db: &str, to: &Path) -> Result<(), String> {
    let mut staged: Vec<(PathBuf, PathBuf, String)> = Vec::new();
    // (源名, 目标名) 成对：主库与伴生各自映射（回退库 → astrlink.db）
    let pairs: Vec<(String, String)> = std::iter::once((from_db.to_string(), DB_FILE.to_string()))
        .chain(DB_SIDE_SUFFIXES.iter().map(|s| (format!("{from_db}{s}"), format!("{DB_FILE}{s}"))))
        .collect();

    for (src_name, dst_name) in pairs {
        let src = from.join(&src_name);
        if dst_name != DB_FILE && !src.exists() {
            continue;
        }
        let tmp = to.join(format!("{dst_name}.migrating-tmp"));
        let dst = to.join(&dst_name);
        if let Err(err) = fs::copy(&src, &tmp).await {
            for (t, _, _) in &staged {
                let _ = fs::remove_file(t).await;
            }
            let _ = fs::remove_file(&tmp).await;
            return Err(format!("复制数据库文件失败（{src_name}: {err}）"));
        }
        let src_len = src.metadata().map(|m| m.len()).unwrap_or(0);
        let tmp_len = tmp.metadata().map(|m| m.len()).unwrap_or(0);
        if (dst_name == DB_FILE && src_len == 0) || src_len != tmp_len {
            for (t, _, _) in &staged {
                let _ = fs::remove_file(t).await;
            }
            let _ = fs::remove_file(&tmp).await;
            return Err(format!("数据库复制校验失败（{src_name} 大小不一致）"));
        }
        if dst_name == DB_FILE && !has_valid_sqlite_header(&tmp).await {
            for (t, _, _) in &staged {
                let _ = fs::remove_file(t).await;
            }
            let _ = fs::remove_file(&tmp).await;
            return Err("数据库复制校验失败（目标文件不是有效的 SQLite 库）".to_string());
        }
        staged.push((tmp, dst, dst_name));
    }

    let mut committed: Vec<PathBuf> = Vec::new();
    for (tmp, dst, name) in staged {
        if let Err(err) = fs::rename(&tmp, &dst).await {
            let _ = fs::remove_file(&tmp).await;
            for path in committed {
                let _ = fs::remove_file(path).await;
            }
            return Err(format!("写入目标数据库文件失败（{name}: {err}）"));
        }
        committed.push(dst);
    }
    Ok(())
}

/// 目标目录已有库文件时整套改名保留（db/-wal/-shm → *.bak-<时间戳>），返回备份映射以便回滚
async fn rename_existing_db_set(dir: &Path) -> Result<Vec<(PathBuf, PathBuf)>, String> {
    let suffix = backup_suffix();
    let mut renames: Vec<(PathBuf, PathBuf)> = Vec::new();
    for name in std::iter::once(DB_FILE.to_string()).chain(DB_SIDE_SUFFIXES.iter().map(|s| format!("{DB_FILE}{s}"))) {
        let from = dir.join(&name);
        if from.exists() {
            renames.push((from, dir.join(format!("{name}{suffix}"))));
        }
    }
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (from, to) in renames {
        if let Err(err) = fs::rename(&from, &to).await {
            rollback_db_renames(&done).await;
            return Err(format!("保留目标目录原有数据失败（{err}）"));
        }
        done.push((from, to));
    }
    Ok(done)
}

/// 回滚目标目录的 .bak-* 改名（复制失败时尽力恢复现场）
async fn rollback_db_renames(backups: &[(PathBuf, PathBuf)]) {
    for (orig, backup) in backups.iter().rev() {
        if backup.exists() {
            let _ = fs::rename(backup, orig).await;
        }
    }
}

/// 路径等价判断（规范化后比较，容忍符号链接/大小写差异）
fn same_path(a: &Path, b: &Path) -> bool {
    resolve_for_compare(a) == resolve_for_compare(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_dir_blocks_bypass_variants() {
        assert!(is_system_dir(Path::new(r"C:\Windows")));
        assert!(is_system_dir(Path::new(r"C:/Windows/System32")));
        assert!(is_system_dir(Path::new(r"\\?\C:\Windows")));
        assert!(is_system_dir(Path::new(r"D:\Program Files\AstrLink")));
        assert!(is_system_dir(Path::new(r"C:\Users\..\Windows")));
        assert!(!is_system_dir(Path::new(r"D:\AstrLinkData")));
        assert!(is_system_dir(Path::new("/etc/astrlink")));
    }

    #[test]
    fn nested_path_detection() {
        assert!(is_nested_path(Path::new(r"D:\Data\sub"), Path::new(r"D:\Data")));
        assert!(is_nested_path(Path::new(r"D:\Data"), Path::new(r"D:\Data\sub")));
        assert!(!is_nested_path(Path::new(r"D:\Data"), Path::new(r"D:\Data")));
        assert!(!is_nested_path(Path::new(r"D:\Data2"), Path::new(r"D:\Data")));
    }

    #[test]
    fn sqlite_header_check() {
        assert!(is_valid_sqlite_header(b"SQLite format 3\0extra"));
        assert!(!is_valid_sqlite_header(b"not a sqlite db!!"));
        assert!(!is_valid_sqlite_header(b"short"));
    }

    #[test]
    fn db_file_path_resolution_matches_frontend() {
        let default_dir = Path::new(r"C:\Users\demo\AppData\Roaming\com.astrlink.desktop");
        assert_eq!(
            resolve_db_file_path_parts(default_dir, None, false),
            default_dir.join("astrlink.db")
        );
        assert_eq!(
            resolve_db_file_path_parts(default_dir, Some(r"D:\AstrLinkData"), true),
            PathBuf::from(r"D:\AstrLinkData").join("astrlink.db")
        );
        assert_eq!(
            resolve_db_file_path_parts(default_dir, Some(r"D:\AstrLinkData"), false),
            default_dir.join("astrlink-fallback.db")
        );
    }

    #[test]
    fn fallback_migration_source() {
        assert!(migration_source_db(false) == DB_FILE);
        assert!(migration_source_db(true) == FALLBACK_DB_FILE);
        assert!(migration_source_db(true) == "astrlink-fallback.db");
    }
}
