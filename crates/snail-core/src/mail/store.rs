//! Messages, folder locations and threads in SQLite.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension, params, params_from_iter};

use super::fetch::Fetched;
use super::mime::{self, ParsedHeaders};
use crate::db::now_ts;
use crate::error::Result;
use crate::models::Address;

/// Local changes not yet on the server, laid over incoming server state so the UI does not
/// flicker back while an action is queued.
#[derive(Debug, Default)]
pub struct Overlay {
    /// Locations being moved or deleted away.
    pub removed: HashSet<(i64, u32)>,
    /// Pending flag changes per local message id.
    pub flags: HashMap<i64, FlagOverride>,
}

#[derive(Debug, Default, Clone, Copy, serde::Serialize, serde::Deserialize)]
pub struct FlagOverride {
    pub seen: Option<bool>,
    pub flagged: Option<bool>,
}

#[derive(Debug, Default)]
pub struct Applied {
    /// Messages inserted by this batch (not merely new locations of known messages).
    pub inserted: Vec<i64>,
    /// Messages that gained a location in this folder (new rows and known Gmail messages).
    pub located: Vec<i64>,
    pub threads: HashSet<i64>,
}

#[derive(Debug, Clone, Copy, Default)]
struct Flags {
    seen: bool,
    flagged: bool,
    answered: bool,
    draft: bool,
}

fn flags_of(f: &Fetched) -> Flags {
    Flags {
        seen: f.has_flag("\\Seen"),
        flagged: f.has_flag("\\Flagged"),
        answered: f.has_flag("\\Answered"),
        draft: f.has_flag("\\Draft"),
    }
}

fn apply_override(mut fl: Flags, o: Option<&FlagOverride>) -> Flags {
    if let Some(o) = o {
        if let Some(s) = o.seen {
            fl.seen = s;
        }
        if let Some(f) = o.flagged {
            fl.flagged = f;
        }
    }
    fl
}

fn labels_json(f: &Fetched) -> Option<String> {
    f.gm_labels.as_ref().map(|l| serde_json::to_string(l).unwrap_or_else(|_| "[]".into()))
}

