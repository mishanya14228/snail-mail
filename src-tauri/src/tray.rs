//! The menu bar item: Open / Sync / Quit, plus the next meeting, with a countdown in the menu
//! bar during its last hour and a Join item when it has a video call.

use std::sync::Mutex;
use std::time::Duration;

use snail_core::models::EventInstance;
use tauri::image::Image;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_opener::OpenerExt;

use crate::notify::{OPEN_EVENT, OpenTarget};
use crate::{AppState, window};

const TRAY_ID: &str = "snail-tray";
const TRAY_ICON: &[u8] = include_bytes!("../icons/tray/64x64.png");
/// How often the countdown and the next meeting are refreshed.
const TICK: Duration = Duration::from_secs(20);
/// The countdown shows in the menu bar from this long before a meeting.
const COUNTDOWN_FROM_MIN: i64 = 60;
/// A meeting stays "the next one" this long after it started, for late joiners.
const STILL_JOINABLE_MIN: i64 = 10;

/// What the menu items point at, and what was last drawn, so an unchanged menu is not rebuilt.
struct Shown {
    join: Option<String>,
    next: Option<OpenTarget>,
    later: Option<OpenTarget>,
    drawn: String,
}

static SHOWN: Mutex<Shown> = Mutex::new(Shown { join: None, next: None, later: None, drawn: String::new() });

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    TrayIconBuilder::with_id(TRAY_ID)
        .icon_templated(Image::from_bytes(TRAY_ICON)?)
        .tooltip("Snail")
        .menu(&menu(app, None, None)?)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => window::show_main(app),
            "sync" => {
                if let Some(state) = app.try_state::<AppState>() {
                    state.core.sync_all_now();
                }
            }
            "quit" => app.exit(0),
            "join" => {
                let url = SHOWN.lock().ok().and_then(|s| s.join.clone());
                if let Some(url) = url
                    && let Err(e) = app.opener().open_url(url, None::<&str>)
                {
                    tracing::warn!("couldn't open the video call: {e}");
                }
            }
            id @ ("next" | "later") => {
                let target = SHOWN.lock().ok().and_then(|s| if id == "next" { s.next.clone() } else { s.later.clone() });
                window::show_main(app);
                if let Some(target) = target {
                    let _ = app.emit(OPEN_EVENT, &target);
                }
            }
            _ => {}
        })
        .build(app)?;

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            refresh(&app).await;
            tokio::time::sleep(TICK).await;
        }
    });
    Ok(())
}

/// A meeting as the menu shows it.
struct Item<'a> {
    ev: &'a EventInstance,
    start: i64,
}

impl Item<'_> {
    fn target(&self) -> OpenTarget {
        OpenTarget::Event {
            calendar_id: self.ev.calendar_id.clone(),
            event_id: self.ev.event_id.clone(),
            start: self.ev.start.clone(),
        }
    }

    fn title(&self) -> &str {
        if self.ev.title.trim().is_empty() { "(No title)" } else { self.ev.title.trim() }
    }

    fn join_url(&self) -> Option<&str> {
        self.ev.conference_url.as_deref().filter(|u| u.starts_with("https://"))
    }
}

fn clock(ts: i64) -> String {
    jiff::Timestamp::from_second(ts)
        .map(|t| t.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%H:%M").to_string())
        .unwrap_or_default()
}

/// Whole minutes until `start`, rounded up, so "1 min" shows until it begins.
fn minutes_until(start: i64, now: i64) -> i64 {
    (start - now + 59).div_euclid(60)
}

/// "in 12 min", "now", "at 14:00".
fn when(start: i64, now: i64) -> String {
    match minutes_until(start, now) {
        m if m <= 0 => "now".into(),
        m if m < 60 => format!("in {m} min"),
        _ => format!("at {}", clock(start)),
    }
}

/// "Google Meet", "Zoom", ... from a video call link.
pub fn provider(url: &str) -> &'static str {
    let host = url.split("://").nth(1).unwrap_or(url).split(['/', '?']).next().unwrap_or("");
    let is = |d: &str| host == d || host.ends_with(&format!(".{d}"));
    if is("meet.google.com") {
        "Google Meet"
    } else if is("zoom.us") || is("zoom.com") {
        "Zoom"
    } else if is("teams.microsoft.com") || is("teams.live.com") {
        "Teams"
    } else if is("webex.com") {
        "Webex"
    } else {
        "video call"
    }
}

