//! Background work: one worker per account (mail and calendar sync, queued actions), an IDLE
//! task per mail account, a sleep/wake watchdog and the reminder ticker.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use tokio::sync::{Notify, watch};
use tokio::task::JoinHandle;

use crate::Core;
use crate::db::{Priority, now_ts};
use crate::error::Error;
use crate::events::{ChangeSet, CoreEvent, NewMailItem};
use crate::mail::sync::MailSyncRequest;
use crate::models::{AccountKind, AccountStatus, SyncStatus};

/// Focus refreshes closer together than this are skipped.
const FOCUS_DEBOUNCE: Duration = Duration::from_secs(20);
/// The folder list is refreshed this often.
const FOLDER_LIST_EVERY: Duration = Duration::from_secs(30 * 60);
const WATCHDOG_EVERY: Duration = Duration::from_secs(10);
const REMINDER_EVERY: Duration = Duration::from_secs(15);
/// The background download of all mail works in slices this long, then checks for other work.
const BACKFILL_SLICE: Duration = Duration::from_secs(15);

#[derive(Debug, Default, Clone)]
struct Requests {
    mail: bool,
    inbox: bool,
    calendar: bool,
    ops: bool,
    bodies: bool,
    list_folders: bool,
    folders: Vec<i64>,
}

impl Requests {
    fn is_empty(&self) -> bool {
        !self.bodies && !self.is_urgent()
    }

    /// Work that goes ahead of the background download of older mail.
    fn is_urgent(&self) -> bool {
        self.mail || self.inbox || self.calendar || self.ops || self.list_folders || !self.folders.is_empty()
    }
}

struct Worker {
    pending: Mutex<Requests>,
    wake: Notify,
    reset_idle: Arc<Notify>,
    stop: watch::Sender<bool>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
}

impl Worker {
    fn request(&self, f: impl FnOnce(&mut Requests)) {
        f(&mut self.pending.lock().expect("worker poisoned"));
        self.wake.notify_one();
    }
}

#[derive(Default)]
pub struct Scheduler {
    workers: Mutex<HashMap<String, Arc<Worker>>>,
    last_focus_sync: Mutex<Option<Instant>>,
    global_tasks: Mutex<Vec<JoinHandle<()>>>,
    pub(crate) syncing: Mutex<HashSet<String>>,
    /// Wakes the sender-logo downloader after mail arrives.
    pub(crate) logo_wake: tokio::sync::Notify,
}

impl Scheduler {
    fn worker(&self, account_id: &str) -> Option<Arc<Worker>> {
        self.workers.lock().expect("scheduler poisoned").get(account_id).cloned()
    }

    fn all(&self) -> Vec<Arc<Worker>> {
        self.workers.lock().expect("scheduler poisoned").values().cloned().collect()
    }
}

impl Core {
    /// Starts background sync for every account plus the global timers.
    pub async fn start(&self) {
        tracing::info!("background sync starting");
        {
            let mut g = self.scheduler.global_tasks.lock().expect("scheduler poisoned");
            g.push(tokio::spawn(watchdog(self.clone())));
            g.push(tokio::spawn(reminder_ticker(self.clone())));
            g.push(tokio::spawn(crate::logos::run(self.clone())));
        }
        match self.accounts().await {
            Ok(accounts) => {
                for a in accounts {
                    self.start_account(&a.id).await;
                }
            }
            Err(e) => tracing::error!("could not load accounts: {e}"),
        }
        self.publish_unread_count().await;
    }

    /// (Re)starts an account's worker and IDLE task, and syncs it right away.
    pub async fn start_account(&self, account_id: &str) {
        self.stop_account(account_id).await;
        let (stop_tx, stop_rx) = watch::channel(false);
        let worker = Arc::new(Worker {
            pending: Mutex::new(Requests { mail: true, calendar: true, list_folders: true, ..Default::default() }),
            wake: Notify::new(),
            reset_idle: Arc::new(Notify::new()),
            stop: stop_tx,
            tasks: Mutex::new(Vec::new()),
        });
        let main = tokio::spawn(run_worker(self.clone(), account_id.to_string(), Arc::clone(&worker), stop_rx.clone()));
        let idle = tokio::spawn(crate::mail::idle::run(
            self.clone(),
            account_id.to_string(),
            stop_rx,
            Arc::clone(&worker.reset_idle),
        ));
        worker.tasks.lock().expect("worker poisoned").extend([main, idle]);
        self.scheduler.workers.lock().expect("scheduler poisoned").insert(account_id.to_string(), worker);
    }

