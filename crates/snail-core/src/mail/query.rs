//! Read side of mail: thread lists per mailbox, conversations, rendered bodies, local search.

use std::collections::HashSet;

use rusqlite::types::Value;
use rusqlite::{Connection, OptionalExtension, Row, params_from_iter};

use super::folders;
use super::mime;
use crate::Core;
use crate::error::{Error, Result};
use crate::models::{
    Address, Folder, FolderRole, Mailbox, MessageBody, SearchScope, MessageView, ThreadDetail, ThreadPage, ThreadSummary,
};

const IN_ROLE: &str = "EXISTS (SELECT 1 FROM messages m JOIN message_locations l ON l.message_id = m.id
    JOIN folders f ON f.id = l.folder_id WHERE m.thread_id = t.id AND f.role = ?)";

const NOT_REMOVED: &str = "NOT EXISTS (SELECT 1 FROM message_locations l2 JOIN folders f2 ON f2.id = l2.folder_id
    WHERE l2.message_id = m.id AND f2.role IN ('trash', 'junk'))";

/// SQL condition on threads `t` for a mailbox, with its parameters.
fn mailbox_filter(mailbox: &Mailbox) -> (String, Vec<Value>) {
    let role_cond = |role: FolderRole, args: &mut Vec<Value>| -> String {
        match role {
            FolderRole::Archive | FolderRole::All => {
                args.push(Value::Text("inbox".into()));
                format!(
                    "NOT {IN_ROLE} AND EXISTS (SELECT 1 FROM messages m JOIN message_locations l ON l.message_id = m.id
                       JOIN folders f ON f.id = l.folder_id
                       WHERE m.thread_id = t.id AND f.role IN ('archive', 'all') AND m.draft = 0
                       AND NOT EXISTS (SELECT 1 FROM message_locations l3 JOIN folders f3 ON f3.id = l3.folder_id
                                       WHERE l3.message_id = m.id AND f3.role = 'sent'))"
                )
            }
            FolderRole::Flagged => format!(
                "EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.flagged = 1 AND {NOT_REMOVED})"
            ),
            r => {
                args.push(Value::Text(r.as_str().into()));
                IN_ROLE.to_string()
            }
        }
    };
    let mut args = Vec::new();
    let cond = match mailbox {
        Mailbox::Unified { role } => role_cond(*role, &mut args),
        Mailbox::AccountRole { account_id, role } => {
            args.push(Value::Text(account_id.clone()));
            let c = role_cond(*role, &mut args);
            format!("t.account_id = ? AND {c}")
        }
        Mailbox::Folder { folder_id } => {
            args.push(Value::Integer(*folder_id));
            "EXISTS (SELECT 1 FROM messages m JOIN message_locations l ON l.message_id = m.id
               WHERE m.thread_id = t.id AND l.folder_id = ?)"
                .to_string()
        }
        Mailbox::Pins => role_cond(FolderRole::Flagged, &mut args),
        Mailbox::Search { query, account_id, scope } => {
            let terms = fts_terms(query);
            if terms.is_empty() {
                return ("0".into(), vec![]);
            }
            const IN_TEXT: &str = "m.id IN (SELECT rowid FROM message_fts WHERE message_fts MATCH ?)";
            const IN_SENDER: &str = "m.id IN (SELECT rowid FROM sender_fts WHERE sender_fts MATCH ?)";
            let matches = match scope {
                SearchScope::All => {
                    args.push(Value::Text(terms.join(" ")));
                    IN_TEXT.to_string()
                }
                SearchScope::Sender => {
                    args.push(Value::Text(terms.join(" ")));
                    IN_SENDER.to_string()
                }
                // Every word must be in the sender or the subject, not necessarily the same one.
                SearchScope::SenderSubject => terms
                    .iter()
                    .map(|t| {
                        args.push(Value::Text(t.clone()));
                        args.push(Value::Text(format!("subject : {t}")));
                        format!("({IN_SENDER} OR {IN_TEXT})")
                    })
                    .collect::<Vec<_>>()
                    .join(" AND "),
            };
            let mut cond = format!("t.id IN (SELECT m.thread_id FROM messages m WHERE {matches} AND {NOT_REMOVED})");
            if let Some(a) = account_id {
                args.push(Value::Text(a.clone()));
                cond.push_str(" AND t.account_id = ?");
            }
            cond
        }
        Mailbox::Sender { email, within, .. } => {
            let (inner, inner_args) = mailbox_filter(within);
            args.extend(inner_args);
            args.push(Value::Text(email.trim().to_lowercase()));
            format!(
                "({inner}) AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND lower(m.from_email) = ?)"
            )
        }
    };
    (cond, args)
}

