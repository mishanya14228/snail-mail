//! IMAP IDLE on INBOX over a second connection: the server pushes new mail, and the account's
//! worker syncs INBOX right away.

use std::sync::Arc;
use std::time::Duration;

use async_imap::extensions::idle::IdleResponse;
use tokio::sync::{Notify, watch};

use super::folders;
use crate::Core;
use crate::error::Error;
use crate::models::FolderRole;

/// Re-issue IDLE before servers drop it (Gmail: ~29 min; RFC 2177 suggests < 30 min).
const IDLE_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// Gmail OAuth sessions end after an hour; reconnect with a fresh token before that.
const RECONNECT_AFTER: Duration = Duration::from_secs(45 * 60);

/// Runs until `stop` turns true. `reset` forces a reconnect (after the Mac wakes up).
pub(crate) async fn run(core: Core, account_id: String, mut stop: watch::Receiver<bool>, reset: Arc<Notify>) {
    let mut failures: u32 = 0;
    loop {
        if *stop.borrow() {
            return;
        }
        match session(&core, &account_id, &mut stop, &reset).await {
            Ok(Continue::Stop) => return,
            Ok(Continue::Reconnect) => failures = 0,
            Ok(Continue::Unsupported) => {
                tracing::info!(account = %account_id, "server has no IDLE; relying on polling");
                return;
            }
            Err(e @ (Error::AuthRequired(_) | Error::AuthFailed(_))) => {
                tracing::info!(account = %account_id, "IDLE stopped until sign-in: {e}");
                // The worker restarts this task once the account signs in again.
                let _ = stop.changed().await;
                return;
            }
            Err(e) => {
                failures += 1;
                let delay = Duration::from_secs((15u64 << failures.min(6)).min(600));
                tracing::debug!(account = %account_id, "IDLE connection failed ({e}); retrying in {delay:?}");
                tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    _ = reset.notified() => {}
                    _ = stop.changed() => return,
                }
            }
        }
    }
}

enum Continue {
    Stop,
    Reconnect,
    Unsupported,
}

async fn session(
    core: &Core,
    account_id: &str,
    stop: &mut watch::Receiver<bool>,
    reset: &Notify,
) -> crate::Result<Continue> {
    let mut conn = core.connect_imap(account_id).await?;
    if !conn.caps.idle {
        conn.logout().await;
        return Ok(Continue::Unsupported);
    }
    let inbox_path = {
        let id = account_id.to_string();
        core.db
            .read(move |c| Ok(folders::role_folder(c, &id, FolderRole::Inbox)?.map(|f| f.path)))
            .await?
            .unwrap_or_else(|| "INBOX".into())
    };
    conn.select(&inbox_path).await?;
    let opened = conn.opened_at;
    let stall = conn.stall.clone();
    let mut session = conn.session;

    loop {
        let mut handle = session.idle();
        handle.init().await?;
        let outcome = {
            let (wait, _interrupt) = handle.wait_with_timeout(IDLE_TIMEOUT);
            // The server is silent until something arrives; TCP keepalive notices a dead link.
            stall.pause(true);
            let r = tokio::select! {
                r = wait => Some(r),
                _ = stop.changed() => None,
                _ = reset.notified() => None,
            };
            stall.pause(false);
            r
        };
        let stopping = *stop.borrow();
        match outcome {
            None => {
                // Stop or reset: leave IDLE politely if the connection still works.
                if let Ok(Ok(mut s)) = tokio::time::timeout(Duration::from_secs(5), handle.done()).await {
                    let _ = tokio::time::timeout(Duration::from_secs(5), s.logout()).await;
                }
                return Ok(if stopping { Continue::Stop } else { Continue::Reconnect });
            }
            Some(r) => {
                let response = r?;
                session = handle.done().await?;
                match response {
                    IdleResponse::NewData(_) => core.request_inbox_sync(account_id),
                    IdleResponse::Timeout | IdleResponse::ManualInterrupt => {
                        // Catch anything the server did not push.
                        core.request_inbox_sync(account_id);
                    }
                }
                // Drain notifications the server queued meanwhile.
                while session.unsolicited_responses.try_recv().is_ok() {}
                if opened.elapsed() > RECONNECT_AFTER {
                    let _ = tokio::time::timeout(Duration::from_secs(5), session.logout()).await;
                    return Ok(Continue::Reconnect);
                }
            }
        }
    }
}
