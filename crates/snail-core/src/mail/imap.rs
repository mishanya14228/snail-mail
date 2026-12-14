//! Authenticated IMAP sessions.

use std::time::Instant;

use async_imap::Session;

use crate::error::{Error, Result, is_temporary_refusal};
use crate::models::ServerSettings;
use crate::net::{MailStream, StallGuard, connect_imap};

pub type ImapSession = Session<MailStream>;

/// How to log in.
#[derive(Clone)]
pub enum Auth {
    Password { username: String, password: String },
    /// Google: SASL XOAUTH2 with an OAuth access token.
    XOAuth2 { username: String, access_token: String },
}

impl std::fmt::Debug for Auth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Auth::Password { username, .. } => write!(f, "Password({username})"),
            Auth::XOAuth2 { username, .. } => write!(f, "XOAuth2({username})"),
        }
    }
}

struct XOAuth2 {
    payload: Option<String>,
}

impl async_imap::Authenticator for XOAuth2 {
    type Response = String;
    fn process(&mut self, _challenge: &[u8]) -> String {
        // The first challenge is empty; a second one carries an error description, to which
        // the client must answer with an empty line.
        self.payload.take().unwrap_or_default()
    }
}

/// Server features Snail cares about.
#[derive(Debug, Clone, Default)]
pub struct Capabilities {
    pub gmail: bool,
    pub condstore: bool,
    pub idle: bool,
    pub moves: bool,
    pub uidplus: bool,
    pub special_use: bool,
}

pub struct Connection {
    pub session: ImapSession,
    pub caps: Capabilities,
    pub opened_at: Instant,
    /// Mailbox currently selected, to avoid re-selecting.
    pub selected: Option<String>,
    /// Lets IDLE switch off the stall timeout while it waits.
    pub stall: StallGuard,
}

/// A sign-in the server refused for now; the scheduler retries it with backoff.
fn unavailable(server: &ServerSettings, message: String) -> Error {
    Error::Connect { host: server.host.clone(), message: format!("the server could not sign in for now: {message}") }
}

impl Connection {
    pub async fn open(server: &ServerSettings, auth: &Auth) -> Result<Self> {
        let (stream, greeting_consumed) = connect_imap(&server.host, server.port, server.security).await?;
        let stall = stream.stall_guard();
        let mut client = async_imap::Client::new(stream);
        if !greeting_consumed {
            let greeting = client
                .read_response()
                .await?
                .ok_or_else(|| Error::Connect { host: server.host.clone(), message: "no greeting".into() })?;
            tracing::trace!(?greeting, "imap greeting");
        }

        let mut session = match auth {
            Auth::Password { username, password } => {
                client.login(username, password).await.map_err(|(e, _)| match Error::from(e) {
                    Error::Imap(m) if is_temporary_refusal(&m) => unavailable(server, m),
                    Error::Imap(m) | Error::AuthFailed(m) => Error::AuthFailed(m),
                    other => other,
                })?
            }
            Auth::XOAuth2 { username, access_token } => {
                let payload = format!("user={username}\x01auth=Bearer {access_token}\x01\x01");
                client
                    .authenticate("XOAUTH2", XOAuth2 { payload: Some(payload) })
                    .await
                    .map_err(|(e, _)| match Error::from(e) {
                        Error::Imap(m) if is_temporary_refusal(&m) => unavailable(server, m),
                        Error::Imap(m) | Error::AuthFailed(m) => Error::AuthRequired(m),
                        other => other,
                    })?
            }
        };

        let caps = session.capabilities().await?;
        let caps = Capabilities {
            gmail: caps.has_str("X-GM-EXT-1"),
            condstore: caps.has_str("CONDSTORE") || caps.has_str("QRESYNC"),
            idle: caps.has_str("IDLE"),
            moves: caps.has_str("MOVE"),
            uidplus: caps.has_str("UIDPLUS"),
            special_use: caps.has_str("SPECIAL-USE"),
        };
        if caps.condstore {
            // Turns on MODSEQ reporting for every mailbox selected afterwards.
            if let Err(e) = session.run_command_and_check_ok("ENABLE CONDSTORE").await {
                tracing::debug!("ENABLE CONDSTORE failed: {e}");
            }
        }
        tracing::debug!(host = %server.host, ?caps, "IMAP connected");
        Ok(Self { session, caps, opened_at: Instant::now(), selected: None, stall })
    }

