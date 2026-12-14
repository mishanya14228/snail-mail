//! Pinned web pages (the Pages section). Each page lives in its own native webview laid over the
//! main window's content area, so it keeps its own sign-in cookies and stays loaded while Mail
//! or Calendar is shown. The frontend owns the list of pages and the layout; these commands
//! create, place, show and hide the webviews.
//!
//! Pages are remote content: Tauri rejects their IPC calls because no capability grants a
//! remote origin anything, and core events only reach webviews that subscribed to them.

use serde::{Deserialize, Serialize};
use snail_core::Error;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl};
use tauri_plugin_opener::OpenerExt;

use super::CmdResult;
use crate::MAIN_WINDOW;
use crate::window::open_outside;

/// Frontend event with a page's loading state, address and title.
pub const PAGE_EVENT: &str = "snail://page";
const LABEL_PREFIX: &str = "page-";

/// Where the page goes, in CSS pixels of the main window.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PageUpdate {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    loading: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
}

fn label(id: &str) -> CmdResult<String> {
    let ok = !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !ok {
        return Err(Error::Invalid(format!("invalid page id '{id}'")));
    }
    Ok(format!("{LABEL_PREFIX}{id}"))
}

fn page_url(url: &str) -> CmdResult<Url> {
    let url = Url::parse(url.trim()).map_err(|_| Error::Invalid(format!("'{url}' is not a web address")))?;
    match url.scheme() {
        "http" | "https" => Ok(url),
        _ => Err(Error::Invalid("Only http and https pages can be pinned".into())),
    }
}

fn webview(app: &AppHandle, id: &str) -> CmdResult<Option<Webview>> {
    Ok(app.get_webview(&label(id)?))
}

fn pages(app: &AppHandle) -> Vec<Webview> {
    app.webviews().into_iter().filter(|(l, _)| l.starts_with(LABEL_PREFIX)).map(|(_, w)| w).collect()
}

fn place(w: &Webview, b: Bounds) -> CmdResult<()> {
    w.set_position(LogicalPosition::new(b.x, b.y)).map_err(tauri_error)?;
    w.set_size(LogicalSize::new(b.width.max(1.0), b.height.max(1.0))).map_err(tauri_error)?;
    Ok(())
}

fn tauri_error(e: tauri::Error) -> Error {
    Error::Other(e.to_string())
}

fn emit(app: &AppHandle, update: PageUpdate) {
    let _ = app.emit(PAGE_EVENT, update);
}

/// Shows page `id` at `bounds`, loading `url` the first time, and hides every other page.
#[tauri::command]
pub async fn page_show(app: AppHandle, id: String, url: String, bounds: Bounds) -> CmdResult<()> {
    let label = label(&id)?;
    for w in pages(&app) {
        if w.label() != label {
            let _ = w.hide();
        }
    }
    if let Some(w) = app.get_webview(&label) {
        place(&w, bounds)?;
        w.show().map_err(tauri_error)?;
        return Ok(());
    }

    let url = page_url(&url)?;
    let window = app.get_window(MAIN_WINDOW).ok_or_else(|| Error::Other("the main window is gone".into()))?;
    let (nav_app, popup_app, load_app, title_app) = (app.clone(), app.clone(), app.clone(), app.clone());
    let (load_id, title_id) = (id.clone(), id.clone());
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        // Sign-in flows hop between sites, so any web address may load inside the page;
        // anything else (mailto:, app links) goes to the system.
        .on_navigation(move |u| {
            if matches!(u.scheme(), "http" | "https" | "about" | "blob") {
                return true;
            }
            open_outside(&nav_app, u);
            false
        })
        // Links that ask for a new tab open in the browser.
        .on_new_window(move |u, _| {
            open_outside(&popup_app, &u);
            NewWindowResponse::Deny
        })
        .on_page_load(move |_, payload| {
            emit(
                &load_app,
                PageUpdate {
                    id: load_id.clone(),
                    loading: Some(matches!(payload.event(), PageLoadEvent::Started)),
                    url: Some(payload.url().to_string()),
                    title: None,
                },
            );
        })
        .on_document_title_changed(move |_, title| {
            emit(&title_app, PageUpdate { id: title_id.clone(), loading: None, url: None, title: Some(title) });
        });
    window
        .add_child(builder, LogicalPosition::new(bounds.x, bounds.y), LogicalSize::new(bounds.width, bounds.height))
        .map_err(tauri_error)?;
    Ok(())
}

/// Hides every page (another section is shown, or a dialog needs the space).
#[tauri::command]
pub async fn page_hide_all(app: AppHandle) -> CmdResult<()> {
    for w in pages(&app) {
        let _ = w.hide();
    }
    Ok(())
}

#[tauri::command]
pub async fn page_reload(app: AppHandle, id: String) -> CmdResult<()> {
    if let Some(w) = webview(&app, &id)? {
        w.reload().map_err(tauri_error)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn page_back(app: AppHandle, id: String) -> CmdResult<()> {
    if let Some(w) = webview(&app, &id)? {
        w.eval("history.back()").map_err(tauri_error)?;
    }
    Ok(())
}

/// Opens what the page currently shows (or its pinned address) in the default browser.
#[tauri::command]
pub async fn page_open_in_browser(app: AppHandle, id: String, url: String) -> CmdResult<()> {
    let current = match webview(&app, &id)? {
        Some(w) => w.url().ok().filter(|u| matches!(u.scheme(), "http" | "https")),
        None => None,
    };
    let url = match current {
        Some(u) => u,
        None => page_url(&url)?,
    };
    app.opener().open_url(url.as_str(), None::<&str>).map_err(|e| Error::Other(e.to_string()))
}

/// Closes a page's webview (the page was removed from the list).
#[tauri::command]
pub async fn page_close(app: AppHandle, id: String) -> CmdResult<()> {
    if let Some(w) = webview(&app, &id)? {
        w.close().map_err(tauri_error)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_ids_become_safe_labels() {
        assert_eq!(label("p-1a2b_3").unwrap(), "page-p-1a2b_3");
        for bad in ["", "../main", "a b", "main/x", &"x".repeat(65)] {
            assert!(label(bad).is_err(), "{bad:?} should be rejected");
        }
    }

    #[test]
    fn only_web_addresses_can_be_pinned() {
        assert!(page_url(" https://claude.ai/artifact/abc ").is_ok());
        assert!(page_url("http://localhost:3000").is_ok());
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "tauri://localhost", "claude.ai"] {
            assert!(page_url(bad).is_err(), "{bad} should be rejected");
        }
    }
}
