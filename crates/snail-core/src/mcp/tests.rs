use std::sync::Arc;
use std::sync::Mutex as StdMutex;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};

use super::tools::{parse_address, strip_quoted};
use super::*;
use crate::db::Priority;
use crate::events::NullSink;
use crate::secrets::SecretStoreKind;
use crate::{Core, CoreConfig};

const RAW: &str = "From: Lena Fischer <lena@acme-corp.example>\r\n\
To: Alex <alex@northwind.example>\r\n\
Subject: SSO configuration\r\n\
Date: Mon, 14 Dec 2026 10:00:00 +0000\r\n\
Message-ID: <m1@acme-corp.example>\r\n\
Content-Type: text/plain; charset=utf-8\r\n\
\r\n\
Hi Alex,\r\n\
\r\n\
the metadata file is attached.\r\n\
\r\n\
On Fri, 11 Dec 2026 at 09:00, Alex <alex@northwind.example> wrote:\r\n\
> Could you send the metadata?\r\n";

struct Fixture {
    core: Core,
    server: McpServer,
    decision: Arc<StdMutex<Decision>>,
    asked: Arc<StdMutex<Vec<AskRequest>>>,
    _dir: tempfile::TempDir,
}

async fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let config = CoreConfig::new(dir.path().to_path_buf(), SecretStoreKind::File);
    let core = Core::open(config, Arc::new(NullSink)).unwrap();
    core.db
        .write(Priority::High, |c| {
            c.execute_batch(
                "INSERT INTO accounts(id, kind, email, color, created_at) VALUES
                   ('a', 'imap', 'alex@northwind.example', '#000', 0),
                   ('b', 'imap', 'alex@private.example', '#000', 0);
                 INSERT INTO folders(id, account_id, path, name, role) VALUES
                   (1, 'a', 'INBOX', 'INBOX', 'inbox'), (2, 'b', 'INBOX', 'INBOX', 'inbox'),
                   (3, 'a', 'Clients', 'Clients', NULL);
                 INSERT INTO threads(id, account_id, subject, participants, last_date, message_count, unread_count) VALUES
                   (10, 'a', 'SSO configuration', '[{\"name\":\"Lena Fischer\",\"email\":\"lena@acme-corp.example\"}]', 2000, 1, 1),
                   (20, 'b', 'Private thing', '[{\"name\":null,\"email\":\"friend@example.org\"}]', 1000, 1, 0);
                 INSERT INTO messages(id, account_id, thread_id, message_id, subject, from_name, from_email, date, body_state, created_at) VALUES
                   (100, 'a', 10, 'm1@acme-corp.example', 'SSO configuration', 'Lena Fischer', 'lena@acme-corp.example', 2000, 2, 0),
                   (200, 'b', 20, 'm2@example.org', 'Private thing', NULL, 'friend@example.org', 1000, 0, 0);
                 INSERT INTO message_locations(folder_id, uid, message_id) VALUES (1, 1, 100), (2, 1, 200);",
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let raw = core.paths.raw_message("a", 100);
    std::fs::create_dir_all(raw.parent().unwrap()).unwrap();
    std::fs::write(raw, RAW).unwrap();

    let decision = Arc::new(StdMutex::new(Decision::Deny));
    let asked = Arc::new(StdMutex::new(Vec::new()));
    let (d, a) = (Arc::clone(&decision), Arc::clone(&asked));
    let approver: Approver = Arc::new(move |req| {
        a.lock().unwrap().push(req);
        let answer = *d.lock().unwrap();
        Box::pin(async move { answer })
    });
    let server = McpServer::new(core.clone(), core.paths.mcp_socket(), approver);
    Fixture { core, server, decision, asked, _dir: dir }
}

async fn enable(f: &Fixture, edit: impl FnOnce(&mut McpSettings)) {
    let mut s = f.core.mcp_settings().await.unwrap();
    s.enabled = true;
    edit(&mut s);
    f.core.save_mcp_settings(s).await.unwrap();
    f.server.apply().await.unwrap();
}

struct Client {
    read: BufReader<OwnedReadHalf>,
    write: OwnedWriteHalf,
    next: i64,
}

impl Client {
    async fn connect(f: &Fixture) -> Self {
        let stream = UnixStream::connect(f.server.socket_path()).await.unwrap();
        let (read, write) = stream.into_split();
        let mut c = Client { read: BufReader::new(read), write, next: 1 };
        let init = c
            .request("initialize", json!({"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "claude-code", "version": "2.0"}}))
            .await;
        assert_eq!(init["result"]["serverInfo"]["name"], "snail");
        c.send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).await;
        c
    }

    async fn send(&mut self, v: Value) {
        self.write.write_all(format!("{v}\n").as_bytes()).await.unwrap();
    }

    /// Sends a request and returns its response, skipping notifications.
    async fn request(&mut self, method: &str, params: Value) -> Value {
        let id = self.next;
        self.next += 1;
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})).await;
        loop {
            let mut line = String::new();
            let n = tokio::time::timeout(std::time::Duration::from_secs(10), self.read.read_line(&mut line))
                .await
                .expect("response in time")
                .unwrap();
            assert!(n > 0, "server closed the connection");
            let v: Value = serde_json::from_str(&line).unwrap();
            if v.get("id") == Some(&json!(id)) {
                return v;
            }
        }
    }

    async fn tool_names(&mut self) -> Vec<String> {
        let r = self.request("tools/list", json!({})).await;
        r["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect()
    }

    /// (text, isError) of a tool call.
    async fn call(&mut self, name: &str, args: Value) -> (Value, bool) {
        let r = self.request("tools/call", json!({"name": name, "arguments": args})).await;
        let result = &r["result"];
        let text = result["content"][0]["text"].as_str().unwrap().to_string();
        let is_error = result["isError"].as_bool().unwrap_or(false);
        (serde_json::from_str(&text).unwrap_or(Value::String(text)), is_error)
    }
}

#[tokio::test]
async fn off_by_default_and_no_socket() {
    let f = fixture().await;
    f.server.apply().await.unwrap();
    assert!(!f.server.status().await.running);
    assert!(!f.server.socket_path().exists());
}

#[tokio::test]
async fn lists_tools_by_level_and_reads_mail() {
    let f = fixture().await;
    enable(&f, |_| {}).await;
    let mut c = Client::connect(&f).await;

    let names = c.tool_names().await;
    assert!(names.contains(&"list_threads".to_string()));
    assert!(names.contains(&"create_draft".to_string()));
    assert!(!names.contains(&"send_message".to_string()), "send is off by default");

    let (list, err) = c.call("list_threads", json!({})).await;
    assert!(!err, "{list}");
    let subjects: Vec<&str> = list["threads"].as_array().unwrap().iter().map(|t| t["subject"].as_str().unwrap()).collect();
    assert_eq!(subjects, ["SSO configuration", "Private thing"]);
    assert_eq!(list["threads"][0]["account"], "alex@northwind.example");

    let (thread, err) = c.call("get_thread", json!({"thread_id": 10})).await;
    assert!(!err, "{thread}");
    let text = thread["messages"][0]["text"].as_str().unwrap();
    assert!(text.contains("metadata file is attached"));
    assert!(!text.contains("Could you send"), "quoted reply is removed: {text}");

    let status = f.server.status().await;
    assert_eq!(status.clients.len(), 1);
    assert_eq!(status.clients[0].name, "Claude Code");
    let log = f.core.mcp_activity(10).await.unwrap();
    assert_eq!(log[0].tool, "Read a conversation");
    assert_eq!(log[0].result, "allowed");
}

#[tokio::test]
async fn hidden_accounts_are_invisible() {
    let f = fixture().await;
    enable(&f, |s| s.hidden_accounts = vec!["b".into()]).await;
    let mut c = Client::connect(&f).await;

    let (list, _) = c.call("list_threads", json!({"limit": 10})).await;
    assert_eq!(list["threads"].as_array().unwrap().len(), 1);
    let (_, err) = c.call("get_thread", json!({"thread_id": 20})).await;
    assert!(err);
    let (_, err) = c.call("list_threads", json!({"account": "alex@private.example"})).await;
    assert!(err);
    let (folders, _) = c.call("list_folders", json!({})).await;
    assert!(folders["folders"].as_array().unwrap().iter().all(|f| f["account"] == "alex@northwind.example"));
}

#[tokio::test]
async fn ask_tools_wait_for_the_user() {
    let f = fixture().await;
    enable(&f, |_| {}).await;
    let mut c = Client::connect(&f).await;

    // Declined: nothing happens.
    let (text, err) = c.call("pin", json!({"thread_ids": [10]})).await;
    assert!(err, "{text}");
    let req = f.asked.lock().unwrap().pop().unwrap();
    assert_eq!(req.title, "Claude Code wants to pin conversations");
    assert_eq!(req.fields[0].value, "SSO configuration");
    assert_eq!(f.core.mcp_activity(1).await.unwrap()[0].result, "denied");

    // "Always": done now, and the tool no longer asks.
    *f.decision.lock().unwrap() = Decision::Always;
    let (out, err) = c.call("pin", json!({"thread_ids": [10]})).await;
    assert!(!err, "{out}");
    assert_eq!(f.core.mcp_settings().await.unwrap().level("pin"), Level::Allow);
    assert_eq!(f.core.mcp_activity(1).await.unwrap()[0].result, "askedAllowed");
    let asked = f.asked.lock().unwrap().len();
    c.call("pin", json!({"thread_ids": [10], "pinned": false})).await;
    assert_eq!(f.asked.lock().unwrap().len(), asked);
}

#[tokio::test]
async fn off_tools_are_blocked() {
    let f = fixture().await;
    enable(&f, |s| {
        s.levels.insert("list_threads".into(), Level::Off);
    })
    .await;
    let mut c = Client::connect(&f).await;
    assert!(!c.tool_names().await.contains(&"list_threads".to_string()));
    let (_, err) = c.call("list_threads", json!({})).await;
    assert!(err);
    assert_eq!(f.core.mcp_activity(1).await.unwrap()[0].result, "blocked");
}

#[tokio::test]
async fn drafts_need_a_recipient_and_land_in_drafts() {
    let f = fixture().await;
    enable(&f, |s| {
        s.levels.insert("create_draft".into(), Level::Allow);
    })
    .await;
    let mut c = Client::connect(&f).await;
    let (_, err) = c.call("create_draft", json!({"body": "Hi", "account": "alex@northwind.example"})).await;
    assert!(err, "no recipient");
    let (_, err) = c.call("create_draft", json!({"to": ["lena@acme-corp.example"], "body": "Hi"})).await;
    assert!(err, "two accounts: account is required");
    let (out, err) = c
        .call(
            "create_draft",
            json!({"account": "alex@northwind.example", "to": ["Lena Fischer <lena@acme-corp.example>"], "subject": "Thursday", "body": "Hi Lena,\n\nsee you Thursday."}),
        )
        .await;
    assert!(!err, "{out}");
    let drafts = f.core.drafts().await.unwrap();
    assert_eq!(drafts.len(), 1);
    assert_eq!(drafts[0].message.to[0].name.as_deref(), Some("Lena Fischer"));
    assert_eq!(drafts[0].message.html, "<p>Hi Lena,</p><p>see you Thursday.</p>");
}

#[tokio::test]
async fn turning_off_closes_connections() {
    let f = fixture().await;
    enable(&f, |_| {}).await;
    let mut c = Client::connect(&f).await;
    let mut s = f.core.mcp_settings().await.unwrap();
    s.enabled = false;
    f.core.save_mcp_settings(s).await.unwrap();
    f.server.apply().await.unwrap();
    assert!(!f.server.socket_path().exists());
    let mut line = String::new();
    // Skip a list_changed notification, if one got out first; then the stream ends.
    loop {
        line.clear();
        let n = tokio::time::timeout(std::time::Duration::from_secs(5), c.read.read_line(&mut line)).await.unwrap().unwrap();
        if n == 0 {
            break;
        }
        assert!(line.contains("list_changed"), "{line}");
    }
}

#[test]
fn addresses_parse() {
    let a = parse_address("Lena Fischer <lena@acme-corp.example>").unwrap();
    assert_eq!((a.name.as_deref(), a.email.as_str()), (Some("Lena Fischer"), "lena@acme-corp.example"));
    assert_eq!(parse_address("x@y.example").unwrap().name, None);
    assert!(parse_address("not an address").is_err());
    assert!(parse_address("a@localhost").is_err());
}

#[test]
fn quotes_are_stripped() {
    let t = "Thanks!\n\n\n\nOn Mon, 1 Dec 2026 at 10:00, Someone <a@b.c> wrote:\n> old text";
    assert_eq!(strip_quoted(t), "Thanks!");
    assert_eq!(strip_quoted("a\n> quoted\nb"), "a\nb");
}
