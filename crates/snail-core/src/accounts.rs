//! Accounts: storage, credentials, and the add / re-authenticate / remove flows.

use std::collections::HashMap;
use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension, Row, params};
use tokio::sync::{Mutex, oneshot};

use crate::db::{Priority, now_ts};
use crate::error::{Error, Result};
use crate::events::ChangeSet;
use crate::mail::imap::Auth;
use crate::models::{
    Account, AccountKind, AccountPatch, AccountStatus, ConnectionTest, GoogleClientInfo, ImapAccountInput,
    Security, ServerSettings,
};
use crate::oauth::{self, GoogleClient};
use crate::secrets::{self, AccountSecret};
use crate::{Core, oauth::Tokens};

/// Colors handed to new accounts in turn.
const ACCOUNT_COLORS: &[&str] = &["#1a73e8", "#e8710a", "#188038", "#a142f4", "#d93025", "#12b5cb", "#e52592", "#f9ab00"];

const SELECT: &str = "SELECT id, kind, email, name, color, position, status, status_message, notify_mail,
    calendar_enabled, signature, imap_host, imap_port, imap_security, imap_username, smtp_host, smtp_port,
    smtp_security, smtp_username, last_sync_at, full_sync FROM accounts";

fn from_row(r: &Row<'_>) -> rusqlite::Result<Account> {
    let server = |host: Option<String>, port: Option<i64>, sec: Option<String>, user: Option<String>| {
        host.map(|host| ServerSettings {
            host,
            port: port.unwrap_or(993) as u16,
            security: Security::parse(sec.as_deref().unwrap_or("tls")),
            username: user.unwrap_or_default(),
        })
    };
    Ok(Account {
        id: r.get(0)?,
        kind: AccountKind::parse(&r.get::<_, String>(1)?),
        email: r.get(2)?,
        name: r.get(3)?,
        color: r.get(4)?,
        position: r.get(5)?,
        status: AccountStatus::parse(&r.get::<_, String>(6)?),
        status_message: r.get(7)?,
        notify_mail: r.get(8)?,
        calendar_enabled: r.get(9)?,
        signature: r.get(10)?,
        imap: server(r.get(11)?, r.get(12)?, r.get(13)?, r.get(14)?),
        smtp: server(r.get(15)?, r.get(16)?, r.get(17)?, r.get(18)?),
        last_sync_at: r.get(19)?,
        full_sync: r.get(20)?,
        mail_progress: None,
    })
}

fn with_progress(conn: &Connection, mut account: Account) -> Result<Account> {
    if account.full_sync {
        account.mail_progress = Some(crate::mail::folders::mail_progress(conn, &account.id)?);
    }
    Ok(account)
}

pub fn list(conn: &Connection) -> Result<Vec<Account>> {
    let mut stmt = conn.prepare(&format!("{SELECT} ORDER BY position, created_at"))?;
    let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter().map(|a| with_progress(conn, a)).collect()
}

pub fn get(conn: &Connection, id: &str) -> Result<Account> {
    let account = conn
        .query_row(&format!("{SELECT} WHERE id = ?1"), [id], from_row)
        .optional()?
        .ok_or_else(|| Error::NotFound(format!("account {id}")))?;
    with_progress(conn, account)
}

fn find_by_email(conn: &Connection, kind: AccountKind, email: &str) -> Result<Option<Account>> {
    Ok(conn
        .query_row(
            &format!("{SELECT} WHERE kind = ?1 AND lower(email) = lower(?2)"),
            params![kind.as_str(), email],
            from_row,
        )
        .optional()?)
}

pub fn set_status(conn: &Connection, id: &str, status: AccountStatus, message: Option<&str>) -> Result<()> {
    conn.execute(
        "UPDATE accounts SET status = ?2, status_message = ?3 WHERE id = ?1",
        params![id, status.as_str(), message],
    )?;
    Ok(())
}

pub fn google_client_for(conn: &Connection, account_id: &str) -> Result<GoogleClient> {
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT g.client_id, g.client_secret FROM accounts a JOIN google_clients g ON g.id = a.google_client
             WHERE a.id = ?1",
            [account_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        Some((client_id, client_secret)) => Ok(GoogleClient { client_id, client_secret }),
        None => default_google_client(conn)?
            .map(|(_, c)| c)
            .ok_or_else(|| Error::Invalid("No Google OAuth client is configured".into())),
    }
}

