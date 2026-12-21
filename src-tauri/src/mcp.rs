//! The app's side of the MCP server: the stdio bridge MCP clients start (`snail mcp`), and the
//! approval prompts for "Ask" tools.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use snail_core::mcp::{Approver, AskRequest, Decision};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

use crate::notify::OpenTarget;
use crate::{AppState, MAIN_WINDOW};

/// Event carrying a new [`AskRequest`] to the window.
pub const ASK_EVENT: &str = "snail://mcp-ask";
/// Event carrying the id of a request that was answered or timed out.
pub const ASK_DONE_EVENT: &str = "snail://mcp-ask-done";
/// An unanswered request is declined after this long.
pub const ASK_TIMEOUT: Duration = Duration::from_secs(120);

// ---------------------------------------------------------------------------------------------
// Bridge

/// Where the release app keeps its data, and so its socket.
fn default_socket() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("SNAIL_DATA_DIR") {
        return Some(PathBuf::from(dir).join("mcp.sock"));
    }
    let home = PathBuf::from(std::env::var_os("HOME")?);
    Some(home.join("Library/Application Support/dev.snail.mail/mcp.sock"))
}

/// The command line an MCP client should run to reach this app's server.
pub fn client_command(socket: &std::path::Path) -> (String, Vec<String>) {
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| "snail".into());
    let mut args = vec!["mcp".to_string()];
    if default_socket().as_deref() != Some(socket) {
        args.push("--socket".into());
        args.push(socket.to_string_lossy().into_owned());
    }
    (exe, args)
}

/// `snail mcp [--socket PATH]`: relays stdin and stdout to the running app's MCP socket.
/// Returns the process exit code.
pub fn bridge(args: Vec<OsString>) -> i32 {
    let mut socket = None;
    let mut it = args.into_iter();
    while let Some(arg) = it.next() {
        if arg == "--socket" {
            socket = it.next().map(PathBuf::from);
        } else {
            eprintln!("snail mcp: unknown argument {}", arg.to_string_lossy());
            return 2;
        }
    }
    let Some(socket) = socket.or_else(default_socket) else {
        eprintln!("snail mcp: HOME is not set");
        return 2;
    };
    let stream = match std::os::unix::net::UnixStream::connect(&socket) {
        Ok(s) => s,
        Err(e) => {
            eprintln!(
                "Snail is not running, or its MCP server is off. Open Snail and turn it on in Settings › MCP. \
                 ({}: {e})",
                socket.display()
            );
            return 1;
        }
    };
    let mut up = match stream.try_clone() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("snail mcp: {e}");
            return 1;
        }
    };
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut up);
        let _ = up.shutdown(std::net::Shutdown::Write);
    });
    let mut down = stream;
    let mut out = std::io::stdout().lock();
    let _ = std::io::copy(&mut down, &mut out);
    let _ = out.flush();
    0
}

// ---------------------------------------------------------------------------------------------
// Approval prompts

/// Requests waiting for the user, by id.
#[derive(Default)]
pub struct Asks {
    pending: Mutex<HashMap<String, (AskRequest, oneshot::Sender<Decision>)>>,
}

impl Asks {
    pub fn list(&self) -> Vec<AskRequest> {
        self.pending.lock().unwrap().values().map(|(r, _)| r.clone()).collect()
    }

    /// Returns false when the request is gone (answered, timed out).
    pub fn answer(&self, app: &AppHandle, id: &str, decision: Decision) -> bool {
        let entry = self.pending.lock().unwrap().remove(id);
        let _ = app.emit(ASK_DONE_EVENT, id);
        match entry {
            Some((_, tx)) => tx.send(decision).is_ok(),
            None => false,
        }
    }
}

pub fn approver(app: AppHandle, asks: Arc<Asks>) -> Approver {
    Arc::new(move |request: AskRequest| {
        let (tx, rx) = oneshot::channel();
        let id = request.id.clone();
        asks.pending.lock().unwrap().insert(id.clone(), (request.clone(), tx));
        let _ = app.emit(ASK_EVENT, &request);
        alert(&app, &request);
        let (app, asks) = (app.clone(), Arc::clone(&asks));
        Box::pin(async move {
            match tokio::time::timeout(ASK_TIMEOUT, rx).await {
                Ok(Ok(decision)) => decision,
                Ok(Err(_)) => Decision::Deny,
                Err(_) => {
                    asks.pending.lock().unwrap().remove(&id);
                    let _ = app.emit(ASK_DONE_EVENT, &id);
                    Decision::Timeout
                }
            }
        })
    })
}

/// The prompt shows in the window; when the user is elsewhere, a notification says so.
fn alert(app: &AppHandle, request: &AskRequest) {
    let Some(window) = app.get_window(MAIN_WINDOW) else { return };
    let in_front = window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false);
    if in_front {
        return;
    }
    let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
    if let Some(state) = app.try_state::<AppState>() {
        let body = request
            .fields
            .first()
            .map(|f| f.value.lines().next().unwrap_or("").to_string())
            .unwrap_or_default();
        state.notifications.mcp_ask(&request.title, &body, OpenTarget::Mcp);
    }
}
