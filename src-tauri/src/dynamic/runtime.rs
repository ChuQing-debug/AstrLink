//! 本地 HTTP 服务运行时状态（端口/运行状态/关停信号；Tauri State 与 HTTP 任务共享）。

use std::sync::Mutex;

use tokio::sync::watch;

use super::types::{LocalServiceInfo, ServiceInfo};

/// 进程级运行时状态。
pub struct ServiceRuntime {
    info: Mutex<LocalServiceInfo>,
    shutdown: Mutex<Option<watch::Sender<bool>>>,
}

impl Default for ServiceRuntime {
    fn default() -> Self {
        Self {
            info: Mutex::new(LocalServiceInfo::default()),
            shutdown: Mutex::new(None),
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
