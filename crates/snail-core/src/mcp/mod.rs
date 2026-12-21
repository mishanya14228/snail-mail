//! Snail's MCP server: lets AI apps on this Mac (Claude Code, Claude Desktop) read mail and
//! calendars and, where the user allows it, act on them.
//!
//! The app listens on a Unix socket in its data folder. An MCP client starts `snail mcp` (the
//! app's own binary), which only relays its stdin and stdout to that socket, so every call is
//! decided by the running app: tools the user turned off are hidden, "Ask" tools wait for the
//! user's answer in the window, and each call is written to the activity log.
//!
//! The wire format is MCP's stdio transport: one JSON-RPC 2.0 message per line.

pub mod tools;

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{broadcast, mpsc, watch};

use crate::Core;
use crate::db::{Priority, now_ts};
use crate::error::{Error, Result};

const SETTINGS_KEY: &str = "mcp";
/// Activity older than this is deleted.
const ACTIVITY_DAYS: i64 = 7;
/// Protocol revisions this server speaks, newest first.
const PROTOCOLS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];
/// A longer line than this is not a message Snail would accept.
const MAX_LINE: usize = 4 * 1024 * 1024;

/// How freely a tool may be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Hidden from apps.
    Off,
    /// Each call waits for the user to allow it in Snail.
    Ask,
    /// Runs without asking.
    Allow,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct McpSettings {
    pub enabled: bool,
    /// Accounts whose mail and calendars apps must not see.
    pub hidden_accounts: Vec<String>,
    /// Level of each tool by id; tools missing here use their default.
    pub levels: BTreeMap<String, Level>,
}

impl McpSettings {
    pub fn level(&self, tool: &str) -> Level {
        self.levels
            .get(tool)
            .copied()
            .or_else(|| tools::find(tool).map(|t| t.default))
            .unwrap_or(Level::Off)
    }

    /// Every known tool with its level, unknown ids dropped.
    fn normalized(mut self) -> Self {
        self.levels = tools::TOOLS.iter().map(|t| (t.id.to_string(), self.level(t.id))).collect();
        self
    }
}

/// One call an app made, for the activity list.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEntry {
    pub id: i64,
    pub at: i64,
    pub client: String,
    pub tool: String,
    pub summary: String,
    /// allowed, askedAllowed, denied, blocked or failed.
    pub result: String,
}

impl Core {
    pub async fn mcp_settings(&self) -> Result<McpSettings> {
        self.db
            .read(|c| {
                let json: Option<String> =
                    c.query_row("SELECT value FROM settings WHERE key = ?1", [SETTINGS_KEY], |r| r.get(0)).optional()?;
                let s: McpSettings = json.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default();
                Ok(s.normalized())
            })
            .await
    }

    pub async fn save_mcp_settings(&self, settings: McpSettings) -> Result<McpSettings> {
        let settings = settings.normalized();
        let json = serde_json::to_string(&settings)?;
        self.db
            .write(Priority::High, move |c| {
                c.execute(
                    "INSERT INTO settings(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    params![SETTINGS_KEY, json],
                )?;
                Ok(())
            })
            .await?;
        Ok(settings)
    }

