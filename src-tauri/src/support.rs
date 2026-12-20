//! 反馈渠道：设置「关于」里的反馈入口。
//!
//! 设计：链接固定在后端常量里，命令**不接受前端传入的 URL** —— 前端只负责触发，
//! 因此无需把「打开任意链接」暴露给 WebView（opener 能力作用域仍为仓库 Releases / Issues 白名单）。
//! 为避免在公开仓库与客户端二进制中泄露维护者个人 QQ 号（uin）或分享令牌（authKey/token），
//! 此处不再硬编码含个人参数的入群分享链接，仅指向公开仓库 Issues 页面。

use tauri_plugin_opener::OpenerExt;

/// 公开反馈页面（不携带任何个人身份参数或分享凭据）
pub const SUPPORT_PAGE_URL: &str = "https://github.com/ChuQing-debug/AstrLink/issues";

/// 用系统默认浏览器打开公开反馈页面（失败时返回错误文案，前端 toast 提示）
#[tauri::command]
pub fn open_support_group(app: tauri::AppHandle) -> Result<(), String> {
    app.opener()
        .open_url(SUPPORT_PAGE_URL, None::<&str>)
        .map_err(|err| err.to_string())
}
