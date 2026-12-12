// Astrlink 桌面端入口。M0 骨架阶段仅注册插件；OneBot 协议业务在 M1 起由 core-logic 实现。
mod updater;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        // 反向 WS 客户端需要自定义请求头（Authorization: Bearer / X-Self-ID），
        // 浏览器原生 WebSocket 无法设置请求头，故使用 tauri-plugin-websocket。
        .plugin(tauri_plugin_websocket::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_sql::Builder::new().build())
        .manage(updater::UpdateState::default())
        .invoke_handler(tauri::generate_handler![
            updater::update_check,
            updater::update_download,
            updater::update_cancel,
            updater::update_adopt,
            updater::update_cleanup,
            updater::update_status,
            updater::update_install,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