    pub async fn mcp_activity(&self, limit: i64) -> Result<Vec<ActivityEntry>> {
        self.db
            .read(move |c| {
                let mut stmt = c.prepare(
                    "SELECT id, at, client, tool, summary, result FROM mcp_activity ORDER BY at DESC, id DESC LIMIT ?1",
                )?;
                let rows = stmt.query_map([limit], |r| {
                    Ok(ActivityEntry {
                        id: r.get(0)?,
                        at: r.get(1)?,
                        client: r.get(2)?,
                        tool: r.get(3)?,
                        summary: r.get(4)?,
                        result: r.get(5)?,
                    })
                })?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .await
    }

    pub async fn clear_mcp_activity(&self) -> Result<()> {
        self.db
            .write(Priority::Low, |c| {
                c.execute("DELETE FROM mcp_activity", [])?;
                Ok(())
            })
            .await
    }

    async fn log_mcp_call(&self, client: &str, tool: &str, summary: &str, result: &str) {
        let (client, tool, summary, result) = (client.to_string(), tool.to_string(), summary.to_string(), result.to_string());
        let r = self
            .db
            .write(Priority::Low, move |c| {
                let now = now_ts();
                c.execute(
                    "INSERT INTO mcp_activity(at, client, tool, summary, result) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![now, client, tool, summary, result],
                )?;
                c.execute("DELETE FROM mcp_activity WHERE at < ?1", [now - ACTIVITY_DAYS * 86_400])?;
                Ok(())
            })
            .await;
        if let Err(e) = r {
            tracing::warn!("could not log MCP call: {e}");
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Asking the user

/// A tool call waiting for the user's answer.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AskRequest {
    pub id: String,
    /// The app's name, e.g. "Claude Code".
    pub client: String,
    pub tool: String,
    pub tool_name: String,
    /// "Claude Code wants to create a draft".
    pub title: String,
    pub account: Option<String>,
    pub fields: Vec<AskField>,
    /// Text to show in full, such as a message body.
    pub preview: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AskField {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Allow,
    /// Allow, and set the tool to Allow from now on.
    Always,
    Deny,
    /// Nobody answered in time.
    Timeout,
}

pub type AskFuture = Pin<Box<dyn Future<Output = Decision> + Send>>;
/// Shows a request to the user and resolves with their answer. The host owns the timeout.
pub type Approver = Arc<dyn Fn(AskRequest) -> AskFuture + Send + Sync>;

// ---------------------------------------------------------------------------------------------
// Server

/// An app connected to the server.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientInfo {
    pub id: u64,
    pub name: String,
    pub version: Option<String>,
    pub connected_at: i64,
    pub last_call_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub running: bool,
    /// Why the server could not start.
    pub error: Option<String>,
    pub socket_path: String,
    pub clients: Vec<ClientInfo>,
}

#[derive(Clone)]
pub struct McpServer {
    inner: Arc<ServerInner>,
}

struct ServerInner {
    core: Core,
    socket: PathBuf,
    approver: Approver,
    clients: Mutex<BTreeMap<u64, ClientInfo>>,
    next_client: AtomicU64,
    /// Present while listening; sending `true` stops the listener and every connection.
    running: tokio::sync::Mutex<Option<watch::Sender<bool>>>,
    error: Mutex<Option<String>>,
    list_changed: broadcast::Sender<()>,
}

impl McpServer {
    pub fn new(core: Core, socket: PathBuf, approver: Approver) -> Self {
        let (list_changed, _) = broadcast::channel(8);
        Self {
            inner: Arc::new(ServerInner {
                core,
                socket,
                approver,
                clients: Mutex::default(),
                next_client: AtomicU64::new(1),
                running: tokio::sync::Mutex::new(None),
                error: Mutex::default(),
                list_changed,
            }),
        }
    }

    pub fn socket_path(&self) -> &Path {
        &self.inner.socket
    }

    /// Starts or stops listening to match the saved settings, and tells connected apps that
    /// the tool list may have changed.
    pub async fn apply(&self) -> Result<()> {
        let settings = self.inner.core.mcp_settings().await?;
        let mut running = self.inner.running.lock().await;
        match (settings.enabled, running.is_some()) {
            (true, false) => match self.listen() {
                Ok(stop) => {
                    *running = Some(stop);
                    *self.inner.error.lock().unwrap() = None;
                    tracing::info!(socket = %self.inner.socket.display(), "MCP server started");
                }
                Err(e) => {
                    tracing::warn!("MCP server could not start: {e}");
                    *self.inner.error.lock().unwrap() = Some(e.to_string());
                    return Err(e);
                }
            },
            (false, true) => {
                if let Some(stop) = running.take() {
                    let _ = stop.send(true);
                }
                let _ = std::fs::remove_file(&self.inner.socket);
                *self.inner.error.lock().unwrap() = None;
                tracing::info!("MCP server stopped");
            }
            (false, false) => *self.inner.error.lock().unwrap() = None,
            (true, true) => {}
        }
        let _ = self.inner.list_changed.send(());
        Ok(())
    }

    pub async fn status(&self) -> McpStatus {
        McpStatus {
            running: self.inner.running.lock().await.is_some(),
            error: self.inner.error.lock().unwrap().clone(),
            socket_path: self.inner.socket.to_string_lossy().into_owned(),
            clients: self.inner.clients.lock().unwrap().values().cloned().collect(),
        }
    }

    /// Removes the socket file; for app exit, where nothing async runs any more.
    pub fn remove_socket(&self) {
        let _ = std::fs::remove_file(&self.inner.socket);
    }

    fn listen(&self) -> Result<watch::Sender<bool>> {
        let path = &self.inner.socket;
        if path.exists() {
            // A live socket means another Snail with the same data folder is serving it.
            if std::os::unix::net::UnixStream::connect(path).is_ok() {
                return Err(Error::Other("Another copy of Snail is already running the MCP server.".into()));
            }
            std::fs::remove_file(path)?;
        }
        let listener = UnixListener::bind(path)?;
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
        let (stop_tx, mut stop_rx) = watch::channel(false);
        let server = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    accepted = listener.accept() => match accepted {
                        Ok((stream, _)) => {
                            let (server, stop) = (server.clone(), stop_rx.clone());
                            tokio::spawn(async move { server.serve(stream, stop).await });
                        }
                        Err(e) => {
                            tracing::warn!("MCP accept failed: {e}");
                            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                        }
                    },
                    _ = stop_rx.changed() => break,
                }
            }
        });
        Ok(stop_tx)
    }

