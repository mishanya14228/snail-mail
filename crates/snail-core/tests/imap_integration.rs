//! End-to-end mail tests against real servers in Docker (Dovecot for IMAP, Mailpit for SMTP).
//!
//!   docker compose -f docker-compose.test.yml up -d
//!   cargo test -p snail-core --test imap_integration -- --ignored
//!
//! Each test signs in as a fresh user, so runs never see each other's mail.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use snail_core::events::CoreEvent;
use snail_core::mail::actions::UNDO_SECONDS;
use snail_core::mail::fetch;
use snail_core::mail::imap::{Auth, Connection};
use snail_core::mail::sync::MailSyncRequest;
use snail_core::models::{
    Address, FolderRole, ImapAccountInput, MailAction, Mailbox, OutgoingMessage, SearchScope, Security, ServerSettings,
};
use snail_core::secrets::SecretStoreKind;
use snail_core::{Core, CoreConfig};

const PASSWORD: &str = "snail-test";
const BOB: &str = "bob@example.net";

struct Harness {
    core: Core,
    account_id: String,
    user: String,
    events: Arc<Mutex<Vec<CoreEvent>>>,
    _dir: tempfile::TempDir,
}

fn imap_settings(user: &str) -> ServerSettings {
    ServerSettings { host: "127.0.0.1".into(), port: 31143, security: Security::None, username: user.into() }
}

fn smtp_settings(user: &str) -> ServerSettings {
    ServerSettings { host: "127.0.0.1".into(), port: 31025, security: Security::None, username: user.into() }
}

async fn harness() -> Harness {
    snail_core::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let events: Arc<Mutex<Vec<CoreEvent>>> = Arc::default();
    let sink_events = Arc::clone(&events);
    let sink = Arc::new(move |e: CoreEvent| sink_events.lock().unwrap().push(e));
    let core = Core::open(CoreConfig::new(dir.path().to_path_buf(), SecretStoreKind::File), sink).unwrap();

    let user = format!("alice-{}@test.local", uuid::Uuid::new_v4().simple());
    let input = ImapAccountInput {
        email: user.clone(),
        name: "Alice".into(),
        imap: imap_settings(&user),
        smtp: smtp_settings(&user),
        password: PASSWORD.into(),
        smtp_password: None,
    };
    let account = core.add_imap_account(input).await.expect("add account (are the test servers up?)");
    // Drive sync by hand; the background worker is started only where a test needs it.
    core.stop_account(&account.id).await;
    Harness { core, account_id: account.id, user, events, _dir: dir }
}

impl Harness {
    async fn server(&self) -> Connection {
        let auth = Auth::Password { username: self.user.clone(), password: PASSWORD.into() };
        Connection::open(&imap_settings(&self.user), &auth).await.unwrap()
    }

    /// Delivers a message straight into a server folder.
    async fn deliver(&self, folder: &str, raw: &str) {
        let mut conn = self.server().await;
        conn.session.append(folder, None, None, raw.as_bytes()).await.unwrap();
        conn.logout().await;
    }

    async fn sync(&self) {
        let req = MailSyncRequest { inbox_only: false, list_folders: true, folders: vec![] };
        let mut more = self.core.sync_mail_account(&self.account_id, &req).await.unwrap();
        while more {
            more = self.core.body_pass(&self.account_id, Duration::from_secs(30)).await.unwrap();
        }
    }

    async fn inbox_subjects(&self) -> Vec<String> {
        subjects(&self.core, Mailbox::Unified { role: FolderRole::Inbox }).await
    }

    /// UIDs and flags of every message in a server folder.
    async fn server_flags(&self, folder: &str) -> Vec<(u32, Vec<String>)> {
        let mut conn = self.server().await;
        conn.select(folder).await.unwrap();
        let res = fetch::uid_fetch(&mut conn, "1:*", "UID FLAGS", None).await;
        conn.logout().await;
        match res {
            Ok(r) => r.messages.into_iter().map(|m| (m.uid, m.flags)).collect(),
            // An empty folder answers "1:*" with nothing or a NO, depending on the server.
            Err(_) => vec![],
        }
    }

