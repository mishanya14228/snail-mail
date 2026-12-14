//! Reply / forward seeds, sending, and local drafts.

use rusqlite::{OptionalExtension, params};

use super::mime;
use super::smtp::{self, OutgoingParts, SmtpAuth};
use crate::Core;
use crate::db::{Priority, now_ts};
use crate::error::{Error, Result};
use crate::events::ChangeSet;
use crate::models::{AccountKind, Address, ComposeSeed, Draft, OutgoingMessage};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReplyMode {
    Reply,
    ReplyAll,
    Forward,
}

impl ReplyMode {
    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "reply" => Ok(ReplyMode::Reply),
            "replyAll" => Ok(ReplyMode::ReplyAll),
            "forward" => Ok(ReplyMode::Forward),
            other => Err(Error::Invalid(format!("unknown compose mode '{other}'"))),
        }
    }
}

/// The parts of a stored message a reply needs.
#[derive(Debug, Clone)]
struct Original {
    account_id: String,
    from: Option<Address>,
    to: Vec<Address>,
    cc: Vec<Address>,
    reply_to: Vec<Address>,
    subject: String,
    date: i64,
    message_id: Option<String>,
    references: Vec<String>,
}

fn same(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

fn dedupe(list: impl IntoIterator<Item = Address>, exclude: &[String]) -> Vec<Address> {
    let mut out: Vec<Address> = Vec::new();
    for a in list {
        if exclude.iter().any(|e| same(e, &a.email)) || out.iter().any(|o| same(&o.email, &a.email)) {
            continue;
        }
        out.push(a);
    }
    out
}

/// Same rules as `src/features/mail/reply.ts`.
fn reply_recipients(m: &Original, own: &[String], mode: ReplyMode) -> (Vec<Address>, Vec<Address>) {
    if mode == ReplyMode::Forward {
        return (vec![], vec![]);
    }
    let is_own = |a: &Address| own.iter().any(|e| same(e, &a.email));
    let from_self = m.from.as_ref().is_some_and(is_own);
    let primary: Vec<Address> = if from_self {
        m.to.clone()
    } else if !m.reply_to.is_empty() {
        m.reply_to.clone()
    } else {
        m.from.iter().cloned().collect()
    };
    if mode == ReplyMode::Reply {
        let to = dedupe(primary.iter().filter(|a| !is_own(a) || from_self).cloned(), &[]);
        return (if to.is_empty() { dedupe(primary, &[]) } else { to }, vec![]);
    }
    let extra = if from_self { vec![] } else { m.to.clone() };
    let to = dedupe(primary.iter().cloned().chain(extra), own);
    let mut exclude: Vec<String> = own.to_vec();
    exclude.extend(to.iter().map(|a| a.email.clone()));
    let cc = dedupe(m.cc.clone(), &exclude);
    if to.is_empty() && !primary.is_empty() {
        return (dedupe(primary, &[]), cc);
    }
    (to, cc)
}

pub fn prefixed_subject(subject: &str, mode: ReplyMode) -> String {
    let s = subject.trim();
    let lower = s.to_ascii_lowercase();
    match mode {
        ReplyMode::Forward if lower.starts_with("fwd:") || lower.starts_with("fw:") => s.to_string(),
        ReplyMode::Forward => format!("Fwd: {s}"),
        _ if lower.starts_with("re:") => s.to_string(),
        _ => format!("Re: {s}"),
    }
}

fn quote_date(ts: i64) -> String {
    let zone = jiff::tz::TimeZone::system();
    match jiff::Timestamp::from_second(ts) {
        Ok(t) => t.to_zoned_datetime(zone).strftime("%a, %b %-d, %Y at %-I:%M %p").to_string(),
        Err(_) => String::new(),
    }
}

fn display(a: &Address) -> String {
    match &a.name {
        Some(n) => format!("{n} <{}>", a.email),
        None => a.email.clone(),
    }
}

/// The original's body as an HTML fragment and as plain text, with the attribution line.
fn quote_parts(m: &Original, raw: &[u8], mode: ReplyMode) -> (String, String) {
    let rendered = mime::render(raw, false);
    let body_html = rendered
        .as_ref()
        .map(|r| {
            let html = &r.html;
            let start = html.find("<body>").map(|i| i + 6).unwrap_or(0);
            let end = html.rfind("</body>").unwrap_or(html.len());
            html[start..end].to_string()
        })
        .unwrap_or_default();
    let body_text = rendered.and_then(|r| r.text).unwrap_or_default();
    let sender = m.from.as_ref().map(display).unwrap_or_default();
    let date = quote_date(m.date);
    if mode == ReplyMode::Forward {
        let to = m.to.iter().map(display).collect::<Vec<_>>().join(", ");
        let header_html = format!(
            "<p style=\"color:#5f6368\">---------- Forwarded message ---------<br>From: {}<br>Date: {}<br>Subject: {}<br>To: {}</p>",
            mime::escape_html(&sender),
            mime::escape_html(&date),
            mime::escape_html(&m.subject),
            mime::escape_html(&to)
        );
        let header_text = format!(
            "---------- Forwarded message ---------\nFrom: {sender}\nDate: {date}\nSubject: {}\nTo: {to}\n\n",
            m.subject
        );
        (format!("{header_html}{body_html}"), format!("{header_text}{body_text}"))
    } else {
        let attribution = format!("On {date}, {sender} wrote:");
        let quoted_text: String = body_text.lines().map(|l| format!("> {l}\n")).collect();
        (
            format!(
                "<p style=\"color:#5f6368\">{}</p><blockquote style=\"margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex\">{body_html}</blockquote>",
                mime::escape_html(&attribution)
            ),
            format!("{attribution}\n{quoted_text}"),
        )
    }
}

impl Core {
    async fn original(&self, message_id: i64) -> Result<Original> {
        self.db
            .read(move |c| {
                c.query_row(
                    "SELECT account_id, from_name, from_email, to_json, cc_json, reply_to_json, subject, date,
                            message_id, refs FROM messages WHERE id = ?1",
                    [message_id],
                    |r| {
                        let json = |i: usize| -> rusqlite::Result<Vec<Address>> {
                            Ok(serde_json::from_str(&r.get::<_, String>(i)?).unwrap_or_default())
                        };
                        let email: Option<String> = r.get(2)?;
                        Ok(Original {
                            account_id: r.get(0)?,
                            from: email.map(|email| Address { name: r.get(1).ok().flatten(), email }),
                            to: json(3)?,
                            cc: json(4)?,
                            reply_to: json(5)?,
                            subject: r.get(6)?,
                            date: r.get(7)?,
                            message_id: r.get(8)?,
                            references: r
                                .get::<_, String>(9)?
                                .split_whitespace()
                                .map(str::to_string)
                                .collect(),
                        })
                    },
                )
                .optional()?
                .ok_or_else(|| Error::NotFound("This message no longer exists.".into()))
            })
            .await
    }

    async fn own_addresses(&self) -> Result<Vec<String>> {
        Ok(self.accounts().await?.into_iter().map(|a| a.email).collect())
    }

    pub async fn compose_seed(&self, message_id: i64, mode: ReplyMode) -> Result<ComposeSeed> {
        let m = self.original(message_id).await?;
        let own = self.own_addresses().await?;
        let (to, cc) = reply_recipients(&m, &own, mode);
        let raw = self.message_source(message_id).await?;
        let (quote_html, _) = {
            let m = m.clone();
            tokio::task::spawn_blocking(move || quote_parts(&m, &raw, mode)).await?
        };
        Ok(ComposeSeed {
            account_id: m.account_id.clone(),
            to,
            cc,
            subject: prefixed_subject(&m.subject, mode),
            quote_html: mime::wrap_document(&quote_html, false),
            reply_to_message: (mode != ReplyMode::Forward).then_some(message_id),
            forward_of: (mode == ReplyMode::Forward).then_some(message_id),
        })
    }

    /// Sends a message, files it in Sent (non-Gmail), and marks the replied message answered.
    pub async fn send_message(&self, out: OutgoingMessage) -> Result<()> {
        let account = self.account(&out.account_id).await?;
        let smtp_server = account
            .smtp
            .clone()
            .ok_or_else(|| Error::Invalid(format!("{} has no SMTP settings", account.email)))?;

        let mut html = paragraph_spacing(&out.html);
        let mut text = out.text.clone();
        let mut in_reply_to = None;
        let mut references = Vec::new();
        let mut attachments = Vec::new();

        let source_id = out.reply_to_message.or(out.forward_of);
        if let Some(src) = source_id {
            let mode = if out.forward_of.is_some() { ReplyMode::Forward } else { ReplyMode::Reply };
            let m = self.original(src).await?;
            if mode == ReplyMode::Reply {
                in_reply_to = m.message_id.clone();
                references = m.references.clone();
                if let Some(id) = &m.message_id
                    && !references.contains(id)
                {
                    references.push(id.clone());
                }
            }
            let needs_source = out.include_quote || mode == ReplyMode::Forward;
            if needs_source {
                let raw = self.message_source(src).await?;
                let (q_html, q_text, fwd) = tokio::task::spawn_blocking({
                    let m = m.clone();
                    let include = out.include_quote;
                    move || {
                        let (h, t) = if include { quote_parts(&m, &raw, mode) } else { (String::new(), String::new()) };
                        // Forwarding carries the original's attachments along.
                        let mut fwd = Vec::new();
                        if mode == ReplyMode::Forward
                            && let Some(r) = mime::render(&raw, false)
                        {
                            for a in r.attachments.iter().filter(|a| !a.inline) {
                                if let Some(att) = mime::attachment(&raw, a.index) {
                                    fwd.push(att);
                                }
                            }
                        }
                        (h, t, fwd)
                    }
                })
                .await?;
                if out.include_quote {
                    html.push_str("<br>");
                    html.push_str(&q_html);
                    text.push_str("\n\n");
                    text.push_str(&q_text);
                }
                attachments.extend(fwd);
            }
        }
        for a in &out.attachments {
            attachments.push(smtp::load_attachment(a).await?);
        }

        let from = Address { name: Some(account.name.clone()).filter(|n| !n.is_empty()), email: account.email.clone() };
        let (message, _message_id) = smtp::build(OutgoingParts {
            from,
            to: out.to.clone(),
            cc: out.cc.clone(),
            bcc: out.bcc.clone(),
            subject: out.subject.clone(),
            html,
            text,
            in_reply_to,
            references,
            attachments,
        })?;
        let raw = message.formatted();
        let envelope = message.envelope().clone();

        let auth = match account.kind {
            AccountKind::Google => SmtpAuth::XOAuth2(self.google_access_token(&account.id).await?),
            AccountKind::Imap => {
                let secret = self.load_secret(&account.id).await?.unwrap_or_default();
                let pw = secret
                    .smtp_password
                    .or(secret.password)
                    .ok_or_else(|| Error::AuthRequired("no saved password".into()))?;
                SmtpAuth::Password(pw)
            }
        };
        let username = if smtp_server.username.is_empty() { account.email.clone() } else { smtp_server.username.clone() };
        match smtp::send_raw(&smtp_server, &username, auth, &envelope, &raw).await {
            Err(Error::AuthFailed(m)) if account.kind == AccountKind::Google => {
                // A stale token: refresh once and retry.
                self.invalidate_access_token(&account.id).await;
                let token = self.google_access_token(&account.id).await?;
                smtp::send_raw(&smtp_server, &username, SmtpAuth::XOAuth2(token), &envelope, &raw)
                    .await
                    .map_err(|_| Error::AuthFailed(m))?;
            }
            other => other?,
        }
        tracing::info!(account = %account.email, "message sent");

        // Gmail files sent mail itself; other servers need a copy appended to Sent.
        let gmail = account.kind == AccountKind::Google;
        if !gmail {
            let sent = {
                let id = account.id.clone();
                self.db
                    .read(move |c| super::folders::role_folder(c, &id, crate::models::FolderRole::Sent))
                    .await?
            };
            if let Some(sent) = sent {
                let r = async {
                    let mut guard = self.imap_conn(&account.id).await?;
                    let r = guard.conn().session.append(&sent.path, Some("(\\Seen)"), None, &raw).await.map_err(Error::from);
                    guard.check(r)
                }
                .await;
                if let Err(e) = r {
                    tracing::warn!("could not save the sent message to {}: {e}", sent.path);
                }
            }
        }

        if let Some(src) = out.reply_to_message {
            let _ = self.mark_answered(src).await;
        }
        if let Some(draft) = &out.draft_id {
            let _ = self.delete_draft(draft).await;
        }
        self.request_mail_sync(&account.id);
        Ok(())
    }

    async fn mark_answered(&self, message_id: i64) -> Result<()> {
        let loc: Option<(String, i64, i64)> = self
            .db
            .write(Priority::High, move |c| {
                c.execute("UPDATE messages SET answered = 1 WHERE id = ?1", [message_id])?;
                Ok(c.query_row(
                    "SELECT m.account_id, l.folder_id, l.uid FROM messages m JOIN message_locations l ON l.message_id = m.id
                     WHERE m.id = ?1 AND l.uid > 0 LIMIT 1",
                    [message_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?)
            })
            .await?;
        let Some((account_id, folder_id, uid)) = loc else { return Ok(()) };
        let payload = serde_json::json!({
            "ops": [{ "op": "store", "folderId": folder_id, "uids": [uid], "add": true, "flags": ["\\Answered"] }],
            "flags": []
        })
        .to_string();
        let acc = account_id.clone();
        self.db
            .write(Priority::High, move |c| {
                c.execute(
                    "INSERT INTO pending_ops(account_id, payload, not_before, created_at) VALUES (?1, ?2, 0, ?3)",
                    params![acc, payload, now_ts()],
                )?;
                Ok(())
            })
            .await?;
        self.request_ops_flush(&account_id, 0);
        Ok(())
    }

    // ------------------------------------------------------------------------------------------
    // Drafts (local in v1)

    pub async fn drafts(&self) -> Result<Vec<Draft>> {
        self.db
            .read(|c| {
                let mut stmt = c.prepare("SELECT id, payload, updated_at FROM drafts ORDER BY updated_at DESC")?;
                let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?;
                let mut out = Vec::new();
                for row in rows {
                    let (id, payload, updated_at) = row?;
                    if let Ok(message) = serde_json::from_str::<OutgoingMessage>(&payload) {
                        out.push(Draft { id, message, updated_at });
                    }
                }
                Ok(out)
            })
            .await
    }

    pub async fn save_draft(&self, id: Option<String>, message: OutgoingMessage) -> Result<Draft> {
        let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let payload = serde_json::to_string(&message)?;
        let updated_at = now_ts();
        let (did, acc) = (id.clone(), message.account_id.clone());
        self.db
            .write(Priority::High, move |c| {
                let account: Option<String> = c
                    .query_row("SELECT id FROM accounts WHERE id = ?1", [&acc], |r| r.get(0))
                    .optional()?;
                c.execute(
                    "INSERT INTO drafts(id, account_id, payload, updated_at) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(id) DO UPDATE SET account_id = excluded.account_id, payload = excluded.payload,
                       updated_at = excluded.updated_at",
                    params![did, account, payload, updated_at],
                )?;
                Ok(())
            })
            .await?;
        self.events.changed(ChangeSet { mail: true, ..Default::default() });
        Ok(Draft { id, message, updated_at })
    }

    pub async fn delete_draft(&self, id: &str) -> Result<()> {
        let id = id.to_string();
        self.db
            .write(Priority::High, move |c| {
                c.execute("DELETE FROM drafts WHERE id = ?1", [id])?;
                Ok(())
            })
            .await?;
        self.events.changed(ChangeSet { mail: true, ..Default::default() });
        Ok(())
    }
}

/// Spacing the composer shows between paragraphs (`.compose-editor p` in index.css).
const PARAGRAPH_STYLE: &str = "margin:0 0 0.5em";

/// Makes the composer's HTML look in other mail clients the way it looked while typing. Each
/// line is a `<p>`: an empty one (a blank line) gets a `<br>` so it keeps its height, and every
/// one gets its spacing inline, because a quoted original may carry a global style such as
/// Outlook's `P {margin:0}` that would otherwise collapse it.
fn paragraph_spacing(html: &str) -> String {
    html.replace("<p></p>", "<p><br></p>").replace("<p>", &format!("<p style=\"{PARAGRAPH_STYLE}\">"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blank_lines_and_paragraph_spacing_survive_sending() {
        let html = "<p>Hi Dana,</p><p></p><p>Thanks!</p><p>Kind regards,</p><p>Alex</p>";
        let s = r#"<p style="margin:0 0 0.5em">"#;
        assert_eq!(
            paragraph_spacing(html),
            format!("{s}Hi Dana,</p>{s}<br></p>{s}Thanks!</p>{s}Kind regards,</p>{s}Alex</p>")
        );
        // Text that merely looks like markup arrives escaped and stays untouched.
        assert_eq!(paragraph_spacing("<p>&lt;p&gt;&lt;/p&gt;</p>"), format!("{s}&lt;p&gt;&lt;/p&gt;</p>"));
    }

    fn a(email: &str) -> Address {
        Address { name: None, email: email.into() }
    }

    fn orig(from: &str, to: &[&str], cc: &[&str], reply_to: &[&str]) -> Original {
        Original {
            account_id: "x".into(),
            from: Some(a(from)),
            to: to.iter().map(|e| a(e)).collect(),
            cc: cc.iter().map(|e| a(e)).collect(),
            reply_to: reply_to.iter().map(|e| a(e)).collect(),
            subject: "Hi".into(),
            date: 0,
            message_id: None,
            references: vec![],
        }
    }

    fn emails(v: &[Address]) -> Vec<&str> {
        v.iter().map(|a| a.email.as_str()).collect()
    }

    #[test]
    fn reply_rules_match_frontend() {
        let own = vec!["me@x.com".to_string()];
        let m = orig("ann@x.com", &["me@x.com", "bob@x.com"], &["cat@x.com", "ME@x.com"], &[]);
        let (to, cc) = reply_recipients(&m, &own, ReplyMode::Reply);
        assert_eq!(emails(&to), ["ann@x.com"]);
        assert!(cc.is_empty());
        let (to, cc) = reply_recipients(&m, &own, ReplyMode::ReplyAll);
        assert_eq!(emails(&to), ["ann@x.com", "bob@x.com"]);
        assert_eq!(emails(&cc), ["cat@x.com"]);

        let list = orig("ann@x.com", &["list@x.com"], &[], &["list@x.com"]);
        assert_eq!(emails(&reply_recipients(&list, &own, ReplyMode::Reply).0), ["list@x.com"]);

        let mine = orig("me@x.com", &["bob@x.com"], &[], &[]);
        assert_eq!(emails(&reply_recipients(&mine, &own, ReplyMode::Reply).0), ["bob@x.com"]);
    }

    #[test]
    fn subjects_do_not_stack() {
        assert_eq!(prefixed_subject("Hello", ReplyMode::Reply), "Re: Hello");
        assert_eq!(prefixed_subject("RE: Hello", ReplyMode::ReplyAll), "RE: Hello");
        assert_eq!(prefixed_subject("Fw: Hello", ReplyMode::Forward), "Fw: Hello");
        assert_eq!(prefixed_subject("Hello", ReplyMode::Forward), "Fwd: Hello");
    }
}
