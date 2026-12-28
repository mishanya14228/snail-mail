//! Native notifications for new mail and event reminders, and routing their clicks back into
//! the app (bring the window forward and open the message or event).

use std::collections::HashMap;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use snail_core::events::{NewMailItem, ReminderAlert};
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::{Action, ActionType, NotificationExt};
use tauri_plugin_opener::OpenerExt;

use crate::window;

/// Event sent to the frontend when the user clicked a notification.
pub const OPEN_EVENT: &str = "snail://open";

/// More new messages than this at once are summarised in one notification.
const MAX_INDIVIDUAL: usize = 3;

/// The action type of reminders for events with a video call: a "Join" button.
const JOIN_TYPE: &str = "event-join";
const JOIN_ACTION: &str = "join";

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OpenTarget {
    #[serde(rename_all = "camelCase")]
    Thread { account_id: String, thread_id: i64 },
    Inbox,
    #[serde(rename_all = "camelCase")]
    Event { calendar_id: String, event_id: String, start: String },
    #[serde(rename_all = "camelCase")]
    Test { id: i32 },
    /// An app is waiting for an MCP approval; the prompt is already in the window.
    Mcp,
}

pub struct NotificationRouter {
    app: AppHandle,
    next_id: AtomicI32,
    targets: Arc<Mutex<HashMap<i32, OpenTarget>>>,
    /// Video call links of shown reminders, for their Join button.
    joins: Arc<Mutex<HashMap<i32, String>>>,
}

impl NotificationRouter {
    pub fn new(app: &AppHandle) -> Self {
        let targets: Arc<Mutex<HashMap<i32, OpenTarget>>> = Arc::default();
        let joins: Arc<Mutex<HashMap<i32, String>>> = Arc::default();
        let click_targets = Arc::clone(&targets);
        let click_joins = Arc::clone(&joins);
        let click_app = app.clone();
        let join = Action::builder(JOIN_ACTION, "Join").build();
        if let Err(e) = app
            .notification()
            .register_action_types(vec![ActionType::builder(JOIN_TYPE).actions(vec![join]).build()])
        {
            tracing::warn!("couldn't add the Join button to reminders: {e}");
        }
        let _ = app.notification().on_action(move |performed| {
            if performed.action_id() == JOIN_ACTION {
                let url = performed
                    .notification()
                    .and_then(|n| click_joins.lock().ok()?.remove(&n.id()));
                if let Some(url) = url
                    && let Err(e) = click_app.opener().open_url(url, None::<&str>)
                {
                    tracing::warn!("couldn't open the video call: {e}");
                }
                return;
            }
            if performed.action_id() != "tap" {
                return;
            }
            let target = performed
                .notification()
                .and_then(|n| click_targets.lock().ok()?.remove(&n.id()));
            window::show_main(&click_app);
            if let Some(target) = target {
                tracing::debug!(?target, "notification clicked");
                let _ = click_app.emit(OPEN_EVENT, &target);
            }
        });
        Self { app: app.clone(), next_id: AtomicI32::new(1), targets, joins }
    }

    /// `sound` is a setting value: "default", "none" or a macOS system sound name.
    fn show(&self, title: &str, body: &str, target: OpenTarget, sound: &str) -> i32 {
        self.show_with(title, body, target, sound, None)
    }

