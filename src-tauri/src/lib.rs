// Astrlink 桌面端入口。M0 骨架阶段仅注册插件；OneBot 协议业务自 M1 起实现。
mod background;
mod datadir;
mod dynamic;
mod media;
mod secrets;
mod support;
mod updater;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Windows 通知身份须在创建窗口前设置（任务栏分组与 Toast 来源一致）
    background::init();
    tauri::Builder::default()
        // 单实例保护：第二次启动不再新开窗口，仅取消最小化并聚焦已有主窗口（含后台隐藏态恢复）。
        // 须先于其他插件注册（官方要求）。
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            background::show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        // 反向 WS 客户端需要自定义请求头（Authorization: Bearer / X-Self-ID），
        // 浏览器原生 WebSocket 无法设置请求头，故使用 tauri-plugin-websocket。
        .plugin(tauri_plugin_websocket::init())
        .plugin(tauri_plugin_fs::init())
        // 数据根目录选择（设置页「数据根目录」模块）
        .plugin(tauri_plugin_dialog::init())
        // 修改数据根目录后自动重启
        .plugin(tauri_plugin_process::init())
        // 聊天内媒体拖出到桌面保存（系统拖放 OLE DoDragDrop；仅桌面端可用）
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_sql::Builder::new().build())
        .manage(updater::UpdateState::default())
        .setup(|app| {
            // 动态后端：打开同一 astrlink.db，后台启动本地 HTTP 服务与旧来源只读同步
            dynamic::startup(app.handle().clone());
            Ok(())
        })
        .on_window_event(background::on_window_event)
        .on_menu_event(background::on_menu_event)
        .on_tray_icon_event(background::on_tray_icon_event)
        .invoke_handler(tauri::generate_handler![
            secrets::secret_set_token,
            secrets::secret_get_token,
            secrets::secret_delete_token,
            secrets::secret_clear_tokens,
            updater::update_check,
            updater::update_download,
            updater::update_cancel,
            updater::update_adopt,
            updater::update_cleanup,
            updater::update_status,
            updater::update_install,
            support::open_support_group,
            datadir::data_dir_current,
            datadir::data_dir_change,
            datadir::data_dir_reset,
            media::media_resolve,
            media::media_read_base64,
            media::media_read_local_file,
            media::media_export_copy,
            media::media_save_copy,
            media::media_clear_cache,
            dynamic::commands::dynamic_get_status,
            dynamic::commands::dynamic_list_feed,
            dynamic::commands::dynamic_get_post,
            dynamic::commands::dynamic_publish_post,
            dynamic::commands::dynamic_edit_post,
            dynamic::commands::dynamic_delete_post,
            dynamic::commands::dynamic_like_post,
            dynamic::commands::dynamic_unlike_post,
            dynamic::commands::dynamic_create_comment,
            dynamic::commands::dynamic_delete_comment,
            dynamic::commands::dynamic_resolve_media,
            dynamic::commands::dynamic_get_legacy_sources,
            dynamic::commands::dynamic_set_legacy_source,
            dynamic::commands::dynamic_remove_legacy_source,
            dynamic::commands::dynamic_sync_legacy_source,
            dynamic::commands::dynamic_get_instance_credentials,
            dynamic::commands::dynamic_reset_instance_token,
            dynamic::commands::dynamic_get_local_service_info,
            dynamic::commands::dynamic_set_service_port,
            dynamic::commands::dynamic_clear_feed_media,
            dynamic::commands::dynamic_clear_instance_secrets,
            dynamic::commands::dynamic_shutdown_for_migration,
            background::background_set_enabled,
            background::background_notify,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