    pub async fn stop_account(&self, account_id: &str) {
        let worker = self.scheduler.workers.lock().expect("scheduler poisoned").remove(account_id);
        if let Some(w) = worker {
            let _ = w.stop.send(true);
            let tasks: Vec<_> = w.tasks.lock().expect("worker poisoned").drain(..).collect();
            for t in tasks {
                // Give tasks a moment to log out cleanly, then cut them off.
                let abort = t.abort_handle();
                if tokio::time::timeout(Duration::from_secs(3), t).await.is_err() {
                    abort.abort();
                }
            }
        }
        self.imap_pool.close(account_id).await;
        self.scheduler.syncing.lock().expect("scheduler poisoned").remove(account_id);
    }

    /// The window gained focus: refresh everything, at most every 20 seconds.
    pub fn on_app_focus(&self) {
        {
            let mut last = self.scheduler.last_focus_sync.lock().expect("scheduler poisoned");
            if last.is_some_and(|t| t.elapsed() < FOCUS_DEBOUNCE) {
                return;
            }
            *last = Some(Instant::now());
        }
        tracing::debug!("app focused: refreshing");
        self.sync_all_now();
    }

    /// "Sync now" from the tray or the UI. Also re-reads the folder list, so folders created,
    /// renamed or deleted elsewhere (a Gmail label renamed on the web) show up right away.
    pub fn sync_all_now(&self) {
        for w in self.scheduler.all() {
            w.request(|r| {
                r.mail = true;
                r.calendar = true;
                r.list_folders = true;
            });
        }
    }

    pub fn request_mail_sync(&self, account_id: &str) {
        if let Some(w) = self.scheduler.worker(account_id) {
            w.request(|r| r.mail = true);
        }
    }

    pub fn request_inbox_sync(&self, account_id: &str) {
        if let Some(w) = self.scheduler.worker(account_id) {
            w.request(|r| r.inbox = true);
        }
    }

    pub fn request_folder_sync(&self, account_id: &str, folder_id: i64) {
        if let Some(w) = self.scheduler.worker(account_id) {
            w.request(|r| {
                if !r.folders.contains(&folder_id) {
                    r.folders.push(folder_id);
                }
            });
        }
    }

    pub fn request_body_pass(&self, account_id: &str) {
        if let Some(w) = self.scheduler.worker(account_id) {
            w.request(|r| r.bodies = true);
        }
    }

    pub fn request_calendar_sync(&self, account_id: &str) {
        if let Some(w) = self.scheduler.worker(account_id) {
            w.request(|r| r.calendar = true);
        }
    }

    /// Sends queued actions at `not_before` (Unix seconds), after the undo window.
    pub fn request_ops_flush(&self, account_id: &str, not_before: i64) {
        let Some(w) = self.scheduler.worker(account_id) else { return };
        let delay = (not_before - now_ts()).max(0) as u64;
        if delay == 0 {
            w.request(|r| r.ops = true);
            return;
        }
        let weak = Arc::downgrade(&w);
        tokio::spawn(async move {
            // One extra second so the op is due when the worker looks.
            tokio::time::sleep(Duration::from_secs(delay + 1)).await;
            if let Some(w) = weak.upgrade() {
                w.request(|r| r.ops = true);
            }
        });
    }

    /// Wakes workers so they re-read settings (e.g. a new poll interval).
    pub fn wake_all_workers(&self) {
        for w in self.scheduler.all() {
            w.wake.notify_one();
        }
    }

    /// Raises notifications for new inbox mail, unless they are turned off app-wide.
    pub(crate) async fn notify_new_mail(&self, _account_id: &str, items: Vec<NewMailItem>) {
        if items.is_empty() || !self.settings().await.map(|s| s.notify_mail).unwrap_or(true) {
            return;
        }
        self.events.emit(CoreEvent::NewMail(items));
    }

