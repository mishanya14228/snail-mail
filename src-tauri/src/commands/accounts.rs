//! Accounts: listing, editing, Google sign-in and IMAP setup.

use std::sync::Arc;

use snail_core::accounts::UrlOpener;
use snail_core::models::{
    Account, AccountPatch, AccountStatus, ConnectionTest, GoogleClientInfo, ImapAccountInput, ServerGuess,
};
use snail_core::{Core, Error};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::CmdResult;
use crate::AppState;

/// Shows an account as syncing while its worker runs, unless it needs attention.
fn with_live_status(core: &Core, mut account: Account) -> Account {
    if account.status == AccountStatus::Ok && core.is_syncing(&account.id) {
        account.status = AccountStatus::Syncing;
    }
    account
}

/// Opens Google's consent page in the default browser.
fn browser_opener(app: &AppHandle) -> UrlOpener {
    let app = app.clone();
    Arc::new(move |url: &str| app.opener().open_url(url, None::<&str>).map_err(|e| Error::Other(e.to_string())))
}

#[tauri::command]
pub async fn accounts_list(state: State<'_, AppState>) -> CmdResult<Vec<Account>> {
    let core = &state.core;
    Ok(core.accounts().await?.into_iter().map(|a| with_live_status(core, a)).collect())
}

#[tauri::command]
pub async fn account_update(state: State<'_, AppState>, account_id: String, patch: AccountPatch) -> CmdResult<Account> {
    state.core.update_account(&account_id, patch).await
}

#[tauri::command]
pub async fn account_remove(state: State<'_, AppState>, account_id: String) -> CmdResult<()> {
    state.core.remove_account(&account_id).await
}

#[tauri::command]
pub async fn account_reorder(state: State<'_, AppState>, account_ids: Vec<String>) -> CmdResult<()> {
    state.core.reorder_accounts(account_ids).await
}

#[tauri::command]
pub async fn google_client_get(state: State<'_, AppState>) -> CmdResult<Option<GoogleClientInfo>> {
    state.core.google_client().await
}

#[tauri::command]
pub async fn google_client_set(
    state: State<'_, AppState>,
    client_id: String,
    client_secret: Option<String>,
) -> CmdResult<GoogleClientInfo> {
    state.core.set_google_client(client_id, client_secret).await
}

#[tauri::command]
pub async fn account_add_google(app: AppHandle, state: State<'_, AppState>) -> CmdResult<Account> {
    let account = state.core.add_google_account(browser_opener(&app)).await?;
    crate::window::show_main(&app);
    Ok(account)
}

#[tauri::command]
pub async fn account_reauth(app: AppHandle, state: State<'_, AppState>, account_id: String) -> CmdResult<Account> {
    let account = state.core.reauth_account(&account_id, browser_opener(&app)).await?;
    crate::window::show_main(&app);
    Ok(account)
}

#[tauri::command]
pub fn account_cancel_auth(state: State<'_, AppState>) {
    state.core.cancel_auth();
}

#[tauri::command]
pub async fn imap_detect(state: State<'_, AppState>, email: String) -> CmdResult<ServerGuess> {
    state.core.detect_imap(&email).await
}

#[tauri::command]
pub async fn imap_test(state: State<'_, AppState>, input: ImapAccountInput) -> CmdResult<ConnectionTest> {
    state.core.test_imap(&input).await
}

#[tauri::command]
pub async fn account_add_imap(state: State<'_, AppState>, input: ImapAccountInput) -> CmdResult<Account> {
    state.core.add_imap_account(input).await
}
