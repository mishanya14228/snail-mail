//! IMAP sync: folder list, per-folder metadata (pass 1) and message bodies (pass 2).

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use rusqlite::params;

use super::fetch::{self, Fetched, HEADER_FIELDS, Structure};
use super::folders::{self, FolderState, SyncMode};
use super::imap::{Connection, uid_set};
use super::mime;
use super::store::{self, Applied};
use crate::Core;
use crate::db::{Priority, now_ts};
use crate::error::{Error, Result};
use crate::events::{ChangeSet, NewMailItem};
use crate::models::{FolderRole, Mailbox};

/// Messages fetched on a folder's first sync, newest first.
const INITIAL_WINDOW: u32 = 500;
/// Fetch and save in chunks of this many messages so lists fill in progressively.
const CHUNK: u32 = 150;
/// "Load older" fetches this many more per folder.
const OLDER_BATCH: usize = 200;
/// The background download of all mail fetches this many older messages per folder at a time.
const BACKFILL_BATCH: usize = 500;
/// Whole messages up to this size are downloaded in the body pass; larger ones only text parts.
const FULL_BODY_LIMIT: u32 = 512 * 1024;
/// Text parts above this size are left for on-demand download.
const TEXT_PART_LIMIT: u32 = 1024 * 1024;
/// A lazily synced folder stays in the poll set this long after the user opened it.
const LAZY_ACTIVE_SECS: i64 = 15 * 60;
/// Messages older than this never notify.
const NOTIFY_MAX_AGE_SECS: i64 = 3 * 24 * 3600;

#[derive(Debug, Clone, Default)]
pub struct MailSyncRequest {
    /// Only INBOX (an IDLE wake-up).
    pub inbox_only: bool,
    /// Refresh the folder list first.
    pub list_folders: bool,
    /// Extra folders to sync now (opened by the user).
    pub folders: Vec<i64>,
}

pub(crate) fn metadata_items(conn: &Connection) -> String {
    let mut items =
        format!("UID FLAGS INTERNALDATE RFC822.SIZE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS ({HEADER_FIELDS})]");
    if conn.caps.gmail {
        items.push_str(" X-GM-MSGID X-GM-THRID X-GM-LABELS");
    }
    if conn.caps.condstore {
        items.push_str(" MODSEQ");
    }
    items
}

fn flag_items(conn: &Connection) -> String {
    let mut items = "UID FLAGS".to_string();
    if conn.caps.gmail {
        items.push_str(" X-GM-LABELS");
    }
    if conn.caps.condstore {
        items.push_str(" MODSEQ");
    }
    items
}

/// What a folder sync changed.
#[derive(Debug, Default)]
struct FolderReport {
    changed: bool,
    new_mail: Vec<NewMailItem>,
}

