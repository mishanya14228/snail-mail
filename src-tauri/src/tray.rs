use tauri::image::Image;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager};

use crate::{AppState, window};

const TRAY_ICON: &[u8] = include_bytes!("../icons/tray/64x64.png");

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItemBuilder::with_id("open", "Open Snail").build(app)?;
    let sync = MenuItemBuilder::with_id("sync", "Sync Now").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Quit Snail").accelerator("CmdOrCtrl+Q").build(app)?;
    let menu = MenuBuilder::new(app).items(&[&open, &sync]).separator().items(&[&quit]).build()?;

    TrayIconBuilder::with_id("snail-tray")
        .icon_templated(Image::from_bytes(TRAY_ICON)?)
        .tooltip("Snail")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => window::show_main(app),
            "sync" => {
                if let Some(state) = app.try_state::<AppState>() {
                    state.core.sync_all_now();
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}
