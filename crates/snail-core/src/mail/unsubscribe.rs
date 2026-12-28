//! Unsubscribing from mailing lists through the List-Unsubscribe header (RFC 2369), with
//! one-click POST (RFC 8058) when the sender offers it. Links in the message text are never used.

use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use crate::Core;
use crate::db::Priority;
use crate::error::{Error, Result};
use crate::events::ChangeSet;
use crate::models::{Address, OutgoingMessage};

/// How a sender lets people unsubscribe, best first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Method {
    /// An HTTPS URL that takes a POST and needs nothing else.
    OneClick { url: String },
    /// An email to send.
    Mailto { to: String, subject: String, body: String },
    /// A web page the user finishes in the browser.
    Web { url: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnsubscribeInfo {
    /// "oneClick", "mailto" or "web".
    pub kind: String,
    /// The sender's name for the list.
    pub list: String,
    /// The host a request or page goes to, or the address an email goes to.
    pub target: String,
    /// The user's address the message came to; an email is sent from it.
    pub account_email: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnsubscribeResult {
    /// A page to open in the browser to finish ("web").
    pub open_url: Option<String>,
}

/// The `<...>` entries of a List-Unsubscribe header.
fn entries(header: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = header;
    while let Some(start) = rest.find('<') {
        let Some(len) = rest[start + 1..].find('>') else { break };
        let entry: String = rest[start + 1..start + 1 + len].chars().filter(|c| !c.is_whitespace()).collect();
        if !entry.is_empty() {
            out.push(entry);
        }
        rest = &rest[start + 1 + len + 1..];
    }
    out
}

fn decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(b) = u8::from_str_radix(&s[i + 1..i + 3], 16)
        {
            out.push(b);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn mailto(entry: &str) -> Option<Method> {
    let rest = entry.strip_prefix("mailto:").or_else(|| entry.strip_prefix("MAILTO:"))?;
    let (to, query) = rest.split_once('?').unwrap_or((rest, ""));
    let to = decode(to);
    if !to.contains('@') {
        return None;
    }
    let (mut subject, mut body) = (String::from("unsubscribe"), String::from("unsubscribe"));
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        match k.to_ascii_lowercase().as_str() {
            "subject" => subject = decode(&v.replace('+', " ")),
            "body" => body = decode(&v.replace('+', " ")),
            _ => {}
        }
    }
    Some(Method::Mailto { to, subject, body })
}

/// Picks the method: one-click when the List-Unsubscribe-Post header asks for it, then email,
/// then the web page. Plain `http:` is used only as a page to open, never posted to.
pub fn method(header: &str, post_header: Option<&str>) -> Option<Method> {
    let entries = entries(header);
    let one_click = post_header.is_some_and(|p| p.replace(' ', "").eq_ignore_ascii_case("List-Unsubscribe=One-Click"));
    let https = entries.iter().find(|e| e.to_ascii_lowercase().starts_with("https://"));
    if one_click && let Some(url) = https {
        return Some(Method::OneClick { url: url.clone() });
    }
    if let Some(m) = entries.iter().find_map(|e| mailto(e)) {
        return Some(m);
    }
    let web = https.or_else(|| entries.iter().find(|e| e.to_ascii_lowercase().starts_with("http://")))?;
    Some(Method::Web { url: web.clone() })
}

fn host(url: &str) -> String {
    let after = url.split_once("://").map_or(url, |(_, r)| r);
    after.split(['/', '?', '#']).next().unwrap_or(after).rsplit('@').next().unwrap_or("").to_string()
}

/// The value of a header in a raw message, unfolded; None when absent.
fn raw_header(raw: &[u8], name: &str) -> Option<String> {
    let msg = mail_parser::MessageParser::new().parse_headers(raw)?;
    let h = msg.headers().get(name.to_ascii_lowercase().as_str())?;
    Some(String::from_utf8_lossy(h.raw_value()).split_whitespace().collect::<Vec<_>>().join(" "))
}

struct Row {
    account_id: String,
    account_email: String,
    header: String,
    from: Option<Address>,
}

impl Core {
    async fn unsubscribe_row(&self, message_id: i64) -> Result<Row> {
        let row = self
            .db
            .read(move |c| {
                Ok(c.query_row(
                    "SELECT m.account_id, a.email, m.list_unsubscribe, m.from_name, m.from_email
                     FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.id = ?1",
                    [message_id],
                    |r| {
                        Ok(Row {
                            account_id: r.get(0)?,
                            account_email: r.get(1)?,
                            header: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                            from: r.get::<_, Option<String>>(4)?.map(|email| Address { name: r.get(3).ok().flatten(), email }),
                        })
                    },
                )
                .optional()?)
            })
            .await?;
        row.ok_or_else(|| Error::NotFound("This message no longer exists.".into()))
    }

    async fn unsubscribe_method(&self, message_id: i64, header: &str) -> Result<Method> {
        // The Post header is not kept with the message list, so it is read from the source.
        let raw = self.message_source(message_id).await.ok();
        let post = raw.as_deref().and_then(|r| raw_header(r, "List-Unsubscribe-Post"));
        method(header, post.as_deref()).ok_or_else(|| Error::Invalid("This sender doesn't offer a way to unsubscribe.".into()))
    }

    pub async fn unsubscribe_info(&self, message_id: i64) -> Result<UnsubscribeInfo> {
        let row = self.unsubscribe_row(message_id).await?;
        let m = self.unsubscribe_method(message_id, &row.header).await?;
        let list = row.from.as_ref().and_then(|a| a.name.clone()).or(row.from.map(|a| a.email)).unwrap_or_default();
        let (kind, target) = match &m {
            Method::OneClick { url } => ("oneClick", host(url)),
            Method::Mailto { to, .. } => ("mailto", to.clone()),
            Method::Web { url } => ("web", host(url)),
        };
        Ok(UnsubscribeInfo { kind: kind.into(), list, target, account_email: row.account_email })
    }

    /// Unsubscribes and remembers the sender as unsubscribed. For "web" it returns the page to
    /// open, and counts as done once opened.
    pub async fn unsubscribe(&self, message_id: i64) -> Result<UnsubscribeResult> {
        let row = self.unsubscribe_row(message_id).await?;
        let m = self.unsubscribe_method(message_id, &row.header).await?;
        let mut open_url = None;
        match m {
            Method::OneClick { url } => {
                let resp = self
                    .http
                    .post(&url)
                    .header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body("List-Unsubscribe=One-Click")
                    .send()
                    .await?;
                if resp.status().as_u16() >= 400 {
                    return Err(Error::Other(format!(
                        "{} answered {}. Try again later.",
                        host(&url),
                        resp.status().as_u16()
                    )));
                }
            }
            Method::Mailto { to, subject, body } => {
                self.send_message(OutgoingMessage {
                    account_id: row.account_id.clone(),
                    to: vec![Address { name: None, email: to }],
                    subject,
                    html: format!("<p>{}</p>", html_escape(&body)),
                    text: body,
                    ..Default::default()
                })
                .await?;
            }
            Method::Web { url } => open_url = Some(url),
        }
        if let Some(from) = row.from {
            let (account, email) = (row.account_id, from.email.to_lowercase());
            self.db
                .write(Priority::High, move |c| {
                    c.execute(
                        "INSERT OR REPLACE INTO unsubscribed(account_id, email, at) VALUES (?1, ?2, strftime('%s','now'))",
                        params![account, email],
                    )?;
                    Ok(())
                })
                .await?;
            self.events.changed(ChangeSet::MAIL);
        }
        Ok(UnsubscribeResult { open_url })
    }
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_one_click_then_email_then_page() {
        let h = "<mailto:leave@lists.example?subject=Unsubscribe%20me>, <https://lists.example/u/abc>";
        assert_eq!(
            method(h, Some("List-Unsubscribe=One-Click")),
            Some(Method::OneClick { url: "https://lists.example/u/abc".into() })
        );
        assert_eq!(
            method(h, None),
            Some(Method::Mailto { to: "leave@lists.example".into(), subject: "Unsubscribe me".into(), body: "unsubscribe".into() })
        );
        assert_eq!(
            method("<https://lists.example/u/abc>", None),
            Some(Method::Web { url: "https://lists.example/u/abc".into() })
        );
        // Never posted to over plain http.
        assert_eq!(
            method("<http://lists.example/u>", Some("List-Unsubscribe=One-Click")),
            Some(Method::Web { url: "http://lists.example/u".into() })
        );
        assert_eq!(method("", None), None);
        assert_eq!(method("<ftp://x>", None), None);
    }

    #[test]
    fn reads_folded_entries_and_hosts() {
        assert_eq!(entries("<https://a.example/x\r\n y>,\r\n <mailto:b@c.example>"), ["https://a.example/xy", "mailto:b@c.example"]);
        assert_eq!(host("https://user@lists.example:8443/u?x=1"), "lists.example:8443");
        let raw = b"From: a@b.example\r\nList-Unsubscribe-Post: List-Unsubscribe=\r\n One-Click\r\n\r\nbody";
        assert_eq!(raw_header(raw, "list-unsubscribe-post").as_deref(), Some("List-Unsubscribe= One-Click"));
        assert!(method("<https://x.example/u>", raw_header(raw, "list-unsubscribe-post").as_deref()).is_some_and(|m| matches!(m, Method::OneClick { .. })));
    }
}
