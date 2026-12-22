//! 动态流后端模块装配：数据库连接、系统凭据库适配、HTTP 服务与后台旧来源同步启动。
//!
//! 边界（任务书 §4.2/§8/§9）：
//! - 复用当前数据根目录解析（`datadir::resolve_db_file_path`）打开同一个 `astrlink.db`；
//! - 启动时幂等确保 `feed_*` 表存在（与 TS V11 DDL 一致），不依赖前端先打开库；
//! - 旧外部来源只读读取；访问凭据存系统凭据库（不落 SQLite 明文、不进日志）；
//! - 本地 HTTP 服务仅监听 127.0.0.1（默认 18765，端口冲突不崩溃、状态可见）。

pub mod commands;
pub mod http_server;
pub mod legacy_source;
pub mod runtime;
pub mod service;
pub mod store;
pub mod types;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Manager};

use crate::datadir;
use crate::secrets as keyring_store;
use runtime::ServiceRuntime;
use service::DynamicService;
use types::SecretStore;

pub use commands::DynamicState;

/// 系统凭据库适配（Windows Credential Manager / Keychain / Secret Service；与实例 token 同一 keyring service）。
pub struct OsSecretStore;

impl SecretStore for OsSecretStore {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        keyring_store::store_get_account(account)
    }

    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        keyring_store::store_set_account(account, value)
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        keyring_store::store_delete_account(account)
    }
}

/// 解析当前数据根目录（库文件父目录；供 `<data-root>/feed-media/` 媒体存储使用）。
pub fn data_root_for_db(db_path: &std::path::Path) -> PathBuf {
    db_path
        .parent()
        .map(std::path::Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// 应用启动装配（在 Tauri `setup` 中同步调用：打开本地库并注册 State，随后后台启动 HTTP 服务与旧来源同步）。
pub fn startup(app: AppHandle) {
    let db_path = match tauri::async_runtime::block_on(datadir::resolve_db_file_path(&app)) {
        Ok(path) => path,
        Err(_) => match app.path().app_config_dir() {
            Ok(dir) => dir.join("astrlink.db"),
            Err(_) => {
                eprintln!("[dynamic] 无法解析数据目录，动态流后端未启动");
                return;
            }
        },
    };
    let pool = match tauri::async_runtime::block_on(store::open_pool(&db_path)) {
        Ok(pool) => pool,
        Err(_) => {
            eprintln!("[dynamic] 无法打开动态流数据库，动态流后端未启动");
            return;
        }
    };
    if tauri::async_runtime::block_on(service::init_schema(&pool)).is_err() {
        eprintln!("[dynamic] 初始化动态流数据表失败，动态流后端未启动");
        return;
    }
    let data_root = data_root_for_db(&db_path);
    let service = DynamicService::new(pool, Arc::new(OsSecretStore), data_root);
    let runtime = Arc::new(ServiceRuntime::new());
    app.manage(DynamicState {
        service: service.clone(),
        runtime: runtime.clone(),
    });
    // 后台启动 HTTP 服务（端口读取 app_settings；冲突时写入 runtime 状态不崩溃）
    let http_runtime = runtime.clone();
    let http_service = service.clone();
    tauri::async_runtime::spawn(async move {
        http_server::start_configured(http_service, http_runtime).await;
    });
    // 后台旧外部来源同步（启动后一次 + 周期刷新；失败不影响本地动态流）
    let sync_service = service;
    let sync_runtime = runtime;
    tauri::async_runtime::spawn(async move {
        http_server::legacy_sync_loop(sync_service, sync_runtime).await;
    });
}

#[cfg(test)]
mod tests;