    /// One connected app, until it disconnects or the server stops.
    async fn serve(&self, stream: UnixStream, mut stop: watch::Receiver<bool>) {
        let id = self.inner.next_client.fetch_add(1, Ordering::Relaxed);
        self.inner.clients.lock().unwrap().insert(
            id,
            ClientInfo { id, name: "Unknown app".into(), version: None, connected_at: now_ts(), last_call_at: None },
        );
        let (read, mut write) = stream.into_split();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let writer = tokio::spawn(async move {
            while let Some(mut line) = rx.recv().await {
                line.push('\n');
                if write.write_all(line.as_bytes()).await.is_err() {
                    break;
                }
            }
        });
        let mut changes = self.inner.list_changed.subscribe();
        let mut lines = BufReader::new(read);
        let mut buf = String::new();
        loop {
            buf.clear();
            tokio::select! {
                n = lines.read_line(&mut buf) => match n {
                    Ok(0) | Err(_) => break,
                    Ok(_) if buf.len() > MAX_LINE => break,
                    Ok(_) => {
                        let line = buf.trim();
                        if line.is_empty() {
                            continue;
                        }
                        let message = match serde_json::from_str::<Value>(line) {
                            Ok(m) => m,
                            Err(_) => {
                                let _ = tx.send(error_response(Value::Null, -32700, "Parse error").to_string());
                                continue;
                            }
                        };
                        let (server, tx) = (self.clone(), tx.clone());
                        // Requests run side by side: a call waiting for the user must not hold up pings.
                        tokio::spawn(async move {
                            if let Some(reply) = server.handle(id, message).await {
                                let _ = tx.send(reply.to_string());
                            }
                        });
                    }
                },
                changed = changes.recv() => {
                    if !matches!(changed, Err(broadcast::error::RecvError::Closed)) {
                        let note = json!({"jsonrpc": "2.0", "method": "notifications/tools/list_changed"});
                        let _ = tx.send(note.to_string());
                    }
                }
                _ = stop.changed() => break,
            }
        }
        drop(tx);
        let _ = writer.await;
        self.inner.clients.lock().unwrap().remove(&id);
    }

    /// Answers one JSON-RPC message; `None` for notifications and stray responses.
    async fn handle(&self, client: u64, message: Value) -> Option<Value> {
        let method = message.get("method").and_then(Value::as_str)?.to_string();
        let id = message.get("id").cloned();
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        let result = match method.as_str() {
            "initialize" => Ok(self.initialize(client, &params)),
            "ping" => Ok(json!({})),
            "tools/list" => Ok(self.list_tools().await),
            "tools/call" => self.call_tool(client, &params).await,
            _ if id.is_none() => return None,
            _ => Err((-32601, format!("Method not found: {method}"))),
        };
        let id = id?;
        Some(match result {
            Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
            Err((code, message)) => error_response(id, code, &message),
        })
    }

    fn initialize(&self, client: u64, params: &Value) -> Value {
        let info = params.get("clientInfo");
        let raw = info.and_then(|i| i.get("name")).and_then(Value::as_str).unwrap_or("");
        let version = info.and_then(|i| i.get("version")).and_then(Value::as_str).map(str::to_string);
        if let Some(c) = self.inner.clients.lock().unwrap().get_mut(&client) {
            c.name = client_display_name(raw);
            c.version = version;
        }
        let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
        let protocol = PROTOCOLS.iter().find(|p| **p == asked).unwrap_or(&PROTOCOLS[0]);
        json!({
            "protocolVersion": protocol,
            "capabilities": {"tools": {"listChanged": true}},
            "serverInfo": {"name": "snail", "title": "Snail", "version": env!("CARGO_PKG_VERSION")},
            "instructions": tools::INSTRUCTIONS,
        })
    }

