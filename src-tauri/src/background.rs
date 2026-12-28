//! 后台运行与系统托盘（仅 Windows 启用托盘/系统通知能力；其他平台为安全空实现）。
//!
//! 行为契约（设置 → 通用 → 允许后台运行，默认关闭）：
//! - 关闭：不创建托盘，关闭主窗口走 Tauri 默认流程（进程退出）；
//! - 开启：创建系统托盘图标；主窗口关闭请求被拦截并改为隐藏（进程与 WebSocket 继续存活）；
//!   左键点击托盘恢复并聚焦主窗口；右键菜单提供「显示主窗口」与「退出」；
//! - 后台（窗口隐藏或最小化）收到新消息时通过 WinRT Toast 发送系统通知（前台可见时不打扰）；
//! - 退出：托盘菜单「退出」置位 EXITING 后调用 `app.exit(0)`，不再拦截关闭事件。
//!
//! 系统通知身份：固定 AUMID `com.astrlink.desktop`（与 Tauri identifier / 安装器快捷方式一致），
//! 启动时写入当前进程显式 AUMID 与 HKCU AppUserModelId 注册表项，保证未打包/已打包运行均可弹 Toast。

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{MenuBuilder, MenuEvent};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

/// 托盘图标标识（全局唯一，边缘创建/销毁按此 ID 查找）
const TRAY_ID: &str = "astrlink-tray";
/// 托盘菜单：显示主窗口
const MENU_SHOW_ID: &str = "astrlink-tray-show";
/// 托盘菜单：退出应用
const MENU_EXIT_ID: &str = "astrlink-tray-exit";
/// 应用用户模型 ID（与 tauri.conf.json identifier、安装器快捷方式一致）
const APP_USER_MODEL_ID: &str = "com.astrlink.desktop";
/// 托盘悬停提示（固定产品名，不随界面语言变化）
const TRAY_TOOLTIP: &str = "AstrLink";
/// 默认托盘菜单文案（前端未传标签时的兜底）
const DEFAULT_SHOW_LABEL: &str = "显示主窗口";
const DEFAULT_EXIT_LABEL: &str = "退出";

/// 当前是否启用「允许后台运行」
static BACKGROUND_ENABLED: AtomicBool = AtomicBool::new(false);
/// 是否正在执行托盘「退出」（为真时放行窗口关闭请求）
static EXITING: AtomicBool = AtomicBool::new(false);

/// 应用启动初始化：在创建任何窗口前设置 Windows 通知身份（仅 Windows 有实际动作）
pub fn init() {
    #[cfg(target_os = "windows")]
    windows_notification::init_identity();
}

/// 是否启用后台运行（主窗口关闭拦截判定）
pub fn is_background_enabled() -> bool {
    BACKGROUND_ENABLED.load(Ordering::SeqCst)
}

/// 主窗口关闭事件：后台运行开启时拦截关闭并隐藏窗口，否则放行（默认退出进程）
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "main" {
        return;
    }
    if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
        crate::media::allow_dropped_paths(paths);
        return;
    }
    if let tauri::WindowEvent::CloseRequested { api, .. } = event
        && is_background_enabled()
        && !EXITING.load(Ordering::SeqCst)
    {
        api.prevent_close();
        let _ = window.hide();
    }
}

/// 托盘/菜单全局事件：左键点击恢复主窗口；菜单项执行显示/退出
pub fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
        MENU_SHOW_ID => show_main_window(app),
        MENU_EXIT_ID => exit_app(app),
        _ => {}
    }
}

/// 托盘图标事件：左键抬起（含双击）恢复并聚焦主窗口
pub fn on_tray_icon_event(app: &AppHandle, event: TrayIconEvent) {
    match event {
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } => show_main_window(app),
        TrayIconEvent::DoubleClick {
            button: MouseButton::Left,
            ..
        } => show_main_window(app),
        _ => {}
    }
}

/// 恢复并聚焦主窗口（托盘点击、菜单「显示主窗口」、单实例二次启动共用）
pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 退出应用：置位放行标记，移除托盘并请求进程退出
fn exit_app(app: &AppHandle) {
    EXITING.store(true, Ordering::SeqCst);
    BACKGROUND_ENABLED.store(false, Ordering::SeqCst);
    let _ = app.remove_tray_by_id(TRAY_ID);
    app.exit(0);
}

/// 前端同步后台运行开关（含托盘菜单多语言标签）：
/// - 开启：创建或更新托盘菜单；
/// - 关闭：移除托盘图标；后续关闭主窗口走默认退出流程。
#[tauri::command]
pub fn background_set_enabled(
    app: AppHandle,
    enabled: bool,
    show_label: Option<String>,
    exit_label: Option<String>,
) -> Result<(), String> {
    BACKGROUND_ENABLED.store(enabled, Ordering::SeqCst);
    if !enabled {
        let _ = app.remove_tray_by_id(TRAY_ID);
        return Ok(());
    }
    let show = sanitize_label(show_label.as_deref(), DEFAULT_SHOW_LABEL);
    let exit = sanitize_label(exit_label.as_deref(), DEFAULT_EXIT_LABEL);
    sync_tray(&app, &show, &exit).map_err(|err| err.to_string())
}