impl Core {
    /// One mail sync pass for an account: pending actions, folders, then bodies (time-boxed).
    /// Returns true when bodies are still waiting to be downloaded.
    pub async fn sync_mail_account(&self, account_id: &str, req: &MailSyncRequest) -> Result<bool> {
        self.flush_pending_ops(account_id).await?;

        let mut guard = self.imap_conn(account_id).await?;
        let gmail = guard.conn().caps.gmail;
        let have_folders = {
            let id = account_id.to_string();
            self.db.read(move |c| Ok(!folders::account_folders(c, &id)?.is_empty())).await?
        };
        if req.list_folders || !have_folders {
            let r = folders::list_remote(guard_conn(&mut guard)).await;
            let remote = guard.check(r)?;
            let id = account_id.to_string();
            self.db
                .write(Priority::Low, move |c| {
                    folders::save_folders(c, &id, &remote)?;
                    Ok(())
                })
                .await?;
            self.events.changed(ChangeSet { folders: true, mail: true, ..Default::default() });
        }
        drop(guard);

        let (all, full_sync) = {
            let id = account_id.to_string();
            self.db
                .read(move |c| {
                    let full: bool = c.query_row("SELECT full_sync FROM accounts WHERE id = ?1", [&id], |r| r.get(0))?;
                    Ok((folders::account_folders(c, &id)?, full))
                })
                .await?
        };
        let all_mail = folders::has_all_mail(&all);
        let now = now_ts();
        let mut targets: Vec<FolderState> = all
            .into_iter()
            .filter(|f| {
                if req.folders.contains(&f.id) {
                    return true;
                }
                if req.inbox_only {
                    return f.sync_mode == SyncMode::Idle;
                }
                match f.sync_mode {
                    SyncMode::Idle | SyncMode::Poll => true,
                    // Downloading all mail keeps every folder current (see `in_full_sync`).
                    SyncMode::Lazy => {
                        (full_sync && folders::in_full_sync(f, all_mail))
                            || f.last_opened_at.is_some_and(|t| now - t < LAZY_ACTIVE_SECS)
                    }
                    SyncMode::None => false,
                }
            })
            .filter(|f| f.uidvalidity.is_some() || f.sync_mode != SyncMode::None)
            .collect();
        // INBOX first, then the folders the user is looking at, then the rest.
        targets.sort_by_key(|f| match f.sync_mode {
            SyncMode::Idle => 0,
            _ if req.folders.contains(&f.id) => 1,
            SyncMode::Poll => 2,
            _ => 3,
        });

        let mut new_mail = Vec::new();
        for folder in targets {
            let mut guard = self.imap_conn(account_id).await?;
            let r = self.sync_folder(guard_conn(&mut guard), &folder, gmail).await;
            match guard.check(r) {
                Ok(report) => {
                    if report.changed {
                        self.events.changed(ChangeSet::MAIL);
                    }
                    new_mail.extend(report.new_mail);
                }
                // A folder deleted on the server since the last LIST.
                Err(Error::ImapNo(msg)) if folder_missing(&msg) => {
                    tracing::info!(folder = %folder.path, "folder vanished: {msg}");
                    let id = folder.id;
                    self.db.write(Priority::Low, move |c| store::delete_folder(c, id).map(|_| ())).await?;
                    self.events.changed(ChangeSet::MAIL);
                }
                Err(e) => return Err(e),
            }
        }

        if !new_mail.is_empty() {
            self.notify_new_mail(account_id, new_mail).await;
        }
        self.publish_unread_count().await;
        self.body_pass(account_id, Duration::from_secs(20)).await
    }