    async fn list_tools(&self) -> Value {
        let settings = self.inner.core.mcp_settings().await.unwrap_or_default();
        let list: Vec<Value> = if settings.enabled {
            tools::TOOLS.iter().filter(|t| settings.level(t.id) != Level::Off).map(tools::ToolDef::to_mcp).collect()
        } else {
            Vec::new()
        };
        json!({ "tools": list })
    }

    async fn call_tool(&self, client: u64, params: &Value) -> std::result::Result<Value, (i64, String)> {
        let name = params.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
        let core = &self.inner.core;
        let client_name = {
            let mut clients = self.inner.clients.lock().unwrap();
            let c = clients.get_mut(&client);
            c.map(|c| {
                c.last_call_at = Some(now_ts());
                c.name.clone()
            })
            .unwrap_or_else(|| "Unknown app".into())
        };
        let Some(tool) = tools::find(&name) else {
            return Err((-32602, format!("Unknown tool: {name}")));
        };
        let settings = core.mcp_settings().await.map_err(|e| (-32603, e.to_string()))?;
        let level = settings.level(tool.id);
        if !settings.enabled || level == Level::Off {
            core.log_mcp_call(&client_name, tool.name, "", "blocked").await;
            return Ok(tool_error("This tool is turned off in Snail's settings (Settings › MCP)."));
        }

        let ctx = match tools::Ctx::new(core, &settings).await {
            Ok(c) => c,
            Err(e) => return Ok(tool_error(&e.to_string())),
        };
        let call = match tools::prepare(&ctx, tool, &args).await {
            Ok(c) => c,
            Err(e) => {
                core.log_mcp_call(&client_name, tool.name, "", "failed").await;
                return Ok(tool_error(&e.to_string()));
            }
        };

        let mut asked = false;
        if level == Level::Ask {
            asked = true;
            let request = AskRequest {
                id: uuid::Uuid::new_v4().to_string(),
                client: client_name.clone(),
                tool: tool.id.to_string(),
                tool_name: tool.name.to_string(),
                title: format!("{client_name} wants to {}", tool.ask_verb),
                account: call.account.clone(),
                fields: call.fields.clone(),
                preview: call.preview.clone(),
            };
            match (self.inner.approver)(request).await {
                Decision::Allow => {}
                Decision::Always => {
                    let mut s = settings.clone();
                    s.levels.insert(tool.id.to_string(), Level::Allow);
                    if core.save_mcp_settings(s).await.is_ok() {
                        let _ = self.inner.list_changed.send(());
                    }
                }
                Decision::Deny | Decision::Timeout => {
                    core.log_mcp_call(&client_name, tool.name, &call.summary, "denied").await;
                    return Ok(tool_error("The user declined this request in Snail."));
                }
            }
        }

        match tools::run(&ctx, call.clone()).await {
            Ok(out) => {
                let summary = out.note.as_deref().unwrap_or(&call.summary);
                let result = if asked { "askedAllowed" } else { "allowed" };
                core.log_mcp_call(&client_name, tool.name, summary, result).await;
                Ok(json!({"content": [{"type": "text", "text": out.value.to_string()}]}))
            }
            Err(e) => {
                core.log_mcp_call(&client_name, tool.name, &call.summary, "failed").await;
                Ok(tool_error(&e.to_string()))
            }
        }
    }
}

fn tool_error(message: &str) -> Value {
    json!({"content": [{"type": "text", "text": message}], "isError": true})
}

fn error_response(id: Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

/// Known MCP clients by the name they send in `initialize`.
fn client_display_name(raw: &str) -> String {
    let known: HashMap<&str, &str> =
        [("claude-code", "Claude Code"), ("claude-ai", "Claude Desktop"), ("claude-desktop", "Claude Desktop")]
            .into_iter()
            .collect();
    match known.get(raw) {
        Some(n) => n.to_string(),
        None if raw.trim().is_empty() => "Unknown app".into(),
        None => raw.trim().chars().take(60).collect(),
    }
}

#[cfg(test)]
mod tests;
