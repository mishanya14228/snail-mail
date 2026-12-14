use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

use crate::MAIN_WINDOW;

/// Event sent to the frontend when a `mailto:` link was clicked in a message.
pub const MAILTO_EVENT: &str = "snail://mailto";

pub fn create_main(app: &AppHandle) -> tauri::Result<()> {
    let nav_app = app.clone();
    let popup_app = app.clone();

    let builder = WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::App("index.html".into()))
        .title("Snail")
        .inner_size(1320.0, 860.0)
        .min_inner_size(960.0, 600.0)
        // Links inside rendered emails navigate their sandboxed iframe; the page itself cannot
        // see those clicks (no scripts run in the frame), so they are caught here instead.
        .on_navigation(move |url| {
            if is_app_url(url) {
                return true;
            }
            open_outside(&nav_app, url);
            false
        })
        .on_new_window(move |url, _features| {
            open_outside(&popup_app, &url);
            NewWindowResponse::Deny
        });

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    builder.build()?;
    Ok(())
}

/// Pages that belong to the app itself: its bundled assets, the dev server, and the
/// `about:` documents used for `srcdoc` iframes.
fn is_app_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" => true,
        "http" | "https" => match url.host_str() {
            Some("tauri.localhost") | Some("ipc.localhost") => true,
            Some("localhost") | Some("127.0.0.1") => tauri::is_dev() && url.port() == Some(1420),
            _ => false,
        },
        _ => false,
    }
}

pub(crate) fn open_outside(app: &AppHandle, url: &Url) {
    match url.scheme() {
        "http" | "https" => {
            if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
                tracing::warn!("could not open link: {e}");
            }
        }
        "mailto" => {
            show_main(app);
            let _ = app.emit(MAILTO_EVENT, url.as_str());
        }
        other => tracing::debug!(scheme = other, "blocked navigation"),
    }
}

// The main window is looked up as a plain window: once a pinned page adds a second webview to
// it, Tauri no longer reports it as a webview window.
pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn set_badge(app: &AppHandle, count: i64) {
    if let Some(window) = app.get_window(MAIN_WINDOW) {
        let _ = window.set_badge_count(if count > 0 { Some(count) } else { None });
    }
}
