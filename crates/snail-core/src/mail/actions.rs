//! Mail actions: applied to the local store at once, queued for the server, undoable for a few
//! seconds (the server change waits out the undo window).

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::folders::{self, FolderState};
use super::imap::{Connection as ImapConn, quote, uid_set};
use super::store::{self, FlagOverride, Overlay};
use crate::Core;
use crate::db::{Priority, now_ts};
use crate::error::{Error, Result};
use crate::events::ChangeSet;
use crate::models::{ActionResult, FolderRole, MailAction, Mailbox};

/// Seconds an undoable action waits before it is sent to the server.
pub const UNDO_SECONDS: i64 = 6;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Op {
    #[serde(rename_all = "camelCase")]
    Store { folder_id: i64, uids: Vec<u32>, add: bool, flags: Vec<String> },
    #[serde(rename_all = "camelCase")]
    Move { folder_id: i64, uids: Vec<u32>, target: i64 },
    /// Gmail: add a label (e.g. back to Inbox from All Mail).
    #[serde(rename_all = "camelCase")]
    Copy { folder_id: i64, uids: Vec<u32>, target: i64 },
    #[serde(rename_all = "camelCase")]
    Delete { folder_id: i64, uids: Vec<u32> },
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Payload {
    ops: Vec<Op>,
    flags: Vec<(i64, FlagOverride)>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Undo {
    /// (folder, uid, message, modseq)
    removed: Vec<(i64, i64, i64, Option<i64>)>,
    /// (folder, uid) placeholders added.
    added: Vec<(i64, i64)>,
    /// (message, seen, flagged) before the action.
    flags: Vec<(i64, bool, bool)>,
}

/// Pending server changes as an overlay for incoming sync data.
pub fn overlay(c: &Connection, account_id: &str) -> Result<Overlay> {
    let mut out = Overlay::default();
    let mut stmt = c.prepare_cached("SELECT payload FROM pending_ops WHERE account_id = ?1 ORDER BY id")?;
    let rows = stmt.query_map([account_id], |r| r.get::<_, String>(0))?;
    for row in rows {
        let Ok(p) = serde_json::from_str::<Payload>(&row?) else { continue };
        for op in &p.ops {
            match op {
                Op::Move { folder_id, uids, .. } | Op::Delete { folder_id, uids } => {
                    out.removed.extend(uids.iter().map(|u| (*folder_id, *u)));
                }
                _ => {}
            }
        }
        for (mid, o) in p.flags {
            let e = out.flags.entry(mid).or_default();
            if o.seen.is_some() {
                e.seen = o.seen;
            }
            if o.flagged.is_some() {
                e.flagged = o.flagged;
            }
        }
    }
    Ok(out)
}

#[derive(Debug, Clone)]
struct Loc {
    folder_id: i64,
    uid: i64,
    role: Option<FolderRole>,
    modseq: Option<i64>,
}

fn locations(c: &Connection, mid: i64) -> Result<Vec<Loc>> {
    let mut stmt = c.prepare_cached(
        "SELECT l.folder_id, l.uid, f.role, l.modseq FROM message_locations l JOIN folders f ON f.id = l.folder_id
         WHERE l.message_id = ?1 ORDER BY l.uid DESC",
    )?;
    let rows = stmt.query_map([mid], |r| {
        Ok(Loc {
            folder_id: r.get(0)?,
            uid: r.get(1)?,
            role: r.get::<_, Option<String>>(2)?.and_then(|s| FolderRole::parse(&s)),
            modseq: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn is_gmail(c: &Connection, account_id: &str) -> Result<bool> {
    let (kind, host): (String, Option<String>) =
        c.query_row("SELECT kind, imap_host FROM accounts WHERE id = ?1", [account_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let host = host.unwrap_or_default().to_ascii_lowercase();
    Ok(kind == "google" || host.ends_with("gmail.com") || host.ends_with("googlemail.com"))
}

/// Builds the local change and the server operations for one account's messages.
struct Planner<'a> {
    c: &'a Connection,
    account_id: String,
    gmail: bool,
    undo: Undo,
    flags: HashMap<i64, FlagOverride>,
    /// (kind, source folder, target folder) → uids
    ops: BTreeMap<(u8, i64, i64), Vec<u32>>,
    store_ops: BTreeMap<(i64, bool, String), Vec<u32>>,
    threads: HashSet<i64>,
    flag_snapshot: HashSet<i64>,
    deleted: Vec<i64>,
}

const MOVE: u8 = 0;
const COPY: u8 = 1;
const DELETE: u8 = 2;

impl<'a> Planner<'a> {
    fn new(c: &'a Connection, account_id: &str) -> Result<Self> {
        Ok(Self {
            c,
            account_id: account_id.to_string(),
            gmail: is_gmail(c, account_id)?,
            undo: Undo::default(),
            flags: HashMap::new(),
            ops: BTreeMap::new(),
            store_ops: BTreeMap::new(),
            threads: HashSet::new(),
            flag_snapshot: HashSet::new(),
            deleted: Vec::new(),
        })
    }

    fn role_folder(&self, role: FolderRole) -> Result<Option<FolderState>> {
        folders::role_folder(self.c, &self.account_id, role)
    }

    fn remove(&mut self, mid: i64, loc: &Loc) -> Result<()> {
        self.c.execute(
            "DELETE FROM message_locations WHERE folder_id = ?1 AND uid = ?2",
            params![loc.folder_id, loc.uid],
        )?;
        self.undo.removed.push((loc.folder_id, loc.uid, mid, loc.modseq));
        Ok(())
    }

    fn placeholder(&mut self, mid: i64, folder_id: i64) -> Result<()> {
        let n = self.c.execute(
            "INSERT OR IGNORE INTO message_locations(folder_id, uid, message_id) VALUES (?1, ?2, ?3)",
            params![folder_id, -mid, mid],
        )?;
        if n > 0 {
            self.undo.added.push((folder_id, -mid));
        }
        Ok(())
    }

    fn server(&mut self, kind: u8, from: i64, uid: i64, to: i64) {
        // Placeholders (negative UIDs) are not on the server yet.
        if uid > 0 {
            self.ops.entry((kind, from, to)).or_default().push(uid as u32);
        }
    }

    fn snapshot_flags(&mut self, mid: i64) -> Result<(bool, bool)> {
        let (seen, flagged): (bool, bool) =
            self.c.query_row("SELECT seen, flagged FROM messages WHERE id = ?1", [mid], |r| Ok((r.get(0)?, r.get(1)?)))?;
        if self.flag_snapshot.insert(mid) {
            self.undo.flags.push((mid, seen, flagged));
        }
        Ok((seen, flagged))
    }

    fn set_flag(&mut self, mid: i64, locs: &[Loc], flag: &str, value: bool) -> Result<bool> {
        let (seen, flagged) = self.snapshot_flags(mid)?;
        let current = if flag == "\\Seen" { seen } else { flagged };
        if current == value {
            return Ok(false);
        }
        let column = if flag == "\\Seen" { "seen" } else { "flagged" };
        self.c.execute(&format!("UPDATE messages SET {column} = ?2 WHERE id = ?1"), params![mid, value])?;
        let o = self.flags.entry(mid).or_default();
        if flag == "\\Seen" {
            o.seen = Some(value);
        } else {
            o.flagged = Some(value);
        }
        // Gmail flags belong to the message; elsewhere every copy is its own row.
        if let Some(loc) = locs.iter().find(|l| l.uid > 0) {
            self.store_ops.entry((loc.folder_id, value, flag.to_string())).or_default().push(loc.uid as u32);
        }
        Ok(true)
    }

    fn apply(&mut self, mid: i64, action: &MailAction) -> Result<()> {
        let locs = locations(self.c, mid)?;
        if locs.is_empty() {
            return Ok(());
        }
        let has = |role: FolderRole| locs.iter().any(|l| l.role == Some(role));
        let first_real = locs.iter().find(|l| l.uid > 0).or(locs.first()).cloned().expect("non-empty");

        match action {
            MailAction::MarkRead => {
                self.set_flag(mid, &locs, "\\Seen", true)?;
            }
            MailAction::MarkUnread => {
                self.set_flag(mid, &locs, "\\Seen", false)?;
            }
            MailAction::Pin => {
                self.set_flag(mid, &locs, "\\Flagged", true)?;
            }
            MailAction::Unpin => {
                self.set_flag(mid, &locs, "\\Flagged", false)?;
            }
            MailAction::Done => {
                let inbox: Vec<Loc> = locs.iter().filter(|l| l.role == Some(FolderRole::Inbox)).cloned().collect();
                if inbox.is_empty() {
                    return Ok(());
                }
                let target = if self.gmail {
                    self.role_folder(FolderRole::All)?
                } else {
                    Some(folders::ensure_archive_folder(self.c, &self.account_id)?)
                }
                .ok_or_else(|| Error::Invalid("This account has no archive folder".into()))?;
                for l in &inbox {
                    self.server(MOVE, l.folder_id, l.uid, target.id);
                    self.remove(mid, l)?;
                }
                if !locs.iter().any(|l| l.folder_id == target.id) {
                    self.placeholder(mid, target.id)?;
                }
            }
            MailAction::MoveToInbox => {
                if has(FolderRole::Inbox) || has(FolderRole::Sent) {
                    return Ok(());
                }
                let inbox = self.role_folder(FolderRole::Inbox)?.ok_or_else(|| Error::Invalid("No inbox".into()))?;
                let removed = locs.iter().find(|l| matches!(l.role, Some(FolderRole::Trash | FolderRole::Junk))).cloned();
                match (self.gmail, removed) {
                    (_, Some(l)) => {
                        self.server(MOVE, l.folder_id, l.uid, inbox.id);
                        self.remove(mid, &l)?;
                    }
                    (true, None) => {
                        let src = locs.iter().find(|l| l.role == Some(FolderRole::All)).cloned().unwrap_or(first_real);
                        self.server(COPY, src.folder_id, src.uid, inbox.id);
                    }
                    (false, None) => {
                        self.server(MOVE, first_real.folder_id, first_real.uid, inbox.id);
                        self.remove(mid, &first_real)?;
                    }
                }
                self.placeholder(mid, inbox.id)?;
            }
            MailAction::Trash | MailAction::Spam => {
                let role = if matches!(action, MailAction::Trash) { FolderRole::Trash } else { FolderRole::Junk };
                if has(role) {
                    return Ok(());
                }
                let target = self.role_folder(role)?.ok_or_else(|| {
                    Error::Invalid(format!("This account has no {} folder", if role == FolderRole::Trash { "Trash" } else { "Spam" }))
                })?;
                if self.gmail {
                    // Moving the All Mail copy trashes the message under every label.
                    let src = locs.iter().find(|l| l.role == Some(FolderRole::All)).cloned().unwrap_or(first_real);
                    self.server(MOVE, src.folder_id, src.uid, target.id);
                    for l in &locs {
                        self.remove(mid, l)?;
                    }
                } else {
                    for l in &locs {
                        self.server(MOVE, l.folder_id, l.uid, target.id);
                        self.remove(mid, l)?;
                    }
                }
                self.placeholder(mid, target.id)?;
            }
            MailAction::Move { folder_id } => {
                let Some(target) = folders::folder(self.c, *folder_id)? else {
                    return Err(Error::NotFound("folder".into()));
                };
                if target.account_id != self.account_id || locs.iter().any(|l| l.folder_id == target.id) {
                    return Ok(());
                }
                match target.role {
                    Some(FolderRole::Trash) => return self.apply(mid, &MailAction::Trash),
                    Some(FolderRole::Junk) => return self.apply(mid, &MailAction::Spam),
                    Some(FolderRole::Inbox) => return self.apply(mid, &MailAction::MoveToInbox),
                    _ => {}
                }
                if self.gmail {
                    let src = locs.iter().find(|l| l.role == Some(FolderRole::All)).cloned().unwrap_or(first_real);
                    self.server(COPY, src.folder_id, src.uid, target.id);
                    if let Some(all) = self.role_folder(FolderRole::All)? {
                        for l in locs.iter().filter(|l| l.role == Some(FolderRole::Inbox)) {
                            self.server(MOVE, l.folder_id, l.uid, all.id);
                            self.remove(mid, l)?;
                        }
                    }
                } else {
                    let src = locs
                        .iter()
                        .find(|l| l.role == Some(FolderRole::Inbox))
                        .or_else(|| locs.iter().find(|l| l.role != Some(FolderRole::Sent) && l.uid > 0))
                        .cloned()
                        .unwrap_or(first_real);
                    self.server(MOVE, src.folder_id, src.uid, target.id);
                    self.remove(mid, &src)?;
                }
                self.placeholder(mid, target.id)?;
            }
            MailAction::Delete => {
                let removed: Vec<Loc> =
                    locs.iter().filter(|l| matches!(l.role, Some(FolderRole::Trash | FolderRole::Junk))).cloned().collect();
                if removed.is_empty() {
                    return self.apply(mid, &MailAction::Trash);
                }
                for l in &removed {
                    self.server(DELETE, l.folder_id, l.uid, 0);
                    self.remove(mid, l)?;
                }
                let left: i64 =
                    self.c.query_row("SELECT COUNT(*) FROM message_locations WHERE message_id = ?1", [mid], |r| r.get(0))?;
                if left == 0 {
                    store::delete_message(self.c, mid)?;
                    self.deleted.push(mid);
                }
            }
        }
        Ok(())
    }

    fn payload(&mut self) -> Payload {
        let mut ops = Vec::new();
        for ((folder_id, add, flag), uids) in std::mem::take(&mut self.store_ops) {
            ops.push(Op::Store { folder_id, uids, add, flags: vec![flag] });
        }
        for ((kind, from, to), uids) in std::mem::take(&mut self.ops) {
            ops.push(match kind {
                MOVE => Op::Move { folder_id: from, uids, target: to },
                COPY => Op::Copy { folder_id: from, uids, target: to },
                _ => Op::Delete { folder_id: from, uids },
            });
        }
        Payload { ops, flags: self.flags.drain().collect() }
    }
}

fn undoable(action: &MailAction) -> bool {
    matches!(
        action,
        MailAction::Done | MailAction::MoveToInbox | MailAction::Trash | MailAction::Spam | MailAction::Move { .. }
    )
}

/// Applies an action to messages (grouped by account) and queues the server changes.
fn apply_action(c: &Connection, message_ids: &[i64], action: &MailAction) -> Result<(ActionResult, Vec<(String, i64)>)> {
    let mut by_account: BTreeMap<String, Vec<i64>> = BTreeMap::new();
    for &mid in message_ids {
        if let Some((acc, thread)) = c
            .query_row("SELECT account_id, thread_id FROM messages WHERE id = ?1", [mid], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?))
            })
            .optional()?
        {
            by_account.entry(acc).or_default().push(mid);
            let _ = thread;
        }
    }

    let mut op_ids = Vec::new();
    let mut queued = Vec::new();
    let mut affected = 0;
    let delay = if undoable(action) { UNDO_SECONDS } else { 0 };
    for (account_id, mids) in by_account {
        let mut planner = Planner::new(c, &account_id)?;
        for &mid in &mids {
            if let Some(t) = c.query_row("SELECT thread_id FROM messages WHERE id = ?1", [mid], |r| r.get::<_, Option<i64>>(0))? {
                planner.threads.insert(t);
            }
            planner.apply(mid, action)?;
        }
        affected += mids.len();
        let threads: Vec<i64> = planner.threads.iter().copied().collect();
        let payload = planner.payload();
        let undo = std::mem::take(&mut planner.undo);
        store::refresh_threads(c, threads)?;
        if payload.ops.is_empty() && payload.flags.is_empty() {
            continue;
        }
        let not_before = now_ts() + delay;
        c.execute(
            "INSERT INTO pending_ops(account_id, payload, undo, not_before, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![account_id, serde_json::to_string(&payload)?, serde_json::to_string(&undo)?, not_before, now_ts()],
        )?;
        let id = c.last_insert_rowid();
        op_ids.push(id);
        queued.push((account_id, not_before));
    }
    let undo_token = (delay > 0 && !op_ids.is_empty())
        .then(|| format!("op:{}", op_ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",")));
    Ok((ActionResult { undo_token, affected }, queued))
}

/// Which messages of the given threads an action applies to.
fn thread_targets(c: &Connection, thread_ids: &[i64], action: &MailAction, mailbox: Option<&Mailbox>) -> Result<Vec<i64>> {
    let viewing_removed = matches!(
        mailbox,
        Some(Mailbox::Unified { role: FolderRole::Trash | FolderRole::Junk })
            | Some(Mailbox::AccountRole { role: FolderRole::Trash | FolderRole::Junk, .. })
    );
    let mut out = Vec::new();
    let mut stmt = c.prepare_cached(
        "SELECT m.id, m.seen, m.flagged,
                EXISTS(SELECT 1 FROM message_locations l JOIN folders f ON f.id = l.folder_id
                       WHERE l.message_id = m.id AND f.role IN ('trash', 'junk')) AS removed,
                EXISTS(SELECT 1 FROM message_locations l JOIN folders f ON f.id = l.folder_id
                       WHERE l.message_id = m.id AND f.role = 'inbox') AS in_inbox
         FROM messages m WHERE m.thread_id = ?1 ORDER BY m.date, m.id",
    )?;
    for &tid in thread_ids {
        let rows: Vec<(i64, bool, bool, bool, bool)> = stmt
            .query_map([tid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let live: Vec<&(i64, bool, bool, bool, bool)> = if viewing_removed {
            rows.iter().filter(|r| r.3).collect()
        } else {
            let l: Vec<_> = rows.iter().filter(|r| !r.3).collect();
            if l.is_empty() { rows.iter().collect() } else { l }
        };
        match action {
            MailAction::Pin | MailAction::MarkUnread => out.extend(live.last().map(|r| r.0)),
            MailAction::Unpin => out.extend(rows.iter().filter(|r| r.2).map(|r| r.0)),
            MailAction::MarkRead => out.extend(rows.iter().filter(|r| !r.1).map(|r| r.0)),
            MailAction::Done => out.extend(rows.iter().filter(|r| r.4).map(|r| r.0)),
            MailAction::Delete => out.extend(rows.iter().map(|r| r.0)),
            _ => out.extend(live.iter().map(|r| r.0)),
        }
    }
    Ok(out)
}

impl Core {
    pub async fn thread_action(&self, thread_ids: Vec<i64>, action: MailAction, mailbox: Option<Mailbox>) -> Result<ActionResult> {
        let (result, queued) = self
            .db
            .write(Priority::High, move |c| {
                let targets = thread_targets(c, &thread_ids, &action, mailbox.as_ref())?;
                apply_action(c, &targets, &action)
            })
            .await?;
        self.after_action(queued).await;
        Ok(result)
    }

    pub async fn message_action(&self, message_ids: Vec<i64>, action: MailAction) -> Result<ActionResult> {
        let (result, queued) = self.db.write(Priority::High, move |c| apply_action(c, &message_ids, &action)).await?;
        self.after_action(queued).await;
        Ok(result)
    }

    async fn after_action(&self, queued: Vec<(String, i64)>) {
        self.events.changed(ChangeSet::MAIL);
        self.publish_unread_count().await;
        for (account_id, not_before) in queued {
            self.request_ops_flush(&account_id, not_before);
        }
    }

    /// Reverts actions that have not reached the server yet.
    pub async fn undo(&self, token: &str) -> Result<()> {
        let ids: Vec<i64> = token
            .strip_prefix("op:")
            .ok_or_else(|| Error::Invalid("Unknown undo token".into()))?
            .split(',')
            .filter_map(|s| s.parse().ok())
            .collect();
        self.db
            .write(Priority::High, move |c| {
                let mut rows = Vec::new();
                for id in &ids {
                    let undo: Option<Option<String>> = c
                        .query_row("SELECT undo FROM pending_ops WHERE id = ?1 AND attempts = 0", [id], |r| r.get(0))
                        .optional()?;
                    match undo {
                        Some(u) => rows.push((*id, u)),
                        None => return Err(Error::Invalid("Too late to undo.".into())),
                    }
                }
                let mut threads = HashSet::new();
                for (id, undo) in rows {
                    c.execute("DELETE FROM pending_ops WHERE id = ?1", [id])?;
                    let Some(undo) = undo.and_then(|u| serde_json::from_str::<Undo>(&u).ok()) else { continue };
                    for (folder, uid) in &undo.added {
                        c.execute("DELETE FROM message_locations WHERE folder_id = ?1 AND uid = ?2", params![folder, uid])?;
                    }
                    for (folder, uid, mid, modseq) in &undo.removed {
                        c.execute(
                            "INSERT OR IGNORE INTO message_locations(folder_id, uid, message_id, modseq) VALUES (?1, ?2, ?3, ?4)",
                            params![folder, uid, mid, modseq],
                        )?;
                    }
                    for (mid, seen, flagged) in &undo.flags {
                        c.execute("UPDATE messages SET seen = ?2, flagged = ?3 WHERE id = ?1", params![mid, seen, flagged])?;
                    }
                    let mids: HashSet<i64> = undo
                        .removed
                        .iter()
                        .map(|r| r.2)
                        .chain(undo.flags.iter().map(|f| f.0))
                        .collect();
                    for mid in mids {
                        if let Some(t) = c
                            .query_row("SELECT thread_id FROM messages WHERE id = ?1", [mid], |r| r.get::<_, Option<i64>>(0))
                            .optional()?
                            .flatten()
                        {
                            threads.insert(t);
                        }
                    }
                }
                store::refresh_threads(c, threads)?;
                Ok(())
            })
            .await?;
        self.events.changed(ChangeSet::MAIL);
        self.publish_unread_count().await;
        Ok(())
    }

    /// Sends due queued actions to the server. Opens a connection only when there is work.
    pub async fn flush_pending_ops(&self, account_id: &str) -> Result<()> {
        loop {
            let id = account_id.to_string();
            let next: Option<(i64, String, i64)> = self
                .db
                .read(move |c| {
                    Ok(c.query_row(
                        "SELECT id, payload, attempts FROM pending_ops WHERE account_id = ?1 AND not_before <= ?2
                         ORDER BY id LIMIT 1",
                        params![id, now_ts()],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?)
                })
                .await?;
            let Some((op_id, payload, attempts)) = next else { return Ok(()) };
            // Claim it so it can no longer be undone.
            self.db
                .write(Priority::High, move |c| {
                    c.execute("UPDATE pending_ops SET attempts = attempts + 1 WHERE id = ?1", [op_id])?;
                    Ok(())
                })
                .await?;
            let payload: Payload = serde_json::from_str(&payload)?;
            let result = self.run_ops(account_id, &payload.ops).await;
            match result {
                Ok(()) => {
                    self.db
                        .write(Priority::High, move |c| {
                            c.execute("DELETE FROM pending_ops WHERE id = ?1", [op_id])?;
                            Ok(())
                        })
                        .await?;
                }
                Err(e @ (Error::AuthRequired(_) | Error::AuthFailed(_))) => {
                    // Keep the change for after the user signs in again; this try doesn't count.
                    let msg = e.to_string();
                    self.db
                        .write(Priority::High, move |c| {
                            c.execute(
                                "UPDATE pending_ops SET attempts = attempts - 1, last_error = ?2 WHERE id = ?1",
                                params![op_id, msg],
                            )?;
                            Ok(())
                        })
                        .await?;
                    return Err(e);
                }
                Err(e) if e.is_transient() && attempts < 8 => {
                    let msg = e.to_string();
                    let delay = 30 * (1i64 << attempts.min(6));
                    self.db
                        .write(Priority::High, move |c| {
                            c.execute(
                                "UPDATE pending_ops SET last_error = ?2, not_before = ?3 WHERE id = ?1",
                                params![op_id, msg, now_ts() + delay],
                            )?;
                            Ok(())
                        })
                        .await?;
                    return Err(e);
                }
                Err(e) => {
                    // The server refused (message already gone, folder missing...). Drop the
                    // change; the next sync brings the local state back in line.
                    tracing::warn!(account = account_id, "dropping queued mail action: {e}");
                    self.db
                        .write(Priority::High, move |c| {
                            c.execute("DELETE FROM pending_ops WHERE id = ?1", [op_id])?;
                            Ok(())
                        })
                        .await?;
                }
            }
        }
    }

    async fn run_ops(&self, account_id: &str, ops: &[Op]) -> Result<()> {
        let paths: HashMap<i64, String> = {
            let id = account_id.to_string();
            self.db
                .read(move |c| Ok(folders::account_folders(c, &id)?.into_iter().map(|f| (f.id, f.path)).collect()))
                .await?
        };
        let path = |id: &i64| paths.get(id).cloned().ok_or_else(|| Error::ImapNo(format!("folder {id} no longer exists")));
        let mut guard = self.imap_conn(account_id).await?;
        for op in ops {
            let r = async {
                let conn = guard.conn();
                match op {
                    Op::Store { folder_id, uids, add, flags } => {
                        conn.ensure_selected(&path(folder_id)?).await?;
                        let sign = if *add { "+" } else { "-" };
                        conn.session
                            .run_command_and_check_ok(format!("UID STORE {} {sign}FLAGS.SILENT ({})", uid_set(uids), flags.join(" ")))
                            .await?;
                    }
                    Op::Move { folder_id, uids, target } => {
                        conn.ensure_selected(&path(folder_id)?).await?;
                        move_messages(conn, uids, &path(target)?).await?;
                    }
                    Op::Copy { folder_id, uids, target } => {
                        conn.ensure_selected(&path(folder_id)?).await?;
                        transfer(conn, "COPY", &uid_set(uids), &path(target)?).await?;
                    }
                    Op::Delete { folder_id, uids } => {
                        conn.ensure_selected(&path(folder_id)?).await?;
                        conn.session
                            .run_command_and_check_ok(format!("UID STORE {} +FLAGS.SILENT (\\Deleted)", uid_set(uids)))
                            .await?;
                        expunge(conn, uids).await?;
                    }
                }
                Ok::<(), Error>(())
            }
            .await;
            guard.check(r)?;
        }
        Ok(())
    }
}

async fn move_messages(conn: &mut ImapConn, uids: &[u32], target: &str) -> Result<()> {
    let set = uid_set(uids);
    if conn.caps.moves {
        return transfer(conn, "MOVE", &set, target).await;
    }
    transfer(conn, "COPY", &set, target).await?;
    conn.session.run_command_and_check_ok(format!("UID STORE {set} +FLAGS.SILENT (\\Deleted)")).await?;
    expunge(conn, uids).await
}

async fn expunge(conn: &mut ImapConn, uids: &[u32]) -> Result<()> {
    if conn.caps.uidplus {
        conn.session.run_command_and_check_ok(format!("UID EXPUNGE {}", uid_set(uids))).await?;
    } else {
        conn.session.run_command_and_check_ok("EXPUNGE").await?;
    }
    Ok(())
}

/// UID COPY / UID MOVE; if the server says the target does not exist, creates it and retries.
async fn transfer(conn: &mut ImapConn, verb: &str, set: &str, target: &str) -> Result<()> {
    let cmd = format!("UID {verb} {set} {}", quote(target));
    match conn.session.run_command_and_check_ok(&cmd).await.map_err(Error::from) {
        Err(Error::ImapNo(msg))
            if msg.to_ascii_uppercase().contains("TRYCREATE") || msg.to_ascii_lowercase().contains("not exist") =>
        {
            tracing::info!(folder = target, "creating missing folder");
            conn.session.run_command_and_check_ok(format!("CREATE {}", quote(target))).await?;
            Ok(conn.session.run_command_and_check_ok(&cmd).await?)
        }
        other => other,
    }
}