    async fn sync_folder(&self, conn: &mut Connection, folder: &FolderState, gmail: bool) -> Result<FolderReport> {
        let started = Instant::now();
        let mbox = conn.select(&folder.path).await?;
        let mut report = FolderReport::default();
        let uidvalidity = mbox.uid_validity;
        let server_next = mbox.uid_next;
        let exists = mbox.exists;
        let server_modseq = mbox.highest_modseq;

        let mut state = folder.clone();
        if state.uidvalidity.is_some() && state.uidvalidity != uidvalidity {
            tracing::info!(folder = %folder.path, "UIDVALIDITY changed; resyncing folder");
            let id = folder.id;
            self.db
                .write(Priority::Low, move |c| {
                    let removed = store::clear_folder(c, id)?;
                    store::refresh_threads(c, removed.threads)?;
                    Ok(())
                })
                .await?;
            state.uidnext = None;
            state.highest_modseq = None;
            state.oldest_uid = None;
            state.complete = false;
            report.changed = true;
        }

        let first_sync = state.uidnext.is_none();
        let previous_total: Option<i64> = {
            let id = folder.id;
            self.db.read(move |c| Ok(c.query_row("SELECT total_count FROM folders WHERE id = ?1", [id], |r| r.get(0))?)).await.ok()
        };

        if exists == 0 {
            let id = folder.id;
            let removed_any = self
                .db
                .write(Priority::Low, move |c| {
                    let removed = store::clear_folder(c, id)?;
                    let any = !removed.threads.is_empty();
                    store::refresh_threads(c, removed.threads)?;
                    Ok(any)
                })
                .await?;
            report.changed |= removed_any;
            self.save_folder_state(folder.id, uidvalidity, server_next, server_modseq, None, true, 0).await?;
            return Ok(report);
        }

        let meta = metadata_items(conn);
        let mut oldest = state.oldest_uid;
        let mut complete = state.complete;
        let mut fetched_new = 0u32;

        if first_sync {
            // Newest messages first, in chunks.
            let window_start = exists.saturating_sub(INITIAL_WINDOW - 1).max(1);
            let mut hi = exists;
            while hi >= window_start {
                let lo = hi.saturating_sub(CHUNK - 1).max(window_start);
                let res = fetch::seq_fetch(conn, &format!("{lo}:{hi}"), &meta).await?;
                if let Some(min) = res.messages.iter().map(|m| m.uid).min() {
                    oldest = Some(oldest.map_or(min, |o: u32| o.min(min)));
                }
                fetched_new += res.messages.len() as u32;
                let applied = self.apply(folder, gmail, res.messages).await?;
                report.changed |= !applied.located.is_empty();
                self.after_inbox_batch(folder, &applied, true, &mut report).await?;
                if lo == 1 || lo == window_start {
                    break;
                }
                hi = lo - 1;
            }
            complete = window_start == 1;
        } else {
            let prev_next = state.uidnext.unwrap_or(1);
            if server_next.is_none_or(|n| n > prev_next) {
                let res = fetch::uid_fetch(conn, &format!("{prev_next}:*"), &meta, None).await?;
                // "n:*" always returns the highest message, even below n.
                let new: Vec<Fetched> = res.messages.into_iter().filter(|m| m.uid >= prev_next).collect();
                fetched_new = new.len() as u32;
                for chunk in new.chunks(CHUNK as usize) {
                    let applied = self.apply(folder, gmail, chunk.to_vec()).await?;
                    report.changed |= !applied.located.is_empty();
                    self.after_inbox_batch(folder, &applied, false, &mut report).await?;
                }
                if oldest.is_none() {
                    oldest = new.iter().map(|m| m.uid).min();
                }
            }

            // Flag changes in the known window.
            if let Some(low) = oldest
                && prev_next > low
            {
                let range = format!("{low}:{}", prev_next - 1);
                let since = match (conn.caps.condstore, state.highest_modseq, server_modseq) {
                    (true, Some(local), Some(server)) if server == local => None,
                    (true, Some(local), Some(_)) => Some(Some(local)),
                    _ => Some(None),
                };
                if let Some(changed_since) = since {
                    let res = fetch::uid_fetch(conn, &range, &flag_items(conn), changed_since).await?;
                    if !res.messages.is_empty() {
                        let applied = self.apply(folder, gmail, res.messages).await?;
                        report.changed |= !applied.threads.is_empty();
                    }
                }
            }

            // Deletions: only when the message count does not add up.
            let expected = previous_total.unwrap_or(-1) + fetched_new as i64;
            if expected != exists as i64
                && let Some(low) = oldest
            {
                let on_server: HashSet<u32> = fetch::uid_search(conn, &format!("UID {low}:*")).await?.into_iter().collect();
                let id = folder.id;
                let changed = self
                    .db
                    .write(Priority::Low, move |c| {
                        let local = store::local_uids(c, id, low)?;
                        let gone: Vec<i64> =
                            local.into_iter().filter(|u| !on_server.contains(u)).map(|u| u as i64).collect();
                        if gone.is_empty() {
                            return Ok(false);
                        }
                        let removed = store::remove_locations(c, id, &gone)?;
                        store::refresh_threads(c, removed.threads)?;
                        Ok(true)
                    })
                    .await?;
                report.changed |= changed;
            }
        }

        // Optimistic placeholders that no pending action still needs.
        let id = folder.id;
        let account_id = folder.account_id.clone();
        let cleared = self
            .db
            .write(Priority::Low, move |c| {
                let placeholders = store::placeholder_uids(c, id)?;
                if placeholders.is_empty() {
                    return Ok(false);
                }
                let pending: i64 =
                    c.query_row("SELECT COUNT(*) FROM pending_ops WHERE account_id = ?1", [&account_id], |r| r.get(0))?;
                if pending > 0 {
                    return Ok(false);
                }
                let removed = store::remove_locations(c, id, &placeholders)?;
                store::refresh_threads(c, removed.threads)?;
                Ok(true)
            })
            .await?;
        report.changed |= cleared;

        self.save_folder_state(folder.id, uidvalidity, server_next, server_modseq, oldest, complete, exists as i64)
            .await?;
        tracing::debug!(folder = %folder.path, exists, fetched_new, ms = started.elapsed().as_millis() as u64, "folder synced");
        Ok(report)
    }