    /// Selects `path` unless it is already selected.
    pub async fn select(&mut self, path: &str) -> Result<async_imap::types::Mailbox> {
        let mbox = if self.caps.condstore {
            self.session.select_condstore(path).await?
        } else {
            self.session.select(path).await?
        };
        self.selected = Some(path.to_string());
        Ok(mbox)
    }

    pub async fn ensure_selected(&mut self, path: &str) -> Result<()> {
        if self.selected.as_deref() != Some(path) {
            self.select(path).await?;
        }
        Ok(())
    }

    pub async fn logout(mut self) {
        let _ = tokio::time::timeout(std::time::Duration::from_secs(5), self.session.logout()).await;
    }

    pub fn age(&self) -> std::time::Duration {
        self.opened_at.elapsed()
    }
}

/// Quotes a mailbox name for an IMAP command.
pub fn quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        if c == '"' || c == '\\' {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// Compact UID set: [1,2,3,7,9,10] → "1:3,7,9:10".
pub fn uid_set(uids: &[u32]) -> String {
    let mut sorted: Vec<u32> = uids.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let mut out = String::new();
    let mut i = 0;
    while i < sorted.len() {
        let start = sorted[i];
        let mut end = start;
        while i + 1 < sorted.len() && sorted[i + 1] == end + 1 {
            i += 1;
            end = sorted[i];
        }
        if !out.is_empty() {
            out.push(',');
        }
        if start == end {
            out.push_str(&start.to_string());
        } else {
            out.push_str(&format!("{start}:{end}"));
        }
        i += 1;
    }
    out
}

/// Decodes IMAP's modified UTF-7 mailbox names (RFC 3501 §5.1.3), e.g. "&BBQEPgQ7BDsEMA-".
pub fn decode_mutf7(s: &str) -> String {
    use base64::Engine as _;
    let mut out = String::new();
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let Some(dash) = after.find('-') else {
            out.push_str(&rest[amp..]);
            return out;
        };
        let chunk = &after[..dash];
        if chunk.is_empty() {
            out.push('&');
        } else {
            let b64 = chunk.replace(',', "/");
            match base64::engine::general_purpose::STANDARD_NO_PAD.decode(b64.trim_end_matches('=')) {
                Ok(bytes) => {
                    let units: Vec<u16> =
                        bytes.as_chunks::<2>().0.iter().map(|c| u16::from_be_bytes(*c)).collect();
                    out.push_str(&String::from_utf16_lossy(&units));
                }
                Err(_) => {
                    out.push('&');
                    out.push_str(chunk);
                    out.push('-');
                }
            }
        }
        rest = &after[dash + 1..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uid_sets_are_compact() {
        assert_eq!(uid_set(&[3, 1, 2, 7, 9, 10]), "1:3,7,9:10");
        assert_eq!(uid_set(&[5]), "5");
        assert_eq!(uid_set(&[]), "");
    }

    #[test]
    fn modified_utf7_decodes() {
        assert_eq!(decode_mutf7("INBOX"), "INBOX");
        assert_eq!(decode_mutf7("&BBQEPgQ7BDsEMA-"), "Долла");
        assert_eq!(decode_mutf7("Tom &- Jerry"), "Tom & Jerry");
        assert_eq!(decode_mutf7("&ZeVnLIqe-"), "日本語");
    }

    #[test]
    fn quoting_escapes() {
        assert_eq!(quote(r#"a"b\c"#), r#""a\"b\\c""#);
    }
}