/// Saves a batch of fetched messages for one folder. Items with headers are upserted; items
/// without (flag refreshes) only update flags of known locations.
pub fn apply_fetched(
    c: &Connection,
    account_id: &str,
    folder_id: i64,
    gmail: bool,
    items: &[Fetched],
    overlay: &Overlay,
) -> Result<Applied> {
    let mut out = Applied::default();
    for f in items {
        if overlay.removed.contains(&(folder_id, f.uid)) {
            continue;
        }
        let existing: Option<i64> = c
            .query_row(
                "SELECT message_id FROM message_locations WHERE folder_id = ?1 AND uid = ?2",
                params![folder_id, f.uid],
                |r| r.get(0),
            )
            .optional()?;

        if let Some(mid) = existing {
            update_flags(c, mid, f, overlay, &mut out)?;
            if f.modseq.is_some() {
                c.execute(
                    "UPDATE message_locations SET modseq = ?3 WHERE folder_id = ?1 AND uid = ?2",
                    params![folder_id, f.uid, f.modseq.map(|m| m as i64)],
                )?;
            }
            continue;
        }

        let Some(header) = f.header.as_deref() else {
            // Flag update for a message we do not have (outside the synced window).
            continue;
        };

        // Gmail: the same message may already be known from another folder.
        if gmail && let Some(gm) = f.gm_msgid {
            let known: Option<i64> = c
                .query_row(
                    "SELECT id FROM messages WHERE account_id = ?1 AND gm_msgid = ?2",
                    params![account_id, gm as i64],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(mid) = known {
                add_location(c, folder_id, f.uid, mid, f.modseq)?;
                // Drop an optimistic placeholder for the same message in this folder.
                c.execute("DELETE FROM message_locations WHERE folder_id = ?1 AND uid = ?2", params![folder_id, -mid])?;
                update_flags(c, mid, f, overlay, &mut out)?;
                if let Some(t) = c.query_row("SELECT thread_id FROM messages WHERE id = ?1", [mid], |r| r.get::<_, Option<i64>>(0))? {
                    out.threads.insert(t);
                }
                out.located.push(mid);
                continue;
            }
        }

        let headers = mime::parse_headers(header);

        // A message we moved here optimistically: adopt its placeholder location.
        if !gmail && let Some(msgid) = headers.message_id.as_deref() {
            let placeholder: Option<(i64, i64)> = c
                .query_row(
                    "SELECT l.message_id, l.uid FROM message_locations l JOIN messages m ON m.id = l.message_id
                     WHERE l.folder_id = ?1 AND l.uid < 0 AND m.message_id = ?2 LIMIT 1",
                    params![folder_id, msgid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((mid, old_uid)) = placeholder {
                c.execute(
                    "UPDATE message_locations SET uid = ?3, modseq = ?4 WHERE folder_id = ?1 AND uid = ?2",
                    params![folder_id, old_uid, f.uid, f.modseq.map(|m| m as i64)],
                )?;
                update_flags(c, mid, f, overlay, &mut out)?;
                continue;
            }
        }

        let mid = insert_message(c, account_id, f, &headers, gmail)?;
        add_location(c, folder_id, f.uid, mid, f.modseq)?;
        let thread = assign_thread(c, account_id, &headers, if gmail { f.gm_thrid } else { None }, &mut out.threads)?;
        c.execute("UPDATE messages SET thread_id = ?2 WHERE id = ?1", params![mid, thread])?;
        out.threads.insert(thread);
        out.inserted.push(mid);
        out.located.push(mid);
    }
    Ok(out)
}

fn add_location(c: &Connection, folder_id: i64, uid: u32, message_id: i64, modseq: Option<u64>) -> Result<()> {
    c.execute(
        "INSERT OR REPLACE INTO message_locations(folder_id, uid, message_id, modseq) VALUES (?1, ?2, ?3, ?4)",
        params![folder_id, uid, message_id, modseq.map(|m| m as i64)],
    )?;
    Ok(())
}

fn update_flags(c: &Connection, mid: i64, f: &Fetched, overlay: &Overlay, out: &mut Applied) -> Result<()> {
    if !f.flags_present {
        // FETCH without FLAGS: nothing to compare.
        return Ok(());
    }
    let fl = apply_override(flags_of(f), overlay.flags.get(&mid));
    let changed = c.execute(
        "UPDATE messages SET seen = ?2, flagged = ?3, answered = ?4, draft = ?5, labels = COALESCE(?6, labels)
         WHERE id = ?1 AND (seen != ?2 OR flagged != ?3 OR answered != ?4 OR draft != ?5 OR labels != COALESCE(?6, labels))",
        params![mid, fl.seen, fl.flagged, fl.answered, fl.draft, labels_json(f)],
    )?;
    if changed > 0
        && let Some(t) = c.query_row("SELECT thread_id FROM messages WHERE id = ?1", [mid], |r| r.get::<_, Option<i64>>(0))?
    {
        out.threads.insert(t);
    }
    Ok(())
}

fn insert_message(c: &Connection, account_id: &str, f: &Fetched, h: &ParsedHeaders, gmail: bool) -> Result<i64> {
    let fl = flags_of(f);
    let json = |v: &Vec<Address>| serde_json::to_string(v).unwrap_or_else(|_| "[]".into());
    let date = h.date.or(f.internal_date).unwrap_or_else(now_ts);
    let has_attachments = f.structure.as_ref().map(|s| s.has_attachments).unwrap_or(false);
    let structure = f.structure.as_ref().and_then(|s| serde_json::to_string(s).ok());
    c.execute(
        "INSERT INTO messages(account_id, gm_msgid, message_id, in_reply_to, refs, subject, from_name, from_email,
            to_json, cc_json, bcc_json, reply_to_json, date, size, has_attachments, seen, flagged, answered, draft,
            labels, structure, list_unsubscribe, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)",
        params![
            account_id,
            if gmail { f.gm_msgid.map(|g| g as i64) } else { None },
            h.message_id,
            h.in_reply_to,
            h.references.join(" "),
            h.subject,
            h.from.as_ref().and_then(|a| a.name.clone()),
            h.from.as_ref().map(|a| a.email.clone()),
            json(&h.to),
            json(&h.cc),
            json(&h.bcc),
            json(&h.reply_to),
            date,
            f.size,
            has_attachments,
            fl.seen,
            fl.flagged,
            fl.answered,
            fl.draft,
            labels_json(f).unwrap_or_else(|| "[]".into()),
            structure,
            h.list_unsubscribe,
            now_ts(),
        ],
    )?;
    let id = c.last_insert_rowid();
    index_message(c, id, &h.subject, &participants_text(h), &sender_text(h), "")?;
    Ok(id)
}

fn participants_text(h: &ParsedHeaders) -> String {
    let mut s = String::new();
    for a in h.from.iter().chain(&h.to).chain(&h.cc) {
        if let Some(n) = &a.name {
            s.push_str(n);
            s.push(' ');
        }
        s.push_str(&a.email);
        s.push(' ');
    }
    s
}

fn sender_text(h: &ParsedHeaders) -> String {
    h.from.as_ref().map(|a| format!("{} {}", a.name.as_deref().unwrap_or(""), a.email)).unwrap_or_default()
}

fn index_message(c: &Connection, id: i64, subject: &str, participants: &str, sender: &str, body: &str) -> Result<()> {
    c.execute("DELETE FROM message_fts WHERE rowid = ?1", [id])?;
    c.execute(
        "INSERT INTO message_fts(rowid, subject, participants, body) VALUES (?1, ?2, ?3, ?4)",
        params![id, subject, participants, body],
    )?;
    c.execute("DELETE FROM sender_fts WHERE rowid = ?1", [id])?;
    c.execute("INSERT INTO sender_fts(rowid, sender) VALUES (?1, ?2)", params![id, sender])?;
    Ok(())
}

/// Stores body text extracted in the body pass.
pub fn save_body(
    c: &Connection,
    message_id: i64,
    body_state: i64,
    text: &str,
    snippet: &str,
    has_attachments: Option<bool>,
) -> Result<Option<i64>> {
    c.execute(
        "UPDATE messages SET body_state = MAX(body_state, ?2), snippet = ?3,
            has_attachments = COALESCE(?4, has_attachments) WHERE id = ?1",
        params![message_id, body_state, snippet, has_attachments],
    )?;
    #[allow(clippy::type_complexity)]
    let row: Option<(String, String, Option<String>, Option<String>, String, String)> = c
        .query_row(
            "SELECT subject, to_json, from_name, from_email, cc_json, '' FROM messages WHERE id = ?1",
            [message_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()?;
    let Some((subject, to_json, from_name, from_email, cc_json, _)) = row else {
        return Ok(None);
    };
    let mut h = ParsedHeaders {
        subject: subject.clone(),
        to: serde_json::from_str(&to_json).unwrap_or_default(),
        cc: serde_json::from_str(&cc_json).unwrap_or_default(),
        ..Default::default()
    };
    if let Some(email) = from_email {
        h.from = Some(Address { name: from_name, email });
    }
    index_message(c, message_id, &subject, &participants_text(&h), &sender_text(&h), text)?;
    Ok(c.query_row("SELECT thread_id FROM messages WHERE id = ?1", [message_id], |r| r.get(0))?)
}

/// Finds or creates the thread for a message and records its keys.
fn assign_thread(
    c: &Connection,
    account_id: &str,
    h: &ParsedHeaders,
    gm_thrid: Option<u64>,
    touched: &mut HashSet<i64>,
) -> Result<i64> {
    let mut keys: Vec<String> = Vec::new();
    if let Some(t) = gm_thrid {
        keys.push(format!("gm:{t}"));
    } else {
        keys.extend(h.message_id.iter().cloned());
        keys.extend(h.in_reply_to.iter().cloned());
        keys.extend(h.references.iter().cloned());
        let mut seen = HashSet::new();
        keys.retain(|k| !k.is_empty() && seen.insert(k.clone()));
    }

    let mut found: Vec<i64> = Vec::new();
    {
        let mut stmt = c.prepare_cached("SELECT thread_id FROM thread_keys WHERE account_id = ?1 AND key = ?2")?;
        for k in &keys {
            if let Some(t) = stmt.query_row(params![account_id, k], |r| r.get::<_, i64>(0)).optional()?
                && !found.contains(&t)
            {
                found.push(t);
            }
        }
    }
    found.sort_unstable();
    let thread = match found.first() {
        Some(&keep) => {
            // The message links threads that were separate so far: merge them.
            for &other in &found[1..] {
                c.execute("UPDATE messages SET thread_id = ?1 WHERE thread_id = ?2", params![keep, other])?;
                c.execute("UPDATE thread_keys SET thread_id = ?1 WHERE thread_id = ?2", params![keep, other])?;
                c.execute("DELETE FROM threads WHERE id = ?1", [other])?;
                touched.remove(&other);
            }
            keep
        }
        None => {
            c.execute(
                "INSERT INTO threads(account_id, subject) VALUES (?1, ?2)",
                params![account_id, h.subject],
            )?;
            c.last_insert_rowid()
        }
    };
    let mut stmt =
        c.prepare_cached("INSERT OR IGNORE INTO thread_keys(account_id, key, thread_id) VALUES (?1, ?2, ?3)")?;
    for k in &keys {
        stmt.execute(params![account_id, k, thread])?;
    }
    Ok(thread)
}

/// Assigns a thread to a message that was stored without one (e.g. a sent message saved
/// before its server copy arrived).
pub fn thread_for_new_message(c: &Connection, account_id: &str, h: &ParsedHeaders) -> Result<i64> {
    let mut touched = HashSet::new();
    assign_thread(c, account_id, h, None, &mut touched)
}

/// Recomputes the denormalized summary of each thread; deletes threads with no messages left.
pub fn refresh_threads(c: &Connection, ids: impl IntoIterator<Item = i64>) -> Result<()> {
    let mut stmt = c.prepare_cached(
        "SELECT m.id, m.date, m.seen, m.flagged, m.has_attachments, m.from_name, m.from_email, m.subject,
                m.snippet, m.message_id,
                EXISTS(SELECT 1 FROM message_locations l JOIN folders f ON f.id = l.folder_id
                       WHERE l.message_id = m.id AND f.role IN ('trash', 'junk')) AS removed
         FROM messages m WHERE m.thread_id = ?1 ORDER BY m.date, m.id",
    )?;
    for id in ids {
        struct Row {
            date: i64,
            seen: bool,
            flagged: bool,
            attach: bool,
            from: Option<Address>,
            subject: String,
            snippet: String,
            msgid: Option<String>,
            removed: bool,
        }
        let rows: Vec<Row> = stmt
            .query_map([id], |r| {
                let email: Option<String> = r.get(6)?;
                Ok(Row {
                    date: r.get(1)?,
                    seen: r.get(2)?,
                    flagged: r.get(3)?,
                    attach: r.get(4)?,
                    from: email.map(|email| Address { name: r.get(5).ok().flatten(), email }),
                    subject: r.get(7)?,
                    snippet: r.get(8)?,
                    msgid: r.get(9)?,
                    removed: r.get(10)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        if rows.is_empty() {
            c.execute("DELETE FROM threads WHERE id = ?1", [id])?;
            continue;
        }
        let any_visible = rows.iter().any(|r| !r.removed);
        let mut seen_ids = HashSet::new();
        let visible: Vec<&Row> = rows
            .iter()
            .filter(|r| !any_visible || !r.removed)
            // Copies of one message in several folders (e.g. sent to yourself) count once.
            .filter(|r| r.msgid.as_ref().is_none_or(|m| seen_ids.insert(m.clone())))
            .collect();
        let latest = visible.last().expect("non-empty");
        let mut participants: Vec<Address> = Vec::new();
        for r in &visible {
            if let Some(a) = &r.from
                && !participants.iter().any(|p| p.email.eq_ignore_ascii_case(&a.email))
            {
                participants.push(a.clone());
            }
        }
        let subject = visible.iter().find(|r| !r.subject.is_empty()).map(|r| r.subject.as_str()).unwrap_or("");
        c.execute(
            "UPDATE threads SET subject = ?2, snippet = ?3, participants = ?4, last_date = ?5, message_count = ?6,
               unread_count = ?7, flagged = ?8, has_attachments = ?9 WHERE id = ?1",
            params![
                id,
                subject,
                latest.snippet,
                serde_json::to_string(&participants).unwrap_or_else(|_| "[]".into()),
                latest.date,
                visible.len() as i64,
                visible.iter().filter(|r| !r.seen).count() as i64,
                visible.iter().any(|r| r.flagged),
                visible.iter().any(|r| r.attach),
            ],
        )?;
    }
    Ok(())
}

#[derive(Debug, Default)]
pub struct Removed {
    pub threads: HashSet<i64>,
    /// Message rows deleted because no folder holds them any more.
    pub deleted: Vec<i64>,
}

/// Removes folder locations; messages left in no folder are deleted.
pub fn remove_locations(c: &Connection, folder_id: i64, uids: &[i64]) -> Result<Removed> {
    let mut out = Removed::default();
    for chunk in uids.chunks(500) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let mut args: Vec<i64> = vec![folder_id];
        args.extend_from_slice(chunk);
        let mids: Vec<i64> = {
            let mut stmt = c.prepare(&format!(
                "SELECT DISTINCT message_id FROM message_locations WHERE folder_id = ?1 AND uid IN ({placeholders})"
            ))?;
            stmt.query_map(params_from_iter(args.iter()), |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
        };
        c.execute(
            &format!("DELETE FROM message_locations WHERE folder_id = ?1 AND uid IN ({placeholders})"),
            params_from_iter(args.iter()),
        )?;
        for mid in mids {
            let thread: Option<i64> =
                c.query_row("SELECT thread_id FROM messages WHERE id = ?1", [mid], |r| r.get(0)).optional()?.flatten();
            if let Some(t) = thread {
                out.threads.insert(t);
            }
            let left: i64 = c.query_row("SELECT COUNT(*) FROM message_locations WHERE message_id = ?1", [mid], |r| r.get(0))?;
            if left == 0 {
                delete_message(c, mid)?;
                out.deleted.push(mid);
            }
        }
    }
    Ok(out)
}

pub fn delete_message(c: &Connection, mid: i64) -> Result<()> {
    c.execute("DELETE FROM message_fts WHERE rowid = ?1", [mid])?;
    c.execute("DELETE FROM sender_fts WHERE rowid = ?1", [mid])?;
    c.execute("DELETE FROM messages WHERE id = ?1", [mid])?;
    Ok(())
}

/// Drops a folder and everything only it held.
pub fn delete_folder(c: &Connection, folder_id: i64) -> Result<Removed> {
    let removed = clear_folder(c, folder_id)?;
    c.execute("DELETE FROM folders WHERE id = ?1", [folder_id])?;
    refresh_threads(c, removed.threads.iter().copied())?;
    Ok(removed)
}

/// Removes every location in a folder (UIDVALIDITY changed, or the folder is gone).
pub fn clear_folder(c: &Connection, folder_id: i64) -> Result<Removed> {
    let uids: Vec<i64> = {
        let mut stmt = c.prepare("SELECT uid FROM message_locations WHERE folder_id = ?1")?;
        stmt.query_map([folder_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
    };
    remove_locations(c, folder_id, &uids)
}

/// Local UIDs of a folder at or above `from_uid` (placeholders excluded).
pub fn local_uids(c: &Connection, folder_id: i64, from_uid: u32) -> Result<Vec<u32>> {
    let mut stmt = c.prepare("SELECT uid FROM message_locations WHERE folder_id = ?1 AND uid >= ?2")?;
    let rows = stmt.query_map(params![folder_id, from_uid], |r| r.get::<_, i64>(0))?;
    Ok(rows.filter_map(|r| r.ok()).map(|u| u as u32).collect())
}

/// Placeholder locations (negative UIDs) of a folder.
pub fn placeholder_uids(c: &Connection, folder_id: i64) -> Result<Vec<i64>> {
    let mut stmt = c.prepare("SELECT uid FROM message_locations WHERE folder_id = ?1 AND uid < 0")?;
    let rows = stmt.query_map([folder_id], |r| r.get::<_, i64>(0))?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

/// Unread messages in all inboxes (Dock badge).
pub fn inbox_unread(c: &Connection) -> Result<i64> {
    Ok(c.query_row(
        "SELECT COUNT(DISTINCT m.id) FROM messages m
         JOIN message_locations l ON l.message_id = m.id JOIN folders f ON f.id = l.folder_id
         WHERE f.role = 'inbox' AND m.seen = 0",
        [],
        |r| r.get(0),
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{Db, Priority};

    fn fetched(uid: u32, header: &str, flags: &[&str], gm: Option<(u64, u64)>) -> Fetched {
        Fetched {
            uid,
            flags: flags.iter().map(|s| s.to_string()).collect(),
            flags_present: true,
            header: Some(header.as_bytes().to_vec()),
            gm_msgid: gm.map(|g| g.0),
            gm_thrid: gm.map(|g| g.1),
            ..Default::default()
        }
    }

    fn setup(c: &Connection) -> (i64, i64) {
        c.execute(
            "INSERT INTO accounts(id, kind, email, color, created_at) VALUES ('a', 'imap', 'me@x', '#000', 0)",
            [],
        )
        .unwrap();
        c.execute("INSERT INTO folders(account_id, path, name, role) VALUES ('a', 'INBOX', 'Inbox', 'inbox')", []).unwrap();
        let inbox = c.last_insert_rowid();
        c.execute("INSERT INTO folders(account_id, path, name, role) VALUES ('a', 'Trash', 'Trash', 'trash')", []).unwrap();
        (inbox, c.last_insert_rowid())
    }

    #[test]
    fn threads_by_references_in_any_order() {
        let (db, _dir) = Db::open_temp();
        db.write_blocking(Priority::High, |c| {
            let (inbox, _) = setup(c);
            let reply = "Message-ID: <r1@x>\r\nIn-Reply-To: <o@x>\r\nReferences: <o@x>\r\nSubject: Re: Hi\r\nFrom: B <b@x>\r\nDate: Mon, 07 Dec 2026 11:00:00 +0000\r\n\r\n";
            let orig = "Message-ID: <o@x>\r\nSubject: Hi\r\nFrom: A <a@x>\r\nDate: Mon, 07 Dec 2026 10:00:00 +0000\r\n\r\n";
            let other = "Message-ID: <z@x>\r\nSubject: Other\r\nFrom: C <c@x>\r\nDate: Mon, 07 Dec 2026 09:00:00 +0000\r\n\r\n";
            let a = apply_fetched(c, "a", inbox, false, &[fetched(2, reply, &[], None)], &Overlay::default())?;
            let b = apply_fetched(c, "a", inbox, false, &[fetched(1, orig, &["\\Seen"], None), fetched(3, other, &[], None)], &Overlay::default())?;
            let all: HashSet<i64> = a.threads.union(&b.threads).copied().collect();
            refresh_threads(c, all)?;
            let threads: i64 = c.query_row("SELECT COUNT(*) FROM threads", [], |r| r.get(0))?;
            assert_eq!(threads, 2);
            let (count, unread, subject, last): (i64, i64, String, i64) = c.query_row(
                "SELECT t.message_count, t.unread_count, t.subject, t.last_date FROM threads t
                 JOIN messages m ON m.thread_id = t.id WHERE m.message_id = 'o@x'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
            assert_eq!((count, unread), (2, 1));
            assert_eq!(subject, "Hi");
            assert_eq!(last, 1796641200);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn gmail_messages_dedupe_across_folders_and_use_thread_ids() {
        let (db, _dir) = Db::open_temp();
        db.write_blocking(Priority::High, |c| {
            let (inbox, other) = setup(c);
            c.execute("UPDATE folders SET role = 'all', path = 'All' WHERE id = ?1", [other])?;
            let h = "Message-ID: <g@x>\r\nSubject: G\r\nFrom: A <a@x>\r\nDate: Mon, 07 Dec 2026 10:00:00 +0000\r\n\r\n";
            let h2 = "Message-ID: <g2@x>\r\nSubject: unrelated subject\r\nFrom: A <a@x>\r\nDate: Mon, 07 Dec 2026 10:05:00 +0000\r\n\r\n";
            apply_fetched(c, "a", inbox, true, &[fetched(10, h, &[], Some((111, 900)))], &Overlay::default())?;
            apply_fetched(c, "a", other, true, &[fetched(55, h, &["\\Seen"], Some((111, 900))), fetched(56, h2, &[], Some((112, 900)))], &Overlay::default())?;
            let msgs: i64 = c.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))?;
            let locs: i64 = c.query_row("SELECT COUNT(*) FROM message_locations", [], |r| r.get(0))?;
            let threads: i64 = c.query_row("SELECT COUNT(DISTINCT thread_id) FROM messages", [], |r| r.get(0))?;
            let seen: bool = c.query_row("SELECT seen FROM messages WHERE gm_msgid = 111", [], |r| r.get(0))?;
            assert_eq!((msgs, locs, threads), (2, 3, 1));
            assert!(seen);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn removing_last_location_deletes_message_and_thread() {
        let (db, _dir) = Db::open_temp();
        db.write_blocking(Priority::High, |c| {
            let (inbox, _) = setup(c);
            let h = "Message-ID: <d@x>\r\nSubject: D\r\nFrom: A <a@x>\r\nDate: Mon, 07 Dec 2026 10:00:00 +0000\r\n\r\n";
            let a = apply_fetched(c, "a", inbox, false, &[fetched(7, h, &[], None)], &Overlay::default())?;
            refresh_threads(c, a.threads)?;
            let r = remove_locations(c, inbox, &[7])?;
            assert_eq!(r.deleted.len(), 1);
            refresh_threads(c, r.threads)?;
            let threads: i64 = c.query_row("SELECT COUNT(*) FROM threads", [], |r| r.get(0))?;
            assert_eq!(threads, 0);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn overlay_keeps_pending_changes() {
        let (db, _dir) = Db::open_temp();
        db.write_blocking(Priority::High, |c| {
            let (inbox, _) = setup(c);
            let h = "Message-ID: <p@x>\r\nSubject: P\r\nFrom: A <a@x>\r\nDate: Mon, 07 Dec 2026 10:00:00 +0000\r\n\r\n";
            apply_fetched(c, "a", inbox, false, &[fetched(1, h, &[], None)], &Overlay::default())?;
            let mid: i64 = c.query_row("SELECT id FROM messages", [], |r| r.get(0))?;
            let mut overlay = Overlay::default();
            overlay.flags.insert(mid, FlagOverride { seen: Some(true), flagged: None });
            // Server still says unseen; the pending "mark read" wins.
            apply_fetched(c, "a", inbox, false, &[Fetched { uid: 1, flags: vec!["\\Recent".into()], flags_present: true, ..Default::default() }], &overlay)?;
            let seen: bool = c.query_row("SELECT seen FROM messages", [], |r| r.get(0))?;
            assert!(seen);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn search_scope_limits_where_words_match() {
        use crate::mail::query::list_threads;
        use crate::models::{Mailbox, SearchScope};
        let (db, _dir) = Db::open_temp();
        db.write_blocking(Priority::High, |c| {
            let (inbox, _) = setup(c);
            let mail = [
                "Message-ID: <1@x>\r\nSubject: Invoice for March\r\nFrom: Anna Petrova <anna@x>\r\nTo: me@x\r\nDate: Mon, 07 Dec 2026 10:00:00 +0000\r\n\r\n",
                "Message-ID: <2@x>\r\nSubject: Lunch with Anna\r\nFrom: Boris <boris@x>\r\nTo: anna@x\r\nDate: Mon, 07 Dec 2026 11:00:00 +0000\r\n\r\n",
                "Message-ID: <3@x>\r\nSubject: Hello\r\nFrom: Carl <carl@x>\r\nTo: me@x\r\nDate: Mon, 07 Dec 2026 12:00:00 +0000\r\n\r\n",
            ];
            let fetched: Vec<Fetched> = mail.iter().enumerate().map(|(i, h)| fetched(i as u32 + 1, h, &[], None)).collect();
            let applied = apply_fetched(c, "a", inbox, false, &fetched, &Overlay::default())?;
            refresh_threads(c, applied.threads)?;
            let carl: i64 = c.query_row("SELECT id FROM messages WHERE subject = 'Hello'", [], |r| r.get(0))?;
            save_body(c, carl, 1, "Ask Anna about the slides", "Ask Anna", None)?;

            let found = |query: &str, scope: SearchScope| -> Vec<String> {
                let mailbox = Mailbox::Search { query: query.into(), account_id: None, scope };
                let mut subjects: Vec<String> =
                    list_threads(c, &mailbox, 0, 50).unwrap().threads.into_iter().map(|t| t.subject).collect();
                subjects.sort();
                subjects
            };
            assert_eq!(found("anna", SearchScope::Sender), ["Invoice for March"]);
            assert_eq!(found("anna", SearchScope::SenderSubject), ["Invoice for March", "Lunch with Anna"]);
            assert_eq!(found("anna", SearchScope::All), ["Hello", "Invoice for March", "Lunch with Anna"]);
            // Each word may match the sender or the subject on its own.
            assert_eq!(found("boris anna", SearchScope::SenderSubject), ["Lunch with Anna"]);
            assert!(found("boris anna", SearchScope::Sender).is_empty());
            assert_eq!(found("petr", SearchScope::Sender), ["Invoice for March"]);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn sender_filter_narrows_a_mailbox_to_one_address() {
        use crate::mail::query::list_threads;
        use crate::models::{FolderRole, Mailbox, SearchScope};
        let (db, _dir) = Db::open_temp();
        db.write_blocking(Priority::High, |c| {
            let (inbox, _) = setup(c);
            let mail = [
                "Message-ID: <1@x>\r\nSubject: New books\r\nFrom: Shop <Sales@Shop.example>\r\nTo: me@x\r\nDate: Mon, 07 Dec 2026 10:00:00 +0000\r\n\r\n",
                "Message-ID: <2@x>\r\nSubject: Order shipped\r\nFrom: sales@shop.example\r\nTo: me@x\r\nDate: Mon, 07 Dec 2026 11:00:00 +0000\r\n\r\n",
                "Message-ID: <3@x>\r\nSubject: Sales meeting\r\nFrom: Boris <boris@x>\r\nTo: sales@shop.example\r\nDate: Mon, 07 Dec 2026 12:00:00 +0000\r\n\r\n",
            ];
            let fetched: Vec<Fetched> = mail.iter().enumerate().map(|(i, h)| fetched(i as u32 + 1, h, &[], None)).collect();
            let applied = apply_fetched(c, "a", inbox, false, &fetched, &Overlay::default())?;
            refresh_threads(c, applied.threads)?;

            let subjects = |within: Mailbox, email: &str| -> Vec<String> {
                let mailbox = Mailbox::Sender { email: email.into(), name: None, within: Box::new(within) };
                let mut s: Vec<String> =
                    list_threads(c, &mailbox, 0, 50).unwrap().threads.into_iter().map(|t| t.subject).collect();
                s.sort();
                s
            };
            let inbox = Mailbox::Unified { role: FolderRole::Inbox };
            // The address matches whatever its case; being a recipient does not count.
            assert_eq!(subjects(inbox.clone(), " SALES@shop.example "), ["New books", "Order shipped"]);
            assert!(subjects(Mailbox::Unified { role: FolderRole::Sent }, "sales@shop.example").is_empty());
            let search = Mailbox::Search { query: "books".into(), account_id: None, scope: SearchScope::All };
            assert_eq!(subjects(search, "sales@shop.example"), ["New books"]);
            assert_eq!(Mailbox::Sender { email: "x".into(), name: None, within: Box::new(inbox.clone()) }.base(), &inbox);
            Ok(())
        })
        .unwrap();
    }
}
