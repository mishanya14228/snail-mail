//! Events the core pushes to its host (the Tauri shell or the CLI).
//!
//! "Something changed" notifications are coalesced: a sync that touches hundreds of messages
//! produces one `Changed` event every [`FLUSH_EVERY`] at most, instead of an event per row.

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tokio::sync::mpsc;

use crate::models::SyncStatus;

pub const FLUSH_EVERY: Duration = Duration::from_millis(300);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeSet {
    pub mail: bool,
    pub folders: bool,
    pub calendar: bool,
    pub accounts: bool,
    /// New sender logos were downloaded.
    pub logos: bool,
}

impl ChangeSet {
    pub const MAIL: ChangeSet = ChangeSet { mail: true, folders: true, calendar: false, accounts: false, logos: false };
    pub const CALENDAR: ChangeSet = ChangeSet { mail: false, folders: false, calendar: true, accounts: false, logos: false };
    pub const ACCOUNTS: ChangeSet = ChangeSet { mail: true, folders: true, calendar: true, accounts: true, logos: false };

    pub fn merge(&mut self, other: ChangeSet) {
        self.mail |= other.mail;
        self.folders |= other.folders;
        self.calendar |= other.calendar;
        self.accounts |= other.accounts;
        self.logos |= other.logos;
    }

    pub fn is_empty(&self) -> bool {
        !(self.mail || self.folders || self.calendar || self.accounts || self.logos)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewMailItem {
    pub account_id: String,
    pub account_email: String,
    pub thread_id: i64,
    pub message_id: i64,
    pub from_name: Option<String>,
    pub from_email: Option<String>,
    pub subject: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderAlert {
    pub calendar_id: String,
    pub event_id: String,
    pub calendar_name: String,
    pub title: String,
    pub all_day: bool,
    /// Same format as `EventInstance::start`.
    pub start: String,
    pub location: Option<String>,
    pub conference_url: Option<String>,
    pub minutes_before: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", content = "payload", rename_all = "camelCase")]
pub enum CoreEvent {
    Changed(ChangeSet),
    SyncStatus(SyncStatus),
    NewMail(Vec<NewMailItem>),
    Reminder(ReminderAlert),
    /// Unread messages in all inboxes, for the Dock badge.
    UnreadCount(i64),
}

pub trait EventSink: Send + Sync + 'static {
    fn emit(&self, event: CoreEvent);
}

impl<F: Fn(CoreEvent) + Send + Sync + 'static> EventSink for F {
    fn emit(&self, event: CoreEvent) {
        self(event)
    }
}

/// A sink that drops everything (tests).
pub struct NullSink;
impl EventSink for NullSink {
    fn emit(&self, _event: CoreEvent) {}
}

#[derive(Clone)]
pub struct EventBus {
    tx: mpsc::UnboundedSender<CoreEvent>,
}

impl EventBus {
    /// Starts the coalescing task; must be called inside a tokio runtime.
    pub fn new(sink: Arc<dyn EventSink>) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(coalesce(rx, sink));
        Self { tx }
    }

    pub fn changed(&self, changes: ChangeSet) {
        if !changes.is_empty() {
            let _ = self.tx.send(CoreEvent::Changed(changes));
        }
    }

    pub fn emit(&self, event: CoreEvent) {
        let _ = self.tx.send(event);
    }
}

async fn coalesce(mut rx: mpsc::UnboundedReceiver<CoreEvent>, sink: Arc<dyn EventSink>) {
    let mut pending = ChangeSet::default();
    let mut pending_unread: Option<i64> = None;
    let mut deadline: Option<tokio::time::Instant> = None;

    loop {
        let next = match deadline {
            Some(at) => tokio::select! {
                ev = rx.recv() => ev.map(Some),
                _ = tokio::time::sleep_until(at) => Some(None),
            },
            None => rx.recv().await.map(Some),
        };

        match next {
            // Channel closed: flush and stop.
            None => {
                flush(&sink, &mut pending, &mut pending_unread);
                break;
            }
            // Deadline reached.
            Some(None) => {
                flush(&sink, &mut pending, &mut pending_unread);
                deadline = None;
            }
            Some(Some(CoreEvent::Changed(c))) => {
                pending.merge(c);
                deadline.get_or_insert_with(|| tokio::time::Instant::now() + FLUSH_EVERY);
            }
            Some(Some(CoreEvent::UnreadCount(n))) => {
                pending_unread = Some(n);
                deadline.get_or_insert_with(|| tokio::time::Instant::now() + FLUSH_EVERY);
            }
            Some(Some(other)) => {
                // Make sure the UI has the data before it is told about new mail.
                if matches!(other, CoreEvent::NewMail(_)) {
                    flush(&sink, &mut pending, &mut pending_unread);
                    deadline = None;
                }
                sink.emit(other);
            }
        }
    }
}

fn flush(sink: &Arc<dyn EventSink>, pending: &mut ChangeSet, unread: &mut Option<i64>) {
    if !pending.is_empty() {
        sink.emit(CoreEvent::Changed(std::mem::take(pending)));
    }
    if let Some(n) = unread.take() {
        sink.emit(CoreEvent::UnreadCount(n));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[tokio::test(start_paused = true)]
    async fn bursts_of_changes_coalesce_into_one_event() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = Arc::clone(&seen);
        let bus = EventBus::new(Arc::new(move |e: CoreEvent| s.lock().unwrap().push(e)));
        for _ in 0..50 {
            bus.changed(ChangeSet::MAIL);
        }
        bus.changed(ChangeSet::CALENDAR);
        tokio::time::sleep(Duration::from_millis(400)).await;
        let events = seen.lock().unwrap();
        assert_eq!(events.len(), 1);
        match &events[0] {
            CoreEvent::Changed(c) => assert!(c.mail && c.calendar && !c.accounts),
            other => panic!("unexpected {other:?}"),
        }
    }
}