    pub(crate) async fn apply(&self, folder: &FolderState, gmail: bool, items: Vec<Fetched>) -> Result<Applied> {
        let account_id = folder.account_id.clone();
        let folder_id = folder.id;
        self.db
            .write(Priority::Low, move |c| {
                let overlay = super::actions::overlay(c, &account_id)?;
                let applied = store::apply_fetched(c, &account_id, folder_id, gmail, &items, &overlay)?;
                store::refresh_threads(c, applied.threads.iter().copied())?;
                Ok(applied)
            })
            .await
    }

    /// New INBOX arrivals become notifications, except on the first sync (backlog).
    async fn after_inbox_batch(
        &self,
        folder: &FolderState,
        applied: &Applied,
        first_sync: bool,
        report: &mut FolderReport,
    ) -> Result<()> {
        if folder.role != Some(FolderRole::Inbox) || applied.located.is_empty() {
            return Ok(());
        }
        let ids = applied.located.clone();
        let account_id = folder.account_id.clone();
        let items = self
            .db
            .write(Priority::Low, move |c| {
                let (email, notify): (String, bool) = c.query_row(
                    "SELECT email, notify_mail FROM accounts WHERE id = ?1",
                    [&account_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let mut out = Vec::new();
                let cutoff = now_ts() - NOTIFY_MAX_AGE_SECS;
                for id in &ids {
                    #[allow(clippy::type_complexity)]
                    let row: Option<(i64, Option<String>, Option<String>, String, String, bool, bool, i64)> = c
                        .query_row(
                            "SELECT thread_id, from_name, from_email, subject, snippet, seen, notified, date
                             FROM messages WHERE id = ?1",
                            [id],
                            |r| Ok((r.get::<_, Option<i64>>(0)?.unwrap_or(0), r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
                        )
                        .ok();
                    let Some((thread_id, from_name, from_email, subject, snippet, seen, notified, date)) = row else {
                        continue;
                    };
                    let own = from_email.as_deref().is_some_and(|f| f.eq_ignore_ascii_case(&email));
                    if !first_sync && notify && !notified && !seen && !own && date >= cutoff {
                        out.push(NewMailItem {
                            account_id: account_id.clone(),
                            account_email: email.clone(),
                            thread_id,
                            message_id: *id,
                            from_name,
                            from_email,
                            subject,
                            snippet,
                        });
                    }
                    c.execute("UPDATE messages SET notified = 1 WHERE id = ?1", [id])?;
                }
                Ok(out)
            })
            .await?;
        report.new_mail.extend(items);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    async fn save_folder_state(
        &self,
        folder_id: i64,
        uidvalidity: Option<u32>,
        uidnext: Option<u32>,
        modseq: Option<u64>,
        oldest: Option<u32>,
        complete: bool,
        total: i64,
    ) -> Result<()> {
        self.db
            .write(Priority::Low, move |c| {
                // Older mail may have been fetched while this pass ran (scrolling, the background
                // download): with the same UIDVALIDITY, never move the oldest UID back up.
                c.execute(
                    "UPDATE folders SET uidvalidity = ?2, uidnext = ?3, highest_modseq = ?4,
                       oldest_uid = CASE WHEN uidvalidity IS ?2 AND oldest_uid IS NOT NULL AND ?5 IS NOT NULL
                                         THEN MIN(oldest_uid, ?5) ELSE ?5 END,
                       complete = CASE WHEN uidvalidity IS ?2 AND ?5 IS NOT NULL THEN MAX(complete, ?6) ELSE ?6 END,
                       total_count = ?7, last_synced_at = ?8
                     WHERE id = ?1",
                    params![
                        folder_id,
                        uidvalidity.map(|v| v as i64),
                        uidnext.map(|v| v as i64),
                        modseq.map(|v| v as i64),
                        oldest.map(|v| v as i64),
                        complete,
                        total,
                        now_ts()
                    ],
                )?;
                Ok(())
            })
            .await
    }

    // ------------------------------------------------------------------------------------------
    // Older mail and lazily synced folders

    /// The user opened a folder that is not synced in the background.
    pub async fn open_folder(&self, folder_id: i64) -> Result<()> {
        let folder = self
            .db
            .write(Priority::High, move |c| {
                c.execute("UPDATE folders SET last_opened_at = ?2 WHERE id = ?1", params![folder_id, now_ts()])?;
                folders::folder(c, folder_id)
            })
            .await?
            .ok_or_else(|| Error::NotFound("folder".into()))?;
        self.request_folder_sync(&folder.account_id, folder_id);
        Ok(())
    }

    /// Fetches the next batch of older messages for the folders behind a mailbox.
    /// Returns how many messages were added.
    pub async fn load_older(&self, mailbox: Mailbox) -> Result<usize> {
        let targets: Vec<FolderState> = self
            .db
            .read(move |c| {
                let mut out = Vec::new();
                let roles = |role: FolderRole| -> Vec<FolderRole> {
                    match role {
                        FolderRole::Archive | FolderRole::All => vec![FolderRole::Archive, FolderRole::All],
                        r => vec![r],
                    }
                };
                let accounts: Vec<String> = {
                    let mut stmt = c.prepare("SELECT id FROM accounts ORDER BY position")?;
                    stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
                };
                match mailbox.base() {
                    Mailbox::Unified { role } => {
                        for a in &accounts {
                            for r in roles(*role) {
                                out.extend(folders::role_folder(c, a, r)?);
                            }
                        }
                    }
                    Mailbox::AccountRole { account_id, role } => {
                        for r in roles(*role) {
                            out.extend(folders::role_folder(c, account_id, r)?);
                        }
                    }
                    Mailbox::Folder { folder_id } => out.extend(folders::folder(c, *folder_id)?),
                    Mailbox::Pins | Mailbox::Search { .. } | Mailbox::Sender { .. } => {}
                }
                Ok(out)
            })
            .await?;

        let mut total = 0;
        for folder in targets.into_iter().filter(|f| !f.complete && f.oldest_uid.is_some()) {
            let mut guard = self.imap_conn(&folder.account_id).await?;
            let gmail = guard.conn().caps.gmail;
            let r = self.fetch_older(guard_conn(&mut guard), folder.id, gmail, OLDER_BATCH).await;
            total += guard.check(r)?;
        }
        if total > 0 {
            self.events.changed(ChangeSet::MAIL);
        }
        Ok(total)
    }

    /// One slice of downloading all of an account's mail: a batch of older messages from each
    /// unfinished folder in turn, until everything is listed, `budget` runs out or
    /// `should_yield` reports other work waiting. Returns true while more remains. Bodies follow
    /// through the regular body pass.
    pub async fn backfill_mail(
        &self,
        account_id: &str,
        budget: Duration,
        should_yield: impl Fn() -> bool,
    ) -> Result<bool> {
        let started = Instant::now();
        let mut added = 0usize;
        let result = async {
            loop {
                let id = account_id.to_string();
                let targets: Vec<FolderState> = self
                    .db
                    .read(move |c| {
                        let full: bool =
                            c.query_row("SELECT full_sync FROM accounts WHERE id = ?1", [&id], |r| r.get(0))?;
                        if !full {
                            return Ok(Vec::new());
                        }
                        let all = folders::account_folders(c, &id)?;
                        let all_mail = folders::has_all_mail(&all);
                        Ok(all
                            .into_iter()
                            // Folders not synced yet get their first window from the regular sync.
                            .filter(|f| folders::in_full_sync(f, all_mail) && !f.complete && f.oldest_uid.is_some())
                            .collect())
                    })
                    .await?;
                if targets.is_empty() {
                    return Ok(false);
                }
                for folder in targets {
                    // One batch per connection checkout, so opening a message is never kept waiting long.
                    let mut guard = self.imap_conn(account_id).await?;
                    let gmail = guard.conn().caps.gmail;
                    let r = self.fetch_older(guard_conn(&mut guard), folder.id, gmail, BACKFILL_BATCH).await;
                    added += guard.check(r)?;
                    drop(guard);
                    if should_yield() || started.elapsed() > budget {
                        return Ok(true);
                    }
                }
            }
        }
        .await;
        if added > 0 {
            self.events.changed(ChangeSet { mail: true, accounts: true, ..Default::default() });
        }
        result
    }

    /// Fetches up to `batch` messages older than the oldest one known in a folder.
    /// Returns how many were added.
    async fn fetch_older(&self, conn: &mut Connection, folder_id: i64, gmail: bool, batch: usize) -> Result<usize> {
        // Read the state now: scrolling and the background download both move the oldest UID.
        let Some(folder) = self.db.read(move |c| folders::folder(c, folder_id)).await? else {
            return Ok(0);
        };
        let Some(oldest) = folder.oldest_uid.filter(|_| !folder.complete) else {
            return Ok(0);
        };
        conn.ensure_selected(&folder.path).await?;
        if oldest <= 1 {
            self.mark_complete(folder.id, oldest).await?;
            return Ok(0);
        }
        // Search downwards in widening UID ranges instead of listing the whole folder for every
        // batch, which gets slow with tens of thousands of messages.
        let mut span = (batch as u32).saturating_mul(4);
        let (mut uids, lo) = loop {
            let lo = oldest.saturating_sub(span).max(1);
            let mut uids = fetch::uid_search(conn, &format!("UID {lo}:{}", oldest - 1)).await?;
            uids.retain(|u| (lo..oldest).contains(u));
            if !uids.is_empty() || lo == 1 {
                break (uids, lo);
            }
            span = span.saturating_mul(4);
        };
        if uids.is_empty() {
            self.mark_complete(folder.id, oldest).await?;
            return Ok(0);
        }
        uids.sort_unstable();
        let take: Vec<u32> = uids.iter().rev().take(batch).copied().collect();
        let done = lo == 1 && uids.len() <= batch;
        let res = fetch::uid_fetch(conn, &uid_set(&take), &metadata_items(conn), None).await?;
        let count = res.messages.len();
        let applied = self.apply(&folder, gmail, res.messages).await?;
        // Old mail never notifies.
        if folder.role == Some(FolderRole::Inbox) {
            let ids = applied.located.clone();
            self.db
                .write(Priority::Low, move |c| {
                    for id in ids {
                        c.execute("UPDATE messages SET notified = 1 WHERE id = ?1", [id])?;
                    }
                    Ok(())
                })
                .await?;
        }
        let new_oldest = take.iter().copied().min().unwrap_or(oldest);
        self.db
            .write(Priority::Low, move |c| {
                c.execute(
                    "UPDATE folders SET oldest_uid = MIN(COALESCE(oldest_uid, ?2), ?2), complete = MAX(complete, ?3)
                     WHERE id = ?1",
                    params![folder_id, new_oldest, done],
                )?;
                Ok(())
            })
            .await?;
        self.request_body_pass(&folder.account_id);
        Ok(count)
    }

    async fn mark_complete(&self, folder_id: i64, oldest: u32) -> Result<()> {
        self.db
            .write(Priority::Low, move |c| {
                c.execute("UPDATE folders SET complete = 1, oldest_uid = ?2 WHERE id = ?1", params![folder_id, oldest])?;
                Ok(())
            })
            .await
    }

    // ------------------------------------------------------------------------------------------
    // Bodies

    /// Downloads bodies newest first until done or `budget` runs out. Returns true if more remain.
    pub async fn body_pass(&self, account_id: &str, budget: Duration) -> Result<bool> {
        let started = Instant::now();
        loop {
            if started.elapsed() > budget {
                return Ok(true);
            }
            let id = account_id.to_string();
            let pending: Vec<BodyJob> = self
                .db
                .read(move |c| {
                    let mut stmt = c.prepare(
                        "SELECT m.id, m.size, m.structure, f.id, f.path, MAX(l.uid)
                         FROM messages m
                         JOIN message_locations l ON l.message_id = m.id AND l.uid > 0
                         JOIN folders f ON f.id = l.folder_id
                         WHERE m.account_id = ?1 AND m.body_state = 0
                         GROUP BY m.id ORDER BY m.date DESC LIMIT 25",
                    )?;
                    let rows = stmt.query_map([&id], |r| {
                        Ok(BodyJob {
                            message_id: r.get(0)?,
                            size: r.get::<_, i64>(1)? as u32,
                            structure: r
                                .get::<_, Option<String>>(2)?
                                .and_then(|s| serde_json::from_str::<Structure>(&s).ok()),
                            folder_id: r.get(3)?,
                            path: r.get(4)?,
                            uid: r.get::<_, i64>(5)? as u32,
                        })
                    })?;
                    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
                })
                .await?;
            if pending.is_empty() {
                return Ok(false);
            }

            let mut by_folder: HashMap<(i64, String), Vec<BodyJob>> = HashMap::new();
            for job in pending {
                by_folder.entry((job.folder_id, job.path.clone())).or_default().push(job);
            }
            let mut changed_threads = HashSet::new();
            for ((_, path), jobs) in by_folder {
                let mut guard = self.imap_conn(account_id).await?;
                let r = self.fetch_bodies(guard_conn(&mut guard), account_id, &path, jobs).await;
                changed_threads.extend(guard.check(r)?);
            }
            if !changed_threads.is_empty() {
                self.db
                    .write(Priority::Low, move |c| store::refresh_threads(c, changed_threads))
                    .await?;
                self.events.changed(ChangeSet { mail: true, ..Default::default() });
            }
        }
    }

    async fn fetch_bodies(&self, conn: &mut Connection, account_id: &str, path: &str, jobs: Vec<BodyJob>) -> Result<Vec<i64>> {
        conn.ensure_selected(path).await?;
        let (small, large): (Vec<BodyJob>, Vec<BodyJob>) = jobs.into_iter().partition(|j| j.size <= FULL_BODY_LIMIT);
        let mut threads = Vec::new();

        if !small.is_empty() {
            let uids: Vec<u32> = small.iter().map(|j| j.uid).collect();
            let res = fetch::uid_fetch(conn, &uid_set(&uids), "UID BODY.PEEK[]", None).await?;
            let by_uid: HashMap<u32, Fetched> = res.messages.into_iter().map(|m| (m.uid, m)).collect();
            for job in &small {
                match by_uid.get(&job.uid).and_then(|f| f.body.clone()) {
                    Some(raw) => {
                        if let Some(t) = self.store_full_body(account_id, job.message_id, raw).await? {
                            threads.push(t);
                        }
                    }
                    // Gone from the server meanwhile; the next sync removes it.
                    None => self.mark_body_state(job.message_id, 1).await?,
                }
            }
        }

        for job in large {
            let parts: Vec<_> = job
                .structure
                .as_ref()
                .map(|s| s.text_parts.iter().filter(|p| p.size <= TEXT_PART_LIMIT).cloned().collect())
                .unwrap_or_default();
            if parts.is_empty() {
                self.mark_body_state(job.message_id, 1).await?;
                continue;
            }
            let items = parts.iter().map(|p| format!("BODY.PEEK[{}]", p.section)).collect::<Vec<_>>().join(" ");
            let res = fetch::uid_fetch(conn, &job.uid.to_string(), &format!("UID {items}"), None).await?;
            let Some(f) = res.messages.into_iter().find(|m| m.uid == job.uid) else {
                self.mark_body_state(job.message_id, 1).await?;
                continue;
            };
            // Prefer plain text; fall back to HTML converted to text.
            let mut text = String::new();
            for want in ["plain", "html"] {
                if let Some(p) = parts.iter().find(|p| p.subtype == want)
                    && let Some((_, data)) = f.parts.iter().find(|(s, _)| *s == p.section)
                {
                    text = mime::part_text(&format!("text/{}", p.subtype), p.charset.as_deref(), &p.encoding, data);
                    if !text.trim().is_empty() {
                        break;
                    }
                }
            }
            let snippet = mime::make_snippet(&text, 200);
            let mid = job.message_id;
            let t = self
                .db
                .write(Priority::Low, move |c| store::save_body(c, mid, 1, &text, &snippet, None))
                .await?;
            threads.extend(t);
        }
        Ok(threads)
    }

    async fn mark_body_state(&self, message_id: i64, state: i64) -> Result<()> {
        self.db
            .write(Priority::Low, move |c| {
                c.execute("UPDATE messages SET body_state = MAX(body_state, ?2) WHERE id = ?1", params![message_id, state])?;
                Ok(())
            })
            .await
    }

    /// Saves a complete message source and indexes its text. Returns the thread to refresh.
    pub(crate) async fn store_full_body(&self, account_id: &str, message_id: i64, raw: Vec<u8>) -> Result<Option<i64>> {
        let path = self.paths.raw_message(account_id, message_id);
        let (body, raw) = tokio::task::spawn_blocking(move || -> Result<(mime::BodyText, Vec<u8>)> {
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let tmp = path.with_extension("tmp");
            std::fs::write(&tmp, &raw)?;
            std::fs::rename(&tmp, &path)?;
            Ok((mime::body_text(&raw), raw))
        })
        .await??;
        drop(raw);
        self.db
            .write(Priority::Low, move |c| {
                store::save_body(c, message_id, 2, &body.text, &body.snippet, Some(body.has_attachments))
            })
            .await
    }

    /// The full source of a message, downloading it if only metadata or text is stored.
    pub async fn message_source(&self, message_id: i64) -> Result<Vec<u8>> {
        let row: Option<(String, i64)> = self
            .db
            .read(move |c| {
                use rusqlite::OptionalExtension;
                Ok(c.query_row("SELECT account_id, body_state FROM messages WHERE id = ?1", [message_id], |r| Ok((r.get(0)?, r.get(1)?)))
                    .optional()?)
            })
            .await?;
        let (account_id, state) = row.ok_or_else(|| Error::NotFound("This message no longer exists.".into()))?;
        let path = self.paths.raw_message(&account_id, message_id);
        if state == 2
            && let Ok(raw) = tokio::fs::read(&path).await
        {
            return Ok(raw);
        }

        let loc: Option<(String, i64)> = self
            .db
            .read(move |c| {
                use rusqlite::OptionalExtension;
                Ok(c.query_row(
                    "SELECT f.path, l.uid FROM message_locations l JOIN folders f ON f.id = l.folder_id
                     WHERE l.message_id = ?1 AND l.uid > 0
                     ORDER BY CASE f.role WHEN 'inbox' THEN 0 WHEN 'all' THEN 1 ELSE 2 END LIMIT 1",
                    [message_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?)
            })
            .await?;
        let (folder_path, uid) =
            loc.ok_or_else(|| Error::NotFound("This message is still being moved. Try again in a moment.".into()))?;
        let mut guard = self.imap_conn(&account_id).await?;
        let r = async {
            let conn = guard_conn(&mut guard);
            conn.ensure_selected(&folder_path).await?;
            fetch::uid_fetch(conn, &uid.to_string(), "UID BODY.PEEK[]", None).await
        }
        .await;
        let res = guard.check(r)?;
        drop(guard);
        let raw = res
            .messages
            .into_iter()
            .find(|m| m.uid as i64 == uid)
            .and_then(|m| m.body)
            .ok_or_else(|| Error::NotFound("The server no longer has this message.".into()))?;
        if let Some(thread) = self.store_full_body(&account_id, message_id, raw.clone()).await? {
            self.db.write(Priority::Low, move |c| store::refresh_threads(c, [thread])).await?;
        }
        Ok(raw)
    }

    /// Emits the inbox unread count for the Dock badge.
    pub async fn publish_unread_count(&self) {
        if let Ok(n) = self.db.read(store::inbox_unread).await {
            self.events.emit(crate::events::CoreEvent::UnreadCount(n));
        }
    }

    pub async fn unread_count(&self) -> Result<i64> {
        self.db.read(store::inbox_unread).await
    }
}

struct BodyJob {
    message_id: i64,
    size: u32,
    structure: Option<Structure>,
    folder_id: i64,
    path: String,
    uid: u32,
}

fn folder_missing(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    m.contains("nonexistent") || m.contains("doesn't exist") || m.contains("does not exist") || m.contains("unknown mailbox") || m.contains("no such mailbox")
}

fn guard_conn(g: &mut super::pool::ConnGuard) -> &mut Connection {
    g.conn()
}
