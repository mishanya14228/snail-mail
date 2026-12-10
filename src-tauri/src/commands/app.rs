//! App-wide: manual sync and settings.

use snail_core::models::AppSettings;
use tauri::State;

use super::CmdResult;
use crate::AppState;

#[tauri::command]
pub fn sync_now(state: State<'_, AppState>) {
    state.core.sync_all_now();
}

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> CmdResult<AppSettings> {
    state.core.settings().await
}

#[tauri::command]
pub async fn settings_set(state: State<'_, AppState>, settings: AppSettings) -> CmdResult<()> {
    state.core.save_settings(settings).await
}