    fn new_mail_subjects(&self) -> Vec<String> {
        self.events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                CoreEvent::NewMail(items) => Some(items.iter().map(|i| i.subject.clone()).collect::<Vec<_>>()),
                _ => None,
            })
            .flatten()
            .collect()
    }

    /// Waits for queued actions to leave the undo window, then sends them.
    async fn flush_after_undo_window(&self) {
        tokio::time::sleep(Duration::from_secs(UNDO_SECONDS as u64 + 1)).await;
        self.core.flush_pending_ops(&self.account_id).await.unwrap();
    }
}

async fn subjects(core: &Core, mailbox: Mailbox) -> Vec<String> {
    let mut s: Vec<String> = core.threads(mailbox, 0, 100).await.unwrap().threads.into_iter().map(|t| t.subject).collect();
    s.sort();
    s
}

fn raw_message(from: &str, to: &str, subject: &str, id: &str, in_reply_to: Option<&str>, body: &str) -> String {
    let date = jiff::Timestamp::now()
        .to_zoned_datetime(jiff::tz::TimeZone::UTC)
        .strftime("%a, %d %b %Y %H:%M:%S +0000")
        .to_string();
    let mut headers = format!(
        "From: {from}\r\nTo: {to}\r\nSubject: {subject}\r\nDate: {date}\r\nMessage-ID: <{id}>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n"
    );
    if let Some(parent) = in_reply_to {
        headers.push_str(&format!("In-Reply-To: <{parent}>\r\nReferences: <{parent}>\r\n"));
    }
    format!("{headers}\r\n{body}\r\n")
}