    pub(crate) fn emit_status(&self, account_id: &str, status: AccountStatus, message: Option<String>, syncing: bool) {
        self.events.emit(CoreEvent::SyncStatus(SyncStatus {
            account_id: account_id.to_string(),
            status,
            message,
            syncing,
        }));
    }

    pub fn is_syncing(&self, account_id: &str) -> bool {
        self.scheduler.syncing.lock().expect("scheduler poisoned").contains(account_id)
    }

    fn set_syncing(&self, account_id: &str, on: bool) {
        let changed = {
            let mut s = self.scheduler.syncing.lock().expect("scheduler poisoned");
            if on { s.insert(account_id.to_string()) } else { s.remove(account_id) }
        };
        if changed {
            self.events.changed(ChangeSet { accounts: true, ..Default::default() });
        }
    }

    /// Stops background work before the process exits.
    pub fn shutdown(&self) {
        for w in self.scheduler.all() {
            let _ = w.stop.send(true);
        }
        for t in self.scheduler.global_tasks.lock().expect("scheduler poisoned").drain(..) {
            t.abort();
        }
        self.db.close();
    }
}

async fn run_worker(core: Core, account_id: String, w: Arc<Worker>, mut stop: watch::Receiver<bool>) {
    let mut failures: u32 = 0;
    let mut next_poll = tokio::time::Instant::now();
    let mut last_folder_list = Instant::now();
    // Older mail still to download (accounts with full sync); checked again after each full sync.
    let mut backfill_due = false;

    loop {
        if *stop.borrow() {
            return;
        }
        // The background download keeps the worker busy past the poll time; poll anyway.
        if tokio::time::Instant::now() >= next_poll {
            w.request(|r| {
                r.mail = true;
                r.calendar = true;
            });
        }
        let req = std::mem::take(&mut *w.pending.lock().expect("worker poisoned"));
        if backfill_due && !req.is_urgent() {
            // Listing every message comes before downloading bodies: the lists and search fill in
            // first. Bodies wait for their turn.
            if req.bodies {
                w.pending.lock().expect("worker poisoned").bodies = true;
            }
            let urgent = {
                let w = Arc::clone(&w);
                let stop = stop.clone();
                move || *stop.borrow() || w.pending.lock().expect("worker poisoned").is_urgent()
            };
            match core.backfill_mail(&account_id, BACKFILL_SLICE, urgent).await {
                Ok(more) => backfill_due = more,
                Err(e) => {
                    // Picked up again after the next successful sync.
                    tracing::warn!(account = %account_id, "downloading older mail failed: {e}");
                    backfill_due = false;
                }
            }
            if !backfill_due {
                w.request(|r| r.bodies = true);
            }
            continue;
        }
        if req.is_empty() {
            tokio::select! {
                _ = w.wake.notified() => {}
                _ = tokio::time::sleep_until(next_poll) => {
                    w.request(|r| { r.mail = true; r.calendar = true; });
                }
                _ = stop.changed() => return,
            }
            continue;
        }

        let account = match core.account(&account_id).await {
            Ok(a) => a,
            Err(Error::NotFound(_)) => return,
            Err(e) => {
                tracing::error!("worker could not load its account: {e}");
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            }
        };
        let poll = Duration::from_secs(core.settings().await.map(|s| s.poll_minutes).unwrap_or(5) as u64 * 60);
        let full_cycle = req.mail || req.calendar;
        core.set_syncing(&account_id, true);
        core.emit_status(&account_id, account.status, account.status_message.clone(), true);

        let mut result: crate::Result<()> = Ok(());
        let mut more_bodies = false;

        if req.mail || req.inbox || req.list_folders || !req.folders.is_empty() {
            let list = req.list_folders || last_folder_list.elapsed() > FOLDER_LIST_EVERY;
            let mreq = MailSyncRequest { inbox_only: req.inbox && !req.mail, list_folders: list, folders: req.folders.clone() };
            match core.sync_mail_account(&account_id, &mreq).await {
                Ok(more) => {
                    more_bodies = more;
                    if list {
                        last_folder_list = Instant::now();
                    }
                }
                Err(e) => result = Err(e),
            }
        } else {
            // A mail sync covers both of these; on their own they run independently.
            if req.ops
                && let Err(e) = core.flush_pending_ops(&account_id).await
            {
                result = Err(e);
            }
            if req.bodies && result.is_ok() {
                match core.body_pass(&account_id, Duration::from_secs(20)).await {
                    Ok(more) => more_bodies = more,
                    Err(e) => result = Err(e),
                }
            }
        }

        if req.calendar && account.kind == AccountKind::Google && account.calendar_enabled && result.is_ok()
            && let Err(e) = core.sync_calendars(&account_id).await
        {
            result = Err(e);
        }
        core.set_syncing(&account_id, false);

        match result {
            Ok(()) => {
                failures = 0;
                if full_cycle {
                    next_poll = tokio::time::Instant::now() + poll;
                    let id = account_id.clone();
                    let _ = core
                        .db
                        .write(Priority::Low, move |c| {
                            c.execute(
                                "UPDATE accounts SET last_sync_at = ?2,
                                   status = CASE WHEN status = 'needsAuth' THEN status ELSE 'ok' END,
                                   status_message = CASE WHEN status = 'needsAuth' THEN status_message ELSE NULL END
                                 WHERE id = ?1",
                                rusqlite::params![id, now_ts()],
                            )?;
                            Ok(())
                        })
                        .await;
                }
                if req.mail {
                    backfill_due = account.full_sync;
                    core.scheduler.logo_wake.notify_one();
                }
                let status = if account.status == AccountStatus::NeedsAuth { AccountStatus::NeedsAuth } else { AccountStatus::Ok };
                core.emit_status(&account_id, status, None, false);
                if more_bodies {
                    w.request(|r| r.bodies = true);
                }
            }
            Err(e @ (Error::AuthRequired(_) | Error::AuthFailed(_))) => {
                // Status was set where the failure happened; wait for "Sign in again".
                tracing::info!(account = %account.email, "sync paused until sign-in: {e}");
                core.emit_status(&account_id, AccountStatus::NeedsAuth, Some(e.to_string()), false);
                next_poll = tokio::time::Instant::now() + poll;
            }
            Err(e) => {
                failures += 1;
                let backoff = Duration::from_secs((30u64 << failures.min(5)).min(600));
                tracing::warn!(account = %account.email, failures, "sync failed: {e}; retrying in {backoff:?}");
                next_poll = tokio::time::Instant::now() + backoff.min(poll);
                // One failure is usually a blip; report it from the second in a row.
                if failures >= 2 {
                    let id = account_id.clone();
                    let msg = e.to_string();
                    let _ = core
                        .db
                        .write(Priority::Low, move |c| crate::accounts::set_status(c, &id, AccountStatus::Error, Some(&msg)))
                        .await;
                    core.events.changed(ChangeSet { accounts: true, ..Default::default() });
                    core.emit_status(&account_id, AccountStatus::Error, Some(e.to_string()), false);
                }
                // Keep the requested work for the retry.
                {
                    let mut p = w.pending.lock().expect("worker poisoned");
                    p.mail |= req.mail || req.inbox;
                    p.calendar |= req.calendar;
                    p.folders.extend(req.folders);
                }
                tokio::select! {
                    _ = tokio::time::sleep(backoff) => {}
                    _ = stop.changed() => return,
                }
            }
        }
    }
}

/// Timers stop while the Mac sleeps. When wall-clock time jumps ahead of monotonic time, the
/// machine was asleep: connections are probably dead, so reconnect and resync.
async fn watchdog(core: Core) {
    let mut last_wall = SystemTime::now();
    let mut last_mono = Instant::now();
    loop {
        tokio::time::sleep(WATCHDOG_EVERY).await;
        let wall = SystemTime::now().duration_since(last_wall).unwrap_or_default();
        let mono = last_mono.elapsed();
        last_wall = SystemTime::now();
        last_mono = Instant::now();
        if wall > mono + Duration::from_secs(30) {
            tracing::info!(slept_secs = (wall - mono).as_secs(), "woke from sleep: reconnecting");
            core.imap_pool.reset_all();
            for w in core.scheduler.all() {
                w.reset_idle.notify_one();
            }
            core.sync_all_now();
        }
    }
}

async fn reminder_ticker(core: Core) {
    loop {
        if let Err(e) = core.check_reminders().await {
            tracing::warn!("reminder check failed: {e}");
        }
        tokio::time::sleep(REMINDER_EVERY).await;
    }
}