/// Turns what the user typed into FTS5 terms, one per word, each matching as a prefix.
pub fn fts_terms(input: &str) -> Vec<String> {
    input
        .split_whitespace()
        .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric() && c != '@' && c != '.' && c != '-' && c != '_'))
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{}\"*", w.replace('"', "\"\"")))
        .collect()
}

/// An FTS5 query in which every word must match, as a prefix.
pub fn fts_query(input: &str) -> Option<String> {
    let terms = fts_terms(input);
    if terms.is_empty() { None } else { Some(terms.join(" ")) }
}

fn summary_row(r: &Row<'_>) -> rusqlite::Result<ThreadSummary> {
    Ok(ThreadSummary {
        id: r.get(0)?,
        account_id: r.get(1)?,
        subject: r.get(2)?,
        snippet: r.get(3)?,
        participants: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default(),
        last_date: r.get(5)?,
        message_count: r.get(6)?,
        unread_count: r.get(7)?,
        flagged: r.get(8)?,
        has_attachments: r.get(9)?,
    })
}

const SUMMARY_COLS: &str = "t.id, t.account_id, t.subject, t.snippet, t.participants, t.last_date, t.message_count,
    t.unread_count, t.flagged, t.has_attachments";

pub fn list_threads(c: &Connection, mailbox: &Mailbox, offset: i64, limit: i64) -> Result<ThreadPage> {
    let (cond, mut args) = mailbox_filter(mailbox);
    args.push(Value::Integer(limit + 1));
    args.push(Value::Integer(offset));
    let sql = format!(
        "SELECT {SUMMARY_COLS} FROM threads t JOIN accounts a ON a.id = t.account_id
         WHERE t.message_count > 0 AND {cond} ORDER BY t.last_date DESC, t.id DESC LIMIT ? OFFSET ?"
    );
    let mut stmt = c.prepare(&sql)?;
    let mut threads: Vec<ThreadSummary> =
        stmt.query_map(params_from_iter(args.iter()), summary_row)?.collect::<rusqlite::Result<_>>()?;
    let has_more = threads.len() as i64 > limit;
    threads.truncate(limit as usize);
    Ok(ThreadPage { threads, has_more })
}

fn thread_summary(c: &Connection, id: i64) -> Result<Option<ThreadSummary>> {
    Ok(c.query_row(&format!("SELECT {SUMMARY_COLS} FROM threads t WHERE t.id = ?1"), [id], summary_row).optional()?)
}

