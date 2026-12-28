//! IPC commands exposed to the frontend. Names and arguments mirror `src/lib/ipc.ts`.

mod accounts;
mod app;
mod calendar;
mod mail;
mod mcp;
mod pages;
mod platform;

pub use snail_core::Error;

/// Result type of every command: errors serialise as `{ kind, message }`.
pub type CmdResult<T> = Result<T, Error>;

pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        pages::page_show,
        pages::page_hide_all,
        pages::page_reload,
        pages::page_back,
        pages::page_open_in_browser,
        pages::page_close,
        platform::platform_info,
        platform::platform_test_notification,
        platform::platform_test_keychain,
        platform::platform_set_badge,
        accounts::accounts_list,
        accounts::account_update,
        accounts::account_remove,
        accounts::account_reorder,
        accounts::google_client_get,
        accounts::google_client_set,
        accounts::account_add_google,
        accounts::account_reauth,
        accounts::account_cancel_auth,
        accounts::imap_detect,
        accounts::imap_test,
        accounts::account_add_imap,
        mail::mail_folders,
        mail::mail_threads,
        mail::mail_thread,
        mail::mail_body,
        mail::mail_action,
        mail::mail_message_action,
        mail::mail_undo,
        mail::mail_load_older,
        mail::mail_open_folder,
        mail::mail_search_server,
        mail::mail_compose_seed,
        mail::mail_send,
        mail::mail_suggest_addresses,
        mail::mail_unsubscribe_info,
        mail::mail_unsubscribe,
        mail::mail_drafts,
        mail::mail_draft_save,
        mail::mail_draft_delete,
        mail::mail_attachment_open,
        mail::mail_attachment_save,
        mail::mail_save_eml,
        mail::mail_save_emls,
        mail::reveal_in_finder,
        mail::mail_sender_logo,
        mail::mail_unread_count,
        calendar::cal_calendars,
        calendar::cal_set_visible,
        calendar::cal_set_account_visible,
        calendar::cal_events,
        calendar::cal_search,
        calendar::cal_event_detail,
        calendar::cal_event_create,
        calendar::cal_event_update,
        calendar::cal_event_delete,
        calendar::cal_rsvp,
        calendar::cal_colors,
        app::sync_now,
        app::settings_get,
        app::settings_set,
        mcp::mcp_tools,
        mcp::mcp_settings_get,
        mcp::mcp_settings_set,
        mcp::mcp_status,
        mcp::mcp_activity,
        mcp::mcp_activity_clear,
        mcp::mcp_asks,
        mcp::mcp_answer,
    ]
}
