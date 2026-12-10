//! One working IMAP connection per account, shared by the sync worker and on-demand requests
//! (opening a large message, actions, server search). Users take turns through a fair mutex, so
//! an interactive request waits for at most one sync step.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::{Mutex, OwnedMutexGuard};

use super::imap::Connection;
use crate::Core;
use crate::error::{Error, Result};
use crate::models::AccountKind;

/// Gmail ends OAuth IMAP sessions after about an hour; reconnect before that.
const MAX_AGE: Duration = Duration::from_secs(45 * 60);
/// Idle connections are checked with NOOP before reuse.
const CHECK_AFTER: Duration = Duration::from_secs(5 * 60);

struct Slot {
    conn: Option<Connection>,
    last_used: Instant,
}

#[derive(Default)]
pub struct ImapPool {
    slots: std::sync::Mutex<HashMap<String, Arc<Mutex<Slot>>>>,
}

impl ImapPool {
    fn slot(&self, account_id: &str) -> Arc<Mutex<Slot>> {
        let mut map = self.slots.lock().expect("pool poisoned");
        Arc::clone(
            map.entry(account_id.to_string())
                .or_insert_with(|| Arc::new(Mutex::new(Slot { conn: None, last_used: Instant::now() }))),
        )
    }

    /// Closes the account's connection (account removed or credentials changed).
    pub async fn close(&self, account_id: &str) {
        let slot = self.slots.lock().expect("pool poisoned").remove(account_id);
        if let Some(slot) = slot
            && let Some(conn) = slot.lock().await.conn.take()
        {
            conn.logout().await;
        }
    }

    /// Drops every connection (after the Mac wakes up, connections are usually dead).
    pub async fn reset_all(&self) {
        let slots: Vec<_> = self.slots.lock().expect("pool poisoned").values().cloned().collect();
        for s in slots {
            if let Ok(mut g) = s.try_lock() {
                g.conn = None;
            }
        }
    }
}

pub struct ConnGuard {
    guard: OwnedMutexGuard<Slot>,
}

impl ConnGuard {
    pub fn conn(&mut self) -> &mut Connection {
        self.guard.conn.as_mut().expect("connected")
    }

    /// Passes a result through; a connection-level failure drops the connection so the next
    /// user reconnects.
    pub fn check<T>(&mut self, r: Result<T>) -> Result<T> {
        if let Err(e) = &r
            && breaks_connection(e)
        {
            self.guard.conn = None;
        }
        r
    }
}

impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.guard.last_used = Instant::now();
    }
}

fn breaks_connection(e: &Error) -> bool {
    matches!(e, Error::Imap(_) | Error::Io(_) | Error::Connect { .. } | Error::AuthRequired(_) | Error::AuthFailed(_))
}

impl Core {
    /// The account's working connection, connecting or reconnecting as needed.
    pub async fn imap_conn(&self, account_id: &str) -> Result<ConnGuard> {
        let slot = self.imap_pool.slot(account_id);
        let mut guard = slot.lock_owned().await;

        let stale = guard.last_used.elapsed() > CHECK_AFTER;
        if let Some(conn) = guard.conn.as_mut() {
            let too_old = conn.age() > MAX_AGE;
            let alive = if too_old {
                false
            } else if stale {
                matches!(tokio::time::timeout(Duration::from_secs(10), conn.session.noop()).await, Ok(Ok(())))
            } else {
                true
            };
            if alive {
                return Ok(ConnGuard { guard });
            }
            if let Some(old) = guard.conn.take()
                && too_old
            {
                old.logout().await;
            }
        }

        guard.conn = Some(self.connect_imap(account_id).await?);
        Ok(ConnGuard { guard })
    }

    /// Opens a new authenticated connection for an account. Google tokens the server rejects
    /// are refreshed once before giving up.
    pub async fn connect_imap(&self, account_id: &str) -> Result<Connection> {
        let account = self.account(account_id).await?;
        let server = account
            .imap
            .clone()
            .ok_or_else(|| Error::Invalid(format!("{} has no IMAP settings", account.email)))?;
        let auth = self.imap_auth(&account).await?;
        match Connection::open(&server, &auth).await {
            Err(Error::AuthRequired(msg)) if account.kind == AccountKind::Google => {
                tracing::info!(account = %account.email, "IMAP rejected the access token; refreshing ({msg})");
                self.invalidate_access_token(account_id).await;
                let auth = self.imap_auth(&account).await?;
                match Connection::open(&server, &auth).await {
                    Err(Error::AuthRequired(msg)) => {
                        self.mark_needs_auth(account_id, &msg).await;
                        Err(Error::AuthRequired(msg))
                    }
                    other => other,
                }
            }
            Err(Error::AuthFailed(msg)) => {
                self.mark_needs_auth(account_id, &format!("The server rejected the password: {msg}")).await;
                Err(Error::AuthFailed(msg))
            }
            other => other,
        }
    }
}
