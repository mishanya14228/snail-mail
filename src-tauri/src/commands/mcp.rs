//! MCP server settings, status, activity and approval answers.

use serde::Serialize;
use snail_core::mcp::tools::{self, ToolInfo};
use snail_core::mcp::{ActivityEntry, AskRequest, Decision, McpSettings, McpStatus};
use tauri::{AppHandle, State};

use super::CmdResult;
use crate::AppState;

#[tauri::command]
pub fn mcp_tools() -> Vec<ToolInfo> {
    tools::catalogue()
}

#[tauri::command]
pub async fn mcp_settings_get(state: State<'_, AppState>) -> CmdResult<McpSettings> {
    state.core.mcp_settings().await
}

/// Saves and applies: starts or stops the server, and refreshes connected apps' tool lists.
/// A failure to start is reported in the status, not here, so the settings still save.
#[tauri::command]
pub async fn mcp_settings_set(state: State<'_, AppState>, settings: McpSettings) -> CmdResult<McpSettings> {
    let saved = state.core.save_mcp_settings(settings).await?;
    let _ = state.mcp.apply().await;
    Ok(saved)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusView {
    #[serde(flatten)]
    status: McpStatus,
    /// What an MCP client runs: the app's binary and its arguments.
    command: String,
    args: Vec<String>,
}

#[tauri::command]
pub async fn mcp_status(state: State<'_, AppState>) -> CmdResult<StatusView> {
    let status = state.mcp.status().await;
    let (command, args) = crate::mcp::client_command(state.mcp.socket_path());
    Ok(StatusView { status, command, args })
}

#[tauri::command]
pub async fn mcp_activity(state: State<'_, AppState>) -> CmdResult<Vec<ActivityEntry>> {
    state.core.mcp_activity(50).await
}

#[tauri::command]
pub async fn mcp_activity_clear(state: State<'_, AppState>) -> CmdResult<()> {
    state.core.clear_mcp_activity().await
}

#[tauri::command]
pub fn mcp_asks(state: State<'_, AppState>) -> Vec<AskRequest> {
    state.asks.list()
}

#[tauri::command]
pub fn mcp_answer(app: AppHandle, state: State<'_, AppState>, id: String, decision: Decision) -> bool {
    state.asks.answer(&app, &id, decision)
}
