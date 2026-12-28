//! Address suggestions for the composer, from the user's own mail: people they wrote to
//! first, then people who wrote to them, newest first. The system Contacts are not read.

use std::collections::HashMap;

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::Core;
use crate::error::Result;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AddressSuggestion {
    pub name: Option<String>,
    pub email: String,
    /// The user has written to this address.
    pub sent: bool,
    /// Unix seconds of the newest message with them.
    pub last_date: i64,
}

/// Automated senders nobody writes to.
fn is_automated(email: &str) -> bool {
    let local = email.split('@').next().unwrap_or("").to_ascii_lowercase();
    let local = local.replace(['-', '_', '.'], "");
    ["noreply", "donotreply", "donotrespond", "mailerdaemon", "postmaster", "bounce", "notification"]
        .iter()
        .any(|p| local.starts_with(p))
        || local.contains("noreply")
}

fn like_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

pub fn suggest(c: &Connection, query: &str, limit: usize) -> Result<Vec<AddressSuggestion>> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let start = format!("{}%", like_escape(&q));
    let word = format!("% {}%", like_escape(&q));
    // Recipients of the user's own mail, and senders of mail that is not a mailing list.
    let mut stmt = c.prepare_cached(
        "WITH own AS (SELECT lower(email) AS e FROM accounts),
         sent AS (
           SELECT json_extract(j.value, '$.email') AS email, json_extract(j.value, '$.name') AS name, m.date AS date, 1 AS sent
           FROM messages m, json_each(m.to_json) j WHERE lower(m.from_email) IN (SELECT e FROM own)
           UNION ALL
           SELECT json_extract(j.value, '$.email'), json_extract(j.value, '$.name'), m.date, 1
           FROM messages m, json_each(m.cc_json) j WHERE lower(m.from_email) IN (SELECT e FROM own)
           UNION ALL
           SELECT json_extract(j.value, '$.email'), json_extract(j.value, '$.name'), m.date, 1
           FROM messages m, json_each(m.bcc_json) j WHERE lower(m.from_email) IN (SELECT e FROM own)
         ),
         received AS (
           SELECT from_email AS email, from_name AS name, date, 0 AS sent FROM messages
           WHERE from_email IS NOT NULL AND list_unsubscribe IS NULL
             AND lower(from_email) NOT IN (SELECT e FROM own)
         )
         SELECT email, name, date, sent FROM (SELECT * FROM sent UNION ALL SELECT * FROM received)
         WHERE email IS NOT NULL AND email LIKE '%@%'
           AND lower(email) NOT IN (SELECT e FROM own)
           AND (lower(email) LIKE ?1 ESCAPE '\\' OR lower(name) LIKE ?1 ESCAPE '\\' OR lower(name) LIKE ?2 ESCAPE '\\')",
    )?;
    let rows = stmt.query_map(params![start, word], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)? != 0))
    })?;

    let mut by_email: HashMap<String, AddressSuggestion> = HashMap::new();
    for row in rows {
        let (email, name, date, sent) = row?;
        let email = email.trim().to_string();
        if !sent && is_automated(&email) {
            continue;
        }
        let name = name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty() && !n.eq_ignore_ascii_case(&email));
        let entry = by_email.entry(email.to_lowercase()).or_insert_with(|| AddressSuggestion {
            name: None,
            email: email.clone(),
            sent: false,
            last_date: i64::MIN,
        });
        entry.sent |= sent;
        // The newest message decides how the address and name are written.
        if date >= entry.last_date {
            entry.last_date = date;
            entry.email = email;
            if name.is_some() {
                entry.name = name;
            }
        } else if entry.name.is_none() {
            entry.name = name;
        }
    }
    let mut out: Vec<AddressSuggestion> = by_email.into_values().collect();
    out.sort_by(|a, b| b.sent.cmp(&a.sent).then(b.last_date.cmp(&a.last_date)).then(a.email.cmp(&b.email)));
    out.truncate(limit);
    Ok(out)
}