pub fn thread_detail(c: &Connection, thread_id: i64, mailbox: Option<&Mailbox>) -> Result<ThreadDetail> {
    let thread = thread_summary(c, thread_id)?.ok_or_else(|| Error::NotFound("This conversation no longer exists.".into()))?;
    let show_removed = mailbox.is_some_and(Mailbox::shows_removed);
    let mut stmt = c.prepare(
        "SELECT m.id, m.account_id, m.thread_id, m.from_name, m.from_email, m.to_json, m.cc_json, m.bcc_json,
                m.reply_to_json, m.subject, m.date, m.snippet, m.seen, m.flagged, m.draft, m.has_attachments,
                m.message_id,
                (SELECT group_concat(DISTINCT f.role) FROM message_locations l JOIN folders f ON f.id = l.folder_id
                 WHERE l.message_id = m.id AND f.role IS NOT NULL),
                m.list_unsubscribe IS NOT NULL AND m.list_unsubscribe != '',
                EXISTS (SELECT 1 FROM unsubscribed u WHERE u.account_id = m.account_id AND u.email = lower(m.from_email))
         FROM messages m WHERE m.thread_id = ?1 ORDER BY m.date, m.id",
    )?;
    let all: Vec<MessageView> = stmt
        .query_map([thread_id], |r| {
            let json = |i: usize| -> rusqlite::Result<Vec<Address>> {
                Ok(serde_json::from_str(&r.get::<_, String>(i)?).unwrap_or_default())
            };
            let from_email: Option<String> = r.get(4)?;
            let roles: Option<String> = r.get(17)?;
            Ok(MessageView {
                id: r.get(0)?,
                account_id: r.get(1)?,
                thread_id: r.get::<_, Option<i64>>(2)?.unwrap_or(thread_id),
                from: from_email.map(|email| Address { name: r.get(3).ok().flatten(), email }),
                to: json(5)?,
                cc: json(6)?,
                bcc: json(7)?,
                reply_to: json(8)?,
                subject: r.get(9)?,
                date: r.get(10)?,
                snippet: r.get(11)?,
                seen: r.get(12)?,
                flagged: r.get(13)?,
                draft: r.get(14)?,
                has_attachments: r.get(15)?,
                roles: roles
                    .unwrap_or_default()
                    .split(',')
                    .filter_map(FolderRole::parse)
                    .collect(),
                message_id: r.get(16)?,
                can_unsubscribe: r.get(18)?,
                unsubscribed: r.get(19)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;

    let removed = |m: &MessageView| m.roles.iter().any(|r| matches!(r, FolderRole::Trash | FolderRole::Junk));
    let mut visible: Vec<MessageView> =
        if show_removed { all.clone() } else { all.iter().filter(|m| !removed(m)).cloned().collect() };
    if visible.is_empty() {
        visible = all;
    }
    // One entry per Message-ID (copies in Inbox and Sent, or a message sent to yourself).
    let mut seen = HashSet::new();
    visible.retain(|m| m.message_id.as_ref().is_none_or(|id| seen.insert(id.clone())));
    Ok(ThreadDetail { thread, messages: visible })
}

impl Core {
    pub async fn folders(&self) -> Result<Vec<Folder>> {
        self.db.read(folders::ui_folders).await
    }

    pub async fn threads(&self, mailbox: Mailbox, offset: i64, limit: i64) -> Result<ThreadPage> {
        let limit = limit.clamp(1, 500);
        self.db.read(move |c| list_threads(c, &mailbox, offset.max(0), limit)).await
    }

    pub async fn thread(&self, thread_id: i64, mailbox: Option<Mailbox>) -> Result<ThreadDetail> {
        self.db.read(move |c| thread_detail(c, thread_id, mailbox.as_ref())).await
    }

    /// Renders a message for display, downloading it first when needed.
    pub async fn message_body(&self, message_id: i64, allow_remote: bool) -> Result<MessageBody> {
        let settings = self.settings().await.unwrap_or_default();
        let allow = allow_remote || settings.remote_images == "always";
        let raw = self.message_source(message_id).await?;
        let rendered = tokio::task::spawn_blocking(move || mime::render(&raw, allow)).await?;
        let r = rendered.ok_or_else(|| Error::Other("This message could not be read.".into()))?;
        Ok(MessageBody {
            message_id,
            html: Some(r.html),
            text: r.text,
            attachments: r.attachments,
            has_remote_content: r.has_remote_content,
            remote_content_allowed: allow && r.has_remote_content,
        })
    }

    /// Saves an attachment's bytes to `path`.
    pub async fn save_attachment(&self, message_id: i64, index: usize, path: &std::path::Path) -> Result<()> {
        let raw = self.message_source(message_id).await?;
        let (_, _, bytes) = tokio::task::spawn_blocking(move || mime::attachment(&raw, index))
            .await?
            .ok_or_else(|| Error::NotFound("attachment".into()))?;
        tokio::fs::write(path, bytes).await?;
        Ok(())
    }

    /// Saves a message's original source, exactly as the server has it, to `path` (.eml).
    pub async fn save_eml(&self, message_id: i64, path: &std::path::Path) -> Result<()> {
        let raw = self.message_source(message_id).await?;
        tokio::fs::write(path, raw).await?;
        Ok(())
    }

    /// Saves each message's source into `dir` as `<name>.eml`. Names are made safe for the file
    /// system and never overwrite a file already there. Returns the paths written, in order.
    pub async fn save_emls(&self, items: Vec<(i64, String)>, dir: &std::path::Path) -> Result<Vec<std::path::PathBuf>> {
        let mut written = Vec::with_capacity(items.len());
        for (message_id, name) in items {
            let raw = self.message_source(message_id).await?;
            let path = free_path(dir, &safe_file_stem(&name), "eml");
            tokio::fs::write(&path, raw).await?;
            written.push(path);
        }
        Ok(written)
    }

    /// Writes an attachment to the app's attachment folder and returns its path (to open it).
    pub async fn attachment_file(&self, message_id: i64, index: usize) -> Result<std::path::PathBuf> {
        let raw = self.message_source(message_id).await?;
        let (name, _, bytes) = tokio::task::spawn_blocking(move || mime::attachment(&raw, index))
            .await?
            .ok_or_else(|| Error::NotFound("attachment".into()))?;
        let dir = self.paths.attachments_dir().join(format!("{message_id}-{index}"));
        tokio::fs::create_dir_all(&dir).await?;
        let path = dir.join(name);
        tokio::fs::write(&path, bytes).await?;
        Ok(path)
    }
}

/// A file name stem without path separators, control characters or a leading dot, at most
/// 120 characters; "message" when nothing is left.
pub fn safe_file_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c == '/' || c == ':' || c == '\\' || c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed: String = collapsed.trim_start_matches('.').trim().chars().take(120).collect();
    let trimmed = trimmed.trim_end().to_string();
    if trimmed.is_empty() { "message".into() } else { trimmed }
}

/// `dir/stem.ext`, or `dir/stem 2.ext`, `stem 3.ext`… if taken.
fn free_path(dir: &std::path::Path, stem: &str, ext: &str) -> std::path::PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    (2..)
        .map(|n| dir.join(format!("{stem} {n}.{ext}")))
        .find(|p| !p.exists())
        .expect("some free name")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_stems_are_safe_and_files_never_overwritten() {
        assert_eq!(safe_file_stem("2026-12-14 Re: Offer / v2"), "2026-12-14 Re Offer v2");
        assert_eq!(safe_file_stem("..hidden\tname\n"), "hidden name");
        assert_eq!(safe_file_stem("  ...  "), "message");
        assert_eq!(safe_file_stem(&"Ж".repeat(300)).chars().count(), 120);

        let dir = tempfile::tempdir().unwrap();
        let a = free_path(dir.path(), "Offer", "eml");
        assert_eq!(a.file_name().unwrap(), "Offer.eml");
        std::fs::write(&a, b"x").unwrap();
        let b = free_path(dir.path(), "Offer", "eml");
        assert_eq!(b.file_name().unwrap(), "Offer 2.eml");
    }

    #[test]
    fn fts_queries_are_prefix_and_quoted() {
        assert_eq!(fts_query("hello wor").as_deref(), Some("\"hello\"* \"wor\"*"));
        assert_eq!(fts_query("ana@example.com").as_deref(), Some("\"ana@example.com\"*"));
        assert_eq!(fts_query("  \"  ").as_deref(), None);
        assert_eq!(fts_query("a\"b").as_deref(), Some("\"a\"\"b\"*"));
    }
}