async fn wait_until<F, Fut>(what: &str, timeout: Duration, mut check: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let start = Instant::now();
    while start.elapsed() < timeout {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    panic!("timed out waiting for {what}");
}

#[tokio::test]
#[ignore = "needs docker-compose.test.yml"]
async fn syncs_folders_threads_and_bodies() {
    let h = harness().await;
    h.deliver("INBOX", &raw_message(BOB, &h.user, "Lunch plans", "m1@test", None, "Shall we meet at noon?")).await;
    h.deliver("INBOX", &raw_message(BOB, &h.user, "Re: Lunch plans", "m2@test", Some("m1@test"), "Sounds good")).await;
    h.deliver("INBOX", &raw_message("carol@example.net", &h.user, "Quarterly report", "m3@test", None, "Numbers attached")).await;
    h.sync().await;

    let folders = h.core.folders().await.unwrap();
    let roles: Vec<FolderRole> = folders.iter().filter_map(|f| f.role).collect();
    for role in [FolderRole::Inbox, FolderRole::Sent, FolderRole::Drafts, FolderRole::Trash, FolderRole::Junk] {
        assert!(roles.contains(&role), "missing {role:?} in {roles:?}");
    }

    let page = h.core.threads(Mailbox::Unified { role: FolderRole::Inbox }, 0, 50).await.unwrap();
    assert_eq!(page.threads.len(), 2, "two conversations: {:?}", page.threads);
    let lunch = page.threads.iter().find(|t| t.subject.contains("Lunch")).unwrap();
    assert_eq!((lunch.message_count, lunch.unread_count), (2, 2));

    let detail = h.core.thread(lunch.id, None).await.unwrap();
    assert_eq!(detail.messages.len(), 2);
    let body = h.core.message_body(detail.messages[0].id, false).await.unwrap();
    assert!(body.text.unwrap_or_default().contains("noon"));
    assert!(!h.new_mail_subjects().iter().any(|s| s.contains("Lunch")), "the first sync never notifies");

    // Local search finds body text.
    let found = subjects(&h.core, Mailbox::Search { query: "noon".into(), account_id: None, scope: SearchScope::All }).await;
    assert_eq!(found.len(), 1);
}

#[tokio::test]
#[ignore = "needs docker-compose.test.yml"]
async fn actions_reach_the_server() {
    let h = harness().await;
    h.deliver("INBOX", &raw_message(BOB, &h.user, "Lunch plans", "m1@test", None, "Noon?")).await;
    h.deliver("INBOX", &raw_message(BOB, &h.user, "Re: Lunch plans", "m2@test", Some("m1@test"), "Yes")).await;
    h.deliver("INBOX", &raw_message("carol@example.net", &h.user, "Quarterly report", "m3@test", None, "Q3")).await;
    h.sync().await;
    let inbox = Mailbox::Unified { role: FolderRole::Inbox };
    let threads = h.core.threads(inbox.clone(), 0, 50).await.unwrap().threads;
    let lunch = threads.iter().find(|t| t.subject.contains("Lunch")).unwrap().id;
    let report = threads.iter().find(|t| t.subject.contains("Quarterly")).unwrap().id;

    // Read: both messages of the conversation get \Seen.
    h.core.thread_action(vec![lunch], MailAction::MarkRead, Some(inbox.clone())).await.unwrap();
    h.core.flush_pending_ops(&h.account_id).await.unwrap();
    let flags = h.server_flags("INBOX").await;
    let seen = flags.iter().filter(|(_, f)| f.iter().any(|x| x == "\\Seen")).count();
    assert_eq!(seen, 2, "{flags:?}");

    // Pin: the newest message of the conversation gets \Flagged.
    h.core.thread_action(vec![lunch], MailAction::Pin, Some(inbox.clone())).await.unwrap();
    h.core.flush_pending_ops(&h.account_id).await.unwrap();
    let flagged: Vec<u32> = h.server_flags("INBOX").await.into_iter().filter(|(_, f)| f.iter().any(|x| x == "\\Flagged")).map(|(u, _)| u).collect();
    assert_eq!(flagged, vec![2]);
    assert_eq!(subjects(&h.core, Mailbox::Pins).await.len(), 1);

    // Done, then Undo: nothing changes, locally or on the server.
    let r = h.core.thread_action(vec![lunch], MailAction::Done, Some(inbox.clone())).await.unwrap();
    assert_eq!(h.inbox_subjects().await, ["Quarterly report"], "removed from the inbox right away");
    h.core.undo(&r.undo_token.expect("done can be undone")).await.unwrap();
    assert_eq!(h.inbox_subjects().await.len(), 2, "back after undo");
    h.flush_after_undo_window().await;
    assert_eq!(h.server_flags("INBOX").await.len(), 3, "undone action never reached the server");

    // Done for real: moved to Archive (created on first use), still pinned.
    h.core.thread_action(vec![lunch], MailAction::Done, Some(inbox.clone())).await.unwrap();
    // Trash the other conversation.
    h.core.thread_action(vec![report], MailAction::Trash, Some(inbox.clone())).await.unwrap();
    h.flush_after_undo_window().await;
    assert!(h.server_flags("INBOX").await.is_empty());
    assert_eq!(h.server_flags("Archive").await.len(), 2);
    assert_eq!(h.server_flags("Trash").await.len(), 1);

    // After a full sync the local view agrees with the server.
    h.sync().await;
    assert!(h.inbox_subjects().await.is_empty());
    assert_eq!(subjects(&h.core, Mailbox::Unified { role: FolderRole::Archive }).await.len(), 1);
    assert_eq!(subjects(&h.core, Mailbox::Unified { role: FolderRole::Trash }).await, ["Quarterly report"]);
    assert_eq!(subjects(&h.core, Mailbox::Pins).await.len(), 1);
}

#[tokio::test]
#[ignore = "needs docker-compose.test.yml"]
async fn picks_up_changes_made_elsewhere() {
    let h = harness().await;
    h.deliver("INBOX", &raw_message(BOB, &h.user, "First", "a1@test", None, "one")).await;
    h.deliver("INBOX", &raw_message(BOB, &h.user, "Second", "a2@test", None, "two")).await;
    h.sync().await;
    assert_eq!(h.inbox_subjects().await, ["First", "Second"]);

    // Another client reads one message and deletes the other.
    let mut conn = h.server().await;
    conn.select("INBOX").await.unwrap();
    for cmd in ["UID STORE 1 +FLAGS (\\Seen)", "UID STORE 2 +FLAGS (\\Deleted)", "EXPUNGE"] {
        conn.session.run_command_and_check_ok(cmd).await.unwrap();
    }
    conn.logout().await;
    h.deliver("INBOX", &raw_message(BOB, &h.user, "Third", "a3@test", None, "three")).await;

    h.sync().await;
    let threads = h.core.threads(Mailbox::Unified { role: FolderRole::Inbox }, 0, 50).await.unwrap().threads;
    let mut seen: Vec<(String, i64)> = threads.into_iter().map(|t| (t.subject, t.unread_count)).collect();
    seen.sort();
    assert_eq!(seen, [("First".to_string(), 0), ("Third".to_string(), 1)]);
    assert_eq!(h.new_mail_subjects(), ["Third"], "only mail arriving after the first sync notifies");
}

#[tokio::test]
#[ignore = "needs docker-compose.test.yml"]
async fn idle_delivers_new_mail_without_polling() {
    let h = harness().await;
    h.sync().await;
    h.core.start_account(&h.account_id).await;
    // Let the worker's start-up sync finish and IDLE settle.
    let finished = || {
        h.events.lock().unwrap().iter().any(|e| matches!(e, CoreEvent::SyncStatus(s) if s.account_id == h.account_id && !s.syncing))
    };
    wait_until("the start-up sync", Duration::from_secs(15), || async { finished() }).await;
    tokio::time::sleep(Duration::from_secs(2)).await;

    h.deliver("INBOX", &raw_message(BOB, &h.user, "Pushed", "p1@test", None, "via IDLE")).await;
    // Polling runs every few minutes; only IDLE brings it in this fast.
    wait_until("the IDLE push", Duration::from_secs(10), || async { h.inbox_subjects().await == ["Pushed"] }).await;
    wait_until("the notification", Duration::from_secs(3), || async { h.new_mail_subjects() == ["Pushed"] }).await;
    h.core.stop_account(&h.account_id).await;
}

#[tokio::test]
#[ignore = "needs docker-compose.test.yml"]
async fn sends_and_files_replies() {
    let h = harness().await;
    h.deliver("INBOX", &raw_message(BOB, &h.user, "Question", "q1@test", None, "Are you coming?")).await;
    h.sync().await;
    let thread = h.core.threads(Mailbox::Unified { role: FolderRole::Inbox }, 0, 10).await.unwrap().threads[0].id;
    let original = h.core.thread(thread, None).await.unwrap().messages[0].id;

    let tag = uuid::Uuid::new_v4().simple().to_string();
    let seed = h.core.compose_seed(original, snail_core::mail::compose::ReplyMode::Reply).await.unwrap();
    assert_eq!(seed.to.iter().map(|a| a.email.as_str()).collect::<Vec<_>>(), [BOB]);
    let message = OutgoingMessage {
        account_id: h.account_id.clone(),
        to: vec![Address { name: Some("Bob".into()), email: BOB.into() }],
        subject: format!("{} {tag}", seed.subject),
        html: "<p>Yes, see you there.</p>".into(),
        text: "Yes, see you there.".into(),
        reply_to_message: Some(original),
        include_quote: true,
        ..Default::default()
    };
    h.core.send_message(message).await.unwrap();

    // Mailpit received it, threaded under the original.
    let http = reqwest::Client::new();
    let list: serde_json::Value = http
        .get(format!("http://127.0.0.1:31080/api/v1/search?query={tag}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let msgs = list["messages"].as_array().cloned().unwrap_or_default();
    assert_eq!(msgs.len(), 1, "{list}");
    let id = msgs[0]["ID"].as_str().unwrap();
    let headers: serde_json::Value =
        http.get(format!("http://127.0.0.1:31080/api/v1/message/{id}/headers")).send().await.unwrap().json().await.unwrap();
    assert_eq!(headers["In-Reply-To"][0], "<q1@test>");
    assert_eq!(msgs[0]["Subject"].as_str().unwrap(), format!("Re: Question {tag}"));

    // A copy was filed in Sent, and the original is marked answered.
    assert_eq!(h.server_flags("Sent").await.len(), 1);
    h.core.flush_pending_ops(&h.account_id).await.unwrap();
    let flags = h.server_flags("INBOX").await;
    assert!(flags[0].1.iter().any(|f| f == "\\Answered"), "{flags:?}");

    // The reply joins the conversation.
    h.sync().await;
    assert_eq!(h.core.thread(thread, None).await.unwrap().messages.len(), 2);
}

#[tokio::test]
#[ignore = "needs docker-compose.test.yml"]
async fn queued_actions_survive_a_failed_sign_in() {
    use snail_core::models::AccountStatus;
    use snail_core::secrets::{AccountSecret, save_account_secret};

    let h = harness().await;
    h.deliver("INBOX", &raw_message(BOB, &h.user, "Keep me", "k1@test", None, "hi")).await;
    h.sync().await;
    let inbox = Mailbox::Unified { role: FolderRole::Inbox };
    let thread = h.core.threads(inbox.clone(), 0, 10).await.unwrap().threads[0].id;

    // The password changes elsewhere; the pooled connection is gone.
    h.core.stop_account(&h.account_id).await;
    let wrong = AccountSecret { password: Some("changed-elsewhere".into()), ..Default::default() };
    save_account_secret(h.core.secrets.as_ref(), &h.account_id, &wrong).unwrap();

    h.core.thread_action(vec![thread], MailAction::Done, Some(inbox.clone())).await.unwrap();
    tokio::time::sleep(Duration::from_secs(UNDO_SECONDS as u64 + 1)).await;
    let err = h.core.flush_pending_ops(&h.account_id).await.unwrap_err();
    assert!(matches!(err, snail_core::Error::AuthFailed(_)), "got {err:?}");
    assert_eq!(h.core.account(&h.account_id).await.unwrap().status, AccountStatus::NeedsAuth);
    assert!(h.inbox_subjects().await.is_empty(), "still shown as done while it waits");
    assert_eq!(h.server_flags("INBOX").await.len(), 1);

    // Signed in again: the archive goes through.
    let right = AccountSecret { password: Some(PASSWORD.into()), ..Default::default() };
    save_account_secret(h.core.secrets.as_ref(), &h.account_id, &right).unwrap();
    h.core.flush_pending_ops(&h.account_id).await.unwrap();
    assert!(h.server_flags("INBOX").await.is_empty());
    assert_eq!(h.server_flags("Archive").await.len(), 1);
}

impl Harness {
    /// Appends `count` distinct messages ("{prefix} 0000", ...) to a server folder, oldest first.
    async fn deliver_many(&self, folder: &str, prefix: &str, count: usize) {
        let mut conn = self.server().await;
        for i in 0..count {
            let raw = raw_message(BOB, &self.user, &format!("{prefix} {i:04}"), &format!("{prefix}-{i}@test"), None, "Old news");
            conn.session.append(folder, None, None, raw.as_bytes()).await.unwrap();
        }
        conn.logout().await;
    }

    async fn thread_count(&self, mailbox: Mailbox) -> usize {
        let mut count = 0;
        loop {
            let page = self.core.threads(mailbox.clone(), count as i64, 500).await.unwrap();
            count += page.threads.len();
            if !page.has_more {
                return count;
            }
        }
    }

    async fn progress(&self) -> snail_core::models::MailProgress {
        self.core.account(&self.account_id).await.unwrap().mail_progress.expect("full sync is on by default")
    }
}

#[tokio::test]
#[ignore = "needs docker-compose.test.yml"]
async fn downloads_all_mail_in_the_background() {
    let h = harness().await;
    h.deliver_many("INBOX", "Archive item", 1250).await;
    // A folder of the user's own: without an All Mail folder, a full sync covers it too.
    {
        let mut conn = h.server().await;
        conn.session.run_command_and_check_ok("CREATE Projects").await.unwrap();
        conn.logout().await;
    }
    h.deliver_many("Projects", "Project note", 3).await;
    h.sync().await;

    // The first sync lists the newest 500 inbox messages.
    let inbox = Mailbox::Unified { role: FolderRole::Inbox };
    assert_eq!(h.thread_count(inbox.clone()).await, 500);
    let p = h.progress().await;
    assert_eq!(p.total, 1253, "{p:?}");
    assert!(p.listed < p.total, "{p:?}");

    // The background download lists the rest, slice by slice.
    let mut slices = 0;
    while h.core.backfill_mail(&h.account_id, Duration::from_secs(30), || false).await.unwrap() {
        slices += 1;
        assert!(slices < 20, "the download never finished");
    }
    assert_eq!(h.thread_count(inbox).await, 1250);
    let subjects = subjects(&h.core, Mailbox::Search { query: "0003".into(), account_id: None, scope: SearchScope::All }).await;
    assert_eq!(subjects, vec!["Archive item 0003".to_string()], "the oldest messages are searchable");
    let projects = h.core.folders().await.unwrap().into_iter().find(|f| f.name == "Projects").unwrap();
    assert_eq!(h.thread_count(Mailbox::Folder { folder_id: projects.id }).await, 3);

    // Then the bodies.
    while h.core.body_pass(&h.account_id, Duration::from_secs(60)).await.unwrap() {}
    let p = h.progress().await;
    assert_eq!((p.listed, p.total, p.bodies_pending), (1253, 1253, 0), "{p:?}");

    // Turned off, nothing more is downloaded and no progress is reported.
    h.core.update_account(&h.account_id, snail_core::models::AccountPatch { full_sync: Some(false), ..Default::default() })
        .await
        .unwrap();
    assert!(!h.core.backfill_mail(&h.account_id, Duration::from_secs(5), || false).await.unwrap());
    assert!(h.core.account(&h.account_id).await.unwrap().mail_progress.is_none());
}

#[tokio::test]
#[ignore = "needs docker-compose.test.yml"]
async fn loads_older_mail_across_gaps_in_uids() {
    let h = harness().await;
    h.core.update_account(&h.account_id, snail_core::models::AccountPatch { full_sync: Some(false), ..Default::default() })
        .await
        .unwrap();
    h.deliver_many("INBOX", "Note", 1450).await;
    // Delete a run of 900 UIDs in the middle, wider than one search step.
    {
        let mut conn = h.server().await;
        conn.select("INBOX").await.unwrap();
        conn.session.run_command_and_check_ok("UID STORE 51:950 +FLAGS.SILENT (\\Deleted)").await.unwrap();
        conn.session.run_command_and_check_ok("EXPUNGE").await.unwrap();
        conn.logout().await;
    }
    h.sync().await;
    let inbox = Mailbox::Unified { role: FolderRole::Inbox };
    assert_eq!(h.thread_count(inbox.clone()).await, 500);

    // Scrolling down reaches the 50 messages below the gap, then reports the end.
    assert_eq!(h.core.load_older(inbox.clone()).await.unwrap(), 50);
    assert_eq!(h.core.load_older(inbox.clone()).await.unwrap(), 0);
    assert_eq!(h.thread_count(inbox).await, 550);
}

#[tokio::test]
#[ignore = "needs docker-compose.test.yml"]
async fn the_background_worker_downloads_everything() {
    let h = harness().await;
    h.deliver_many("INBOX", "Backlog", 800).await;
    h.core.start_account(&h.account_id).await;
    wait_until("all mail and bodies downloaded", Duration::from_secs(90), || async {
        let p = h.progress().await;
        p.total == 800 && p.listed == 800 && p.bodies_pending == 0
    })
    .await;
    assert_eq!(h.thread_count(Mailbox::Unified { role: FolderRole::Inbox }).await, 800);
    // Old mail never notifies.
    assert!(h.new_mail_subjects().is_empty(), "{:?}", h.new_mail_subjects());
    h.core.stop_account(&h.account_id).await;
}