/// 创建或更新托盘图标与菜单（菜单 ID 固定，事件由全局 on_menu_event 处理）
fn sync_tray(app: &AppHandle, show_label: &str, exit_label: &str) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .text(MENU_SHOW_ID, show_label)
        .separator()
        .text(MENU_EXIT_ID, exit_label)
        .build()?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu))?;
        return Ok(());
    }
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip(TRAY_TOOLTIP)
        .show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

/// 菜单文案清洗：去空白、限长（防异常输入），空串回落默认文案
fn sanitize_label(raw: Option<&str>, fallback: &str) -> String {
    let trimmed = raw.map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        return fallback.to_string();
    }
    trimmed.chars().take(32).collect()
}

/// 后台新消息系统通知：仅后台运行开启且主窗口不可见/最小化时弹出 Toast
#[tauri::command]
pub fn background_notify(app: AppHandle, title: String, body: String) -> Result<(), String> {
    if !BACKGROUND_ENABLED.load(Ordering::SeqCst) {
        return Ok(());
    }
    if let Some(window) = app.get_webview_window("main") {
        let visible = window.is_visible().unwrap_or(true);
        let minimized = window.is_minimized().unwrap_or(false);
        // 前台可见时不打扰：应用内已有未读/列表反馈
        if visible && !minimized {
            return Ok(());
        }
    }
    let title = sanitize_notification_text(&title, 80);
    let body = sanitize_notification_text(&body, 200);
    std::thread::spawn(move || {
        if let Err(err) = show_toast(&title, &body) {
            eprintln!("[background] 系统通知发送失败: {err}");
        }
    });
    Ok(())
}

/// 通知文本清洗：控制字符替换为空格并截断（Toast 标题/正文上限保护）
fn sanitize_notification_text(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .take(max_chars)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "新消息".to_string()
    } else {
        trimmed.to_string()
    }
}

/// XML 特殊字符转义（Toast XML 文本节点）
#[cfg(target_os = "windows")]
fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Windows 系统通知身份与 Toast 实现（WinRT）
#[cfg(target_os = "windows")]
mod windows_notification {
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    use super::APP_USER_MODEL_ID;

    /// 写入当前进程显式 AUMID，并确保 HKCU AppUserModelId 注册表项存在（Toast 显示名称与图标）
    pub fn init_identity() {
        let aumid = HSTRING::from(APP_USER_MODEL_ID);
        unsafe {
            let _ = SetCurrentProcessExplicitAppUserModelID(&aumid);
        }
        if let Ok(key) = windows_registry::CURRENT_USER
            .create(format!(r"Software\Classes\AppUserModelId\{APP_USER_MODEL_ID}"))
        {
            let _ = key.set_string("DisplayName", "AstrLink");
            if let Ok(exe) = std::env::current_exe() {
                let _ = key.set_string("IconUri", exe.to_string_lossy());
            }
        }
    }

    /// 发送一条 Toast 通知（调用线程需初始化 COM；线程内配对 CoUninitialize）
    pub fn show_toast(title: &str, body: &str) -> Result<(), String> {
        let xml_text = format!(
            r#"<toast><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual></toast>"#,
            super::xml_escape(title),
            super::xml_escape(body)
        );
        unsafe {
            let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let should_uninit = init.is_ok();
            let result = (|| -> windows::core::Result<()> {
                let xml = XmlDocument::new()?;
                xml.LoadXml(&HSTRING::from(xml_text))?;
                let toast = ToastNotification::CreateToastNotification(&xml)?;
                let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
                    APP_USER_MODEL_ID,
                ))?;
                notifier.Show(&toast)?;
                Ok(())
            })();
            if should_uninit {
                CoUninitialize();
            }
            result.map_err(|err| err.to_string())
        }
    }
}

/// 发送系统 Toast（非 Windows 平台空实现）
#[cfg(target_os = "windows")]
fn show_toast(title: &str, body: &str) -> Result<(), String> {
    windows_notification::show_toast(title, body)
}

#[cfg(not(target_os = "windows"))]
fn show_toast(_title: &str, _body: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{sanitize_label, sanitize_notification_text};

    #[test]
    fn label_falls_back_when_empty_and_truncates() {
        assert_eq!(sanitize_label(None, "显示主窗口"), "显示主窗口");
        assert_eq!(sanitize_label(Some("   "), "退出"), "退出");
        assert_eq!(sanitize_label(Some("  显示  "), "退出"), "显示");
        assert_eq!(sanitize_label(Some(&"a".repeat(64)), "退出").len(), 32);
    }

    #[test]
    fn notification_text_replaces_controls_and_falls_back() {
        assert_eq!(sanitize_notification_text("  ", 10), "新消息");
        assert_eq!(sanitize_notification_text("a\nb\tc", 10), "a b c");
        assert_eq!(sanitize_notification_text("0123456789", 4), "0123");
    }
}
