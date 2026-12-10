//! IMAP folder discovery, role detection and the folder table.

use std::collections::HashMap;

use futures::TryStreamExt;
use imap_proto::NameAttribute;
use rusqlite::{Connection, OptionalExtension, params};

use super::imap::{Connection as ImapConn, decode_mutf7};
use crate::error::Result;
use crate::models::{Folder, FolderRole, MailProgress};

/// How a folder is kept up to date.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncMode {
    /// INBOX: pushed via IDLE and polled.
    Idle,
    /// Polled on every sync.
    Poll,
    /// Synced only while the user looks at it.
    Lazy,
    /// Never synced (containers, Gmail's Starred / Important views).
    None,
}

impl SyncMode {
    pub fn as_str(self) -> &'static str {
        match self {
            SyncMode::Idle => "idle",
            SyncMode::Poll => "poll",
            SyncMode::Lazy => "lazy",
            SyncMode::None => "none",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "idle" => SyncMode::Idle,
            "poll" => SyncMode::Poll,
            "none" => SyncMode::None,
            _ => SyncMode::Lazy,
        }
    }
}

#[derive(Debug, Clone)]
pub struct RemoteFolder {
    pub path: String,
    pub name: String,
    pub delimiter: Option<String>,
    pub attributes: Vec<String>,
    pub selectable: bool,
    pub role: Option<FolderRole>,
}

pub async fn list_remote(conn: &mut ImapConn) -> Result<Vec<RemoteFolder>> {
    let names: Vec<_> = conn.session.list(Some(""), Some("*")).await?.try_collect().await?;
    let mut out = Vec::with_capacity(names.len());
    for n in names {
        let path = n.name().to_string();
        let delimiter = n.delimiter().map(str::to_string);
        let mut attributes = Vec::new();
        let mut role = None;
        let mut selectable = true;
        for a in n.attributes() {
            let (label, r) = match a {
                NameAttribute::NoSelect => {
                    selectable = false;
                    ("\\Noselect".to_string(), None)
                }
                NameAttribute::NoInferiors => ("\\Noinferiors".to_string(), None),
                NameAttribute::Marked => ("\\Marked".to_string(), None),
                NameAttribute::Unmarked => ("\\Unmarked".to_string(), None),
                NameAttribute::All => ("\\All".to_string(), Some(FolderRole::All)),
                NameAttribute::Archive => ("\\Archive".to_string(), Some(FolderRole::Archive)),
                NameAttribute::Drafts => ("\\Drafts".to_string(), Some(FolderRole::Drafts)),
                NameAttribute::Flagged => ("\\Flagged".to_string(), Some(FolderRole::Flagged)),
                NameAttribute::Junk => ("\\Junk".to_string(), Some(FolderRole::Junk)),
                NameAttribute::Sent => ("\\Sent".to_string(), Some(FolderRole::Sent)),
                NameAttribute::Trash => ("\\Trash".to_string(), Some(FolderRole::Trash)),
                NameAttribute::Extension(s) => {
                    let s = s.to_string();
                    let r = match s.to_ascii_lowercase().as_str() {
                        "\\important" => Some(FolderRole::Important),
                        "\\nonexistent" => {
                            selectable = false;
                            None
                        }
                        _ => None,
                    };
                    (s, r)
                }
                _ => continue,
            };
            attributes.push(label);
            if role.is_none() {
                role = r;
            }
        }
        if path.eq_ignore_ascii_case("INBOX") {
            role = Some(FolderRole::Inbox);
        }
        let leaf = match &delimiter {
            Some(d) if !d.is_empty() => path.rsplit(d.as_str()).next().unwrap_or(&path).to_string(),
            _ => path.clone(),
        };
        let name = if role == Some(FolderRole::Inbox) { "Inbox".to_string() } else { decode_mutf7(&leaf) };
        out.push(RemoteFolder { path, name, delimiter, attributes, selectable, role });
    }
    assign_name_roles(&mut out);
    Ok(out)
}