fn default_google_client(conn: &Connection) -> Result<Option<(String, GoogleClient)>> {
    Ok(conn
        .query_row(
            "SELECT id, client_id, client_secret FROM google_clients ORDER BY created_at DESC LIMIT 1",
            [],
            |r| Ok((r.get::<_, String>(0)?, GoogleClient { client_id: r.get(1)?, client_secret: r.get(2)? })),
        )
        .optional()?)
}

/// In-memory Google access tokens, refreshed on demand (one refresh at a time per account).
/// An account's cached access token and its expiry (Unix seconds).
type TokenSlot = Arc<Mutex<Option<(String, i64)>>>;

#[derive(Default)]
pub struct TokenCache {
    slots: std::sync::Mutex<HashMap<String, TokenSlot>>,
}

impl TokenCache {
    pub(crate) fn slot(&self, account_id: &str) -> TokenSlot {
        let mut map = self.slots.lock().expect("token cache poisoned");
        Arc::clone(map.entry(account_id.to_string()).or_default())
    }

    pub fn forget(&self, account_id: &str) {
        self.slots.lock().expect("token cache poisoned").remove(account_id);
    }
}

/// Ongoing browser sign-in that the user may cancel.
#[derive(Default)]
pub struct PendingAuth {
    cancel: std::sync::Mutex<Option<oneshot::Sender<()>>>,
}

/// Opens a URL in the user's browser (provided by the host app or the CLI).
pub type UrlOpener = Arc<dyn Fn(&str) -> Result<()> + Send + Sync>;

impl Core {
    pub async fn accounts(&self) -> Result<Vec<Account>> {
        self.db.read(list).await
    }

    pub async fn account(&self, id: &str) -> Result<Account> {
        let id = id.to_string();
        self.db.read(move |c| get(c, &id)).await
    }

    pub async fn update_account(&self, id: &str, patch: AccountPatch) -> Result<Account> {
        let calendar_turned_on = patch.calendar_enabled == Some(true);
        let full_sync_turned_on = patch.full_sync == Some(true);
        let id = id.to_string();
        let account = self
            .db
            .write(Priority::High, move |c| {
                if let Some(v) = &patch.name {
                    c.execute("UPDATE accounts SET name = ?2 WHERE id = ?1", params![id, v.trim()])?;
                }
                if let Some(v) = &patch.color {
                    c.execute("UPDATE accounts SET color = ?2 WHERE id = ?1", params![id, v])?;
                }
                if let Some(v) = &patch.signature {
                    c.execute("UPDATE accounts SET signature = ?2 WHERE id = ?1", params![id, v])?;
                }
                if let Some(v) = patch.notify_mail {
                    c.execute("UPDATE accounts SET notify_mail = ?2 WHERE id = ?1", params![id, v])?;
                }
                if let Some(v) = patch.calendar_enabled {
                    c.execute("UPDATE accounts SET calendar_enabled = ?2 WHERE id = ?1", params![id, v])?;
                }
                if let Some(v) = patch.full_sync {
                    c.execute("UPDATE accounts SET full_sync = ?2 WHERE id = ?1", params![id, v])?;
                }
                if let Some(v) = patch.position {
                    c.execute("UPDATE accounts SET position = ?2 WHERE id = ?1", params![id, v])?;
                }
                get(c, &id)
            })
            .await?;
        self.events.changed(ChangeSet::ACCOUNTS);
        if calendar_turned_on {
            self.request_calendar_sync(&account.id);
        }
        if full_sync_turned_on {
            // A full sync pass starts the background download.
            self.request_mail_sync(&account.id);
        }
        Ok(account)
    }

    pub async fn reorder_accounts(&self, ids: Vec<String>) -> Result<()> {
        self.db
            .write(Priority::High, move |c| {
                for (i, id) in ids.iter().enumerate() {
                    c.execute("UPDATE accounts SET position = ?2 WHERE id = ?1", params![id, i as i64])?;
                }
                Ok(())
            })
            .await?;
        self.events.changed(ChangeSet::ACCOUNTS);
        Ok(())
    }