impl Core {
    pub async fn suggest_addresses(&self, query: String, limit: usize) -> Result<Vec<AddressSuggestion>> {
        let limit = limit.clamp(1, 20);
        self.db.read(move |c| suggest(c, &query, limit)).await
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::db::Priority;
    use crate::events::NullSink;
    use crate::secrets::SecretStoreKind;
    use crate::{Core, CoreConfig};

    #[tokio::test]
    async fn suggests_people_written_to_first_then_senders() {
        let dir = tempfile::tempdir().unwrap();
        let core = Core::open(CoreConfig::new(dir.path().to_path_buf(), SecretStoreKind::File), Arc::new(NullSink)).unwrap();
        core.db
            .write(Priority::High, |c| {
                c.execute_batch(
                    r#"INSERT INTO accounts(id, kind, email, color, created_at) VALUES ('a', 'imap', 'alex@northwind.example', '#000', 0);
                    INSERT INTO threads(id, account_id, subject, participants, last_date, message_count, unread_count) VALUES (1, 'a', 's', '[]', 0, 1, 0);
                    INSERT INTO messages(id, account_id, thread_id, subject, from_name, from_email, to_json, cc_json, date, body_state, created_at, list_unsubscribe) VALUES
                      (1, 'a', 1, 's', 'Alex', 'Alex@Northwind.example', '[{"name":"Sam Lee","email":"sam.lee@northwind.example"}]', '[{"name":null,"email":"sara@fastmail.example"}]', 300, 0, 0, NULL),
                      (2, 'a', 1, 's', 'Sara Okafor', 'sara@fastmail.example', '[{"name":null,"email":"alex@northwind.example"}]', '[]', 500, 0, 0, NULL),
                      (3, 'a', 1, 's', 'Dana Voss', 'sales@acme.example', '[]', '[]', 900, 0, 0, NULL),
                      (4, 'a', 1, 's', 'Weekly Byte', 'samples@weeklybyte.example', '[]', '[]', 950, 0, 0, '<mailto:u@weeklybyte.example>'),
                      (5, 'a', 1, 's', 'Sale alerts', 'no-reply@sale.example', '[]', '[]', 990, 0, 0, NULL),
                      (6, 'a', 1, 's', 'Old Sam', 'SAM.LEE@northwind.example', '[]', '[]', 100, 0, 0, NULL);"#,
                )?;
                Ok(())
            })
            .await
            .unwrap();

        let got = core.suggest_addresses("sa".into(), 6).await.unwrap();
        let emails: Vec<&str> = got.iter().map(|s| s.email.as_str()).collect();
        // Written to (newest first), then senders; the list and no-reply sender are left out.
        assert_eq!(emails, ["sara@fastmail.example", "sam.lee@northwind.example", "sales@acme.example"]);
        assert_eq!(got[0].name.as_deref(), Some("Sara Okafor"));
        assert_eq!(got[1].name.as_deref(), Some("Sam Lee"));
        assert!(got[0].sent && got[1].sent && !got[2].sent);

        // Matches a later word of the name, not the middle of a word.
        let lee = core.suggest_addresses("lee".into(), 6).await.unwrap();
        assert_eq!(lee.iter().map(|s| s.email.as_str()).collect::<Vec<_>>(), ["sam.lee@northwind.example"]);
        assert!(core.suggest_addresses("ee".into(), 6).await.unwrap().is_empty());
        // The user's own address and LIKE wildcards never match.
        assert!(core.suggest_addresses("alex".into(), 6).await.unwrap().is_empty());
        assert!(core.suggest_addresses("%".into(), 6).await.unwrap().is_empty());
    }

    #[test]
    fn automated_senders() {
        assert!(is_automated("no-reply@x.example"));
        assert!(is_automated("noreply-123@x.example"));
        assert!(is_automated("notifications@github.example"));
        assert!(is_automated("do_not_reply@x.example"));
        assert!(!is_automated("sam.lee@x.example"));
    }
}