/// Servers without SPECIAL-USE: guess roles from common folder names.
fn assign_name_roles(folders: &mut [RemoteFolder]) {
    let taken = |folders: &[RemoteFolder], role: FolderRole| folders.iter().any(|f| f.role == Some(role));
    let guesses: &[(FolderRole, &[&str])] = &[
        (FolderRole::Sent, &["sent", "sent items", "sent messages", "sent mail", "gesendet", "envoyés", "enviados"]),
        (FolderRole::Drafts, &["drafts", "draft", "entwürfe", "brouillons", "borradores"]),
        (FolderRole::Trash, &["trash", "deleted items", "deleted messages", "bin", "papierkorb", "corbeille", "papelera"]),
        (FolderRole::Junk, &["junk", "spam", "junk e-mail", "junk email", "bulk mail"]),
        (FolderRole::Archive, &["archive", "archives", "archiv"]),
    ];
    for (role, names) in guesses {
        if taken(folders, *role) {
            continue;
        }
        // Prefer top-level folders, then INBOX.<name> (Courier/Dovecot namespaces).
        let pick = folders
            .iter()
            .position(|f| f.role.is_none() && f.selectable && names.contains(&f.name.to_lowercase().as_str()));
        if let Some(i) = pick {
            folders[i].role = Some(*role);
        }
    }
}

pub fn sync_mode_for(role: Option<FolderRole>, selectable: bool) -> SyncMode {
    if !selectable {
        return SyncMode::None;
    }
    match role {
        Some(FolderRole::Inbox) => SyncMode::Idle,
        Some(FolderRole::Sent | FolderRole::Drafts | FolderRole::Archive | FolderRole::All | FolderRole::Trash) => {
            SyncMode::Poll
        }
        Some(FolderRole::Flagged | FolderRole::Important) => SyncMode::None,
        Some(FolderRole::Junk) | None => SyncMode::Lazy,
    }
}

