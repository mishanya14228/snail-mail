//! Snail desktop shell: windows, tray, notifications and the IPC commands over `snail-core`.

mod commands;
mod macos;
mod mcp;
mod notify;
mod tray;
mod window;

use std::path::PathBuf;
use std::sync::Arc;

use snail_core::events::CoreEvent;
use snail_core::secrets::SecretStoreKind;
use snail_core::{Core, CoreConfig};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

/// Label of the one main window.
pub const MAIN_WINDOW: &str = "main";
/// Event name for everything the core reports to the frontend.
pub const CORE_EVENT: &str = "snail://core";

pub struct AppState {
    pub core: Core,
    pub notifications: notify::NotificationRouter,
    pub data_dir: PathBuf,
    pub secret_store: SecretStoreKind,
    pub mcp: snail_core::mcp::McpServer,
    pub asks: Arc<mcp::Asks>,
}

/// Entry point of `snail mcp`; see [`mcp::bridge`].
pub fn mcp_bridge(args: Vec<std::ffi::OsString>) -> i32 {
    mcp::bridge(args)
}

pub fn run() {
    init_tracing();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| window::show_main(app)))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            setup(app)?;
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } if window.label() == MAIN_WINDOW => {
                // Keep running in the background: closing only hides the window.
                api.prevent_close();
                let _ = window.hide();
            }
            WindowEvent::Focused(true) if window.label() == MAIN_WINDOW => {
                if let Some(state) = window.app_handle().try_state::<AppState>() {
                    state.core.on_app_focus();
                }
            }
            _ => {}
        })
        .invoke_handler(commands::handler())
        .build(tauri::generate_context!())
        .expect("error while building Snail");

    app.run(|app, event| match event {
        // Dock icon clicked while the window is hidden.
        RunEvent::Reopen { .. } => window::show_main(app),
        RunEvent::Exit => {
            if let Some(state) = app.try_state::<AppState>() {
                state.mcp.remove_socket();
                state.core.shutdown();
            }
        }
        _ => {}
    });
}

fn setup(app: &mut tauri::App) -> anyhow::Result<()> {
    let handle = app.handle().clone();
    let dev = tauri::is_dev();

    let data_dir = match std::env::var_os("SNAIL_DATA_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => {
            let base = app.path().app_data_dir()?;
            if dev { base.join("dev") } else { base }
        }
    };
    let secret_store = match std::env::var("SNAIL_SECRET_STORE") {
        Ok(v) => v.parse()?,
        Err(_) if dev => SecretStoreKind::File,
        Err(_) => SecretStoreKind::Keychain,
    };

    let notifications = notify::NotificationRouter::new(&handle);

    let sink_handle = handle.clone();
    let sink = Arc::new(move |event: CoreEvent| dispatch_core_event(&sink_handle, event));
    let config = CoreConfig::new(data_dir.clone(), secret_store);
    let core = tauri::async_runtime::block_on(async move { Core::open(config, sink) })?;

    let asks = Arc::new(mcp::Asks::default());
    let mcp_server = snail_core::mcp::McpServer::new(
        core.clone(),
        core.paths.mcp_socket(),
        mcp::approver(handle.clone(), Arc::clone(&asks)),
    );
    app.manage(AppState { core: core.clone(), notifications, data_dir, secret_store, mcp: mcp_server.clone(), asks });

    window::create_main(&handle)?;
    tray::create(&handle)?;
    macos::keep_awake_for_sync();
    macos::present_notifications_while_active();

    // Start background sync once the window exists.
    tauri::async_runtime::spawn(async move {
        core.start().await;
    });
    // Listens only if the user turned the MCP server on.
    tauri::async_runtime::spawn(async move {
        let _ = mcp_server.apply().await;
    });
    Ok(())
}

/// Routes core events: data changes go to the frontend, alerts become notifications.
fn dispatch_core_event(app: &tauri::AppHandle, event: CoreEvent) {
    match &event {
        CoreEvent::UnreadCount(n) => window::set_badge(app, *n),
        // Notifications read the sound settings first, so they go out from a task.
        CoreEvent::NewMail(items) => {
            let (app, items) = (app.clone(), items.clone());
            tauri::async_runtime::spawn(async move {
                if let Some(state) = app.try_state::<AppState>() {
                    let sound = state.core.settings().await.map(|s| s.mail_sound).unwrap_or_else(|_| "default".into());
                    state.notifications.new_mail(&items, &sound);
                }
            });
        }
        CoreEvent::Reminder(alert) => {
            let (app, alert) = (app.clone(), alert.clone());
            tauri::async_runtime::spawn(async move {
                if let Some(state) = app.try_state::<AppState>() {
                    let sound = state.core.settings().await.map(|s| s.event_sound).unwrap_or_else(|_| "default".into());
                    state.notifications.reminder(&alert, &sound);
                }
            });
        }
        CoreEvent::Changed(_) | CoreEvent::SyncStatus(_) => {}
    }
    let _ = app.emit(CORE_EVENT, &event);
}

fn init_tracing() {
    use tracing_subscriber::EnvFilter;
    let filter = EnvFilter::try_from_env("SNAIL_LOG")
        .unwrap_or_else(|_| EnvFilter::new("info,snail=debug,snail_lib=debug,snail_core=debug"));
    let fmt = tracing_subscriber::fmt().with_env_filter(filter).with_target(false);
    match log_file() {
        Some(file) => {
            let _ = fmt.with_ansi(false).with_writer(std::sync::Mutex::new(file)).try_init();
        }
        None => {
            let _ = fmt.try_init();
        }
    }
}

/// Release builds launched from Finder have nowhere to print to, so they log to
/// ~/Library/Logs/Snail/snail.log. The previous file is kept as snail.log.1 once it passes 5 MB.
fn log_file() -> Option<std::fs::File> {
    if cfg!(debug_assertions) || !cfg!(target_os = "macos") {
        return None;
    }
    let dir = PathBuf::from(std::env::var_os("HOME")?).join("Library/Logs/Snail");
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join("snail.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > 5 * 1024 * 1024) {
        let _ = std::fs::rename(&path, dir.join("snail.log.1"));
    }
    std::fs::OpenOptions::new().create(true).append(true).open(path).ok()
}
