//! 本地 HTTP 服务运行时状态（端口/运行状态/关停信号；Tauri State 与 HTTP 任务共享）。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use tokio::sync::watch;

use super::types::{LocalServiceInfo, ServiceInfo};

/// 进程级运行时状态。
pub struct ServiceRuntime {
    info: Mutex<LocalServiceInfo>,
    shutdown: Mutex<Option<watch::Sender<bool>>>,
    /// 服务代次：新 serve_on_port 启动即推进，旧任务收尾不得覆盖新任务状态
    epoch: AtomicU64,
}

impl Default for ServiceRuntime {
    fn default() -> Self {
        Self {
            info: Mutex::new(LocalServiceInfo::default()),
            shutdown: Mutex::new(None),
            epoch: AtomicU64::new(0),
        }
    }
}

impl ServiceRuntime {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn info(&self) -> LocalServiceInfo {
        self.info
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn service_info(&self) -> ServiceInfo {
        self.info().service_info()
    }

    pub fn set_info(&self, next: LocalServiceInfo) {
        *self.info.lock().unwrap_or_else(|e| e.into_inner()) = next;
    }

    /// 推进服务代次并返回新代次编号（每次 serve_on_port 启动调用）。
    pub fn next_epoch(&self) -> u64 {
        self.epoch.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// 仅当调用方仍是最新代次时写入运行时状态，防止旧服务收尾覆盖新服务状态。
    pub fn set_info_for(&self, epoch: u64, next: LocalServiceInfo) {
        if self.epoch.load(Ordering::SeqCst) == epoch {
            self.set_info(next);
        }
    }

    pub fn set_shutdown(&self, sender: watch::Sender<bool>) {
        *self.shutdown.lock().unwrap_or_else(|e| e.into_inner()) = Some(sender);
    }

    pub fn request_shutdown(&self) {
        if let Some(sender) = self
            .shutdown
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = sender.send(true);
        }
    }
}
