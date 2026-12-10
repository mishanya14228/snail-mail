//! Searching the server for mail older than the synced window. Hits are downloaded and indexed,
//! so the local search shows them next time it runs.

use std::collections::HashSet;
use std::time::Duration;

use super::fetch;
use super::folders::{self, FolderState};
use super::imap::uid_set;
use super::store;
use super::sync::metadata_items;
use crate::Core;
use crate::error::Result;
use crate::events::ChangeSet;
use crate::models::{FolderRole, SearchScope};

/// Newest server hits fetched per folder.
const MAX_HITS: usize = 100;

/// An IMAP quoted string. Non-ASCII text is sent as UTF-8 with CHARSET UTF-8.
fn quoted(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The UID SEARCH criteria for `query` in `scope`. Gmail takes its own search syntax.
fn server_criteria(query: &str, scope: SearchScope, gmail: bool) -> String {
    let words: Vec<&str> = query.split_whitespace().collect();
    let each = |f: &dyn Fn(&str) -> String| words.iter().map(|w| f(w)).collect::<Vec<_>>().join(" ");
    if gmail {
        let raw = match scope {
            SearchScope::All => query.to_string(),
            SearchScope::Sender => each(&|w| format!("from:{w}")),
            SearchScope::SenderSubject => each(&|w| format!("{{from:{w} subject:{w}}}")),
        };
        return format!("X-GM-RAW {}", quoted(&raw));
    }
    let charset = if query.is_ascii() { "" } else { "CHARSET UTF-8 " };
    let keys = match scope {
        SearchScope::All => format!("TEXT {}", quoted(query)),
        SearchScope::Sender => each(&|w| format!("FROM {}", quoted(w))),
        SearchScope::SenderSubject => each(&|w| format!("OR FROM {} SUBJECT {}", quoted(w), quoted(w))),
    };
    format!("{charset}{keys}")
}

impl Core {
    /// Returns the number of messages added to the local store.
    pub async fn search_server(&self, query: &str, account_id: Option<String>, scope: SearchScope) -> Result<usize> {
        let query = query.trim().to_string();
        if query.is_empty() {
            return Ok(0);
        }
        let accounts: Vec<String> = match account_id {
            Some(a) => vec![a],
            None => self.accounts().await?.into_iter().map(|a| a.id).collect(),
        };
        let mut total = 0;
        for account in accounts {
            match self.search_account(&account, &query, scope).await {
                Ok(n) => total += n,
                Err(e) => tracing::warn!(account = %account, "server search failed: {e}"),
            }
        }
        if total > 0 {
            self.events.changed(ChangeSet::MAIL);
        }
        Ok(total)
    }

    async fn search_account(&self, account_id: &str, query: &str, scope: SearchScope) -> Result<usize> {
        let folders: Vec<FolderState> = {
            let id = account_id.to_string();
            self.db.read(move |c| folders::account_folders(c, &id)).await?
        };
        let mut guard = self.imap_conn(account_id).await?;
        let gmail = guard.conn().caps.gmail;
        // Gmail: one search over All Mail with Gmail's own syntax. Elsewhere: the main folders.
        let targets: Vec<&FolderState> = if gmail {
            folders.iter().filter(|f| f.role == Some(FolderRole::All)).collect()
        } else {
            folders
                .iter()
                .filter(|f| matches!(f.role, Some(FolderRole::Inbox | FolderRole::Archive | FolderRole::Sent)))
                .collect()
        };
        let criteria = server_criteria(query, scope, gmail);

        let mut added = 0;
        for folder in targets {
            let r = async {
                let conn = guard.conn();
                conn.ensure_selected(&folder.path).await?;
                let mut uids = fetch::uid_search(conn, &criteria).await?;
                uids.sort_unstable();
                let known: HashSet<u32> = {
                    let id = folder.id;
                    self.db.read(move |c| Ok(store::local_uids(c, id, 1)?.into_iter().collect())).await?
                };
                let missing: Vec<u32> = uids.into_iter().rev().filter(|u| !known.contains(u)).take(MAX_HITS).collect();
                if missing.is_empty() {
                    return Ok(Vec::new());
                }
                let res = fetch::uid_fetch(conn, &uid_set(&missing), &metadata_items(conn), None).await?;
                Ok::<_, crate::Error>(res.messages)
            }
            .await;
            let messages = match guard.check(r) {
                Ok(m) if m.is_empty() => continue,
                Ok(m) => m,
                Err(e) => return Err(e),
            };
            let applied = self.apply(folder, gmail, messages).await?;
            // Old mail found by search never notifies.
            let ids = applied.located.clone();
            added += ids.len();
            self.db
                .write(crate::db::Priority::Low, move |c| {
                    for id in ids {
                        c.execute("UPDATE messages SET notified = 1 WHERE id = ?1", [id])?;
                    }
                    Ok(())
                })
                .await?;
        }
        drop(guard);
        if added > 0 {
            // Index the bodies of the hits so the local search can match their text.
            self.body_pass(account_id, Duration::from_secs(15)).await?;
        }
        Ok(added)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn criteria_follow_the_scope() {
        let imap = |q, s| server_criteria(q, s, false);
        let gmail = |q, s| server_criteria(q, s, true);
        assert_eq!(imap("ana report", SearchScope::All), "TEXT \"ana report\"");
        assert_eq!(imap("ana report", SearchScope::Sender), "FROM \"ana\" FROM \"report\"");
        assert_eq!(
            imap("ana report", SearchScope::SenderSubject),
            "OR FROM \"ana\" SUBJECT \"ana\" OR FROM \"report\" SUBJECT \"report\""
        );
        assert_eq!(imap("анна", SearchScope::Sender), "CHARSET UTF-8 FROM \"анна\"");
        assert_eq!(gmail("ana report", SearchScope::All), "X-GM-RAW \"ana report\"");
        assert_eq!(gmail("ana", SearchScope::Sender), "X-GM-RAW \"from:ana\"");
        assert_eq!(
            gmail("ana report", SearchScope::SenderSubject),
            "X-GM-RAW \"{from:ana subject:ana} {from:report subject:report}\""
        );
    }
}
