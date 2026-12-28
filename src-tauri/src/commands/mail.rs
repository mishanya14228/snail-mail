//! Mail: folders, threads, bodies, actions, compose and attachments.

use std::path::PathBuf;

use snail_core::Error;
use snail_core::mail::compose::ReplyMode;
use snail_core::models::{
    ActionResult, ComposeSeed, Draft, Folder, MailAction, Mailbox, MessageBody, OutgoingMessage, SearchScope,
    ThreadDetail, ThreadPage,
};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::CmdResult;
use crate::AppState;

#[tauri::command]
pub async fn mail_folders(state: State<'_, AppState>) -> CmdResult<Vec<Folder>> {
    state.core.folders().await
}

#[tauri::command]
pub async fn mail_threads(state: State<'_, AppState>, mailbox: Mailbox, offset: i64, limit: i64) -> CmdResult<ThreadPage> {
    state.core.threads(mailbox, offset.max(0), limit.clamp(1, 500)).await
}

#[tauri::command]
pub async fn mail_thread(state: State<'_, AppState>, thread_id: i64, mailbox: Option<Mailbox>) -> CmdResult<ThreadDetail> {
    state.core.thread(thread_id, mailbox).await
}

#[tauri::command]
pub async fn mail_body(state: State<'_, AppState>, message_id: i64, allow_remote: bool) -> CmdResult<MessageBody> {
    state.core.message_body(message_id, allow_remote).await
}

#[tauri::command]
pub async fn mail_action(
    state: State<'_, AppState>,
    thread_ids: Vec<i64>,
    action: MailAction,
    mailbox: Option<Mailbox>,
) -> CmdResult<ActionResult> {
    state.core.thread_action(thread_ids, action, mailbox).await
}

#[tauri::command]
pub async fn mail_message_action(
    state: State<'_, AppState>,
    message_ids: Vec<i64>,
    action: MailAction,
) -> CmdResult<ActionResult> {
    state.core.message_action(message_ids, action).await
}

#[tauri::command]
pub async fn mail_undo(state: State<'_, AppState>, token: String) -> CmdResult<()> {
    state.core.undo(&token).await
}

#[tauri::command]
pub async fn mail_load_older(state: State<'_, AppState>, mailbox: Mailbox) -> CmdResult<usize> {
    state.core.load_older(mailbox).await
}

#[tauri::command]
pub async fn mail_open_folder(state: State<'_, AppState>, folder_id: i64) -> CmdResult<()> {
    state.core.open_folder(folder_id).await
}

#[tauri::command]
pub async fn mail_search_server(
    state: State<'_, AppState>,
    query: String,
    account_id: Option<String>,
    scope: Option<SearchScope>,
) -> CmdResult<usize> {
    state.core.search_server(&query, account_id, scope.unwrap_or_default()).await
}

#[tauri::command]
pub async fn mail_compose_seed(state: State<'_, AppState>, message_id: i64, mode: String) -> CmdResult<ComposeSeed> {
    state.core.compose_seed(message_id, ReplyMode::parse(&mode)?).await
}

#[tauri::command]
pub async fn mail_send(state: State<'_, AppState>, message: OutgoingMessage) -> CmdResult<()> {
    state.core.send_message(message).await
}

#[tauri::command]
pub async fn mail_suggest_addresses(
    state: State<'_, AppState>,
    query: String,
    limit: usize,
) -> CmdResult<Vec<snail_core::mail::suggest::AddressSuggestion>> {
    state.core.suggest_addresses(query, limit).await
}

#[tauri::command]
pub async fn mail_unsubscribe_info(
    state: State<'_, AppState>,
    message_id: i64,
) -> CmdResult<snail_core::mail::unsubscribe::UnsubscribeInfo> {
    state.core.unsubscribe_info(message_id).await
}

/// Unsubscribes; a sender that only offers a web page has it opened in the browser.
#[tauri::command]
pub async fn mail_unsubscribe(app: AppHandle, state: State<'_, AppState>, message_id: i64) -> CmdResult<()> {
    let result = state.core.unsubscribe(message_id).await?;
    if let Some(url) = result.open_url {
        app.opener().open_url(url, None::<&str>).map_err(|e| Error::Other(e.to_string()))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn mail_drafts(state: State<'_, AppState>) -> CmdResult<Vec<Draft>> {
    state.core.drafts().await
}

#[tauri::command]
pub async fn mail_draft_save(state: State<'_, AppState>, id: Option<String>, message: OutgoingMessage) -> CmdResult<Draft> {
    state.core.save_draft(id, message).await
}

#[tauri::command]
pub async fn mail_draft_delete(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    state.core.delete_draft(&id).await
}

/// The logo cached for a sender's domain, if any (downloads happen in the background).
#[tauri::command]
pub async fn mail_sender_logo(
    state: State<'_, AppState>,
    email: String,
) -> CmdResult<Option<snail_core::logos::SenderLogo>> {
    state.core.sender_logo(&email).await
}

/// Saves a message's original source to a path the user picked in the save dialog.
#[tauri::command]
pub async fn mail_save_eml(state: State<'_, AppState>, message_id: i64, path: String) -> CmdResult<()> {
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err(Error::Invalid("Choose where to save the file".into()));
    }
    state.core.save_eml(message_id, &path).await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmlItem {
    message_id: i64,
    name: String,
}

/// Saves several messages into a folder the user picked, one .eml file each.
#[tauri::command]
pub async fn mail_save_emls(state: State<'_, AppState>, items: Vec<EmlItem>, dir: String) -> CmdResult<Vec<String>> {
    let dir = PathBuf::from(dir);
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(Error::Invalid("Choose a folder to save the messages in".into()));
    }
    let items = items.into_iter().map(|i| (i.message_id, i.name)).collect();
    let written = state.core.save_emls(items, &dir).await?;
    Ok(written.into_iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

/// Shows a saved file selected in Finder.
#[tauri::command]
pub fn reveal_in_finder(app: AppHandle, path: String) -> CmdResult<()> {
    app.opener()
        .reveal_item_in_dir(PathBuf::from(path))
        .map_err(|e| Error::Other(format!("Could not show the file: {e}")))
}

/// Writes the attachment to a private temporary folder and opens it with its default app.
#[tauri::command]
pub async fn mail_attachment_open(app: AppHandle, state: State<'_, AppState>, message_id: i64, index: usize) -> CmdResult<()> {
    let path = state.core.attachment_file(message_id, index).await?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| Error::Other(format!("Could not open the attachment: {e}")))
}

/// Saves to a path the user picked in the save dialog.
#[tauri::command]
pub async fn mail_attachment_save(state: State<'_, AppState>, message_id: i64, index: usize, path: String) -> CmdResult<()> {
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err(Error::Invalid("Choose where to save the file".into()));
    }
    state.core.save_attachment(message_id, index, &path).await
}

#[tauri::command]
pub async fn mail_unread_count(state: State<'_, AppState>) -> CmdResult<i64> {
    state.core.unread_count().await
}