    /// Like `show`; with `join`, the notification gets a Join button that opens that link.
    fn show_with(&self, title: &str, body: &str, target: OpenTarget, sound: &str, join: Option<String>) -> i32 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut map) = self.targets.lock() {
            // Keep the table bounded; old notifications have long left the screen.
            if map.len() > 500 {
                map.clear();
            }
            map.insert(id, target);
        }
        let mut builder = self.app.notification().builder().id(id).title(title).body(body);
        if let Some(url) = join {
            if let Ok(mut map) = self.joins.lock() {
                if map.len() > 200 {
                    map.clear();
                }
                map.insert(id, url);
            }
            builder = builder.action_type_id(JOIN_TYPE);
        }
        match sound {
            "none" | "" => {}
            // The constant macOS (NSUserNotification) reads as "play the default sound".
            "default" => builder = builder.sound("NSUserNotificationDefaultSoundName"),
            name => builder = builder.sound(name),
        }
        let result = builder.show();
        if let Err(e) = result {
            tracing::warn!("notification failed: {e}");
        }
        id
    }

    pub fn new_mail(&self, items: &[NewMailItem], sound: &str) {
        if items.is_empty() {
            return;
        }
        if items.len() > MAX_INDIVIDUAL {
            let mut senders: Vec<String> = Vec::new();
            for item in items {
                let s = sender(item);
                if !senders.contains(&s) {
                    senders.push(s);
                }
            }
            let shown: Vec<_> = senders.iter().take(3).cloned().collect();
            let mut body = format!("From {}", shown.join(", "));
            if senders.len() > shown.len() {
                body.push_str(&format!(" and {} more", senders.len() - shown.len()));
            }
            self.show(&format!("{} new messages", items.len()), &body, OpenTarget::Inbox, sound);
            return;
        }
        // One sound for a batch, not one per banner.
        for (i, item) in items.iter().enumerate() {
            let subject = if item.subject.trim().is_empty() { "(no subject)" } else { item.subject.trim() };
            let body = if item.snippet.is_empty() { subject.to_string() } else { format!("{subject}\n{}", item.snippet) };
            self.show(
                &sender(item),
                &body,
                OpenTarget::Thread { account_id: item.account_id.clone(), thread_id: item.thread_id },
                if i == 0 { sound } else { "none" },
            );
        }
    }

    pub fn reminder(&self, alert: &ReminderAlert, sound: &str) {
        let when = describe_start(alert);
        let mut body = when;
        if let Some(loc) = alert.location.as_deref().filter(|l| !l.is_empty()) {
            body.push_str(&format!(" · {loc}"));
        }
        if alert.conference_url.is_some() {
            body.push_str(" · video call");
        }
        let title = if alert.title.is_empty() { "(No title)" } else { &alert.title };
        let join = alert.conference_url.clone().filter(|u| u.starts_with("https://"));
        self.show_with(
            title,
            &body,
            OpenTarget::Event {
                calendar_id: alert.calendar_id.clone(),
                event_id: alert.event_id.clone(),
                start: alert.start.clone(),
            },
            sound,
            join,
        );
    }

    pub fn mcp_ask(&self, title: &str, body: &str, target: OpenTarget) {
        self.show(title, body, target, "default");
    }

    pub fn test(&self, sound: &str) -> i32 {
        let id = self.next_id.load(Ordering::Relaxed);
        self.show(
            "Snail notifications work",
            "Click this notification to check that clicks reach Snail.",
            OpenTarget::Test { id },
            sound,
        )
    }
}

fn sender(item: &NewMailItem) -> String {
    item.from_name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .or_else(|| item.from_email.clone())
        .unwrap_or_else(|| "New message".into())
}

/// "Now", "In 10 minutes · 14:00", "Tomorrow (all day)".
fn describe_start(alert: &ReminderAlert) -> String {
    if alert.all_day {
        return match alert.minutes_before {
            m if m <= 0 => "Today (all day)".into(),
            m if m <= 24 * 60 => "Tomorrow (all day)".into(),
            _ => format!("{} (all day)", alert.start),
        };
    }
    let time = alert
        .start
        .parse::<jiff::Timestamp>()
        .map(|ts| ts.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%H:%M").to_string())
        .unwrap_or_default();
    match alert.minutes_before {
        m if m <= 0 => format!("Now · {time}"),
        m if m < 60 => format!("In {m} min · {time}"),
        m if m % 60 == 0 && m < 24 * 60 => format!("In {} h · {time}", m / 60),
        m => format!("In {} h {} min · {time}", m / 60, m % 60),
    }
}
