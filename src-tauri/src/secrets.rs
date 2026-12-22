//! 系统凭据库封装：使用操作系统原生密钥链（Windows Credential Manager / macOS Keychain / Linux Secret Service）
//! 保存各实例的 OneBot `access_token`，避免凭据明文落盘在本地 SQLite 中。

use std::sync::Mutex;

use keyring::Entry;

const KEYRING_SERVICE: &str = "com.astrlink.desktop";

/// Windows Credential Manager 对同条目的并发跨线程读写不保证顺序，串行化所有密钥链操作。
static KEYRING_LOCK: Mutex<()> = Mutex::new(());

fn is_valid_instance_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
}

fn entry_for(instance_id: &str) -> Result<Entry, String> {
    if !is_valid_instance_id(instance_id) {
        return Err("INVALID_INSTANCE_ID".to_string());
    }
    let account = format!("instance:{instance_id}");
    Entry::new(KEYRING_SERVICE, &account).map_err(|err| format!("KEYRING_INIT_FAILED: {err}"))
}

/// 校验动态流凭据账户键（`feed:legacy_credential:<instanceId>` / `feed:instance_token:<instanceId>`）
fn is_valid_secret_account(account: &str) -> bool {
    !account.is_empty()
        && account.len() <= 256
        && account
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, ':' | '_' | '-' | '.'))
}

fn account_entry(account: &str) -> Result<Entry, String> {
    if !is_valid_secret_account(account) {
        return Err("INVALID_SECRET_ACCOUNT".to_string());
    }
    Entry::new(KEYRING_SERVICE, account).map_err(|err| format!("KEYRING_INIT_FAILED: {err}"))
}

/// 读取任意账户键对应的系统凭据（动态流模块共用；失败时不回显凭据值）。
pub(crate) fn store_get_account(account: &str) -> Result<Option<String>, String> {
    let _guard = KEYRING_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entry = account_entry(account)?;
    match entry.get_password() {
        Ok(value) if !value.is_empty() => Ok(Some(value)),
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(format!("KEYRING_READ_FAILED: {err}")),
    }
}

/// 写入任意账户键对应的系统凭据（空值视为删除）。
pub(crate) fn store_set_account(account: &str, value: &str) -> Result<(), String> {
    let _guard = KEYRING_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entry = account_entry(account)?;
    if value.is_empty() {
        return match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(format!("KEYRING_DELETE_FAILED: {err}")),
        };
    }
    entry
        .set_password(value)
        .map_err(|err| format!("KEYRING_WRITE_FAILED: {err}"))
}

/// 删除任意账户键对应的系统凭据（不存在视为成功）。
pub(crate) fn store_delete_account(account: &str) -> Result<(), String> {
    let _guard = KEYRING_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entry = account_entry(account)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(format!("KEYRING_DELETE_FAILED: {err}")),
    }
}

#[tauri::command]
pub fn secret_set_token(instance_id: String, token: String) -> Result<(), String> {
    let _guard = KEYRING_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entry = entry_for(&instance_id)?;
    if token.is_empty() {
        return match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(format!("KEYRING_DELETE_FAILED: {err}")),
        };
    }
    entry
        .set_password(&token)
        .map_err(|err| format!("KEYRING_WRITE_FAILED: {err}"))
}

#[tauri::command]
pub fn secret_get_token(instance_id: String) -> Result<Option<String>, String> {
    let _guard = KEYRING_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entry = entry_for(&instance_id)?;
    match entry.get_password() {
        Ok(token) if !token.is_empty() => Ok(Some(token)),
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(format!("KEYRING_READ_FAILED: {err}")),
    }
}

#[tauri::command]
pub fn secret_delete_token(instance_id: String) -> Result<(), String> {
    let _guard = KEYRING_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entry = entry_for(&instance_id)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(format!("KEYRING_DELETE_FAILED: {err}")),
    }
}

#[tauri::command]
pub fn secret_clear_tokens(instance_ids: Vec<String>) -> Result<(), String> {
    let _guard = KEYRING_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    for instance_id in instance_ids {
        if !is_valid_instance_id(&instance_id) {
            continue;
        }
        let entry = entry_for(&instance_id)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(err) => return Err(format!("KEYRING_DELETE_FAILED: {err}")),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_secret_accounts() {
        assert!(is_valid_secret_account("feed:legacy_credential:inst-1"));
        assert!(is_valid_secret_account("feed:instance_token:550e8400-e29b-41d4-a716-446655440000"));
        assert!(!is_valid_secret_account(""));
        assert!(!is_valid_secret_account("feed:bad key"));
        assert!(!is_valid_secret_account(&"x".repeat(300)));
    }

    #[test]
    fn validates_instance_ids() {
        assert!(is_valid_instance_id("inst-1"));
        assert!(is_valid_instance_id("550e8400-e29b-41d4-a716-446655440000"));
        assert!(!is_valid_instance_id(""));
        assert!(!is_valid_instance_id("../evil"));
        assert!(!is_valid_instance_id("inst with spaces"));
    }
}
