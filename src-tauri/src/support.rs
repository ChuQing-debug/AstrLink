//! 反馈渠道（2026-12-14 用户指定）：设置「关于」里的反馈群入口。
//!
//! 设计：入群链接固定在后端常量里，命令**不接受前端传入的 URL** —— 前端只负责触发，
//! 因此无需放宽 opener 插件的能力作用域（该作用域目前只允许 GitHub Releases 域名），
//! 也不会把「打开任意链接」暴露给 WebView。

use tauri_plugin_opener::OpenerExt;

/// 反馈群入群分享链接（QQ 群 1097711732；用户 2026-12-14 指定）
pub const SUPPORT_GROUP_URL: &str = r#"https://qun.qq.com/universal-share/share?ac=1&authKey=G%2Fh7hjYjs5vCvUGCXaO2RHaKOB%2BKw0dv9YPw2xOmhknQxZTAOyQB%2BMfPapgKgFSx&busi_data=eyJncm91cENvZGUiOiIxMDk3NzExNzMyIiwidG9rZW4iOiJ4Y2dXRmRPazVSK29TYU0zcU5rWkNaR0VsMXQ2RUZVS3MzRFExRzlFcE1mVW1lcHBoaDYrVm5rZDJjdktuOEVRIiwidWluIjoiMzI1Nzg5NzMyNSJ9&data=-qev1GgQ3voS4qclU_1QZgIZSSlCNPf1nbbFf9Cm2fPu0eF-ommLUt6CYPBZpudbLRJtuxnAJUSFrCmV1BHhIw&svctype=4&tempid=h5_group_info"#;

/// 用系统默认浏览器打开反馈群入群链接（失败时返回错误文案，前端 toast 提示）
#[tauri::command]
pub fn open_support_group(app: tauri::AppHandle) -> Result<(), String> {
    app.opener()
        .open_url(SUPPORT_GROUP_URL, None::<&str>)
        .map_err(|err| err.to_string())
}
