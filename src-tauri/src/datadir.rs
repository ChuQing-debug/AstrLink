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

/// 指针文件名（存于默认 App 配置目录）
const POINTER_FILE: &str = "data-root.json";
/// 库文件名（与前端 DEFAULT_DB_FILE 保持一致）
const DB_FILE: &str = "astrlink.db";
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

/// 查询当前数据目录（永不硬失败：指针目录不可用时回退默认并带上告警）。
#[tauri::command]
pub async fn data_dir_current(app: AppHandle) -> Result<DataDirInfo, String> {
    let config_dir = default_config_dir(&app)?;

    if let Some(override_path) = read_pointer(&app) {
        let root = PathBuf::from(&override_path);
        // 覆盖目录缺失时尽力补建（可移动磁盘拔出等情况补建失败 → 回退默认）
        match fs::create_dir_all(&root).await {
            Ok(()) => {
                return Ok(make_info(root, false, None, &config_dir));
            }
            Err(err) => {
                return Ok(make_info(
                    config_dir.clone(),
                    true,
                    Some(format!("配置的数据目录不可用（{err}），已回退默认目录")),
                    &config_dir,
                ));
            }
        }
    }

    Ok(make_info(config_dir, true, None, &default_config_dir(&app)?))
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

/// 目标目录黑名单：系统敏感位置（大小写不敏感，含子目录）
fn is_system_dir(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_lowercase();
    let hits = [
        r"c:\windows",
        r"c:\program files",
        r"c:\program files (x86)",
        r"c:\programdata",
    ];
    hits.iter().any(|hit| lower == *hit || lower.starts_with(&format!("{hit}\\")))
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
    if is_system_dir(&candidate) {
        return Err("不能使用系统目录（Windows / Program Files / ProgramData）存放数据".to_string());
    }

    // 目录存在或可建
    fs::create_dir_all(&candidate)
        .await
        .map_err(|err| format!("目录不存在且无法创建（{err}）"))?;

    let current = data_dir_current(app.clone()).await?;
    let current_root = PathBuf::from(&current.root);
    if same_path(&candidate, &current_root) {
        return Err("新目录与当前数据根目录相同".to_string());
    }

    // 可写探针
    let probe = candidate.join(WRITE_PROBE);
    fs::write(&probe, b"probe").await.map_err(|err| format!("目录不可写（{err}）"))?;
    let _ = fs::remove_file(&probe).await;

    // 目标已有库文件（历史备份/他处数据）：连伴生文件一并改名保留，不覆盖不删除
    let target_db = candidate.join(DB_FILE);
    if target_db.exists() {
        rename_existing_db_set(&candidate).await?;
    }

    // 复制迁移（源库可能尚未创建——全新安装未打开过库；此时仅写指针）
    let source_db = current_root.join(DB_FILE);
    if source_db.exists() {
        copy_db_set(&current_root, &candidate).await?;
    }

    // 写指针（临时文件 + 原子改名）
    let pointer = default_config_dir(&app)?.join(POINTER_FILE);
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
    if current.is_default {
        return Err("当前已是默认数据目录".to_string());
    }
    let custom_root = PathBuf::from(&current.root);
    let default_dir = default_config_dir(&app)?;
    fs::create_dir_all(&default_dir)
        .await
        .map_err(|err| format!("默认目录不可用（{err}）"))?;

    // 默认目录残留旧库（上次迁移的备份）：改名保留后复制
    let default_db = default_dir.join(DB_FILE);
    if default_db.exists() {
        rename_existing_db_set(&default_dir).await?;
    }

    let source_db = custom_root.join(DB_FILE);
    if source_db.exists() {
        copy_db_set(&custom_root, &default_dir).await?;
    }

    // 删除指针 → 回默认
    let pointer = default_config_dir(&app)?.join(POINTER_FILE);
    let _ = fs::remove_file(&pointer).await;

    Ok(make_info(default_dir.clone(), true, None, &default_dir))
}

/// 复制库文件三件套（db + -wal + -shm，存在才复制）并校验字节数一致
async fn copy_db_set(from: &Path, to: &Path) -> Result<(), String> {
    let source = from.join(DB_FILE);
    fs::copy(&source, to.join(DB_FILE))
        .await
        .map_err(|err| format!("复制数据库失败（{err}）"))?;
    for suffix in DB_SIDE_SUFFIXES {
        let side = from.join(format!("{DB_FILE}{suffix}"));
        if side.exists() {
            fs::copy(&side, to.join(format!("{DB_FILE}{suffix}")))
                .await
                .map_err(|err| format!("复制数据库伴生文件失败（{err}）"))?;
        }
    }
    // 完整性校验：主库字节数一致（复制后目标必须与源等大且非零）
    let src_len = source.metadata().map(|m| m.len()).unwrap_or(0);
    let dst_len = to
        .join(DB_FILE)
        .metadata()
        .map(|m| m.len())
        .unwrap_or(0);
    if src_len == 0 || src_len != dst_len {
        return Err("数据库复制校验失败（目标与源大小不一致）".to_string());
    }
    Ok(())
}

/// 目标目录已有库文件时整套改名保留（db/-wal/-shm → *.bak-<时间戳>）
async fn rename_existing_db_set(dir: &Path) -> Result<(), String> {
    let suffix = backup_suffix();
    let mut renames: Vec<(PathBuf, PathBuf)> = Vec::new();
    for name in std::iter::once(DB_FILE.to_string()).chain(DB_SIDE_SUFFIXES.iter().map(|s| format!("{DB_FILE}{s}"))) {
        let from = dir.join(&name);
        if from.exists() {
            renames.push((from, dir.join(format!("{name}{suffix}"))));
        }
    }
    for (from, to) in renames {
        fs::rename(&from, &to)
            .await
            .map_err(|err| format!("保留目标目录原有数据失败（{err}）"))?;
    }
    Ok(())
}

/// 路径等价判断（规范化后比较，容忍符号链接/大小写差异）
fn same_path(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let (a, b) = (norm(a), norm(b));
    a == b || a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
}