/// Cuts a title for the menu bar, where space is short.
fn short(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let cut: String = s.chars().take(max - 1).collect();
    format!("{}…", cut.trim_end())
}

fn menu(app: &AppHandle, next: Option<&Item>, later: Option<&Item>) -> tauri::Result<Menu<Wry>> {
    let now = jiff::Timestamp::now().as_second();
    let mut b = MenuBuilder::new(app);
    if let Some(n) = next {
        b = b.item(&MenuItemBuilder::with_id("next", format!("{} · {}", n.title(), when(n.start, now))).build(app)?);
        if let Some(url) = n.join_url() {
            b = b.item(&MenuItemBuilder::with_id("join", format!("Join {}", provider(url))).build(app)?);
        }
        if let Some(l) = later {
            b = b.item(&MenuItemBuilder::with_id("later", format!("{}  {}", clock(l.start), l.title())).build(app)?);
        }
        b = b.separator();
    }
    let open = MenuItemBuilder::with_id("open", "Open Snail").build(app)?;
    let sync = MenuItemBuilder::with_id("sync", "Sync Now").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Quit Snail").accelerator("CmdOrCtrl+Q").build(app)?;
    b.items(&[&open, &sync]).separator().items(&[&quit]).build()
}

async fn refresh(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else { return };
    let events = match state.core.upcoming_events(12).await {
        Ok(e) => e,
        Err(e) => {
            tracing::debug!("menu bar: couldn't read upcoming events: {e}");
            return;
        }
    };
    let now = jiff::Timestamp::now().as_second();
    let items: Vec<Item> = events
        .iter()
        .filter_map(|ev| Some(Item { ev, start: ev.start.parse::<jiff::Timestamp>().ok()?.as_second() }))
        .collect();
    // The one on now (if it started only just) beats the next to start.
    let next = items
        .iter()
        .find(|i| i.start <= now && now - i.start < STILL_JOINABLE_MIN * 60)
        .or_else(|| items.iter().find(|i| i.start > now));
    let later = next.and_then(|n| items.iter().find(|i| i.start > n.start.max(now)));

    let countdown = state.core.settings().await.map(|s| s.menu_bar_countdown).unwrap_or(true);
    let title = next.filter(|n| countdown && minutes_until(n.start, now) <= COUNTDOWN_FROM_MIN).map(|n| {
        let m = minutes_until(n.start, now);
        format!("{} · {}", short(n.title(), 22), if m <= 0 { "now".to_string() } else { format!("{m} min") })
    });
    let drawn = format!(
        "{title:?}|{:?}|{:?}",
        next.map(|n| (n.title(), when(n.start, now), n.join_url())),
        later.map(|l| (l.title(), l.start)),
    );

    let Ok(mut shown) = SHOWN.lock() else { return };
    if shown.drawn == drawn {
        return;
    }
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return };
    match menu(app, next, later) {
        Ok(m) => {
            if let Err(e) = tray.set_menu(Some(m)) {
                tracing::debug!("menu bar: {e}");
            }
        }
        Err(e) => tracing::debug!("menu bar: {e}"),
    }
    let _ = tray.set_title(title.as_deref());
    shown.join = next.and_then(|n| n.join_url().map(str::to_string));
    shown.next = next.map(Item::target);
    shown.later = later.map(Item::target);
    shown.drawn = drawn;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn countdown_and_names() {
        assert_eq!(minutes_until(1000, 1000), 0);
        assert_eq!(minutes_until(1001, 1000), 1);
        assert_eq!(minutes_until(1060, 1000), 1);
        assert_eq!(minutes_until(1061, 1000), 2);
        assert_eq!(when(1000, 1200), "now");
        assert_eq!(when(1000 + 12 * 60, 1000), "in 12 min");
        assert_eq!(provider("https://meet.google.com/abc-defg-hij"), "Google Meet");
        assert_eq!(provider("https://acme.zoom.us/j/123"), "Zoom");
        assert_eq!(provider("https://notzoom.us/j/1"), "video call");
        assert_eq!(short("Quarterly planning with the whole team", 10), "Quarterly…");
    }
}