    pub async fn remove_account(&self, id: &str) -> Result<()> {
        self.stop_account(id).await;
        let owned = id.to_string();
        self.db
            .write(Priority::High, move |c| {
                // FTS rows are not covered by foreign keys.
                c.execute(
                    "DELETE FROM message_fts WHERE rowid IN (SELECT id FROM messages WHERE account_id = ?1)",
                    [&owned],
                )?;
                c.execute(
                    "DELETE FROM sender_fts WHERE rowid IN (SELECT id FROM messages WHERE account_id = ?1)",
                    [&owned],
                )?;
                c.execute("DELETE FROM thread_keys WHERE account_id = ?1", [&owned])?;
                c.execute(
                    "DELETE FROM fired_reminders WHERE calendar_id IN (SELECT id FROM calendars WHERE account_id = ?1)",
                    [&owned],
                )?;
                c.execute("DELETE FROM accounts WHERE id = ?1", [&owned])?;
                Ok(())
            })
            .await?;
        if let Err(e) = secrets::delete_account_secret(self.secrets.as_ref(), id) {
            tracing::warn!("could not delete account secret: {e}");
        }
        self.tokens.forget(id);
        let _ = tokio::fs::remove_dir_all(self.paths.account_raw_dir(id)).await;
        self.events.changed(ChangeSet::ACCOUNTS);
        self.publish_unread_count().await;
        Ok(())
    }

    // ------------------------------------------------------------------------------------------
    // Google OAuth client

    pub async fn google_client(&self) -> Result<Option<GoogleClientInfo>> {
        self.db
            .read(|c| {
                Ok(default_google_client(c)?.map(|(id, g)| GoogleClientInfo {
                    id,
                    client_id: g.client_id,
                    has_secret: g.client_secret.is_some(),
                    label: String::new(),
                }))
            })
            .await
    }

    pub async fn set_google_client(&self, client_id: String, client_secret: Option<String>) -> Result<GoogleClientInfo> {
        let client_id = client_id.trim().to_string();
        if !client_id.ends_with(".apps.googleusercontent.com") {
            return Err(Error::Invalid(
                "That doesn't look like a Google OAuth client ID (it should end in .apps.googleusercontent.com)".into(),
            ));
        }
        let secret = client_secret.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let id = uuid::Uuid::new_v4().to_string();
        let info = GoogleClientInfo { id: id.clone(), client_id: client_id.clone(), has_secret: secret.is_some(), label: String::new() };
        self.db
            .write(Priority::High, move |c| {
                c.execute(
                    "INSERT INTO google_clients(id, client_id, client_secret, created_at) VALUES (?1, ?2, ?3, ?4)",
                    params![id, client_id, secret, now_ts()],
                )?;
                Ok(())
            })
            .await?;
        Ok(info)
    }

    // ------------------------------------------------------------------------------------------
    // Google accounts

    /// Signs in with Google in the browser and adds the account (or refreshes the sign-in of an
    /// existing account with the same address).
    pub async fn add_google_account(&self, open_url: UrlOpener) -> Result<Account> {
        self.google_sign_in(None, open_url).await
    }

    pub async fn reauth_account(&self, account_id: &str, open_url: UrlOpener) -> Result<Account> {
        let account = self.account(account_id).await?;
        if account.kind != AccountKind::Google {
            return Err(Error::Invalid("Only Google accounts sign in through the browser".into()));
        }
        self.google_sign_in(Some(account), open_url).await
    }

    pub fn cancel_auth(&self) {
        if let Some(tx) = self.pending_auth.cancel.lock().expect("pending auth poisoned").take() {
            let _ = tx.send(());
        }
    }