/// Saves the server's folder list: adds new folders, updates roles, removes deleted ones.
pub fn save_folders(c: &Connection, account_id: &str, remote: &[RemoteFolder]) -> Result<()> {
    let mut existing: HashMap<String, i64> = HashMap::new();
    {
        let mut stmt = c.prepare("SELECT path, id FROM folders WHERE account_id = ?1")?;
        let rows = stmt.query_map([account_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
        for row in rows {
            let (path, id) = row?;
            existing.insert(path, id);
        }
    }
    for f in remote {
        let mode = sync_mode_for(f.role, f.selectable);
        let attrs = f.attributes.join(" ");
        let role = f.role.map(|r| r.as_str());
        if existing.remove(&f.path).is_some() {
            c.execute(
                "UPDATE folders SET name = ?3, delimiter = ?4, role = ?5, attributes = ?6, selectable = ?7, sync_mode = ?8
                 WHERE account_id = ?1 AND path = ?2",
                params![account_id, f.path, f.name, f.delimiter, role, attrs, f.selectable, mode.as_str()],
            )?;
        } else {
            c.execute(
                "INSERT INTO folders(account_id, path, name, delimiter, role, attributes, selectable, sync_mode)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![account_id, f.path, f.name, f.delimiter, role, attrs, f.selectable, mode.as_str()],
            )?;
        }
    }
    // Folders gone from the server. Locally created placeholders (e.g. a new Archive not yet
    // created remotely) are kept while operations still target them.
    for (path, id) in existing {
        let pending: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM pending_ops WHERE account_id = ?1 AND payload LIKE ?2)",
            params![account_id, format!("%{}%", path.replace('%', ""))],
            |r| r.get(0),
        )?;
        if !pending {
            super::store::delete_folder(c, id)?;
        }
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub struct FolderState {
    pub id: i64,
    pub account_id: String,
    pub path: String,
    pub role: Option<FolderRole>,
    pub sync_mode: SyncMode,
    pub uidvalidity: Option<u32>,
    pub uidnext: Option<u32>,
    pub highest_modseq: Option<u64>,
    pub oldest_uid: Option<u32>,
    pub complete: bool,
    pub last_opened_at: Option<i64>,
}

const STATE_COLS: &str = "id, account_id, path, role, sync_mode, uidvalidity, uidnext, highest_modseq, oldest_uid, complete, last_opened_at";

fn state_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<FolderState> {
    Ok(FolderState {
        id: r.get(0)?,
        account_id: r.get(1)?,
        path: r.get(2)?,
        role: r.get::<_, Option<String>>(3)?.and_then(|s| FolderRole::parse(&s)),
        sync_mode: SyncMode::parse(&r.get::<_, String>(4)?),
        uidvalidity: r.get::<_, Option<i64>>(5)?.map(|v| v as u32),
        uidnext: r.get::<_, Option<i64>>(6)?.map(|v| v as u32),
        highest_modseq: r.get::<_, Option<i64>>(7)?.map(|v| v as u64),
        oldest_uid: r.get::<_, Option<i64>>(8)?.map(|v| v as u32),
        complete: r.get(9)?,
        last_opened_at: r.get(10)?,
    })
}

pub fn account_folders(c: &Connection, account_id: &str) -> Result<Vec<FolderState>> {
    let mut stmt = c.prepare(&format!("SELECT {STATE_COLS} FROM folders WHERE account_id = ?1 ORDER BY id"))?;
    let rows = stmt.query_map([account_id], state_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn folder(c: &Connection, id: i64) -> Result<Option<FolderState>> {
    Ok(c.query_row(&format!("SELECT {STATE_COLS} FROM folders WHERE id = ?1"), [id], state_row).optional()?)
}

pub fn role_folder(c: &Connection, account_id: &str, role: FolderRole) -> Result<Option<FolderState>> {
    Ok(c
        .query_row(
            &format!("SELECT {STATE_COLS} FROM folders WHERE account_id = ?1 AND role = ?2 ORDER BY id LIMIT 1"),
            params![account_id, role.as_str()],
            state_row,
        )
        .optional()?)
}

pub fn has_all_mail(folders: &[FolderState]) -> bool {
    folders.iter().any(|f| f.role == Some(FolderRole::All))
}

/// Whether a folder is part of downloading all of an account's mail. With an All Mail folder
/// (Gmail) the other folders are views of it; elsewhere every folder except Junk counts.
pub fn in_full_sync(f: &FolderState, has_all_mail: bool) -> bool {
    match f.sync_mode {
        SyncMode::Idle | SyncMode::Poll => true,
        SyncMode::Lazy => !has_all_mail && f.role != Some(FolderRole::Junk),
        SyncMode::None => false,
    }
}

/// How much of an account's mail is downloaded.
pub fn mail_progress(c: &Connection, account_id: &str) -> Result<MailProgress> {
    let folders = account_folders(c, account_id)?;
    let all_mail = has_all_mail(&folders);
    let mut progress = MailProgress::default();
    let mut stmt = c.prepare_cached(
        "SELECT total_count, (SELECT COUNT(*) FROM message_locations WHERE folder_id = ?1 AND uid > 0)
         FROM folders WHERE id = ?1",
    )?;
    for f in folders.iter().filter(|f| in_full_sync(f, all_mail)) {
        let (total, local): (i64, i64) = stmt.query_row([f.id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        progress.total += total;
        progress.listed += if f.complete { total } else { local.min(total) };
    }
    progress.bodies_pending = c.query_row(
        "SELECT COUNT(*) FROM messages m WHERE m.account_id = ?1 AND m.body_state = 0
           AND EXISTS (SELECT 1 FROM message_locations l WHERE l.message_id = m.id AND l.uid > 0)",
        [account_id],
        |r| r.get(0),
    )?;
    Ok(progress)
}

/// Folders for the sidebar, with unread counts for the inbox and totals for drafts.
pub fn ui_folders(c: &Connection) -> Result<Vec<Folder>> {
    let mut unread: HashMap<i64, i64> = HashMap::new();
    let mut total: HashMap<i64, i64> = HashMap::new();
    {
        let mut stmt = c.prepare(
            "SELECT l.folder_id, COUNT(DISTINCT m.thread_id),
                    COUNT(DISTINCT CASE WHEN m.seen = 0 THEN m.thread_id END)
             FROM message_locations l JOIN messages m ON m.id = l.message_id
             JOIN folders f ON f.id = l.folder_id
             WHERE f.role IN ('inbox', 'drafts') OR f.role IS NULL OR f.role = 'junk'
             GROUP BY l.folder_id",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))?;
        for row in rows {
            let (id, t, u) = row?;
            total.insert(id, t);
            unread.insert(id, u);
        }
    }
    let mut stmt = c.prepare(
        "SELECT f.id, f.account_id, f.path, f.name, f.delimiter, f.role, f.selectable
         FROM folders f JOIN accounts a ON a.id = f.account_id
         ORDER BY a.position, f.path",
    )?;
    let rows = stmt.query_map([], |r| {
        let id: i64 = r.get(0)?;
        let path: String = r.get(2)?;
        let delimiter: Option<String> = r.get(4)?;
        let depth = match delimiter.as_deref() {
            Some(d) if !d.is_empty() => path.matches(d).count() as i64,
            _ => 0,
        };
        Ok(Folder {
            id,
            account_id: r.get(1)?,
            name: r.get(3)?,
            path,
            depth,
            role: r.get::<_, Option<String>>(5)?.and_then(|s| FolderRole::parse(&s)),
            unread: unread.get(&id).copied().unwrap_or(0),
            total: total.get(&id).copied().unwrap_or(0),
            selectable: r.get(6)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Makes sure a local Archive folder exists for an account whose server has none; the server
/// folder is created when the first archive operation runs.
pub fn ensure_archive_folder(c: &Connection, account_id: &str) -> Result<FolderState> {
    if let Some(f) = role_folder(c, account_id, FolderRole::Archive)? {
        return Ok(f);
    }
    if let Some(f) = role_folder(c, account_id, FolderRole::All)? {
        return Ok(f);
    }
    // Use the INBOX's hierarchy delimiter so the path is valid on this server.
    let delimiter: Option<String> = c
        .query_row(
            "SELECT delimiter FROM folders WHERE account_id = ?1 AND role = 'inbox'",
            [account_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    c.execute(
        "INSERT OR IGNORE INTO folders(account_id, path, name, delimiter, role, selectable, sync_mode)
         VALUES (?1, 'Archive', 'Archive', ?2, 'archive', 1, 'poll')",
        params![account_id, delimiter],
    )?;
    c.execute(
        "UPDATE folders SET role = 'archive', sync_mode = 'poll' WHERE account_id = ?1 AND path = 'Archive'",
        [account_id],
    )?;
    Ok(role_folder(c, account_id, FolderRole::Archive)?.expect("just created"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rf(path: &str, role: Option<FolderRole>) -> RemoteFolder {
        RemoteFolder {
            path: path.into(),
            name: path.rsplit('/').next().unwrap().into(),
            delimiter: Some("/".into()),
            attributes: vec![],
            selectable: true,
            role,
        }
    }

    #[test]
    fn guesses_roles_from_names_when_server_has_no_special_use() {
        let mut list = vec![
            rf("INBOX", Some(FolderRole::Inbox)),
            rf("Sent Items", None),
            rf("Deleted Items", None),
            rf("Junk E-mail", None),
            rf("Archive", None),
            rf("Projects/Archive", None),
        ];
        assign_name_roles(&mut list);
        assert_eq!(list[1].role, Some(FolderRole::Sent));
        assert_eq!(list[2].role, Some(FolderRole::Trash));
        assert_eq!(list[3].role, Some(FolderRole::Junk));
        assert_eq!(list[4].role, Some(FolderRole::Archive));
        assert_eq!(list[5].role, None);
    }

    #[test]
    fn special_use_roles_win_over_names() {
        let mut list = vec![rf("Sent", None), rf("Sent Mail", Some(FolderRole::Sent))];
        assign_name_roles(&mut list);
        assert_eq!(list[0].role, None);
    }

    #[test]
    fn sync_modes() {
        assert_eq!(sync_mode_for(Some(FolderRole::Inbox), true), SyncMode::Idle);
        assert_eq!(sync_mode_for(Some(FolderRole::All), true), SyncMode::Poll);
        assert_eq!(sync_mode_for(Some(FolderRole::Important), true), SyncMode::None);
        assert_eq!(sync_mode_for(None, true), SyncMode::Lazy);
        assert_eq!(sync_mode_for(None, false), SyncMode::None);
    }
}
