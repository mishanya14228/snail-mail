//! Diagnostics and the milestone-1 platform checks (notifications, Keychain, Dock badge).

use serde::Serialize;
use tauri::{AppHandle, State};

use super::CmdResult;
use crate::{AppState, window};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub version: String,
    pub dev: bool,
    pub data_dir: String,
    pub secret_store: String,
    pub os: String,
}

#[tauri::command]
pub fn platform_info(state: State<'_, AppState>) -> PlatformInfo {
    PlatformInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        dev: tauri::is_dev(),
        data_dir: state.data_dir.display().to_string(),
        secret_store: format!("{:?}", state.secret_store).to_lowercase(),
        os: std::env::consts::OS.into(),
    }
}

/// Sends a test notification, with `sound` (a setting value) or the default sound.
#[tauri::command]
pub fn platform_test_notification(state: State<'_, AppState>, sound: Option<String>) -> i32 {
    state.notifications.test(sound.as_deref().unwrap_or("default"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeychainCheck {
    pub ok: bool,
    /// A value written by an earlier run (possibly an earlier build) was read back.
    pub found_previous: bool,
    pub previous_written_at: Option<String>,
    pub error: Option<String>,
}

/// Writes a timestamp to the macOS Keychain and reports the one an earlier run left there.
/// Running it in two successive builds shows whether rebuilds trigger Keychain prompts.
#[tauri::command]
pub async fn platform_test_keychain() -> CmdResult<KeychainCheck> {
    tauri::async_runtime::spawn_blocking(keychain_roundtrip)
        .await
        .map_err(|e| snail_core::Error::Other(e.to_string()))
}

#[cfg(target_os = "macos")]
fn keychain_roundtrip() -> KeychainCheck {
    use snail_core::secrets::{KeychainStore, SecretStore};
    const KEY: &str = "selftest";
    let run = || -> snail_core::Result<(bool, Option<String>)> {
        let store = KeychainStore::new()?;
        let previous = store.get(KEY)?;
        store.set(KEY, &jiff::Timestamp::now().to_string())?;
        let back = store.get(KEY)?;
        Ok((back.is_some(), previous))
    };
    match run() {
        Ok((ok, previous)) => KeychainCheck {
            ok,
            found_previous: previous.is_some(),
            previous_written_at: previous,
            error: None,
        },
        Err(e) => KeychainCheck { ok: false, found_previous: false, previous_written_at: None, error: Some(e.to_string()) },
    }
}

#[cfg(not(target_os = "macos"))]
fn keychain_roundtrip() -> KeychainCheck {
    KeychainCheck { ok: false, found_previous: false, previous_written_at: None, error: Some("macOS only".into()) }
}

#[tauri::command]
pub fn platform_set_badge(app: AppHandle, count: i64) {
    window::set_badge(&app, count);
}