    async fn google_sign_in(&self, existing: Option<Account>, open_url: UrlOpener) -> Result<Account> {
        let (client_row_id, client) = self
            .db
            .read(default_google_client)
            .await?
            .ok_or_else(|| Error::Invalid("Set up your Google OAuth client first".into()))?;

        let (tx, rx) = oneshot::channel();
        if let Some(previous) = self.pending_auth.cancel.lock().expect("pending auth poisoned").replace(tx) {
            let _ = previous.send(());
        }
        let hint = existing.as_ref().map(|a| a.email.clone());
        let opener = move |url: &str| open_url(url);
        let (tokens, identity) = oauth::authorize(&self.http, &client, hint.as_deref(), &opener, rx).await?;

        if let Some(acc) = &existing
            && !acc.email.eq_ignore_ascii_case(&identity.email)
        {
            return Err(Error::Invalid(format!(
                "You signed in as {}, but this account is {}. Please choose {} in the browser.",
                identity.email, acc.email, acc.email
            )));
        }

        let email = identity.email.clone();
        let name = identity.name.clone().unwrap_or_default();
        let found = {
            let email = email.clone();
            self.db.read(move |c| find_by_email(c, AccountKind::Google, &email)).await?
        };
        let account_id = match found {
            Some(acc) => {
                let id = acc.id.clone();
                let client_row_id = client_row_id.clone();
                self.db
                    .write(Priority::High, move |c| {
                        c.execute(
                            "UPDATE accounts SET google_client = ?2, status = 'ok', status_message = NULL WHERE id = ?1",
                            params![id, client_row_id],
                        )?;
                        Ok(())
                    })
                    .await?;
                acc.id
            }
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                let insert_id = id.clone();
                self.db
                    .write(Priority::High, move |c| {
                        let (position, color) = next_position_and_color(c)?;
                        c.execute(
                            "INSERT INTO accounts(id, kind, email, name, color, position, google_client,
                               imap_host, imap_port, imap_security, imap_username,
                               smtp_host, smtp_port, smtp_security, smtp_username, created_at)
                             VALUES (?1, 'google', ?2, ?3, ?4, ?5, ?6,
                               'imap.gmail.com', 993, 'tls', ?2, 'smtp.gmail.com', 465, 'tls', ?2, ?7)",
                            params![insert_id, email, name, color, position, client_row_id, now_ts()],
                        )?;
                        Ok(())
                    })
                    .await?;
                id
            }
        };

        self.store_google_tokens(&account_id, &tokens).await?;
        let account = self.account(&account_id).await?;
        self.events.changed(ChangeSet::ACCOUNTS);
        self.start_account(&account_id).await;
        Ok(account)
    }

    async fn store_google_tokens(&self, account_id: &str, tokens: &Tokens) -> Result<()> {
        let refresh = tokens.refresh_token.clone();
        let secrets = Arc::clone(&self.secrets);
        let id = account_id.to_string();
        tokio::task::spawn_blocking(move || {
            let secret = AccountSecret { refresh_token: refresh, ..Default::default() };
            secrets::save_account_secret(secrets.as_ref(), &id, &secret)
        })
        .await??;
        *self.tokens.slot(account_id).lock().await = Some((tokens.access_token.clone(), tokens.expires_at));
        Ok(())
    }

    /// A valid Google access token for the account, refreshing it when needed.
    pub async fn google_access_token(&self, account_id: &str) -> Result<String> {
        let slot = self.tokens.slot(account_id);
        let mut guard = slot.lock().await;
        if let Some((token, expires_at)) = guard.as_ref()
            && *expires_at > now_ts() + 120
        {
            return Ok(token.clone());
        }
        let secret = self.load_secret(account_id).await?;
        let Some(refresh_token) = secret.and_then(|s| s.refresh_token) else {
            let message = "No saved Google sign-in";
            self.mark_needs_auth(account_id, message).await;
            return Err(Error::AuthRequired(message.into()));
        };
        let client = {
            let id = account_id.to_string();
            self.db.read(move |c| google_client_for(c, &id)).await?
        };
        match oauth::refresh(&self.http, &client, &refresh_token).await {
            Ok(tokens) => {
                *guard = Some((tokens.access_token.clone(), tokens.expires_at));
                if let Some(new_refresh) = tokens.refresh_token.filter(|t| t != &refresh_token) {
                    let secret = AccountSecret { refresh_token: Some(new_refresh), ..Default::default() };
                    let secrets = Arc::clone(&self.secrets);
                    let id = account_id.to_string();
                    tokio::task::spawn_blocking(move || secrets::save_account_secret(secrets.as_ref(), &id, &secret))
                        .await??;
                }
                Ok(tokens.access_token)
            }
            Err(e @ Error::AuthRequired(_)) => {
                *guard = None;
                self.mark_needs_auth(account_id, &e.to_string()).await;
                Err(e)
            }
            Err(e) => Err(e),
        }
    }

    /// Drops a cached token the server rejected, so the next call refreshes it.
    pub async fn invalidate_access_token(&self, account_id: &str) {
        *self.tokens.slot(account_id).lock().await = None;
    }

    pub(crate) async fn mark_needs_auth(&self, account_id: &str, message: &str) {
        let id = account_id.to_string();
        let msg = message.to_string();
        let _ = self
            .db
            .write(Priority::High, move |c| set_status(c, &id, AccountStatus::NeedsAuth, Some(&msg)))
            .await;
        self.emit_status(account_id, AccountStatus::NeedsAuth, Some(message.to_string()), false);
        self.events.changed(ChangeSet { accounts: true, ..Default::default() });
    }

    pub(crate) async fn load_secret(&self, account_id: &str) -> Result<Option<AccountSecret>> {
        let secrets = Arc::clone(&self.secrets);
        let id = account_id.to_string();
        tokio::task::spawn_blocking(move || secrets::load_account_secret(secrets.as_ref(), &id)).await?
    }

    /// IMAP login details for an account.
    pub async fn imap_auth(&self, account: &Account) -> Result<Auth> {
        let username = account.imap.as_ref().map(|s| s.username.clone()).unwrap_or_else(|| account.email.clone());
        match account.kind {
            AccountKind::Google => Ok(Auth::XOAuth2 {
                username: account.email.clone(),
                access_token: self.google_access_token(&account.id).await?,
            }),
            AccountKind::Imap => {
                let secret = self.load_secret(&account.id).await?;
                let password = secret
                    .and_then(|s| s.password)
                    .ok_or_else(|| Error::AuthRequired("no saved password".into()))?;
                Ok(Auth::Password { username, password })
            }
        }
    }

    // ------------------------------------------------------------------------------------------
    // IMAP accounts

    pub async fn test_imap(&self, input: &ImapAccountInput) -> Result<ConnectionTest> {
        let imap_auth = Auth::Password { username: input.imap.username.clone(), password: input.password.clone() };
        let imap_result = match crate::mail::imap::Connection::open(&input.imap, &imap_auth).await {
            Ok(conn) => {
                conn.logout().await;
                Ok(())
            }
            Err(e) => Err(e.to_string()),
        };
        let smtp_password = input.smtp_password.clone().unwrap_or_else(|| input.password.clone());
        let smtp_result = crate::mail::smtp::test_login(&input.smtp, &smtp_password).await.map_err(|e| e.to_string());
        Ok(ConnectionTest {
            imap_ok: imap_result.is_ok(),
            imap_error: imap_result.err(),
            smtp_ok: smtp_result.is_ok(),
            smtp_error: smtp_result.err(),
        })
    }

    pub async fn add_imap_account(&self, input: ImapAccountInput) -> Result<Account> {
        let email = input.email.trim().to_string();
        if !email.contains('@') {
            return Err(Error::Invalid("Enter a valid email address".into()));
        }
        let test = self.test_imap(&input).await?;
        if let Some(e) = test.imap_error {
            return Err(Error::AuthFailed(format!("IMAP: {e}")));
        }
        if let Some(e) = test.smtp_error {
            return Err(Error::AuthFailed(format!("SMTP: {e}")));
        }
        let existing = {
            let email = email.clone();
            self.db.read(move |c| find_by_email(c, AccountKind::Imap, &email)).await?
        };
        let id = existing.map(|a| a.id).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let secret = AccountSecret {
            password: Some(input.password.clone()),
            smtp_password: input.smtp_password.clone().filter(|p| p != &input.password),
            refresh_token: None,
        };
        let secrets = Arc::clone(&self.secrets);
        let secret_id = id.clone();
        tokio::task::spawn_blocking(move || secrets::save_account_secret(secrets.as_ref(), &secret_id, &secret)).await??;

        let row_id = id.clone();
        self.db
            .write(Priority::High, move |c| {
                let (position, color) = next_position_and_color(c)?;
                c.execute(
                    "INSERT INTO accounts(id, kind, email, name, color, position,
                       imap_host, imap_port, imap_security, imap_username,
                       smtp_host, smtp_port, smtp_security, smtp_username, calendar_enabled, created_at)
                     VALUES (?1, 'imap', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 0, ?14)
                     ON CONFLICT(id) DO UPDATE SET
                       name = excluded.name, imap_host = excluded.imap_host, imap_port = excluded.imap_port,
                       imap_security = excluded.imap_security, imap_username = excluded.imap_username,
                       smtp_host = excluded.smtp_host, smtp_port = excluded.smtp_port,
                       smtp_security = excluded.smtp_security, smtp_username = excluded.smtp_username,
                       status = 'ok', status_message = NULL",
                    params![
                        row_id,
                        email,
                        input.name.trim(),
                        color,
                        position,
                        input.imap.host.trim(),
                        input.imap.port,
                        input.imap.security.as_str(),
                        input.imap.username.trim(),
                        input.smtp.host.trim(),
                        input.smtp.port,
                        input.smtp.security.as_str(),
                        input.smtp.username.trim(),
                        now_ts()
                    ],
                )?;
                Ok(())
            })
            .await?;
        let account = self.account(&id).await?;
        self.events.changed(ChangeSet::ACCOUNTS);
        self.start_account(&id).await;
        Ok(account)
    }
}

fn next_position_and_color(c: &Connection) -> Result<(i64, String)> {
    let count: i64 = c.query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))?;
    let color = ACCOUNT_COLORS[(count as usize) % ACCOUNT_COLORS.len()].to_string();
    Ok((count, color))
}
