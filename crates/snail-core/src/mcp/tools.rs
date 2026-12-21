//! The tools Snail offers over MCP: their definitions, argument checks and what they do.
//!
//! A call runs in two steps. [`prepare`] checks the arguments and the user's account choices
//! and describes the call (for the approval prompt and the activity log); [`run`] then does it.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::{Value, json};

use super::{AskField, Level, McpSettings};
use crate::Core;
use crate::calendar::store as cal_store;
use crate::error::{Error, Result};
use crate::mail::compose::ReplyMode;
use crate::mail::mime;
use crate::models::{
    Account, Address, EventInstance, FolderRole, MailAction, Mailbox, OutgoingMessage, SearchScope, ThreadSummary,
};

pub const INSTRUCTIONS: &str = "Snail is the user's mail and calendar app on their Mac. \
Find conversations with list_threads or search_mail, then read one with get_thread using its id. \
Times are in the user's local time zone. Accounts are named by email address. \
Some tools need the user's approval in Snail; such a call waits until they answer, and fails if they decline.";

/// Most conversations or events one call returns.
const MAX_LIMIT: i64 = 100;
/// Most characters of one message's text that get_thread returns.
const MAX_MESSAGE_CHARS: usize = 12_000;
/// Messages of a long conversation whose full text is returned (the newest); older ones get a snippet.
const FULL_MESSAGES: usize = 10;
const MAX_IDS: usize = 100;

pub struct ToolDef {
    pub id: &'static str,
    pub group: &'static str,
    /// Short name for Settings and the activity log.
    pub name: &'static str,
    /// One line for Settings.
    pub description: &'static str,
    /// What the app's model reads.
    llm_description: &'static str,
    /// Finishes "Claude Code wants to …" in the approval prompt.
    pub ask_verb: &'static str,
    pub default: Level,
    read_only: bool,
    destructive: bool,
    schema: fn() -> Value,
}

impl ToolDef {
    pub fn to_mcp(&self) -> Value {
        json!({
            "name": self.id,
            "title": self.name,
            "description": self.llm_description,
            "inputSchema": (self.schema)(),
            "annotations": {
                "title": self.name,
                "readOnlyHint": self.read_only,
                "destructiveHint": self.destructive,
                "openWorldHint": self.id == "send_message",
            },
        })
    }
}

/// A tool as Settings lists it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInfo {
    pub id: &'static str,
    pub group: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub default_level: Level,
}

pub fn catalogue() -> Vec<ToolInfo> {
    TOOLS
        .iter()
        .map(|t| ToolInfo { id: t.id, group: t.group, name: t.name, description: t.description, default_level: t.default })
        .collect()
}

pub fn find(id: &str) -> Option<&'static ToolDef> {
    TOOLS.iter().find(|t| t.id == id)
}

fn ids_schema(what: &str) -> Value {
    json!({"type": "array", "items": {"type": "integer"}, "minItems": 1, "maxItems": MAX_IDS, "description": what})
}

fn compose_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "account": {"type": "string", "description": "Email address of the account to send from. Defaults to the replied message's account, or the only account."},
            "to": {"type": "array", "items": {"type": "string"}, "description": "Recipients, as \"Name <email>\" or plain addresses. Optional for replies."},
            "cc": {"type": "array", "items": {"type": "string"}},
            "bcc": {"type": "array", "items": {"type": "string"}},
            "subject": {"type": "string", "description": "Optional for replies (defaults to Re: …)."},
            "body": {"type": "string", "description": "Plain text. For replies the quoted original is added below it."},
            "reply_to_message_id": {"type": "integer", "description": "A message id from get_thread, to reply to that message."},
            "reply_all": {"type": "boolean", "description": "With reply_to_message_id and no `to`: reply to everyone."}
        },
        "required": ["body"]
    })
}

pub static TOOLS: &[ToolDef] = &[
    ToolDef {
        id: "list_threads",
        group: "Read mail",
        name: "List conversations",
        description: "Newest conversations in Inbox, Pins or a folder, with sender, subject and date.",
        llm_description: "List the newest mail conversations in a mailbox (newest first). Returns id, account, subject, senders, date, message count, unread and pinned state and a snippet.",
        ask_verb: "list your conversations",
        default: Level::Allow,
        read_only: true,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "mailbox": {"type": "string", "enum": ["inbox", "pins", "sent", "drafts", "archive", "trash", "junk"], "default": "inbox"},
                    "account": {"type": "string", "description": "Only this account (email address). Default: all accounts."},
                    "folder_id": {"type": "integer", "description": "A folder id from list_folders; overrides mailbox."},
                    "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIMIT, "default": 20},
                    "offset": {"type": "integer", "minimum": 0, "default": 0}
                }
            })
        },
    },
    ToolDef {
        id: "search_mail",
        group: "Read mail",
        name: "Search mail",
        description: "Find conversations by words, sender, folder or date.",
        llm_description: "Search mail by words in the sender, recipients, subject and text. Searches what Snail has downloaded; set server to also search older mail on the mail servers (slower).",
        ask_verb: "search your mail",
        default: Level::Allow,
        read_only: true,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Words to look for, e.g. a name, an address or a subject."},
                    "account": {"type": "string", "description": "Only this account (email address)."},
                    "server": {"type": "boolean", "default": false, "description": "Also search the mail servers for older mail."},
                    "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIMIT, "default": 20}
                },
                "required": ["query"]
            })
        },
    },
    ToolDef {
        id: "get_thread",
        group: "Read mail",
        name: "Read a conversation",
        description: "The text of its messages, without quoted replies or remote images.",
        llm_description: "Read a conversation: each message's id, sender, recipients, date, attachments and plain text (quoted earlier replies removed).",
        ask_verb: "read a conversation",
        default: Level::Allow,
        read_only: true,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {"thread_id": {"type": "integer", "description": "A conversation id from list_threads or search_mail."}},
                "required": ["thread_id"]
            })
        },
    },
    ToolDef {
        id: "list_folders",
        group: "Read mail",
        name: "List folders",
        description: "Folder names of each account.",
        llm_description: "List mail folders with their ids, roles (inbox, sent, archive, …) and unread counts.",
        ask_verb: "list your folders",
        default: Level::Allow,
        read_only: true,
        destructive: false,
        schema: || json!({"type": "object", "properties": {"account": {"type": "string", "description": "Only this account (email address)."}}}),
    },
    ToolDef {
        id: "list_events",
        group: "Calendar",
        name: "List events",
        description: "Events of visible calendars between two dates.",
        llm_description: "List calendar events overlapping a date range, from the calendars visible in Snail.",
        ask_verb: "see your calendar",
        default: Level::Allow,
        read_only: true,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "start": {"type": "string", "description": "YYYY-MM-DD or an RFC 3339 time. Default: today."},
                    "end": {"type": "string", "description": "Exclusive; YYYY-MM-DD or an RFC 3339 time. Default: 7 days after start."}
                }
            })
        },
    },
    ToolDef {
        id: "search_events",
        group: "Calendar",
        name: "Search events",
        description: "Find events by title.",
        llm_description: "Find calendar events whose title contains the query (any case). Covers the synced months around today.",
        ask_verb: "search your calendar",
        default: Level::Allow,
        read_only: true,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIMIT, "default": 30}
                },
                "required": ["query"]
            })
        },
    },
    ToolDef {
        id: "mark_done",
        group: "Change mail",
        name: "Mark done",
        description: "Archive conversations, or move them back to Inbox.",
        llm_description: "Mark conversations done (archive them out of the Inbox), or with inbox=true move them back to the Inbox.",
        ask_verb: "mark conversations done",
        default: Level::Ask,
        read_only: false,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {
                    "thread_ids": ids_schema("Conversation ids."),
                    "inbox": {"type": "boolean", "default": false, "description": "Move back to the Inbox instead."}
                },
                "required": ["thread_ids"]
            })
        },
    },
    ToolDef {
        id: "pin",
        group: "Change mail",
        name: "Pin and unpin",
        description: "Keep conversations on the shelf at the top.",
        llm_description: "Pin conversations (shown at the top of the Inbox, starred in Gmail), or unpin them with pinned=false.",
        ask_verb: "pin conversations",
        default: Level::Ask,
        read_only: false,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {"thread_ids": ids_schema("Conversation ids."), "pinned": {"type": "boolean", "default": true}},
                "required": ["thread_ids"]
            })
        },
    },
    ToolDef {
        id: "mark_read",
        group: "Change mail",
        name: "Mark read or unread",
        description: "Change whether conversations show as unread.",
        llm_description: "Mark conversations read, or unread with read=false.",
        ask_verb: "mark conversations read",
        default: Level::Allow,
        read_only: false,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {"thread_ids": ids_schema("Conversation ids."), "read": {"type": "boolean", "default": true}},
                "required": ["thread_ids"]
            })
        },
    },
    ToolDef {
        id: "move_threads",
        group: "Change mail",
        name: "Move to folder",
        description: "Move conversations to another folder of the same account.",
        llm_description: "Move conversations to a folder (an id from list_folders) of the same account.",
        ask_verb: "move conversations",
        default: Level::Ask,
        read_only: false,
        destructive: false,
        schema: || {
            json!({
                "type": "object",
                "properties": {"thread_ids": ids_schema("Conversation ids."), "folder_id": {"type": "integer"}},
                "required": ["thread_ids", "folder_id"]
            })
        },
    },
    ToolDef {
        id: "trash_threads",
        group: "Change mail",
        name: "Move to Trash",
        description: "Can be undone from Trash.",
        llm_description: "Move conversations to Trash.",
        ask_verb: "move conversations to Trash",
        default: Level::Ask,
        read_only: false,
        destructive: true,
        schema: || {
            json!({
                "type": "object",
                "properties": {"thread_ids": ids_schema("Conversation ids.")},
                "required": ["thread_ids"]
            })
        },
    },
    ToolDef {
        id: "create_draft",
        group: "Write",
        name: "Create a draft",
        description: "Saves a reply or new message to Drafts in Snail; you send it yourself.",
        llm_description: "Save a new message or a reply as a draft in Snail's Drafts. The user reviews and sends it themselves.",
        ask_verb: "create a draft",
        default: Level::Ask,
        read_only: false,
        destructive: false,
        schema: compose_schema,
    },
    ToolDef {
        id: "send_message",
        group: "Write",
        name: "Send email",
        description: "Sends right away from one of your accounts.",
        llm_description: "Send an email right away from one of the user's accounts.",
        ask_verb: "send an email",
        default: Level::Off,
        read_only: false,
        destructive: true,
        schema: compose_schema,
    },
];

// ---------------------------------------------------------------------------------------------
// Context

/// What a call may see: the accounts the user did not hide.
pub struct Ctx {
    pub core: Core,
    accounts: Vec<Account>,
}

impl Ctx {
    pub async fn new(core: &Core, settings: &McpSettings) -> Result<Self> {
        let accounts = core
            .accounts()
            .await?
            .into_iter()
            .filter(|a| !settings.hidden_accounts.contains(&a.id))
            .collect::<Vec<_>>();
        if accounts.is_empty() {
            return Err(Error::Invalid("No accounts are shared with apps (Snail › Settings › MCP).".into()));
        }
        Ok(Self { core: core.clone(), accounts })
    }

    fn allowed(&self, account_id: &str) -> bool {
        self.accounts.iter().any(|a| a.id == account_id)
    }

    fn email(&self, account_id: &str) -> String {
        self.accounts.iter().find(|a| a.id == account_id).map(|a| a.email.clone()).unwrap_or_default()
    }

    /// An account named by email address (or id).
    fn account(&self, name: &str) -> Result<&Account> {
        let n = name.trim();
        self.accounts
            .iter()
            .find(|a| a.email.eq_ignore_ascii_case(n) || a.id == n)
            .ok_or_else(|| Error::Invalid(format!("No account '{n}'. Accounts: {}", self.account_list())))
    }

    fn account_list(&self) -> String {
        self.accounts.iter().map(|a| a.email.as_str()).collect::<Vec<_>>().join(", ")
    }
}

// ---------------------------------------------------------------------------------------------
// Preparing a call

#[derive(Debug, Clone)]
pub struct Prepared {
    call: Call,
    /// For the activity log.
    pub summary: String,
    /// Email of the account the call acts on, if one.
    pub account: Option<String>,
    pub fields: Vec<AskField>,
    pub preview: Option<String>,
}

#[derive(Debug, Clone)]
enum Call {
    ListThreads { mailbox: Mailbox, account: Option<String>, offset: i64, limit: i64, label: String },
    SearchMail { query: String, account: Option<String>, server: bool, limit: i64 },
    GetThread { id: i64 },
    ListFolders { account: Option<String> },
    ListEvents { start: String, end: String },
    SearchEvents { query: String, limit: i64 },
    Action { ids: Vec<i64>, action: MailAction },
    Draft(OutgoingMessage),
    Send(OutgoingMessage),
}

fn field(label: &str, value: impl Into<String>) -> AskField {
    AskField { label: label.into(), value: value.into() }
}

fn describe(call: Call, summary: impl Into<String>, account: Option<String>, fields: Vec<AskField>) -> Prepared {
    Prepared { call, summary: summary.into(), account, fields, preview: None }
}

pub async fn prepare(ctx: &Ctx, tool: &ToolDef, args: &Value) -> Result<Prepared> {
    if !args.is_object() {
        return Err(Error::Invalid("Arguments must be an object.".into()));
    }
    let account_arg = match str_arg(args, "account") {
        Some(a) => Some(ctx.account(&a)?.id.clone()),
        None => None,
    };
    let account_email = account_arg.as_deref().map(|a| ctx.email(a));
    Ok(match tool.id {
        "list_threads" => {
            let limit = limit_arg(args, 20)?;
            let offset = int_arg(args, "offset")?.unwrap_or(0).max(0);
            let (mailbox, label) = match int_arg(args, "folder_id")? {
                Some(fid) => {
                    let folder = ctx
                        .core
                        .folders()
                        .await?
                        .into_iter()
                        .find(|f| f.id == fid && ctx.allowed(&f.account_id))
                        .ok_or_else(|| Error::Invalid(format!("No folder {fid}; see list_folders.")))?;
                    (Mailbox::Folder { folder_id: fid }, folder.path)
                }
                None => {
                    let name = str_arg(args, "mailbox").unwrap_or_else(|| "inbox".into());
                    let mailbox = match name.as_str() {
                        "pins" => Mailbox::Pins,
                        other => {
                            let role = match other {
                                "inbox" => FolderRole::Inbox,
                                "sent" => FolderRole::Sent,
                                "drafts" => FolderRole::Drafts,
                                "archive" => FolderRole::Archive,
                                "trash" => FolderRole::Trash,
                                "junk" | "spam" => FolderRole::Junk,
                                _ => return Err(Error::Invalid(format!("Unknown mailbox '{other}'."))),
                            };
                            match &account_arg {
                                Some(a) => Mailbox::AccountRole { account_id: a.clone(), role },
                                None => Mailbox::Unified { role },
                            }
                        }
                    };
                    (mailbox, capitalize(&name))
                }
            };
            let mut fields = vec![field("Mailbox", label.clone())];
            if let Some(e) = &account_email {
                fields.push(field("Account", e.clone()));
            }
            describe(
                Call::ListThreads { mailbox, account: account_arg, offset, limit, label: label.clone() },
                label,
                account_email,
                fields,
            )
        }
        "search_mail" => {
            let query = str_arg(args, "query").ok_or_else(|| Error::Invalid("query is required.".into()))?;
            let server = bool_arg(args, "server")?.unwrap_or(false);
            let limit = limit_arg(args, 20)?;
            describe(
                Call::SearchMail { query: query.clone(), account: account_arg, server, limit },
                format!("“{query}”"),
                account_email,
                vec![field("Search for", query)],
            )
        }
        "get_thread" => {
            let id = int_arg(args, "thread_id")?.ok_or_else(|| Error::Invalid("thread_id is required.".into()))?;
            let (thread, email) = allowed_thread(ctx, id).await?;
            let subject = subject_or_none(&thread.subject);
            describe(
                Call::GetThread { id },
                subject.clone(),
                Some(email),
                vec![field("Conversation", subject), field("From", senders(&thread.participants))],
            )
        }
        "list_folders" => describe(Call::ListFolders { account: account_arg }, "", account_email, vec![]),
        "list_events" => {
            let start = str_arg(args, "start").unwrap_or_else(|| cal_store::today().to_string());
            let (start_ts, start_date) =
                cal_store::parse_bound(&start).ok_or_else(|| Error::Invalid(format!("Bad start '{start}'.")))?;
            let end = match str_arg(args, "end") {
                Some(e) => e,
                None => {
                    let d: jiff::civil::Date =
                        start_date.parse().map_err(|_| Error::Invalid(format!("Bad start '{start}'.")))?;
                    cal_store::add_days(d, 7).to_string()
                }
            };
            let (end_ts, _) = cal_store::parse_bound(&end).ok_or_else(|| Error::Invalid(format!("Bad end '{end}'.")))?;
            if end_ts <= start_ts {
                return Err(Error::Invalid("end must be after start.".into()));
            }
            if end_ts - start_ts > 400 * 86_400 {
                return Err(Error::Invalid("Ask for at most a year of events at a time.".into()));
            }
            let summary = format!("{start} – {end}");
            describe(Call::ListEvents { start, end }, summary.clone(), None, vec![field("Dates", summary)])
        }
        "search_events" => {
            let query = str_arg(args, "query").ok_or_else(|| Error::Invalid("query is required.".into()))?;
            let limit = limit_arg(args, 30)?;
            describe(
                Call::SearchEvents { query: query.clone(), limit },
                format!("“{query}”"),
                None,
                vec![field("Search for", query)],
            )
        }
        "mark_done" | "pin" | "mark_read" | "move_threads" | "trash_threads" => {
            let ids = ids_arg(args, "thread_ids")?;
            let mut threads = Vec::new();
            for id in &ids {
                threads.push(allowed_thread(ctx, *id).await?);
            }
            let flag = |key: &str| bool_arg(args, key).map(|v| v.unwrap_or(true));
            let mut fields = Vec::new();
            let action = match tool.id {
                "mark_done" => {
                    if bool_arg(args, "inbox")?.unwrap_or(false) { MailAction::MoveToInbox } else { MailAction::Done }
                }
                "pin" => {
                    if flag("pinned")? { MailAction::Pin } else { MailAction::Unpin }
                }
                "mark_read" => {
                    if flag("read")? { MailAction::MarkRead } else { MailAction::MarkUnread }
                }
                "trash_threads" => MailAction::Trash,
                _ => {
                    let fid = int_arg(args, "folder_id")?.ok_or_else(|| Error::Invalid("folder_id is required.".into()))?;
                    let folder = ctx
                        .core
                        .folders()
                        .await?
                        .into_iter()
                        .find(|f| f.id == fid && f.selectable)
                        .ok_or_else(|| Error::Invalid(format!("No folder {fid}; see list_folders.")))?;
                    if threads.iter().any(|(t, _)| t.account_id != folder.account_id) {
                        return Err(Error::Invalid("The folder must belong to the same account as each conversation.".into()));
                    }
                    fields.push(field("To folder", folder.path));
                    MailAction::Move { folder_id: fid }
                }
            };
            let subjects: Vec<String> = threads.iter().map(|(t, _)| subject_or_none(&t.subject)).collect();
            let shown = subjects.iter().take(5).cloned().collect::<Vec<_>>().join("\n");
            let more = subjects.len().saturating_sub(5);
            let list = if more > 0 { format!("{shown}\n+{more} more") } else { shown };
            fields.insert(0, field(if ids.len() == 1 { "Conversation" } else { "Conversations" }, list));
            let mut emails: Vec<String> = threads.iter().map(|(_, e)| e.clone()).collect();
            emails.dedup();
            let account = (emails.len() == 1).then(|| emails[0].clone());
            let summary = if ids.len() == 1 { subjects[0].clone() } else { format!("{} conversations", ids.len()) };
            describe(Call::Action { ids, action }, summary, account, fields)
        }
        "create_draft" | "send_message" => {
            let message = outgoing(ctx, args, account_arg).await?;
            let from = ctx.email(&message.account_id);
            let mut fields = vec![field("From", from.clone()), field("To", addresses(&message.to))];
            if !message.cc.is_empty() {
                fields.push(field("Cc", addresses(&message.cc)));
            }
            if !message.bcc.is_empty() {
                fields.push(field("Bcc", addresses(&message.bcc)));
            }
            fields.push(field("Subject", subject_or_none(&message.subject)));
            let summary = format!("to {} · {}", addresses(&message.to), subject_or_none(&message.subject));
            let preview = Some(message.text.clone());
            let call = if tool.id == "create_draft" { Call::Draft(message) } else { Call::Send(message) };
            Prepared { call, summary, account: Some(from), fields, preview }
        }
        other => return Err(Error::Invalid(format!("Unknown tool {other}."))),
    })
}

async fn allowed_thread(ctx: &Ctx, id: i64) -> Result<(ThreadSummary, String)> {
    let not_found = || Error::Invalid(format!("No conversation {id}."));
    let detail = ctx.core.thread(id, None).await.map_err(|_| not_found())?;
    if !ctx.allowed(&detail.thread.account_id) {
        return Err(not_found());
    }
    let email = ctx.email(&detail.thread.account_id);
    Ok((detail.thread, email))
}

/// The message a compose tool describes, with its account chosen.
async fn outgoing(ctx: &Ctx, args: &Value, account_arg: Option<String>) -> Result<OutgoingMessage> {
    let body = args.get("body").and_then(Value::as_str).unwrap_or("").replace("\r\n", "\n");
    if body.trim().is_empty() {
        return Err(Error::Invalid("body is required.".into()));
    }
    let mut to = addr_arg(args, "to")?;
    let cc = addr_arg(args, "cc")?;
    let bcc = addr_arg(args, "bcc")?;
    let mut subject = str_arg(args, "subject");
    let reply_to = int_arg(args, "reply_to_message_id")?;
    let mut account_id = account_arg;

    if let Some(mid) = reply_to {
        let mode = if bool_arg(args, "reply_all")?.unwrap_or(false) { ReplyMode::ReplyAll } else { ReplyMode::Reply };
        let seed = ctx
            .core
            .compose_seed(mid, mode)
            .await
            .map_err(|e| Error::Invalid(format!("Cannot reply to message {mid}: {e}")))?;
        if !ctx.allowed(&seed.account_id) {
            return Err(Error::Invalid(format!("No message {mid}.")));
        }
        account_id.get_or_insert(seed.account_id);
        if to.is_empty() {
            to = seed.to;
        }
        subject.get_or_insert(seed.subject);
    }
    let account_id = match account_id {
        Some(a) => a,
        None if ctx.accounts.len() == 1 => ctx.accounts[0].id.clone(),
        None => return Err(Error::Invalid(format!("Pass account: one of {}.", ctx.account_list()))),
    };
    if to.is_empty() && cc.is_empty() && bcc.is_empty() {
        return Err(Error::Invalid("Add at least one recipient in to.".into()));
    }
    Ok(OutgoingMessage {
        account_id,
        to,
        cc,
        bcc,
        subject: subject.unwrap_or_default(),
        html: text_to_compose_html(&body),
        text: body,
        reply_to_message: reply_to,
        forward_of: None,
        include_quote: reply_to.is_some(),
        attachments: Vec::new(),
        draft_id: None,
    })
}

// ---------------------------------------------------------------------------------------------
// Running a call

pub struct Output {
    pub value: Value,
    /// Replaces the prepared summary in the activity log, once the result is known.
    pub note: Option<String>,
}

pub async fn run(ctx: &Ctx, prepared: Prepared) -> Result<Output> {
    let core = &ctx.core;
    match prepared.call {
        Call::ListThreads { mailbox, account, offset, limit, label } => {
            let (threads, has_more) = collect_threads(ctx, mailbox, account.as_deref(), offset, limit).await?;
            let note = format!("{label}, {}", count(threads.len(), "conversation"));
            let list: Vec<Value> = threads.iter().map(|t| thread_json(ctx, t)).collect();
            Ok(Output { value: json!({"threads": list, "has_more": has_more}), note: Some(note) })
        }
        Call::SearchMail { query, account, server, limit } => {
            if server {
                let targets: Vec<String> = match &account {
                    Some(a) => vec![a.clone()],
                    None => ctx.accounts.iter().map(|a| a.id.clone()).collect(),
                };
                for a in targets {
                    if let Err(e) = core.search_server(&query, Some(a), SearchScope::All).await {
                        tracing::debug!("MCP server search failed: {e}");
                    }
                }
            }
            let mailbox = Mailbox::Search { query: query.clone(), account_id: account.clone(), scope: SearchScope::All };
            let (threads, has_more) = collect_threads(ctx, mailbox, account.as_deref(), 0, limit).await?;
            let note = format!("“{query}”, {}", count(threads.len(), "result"));
            let list: Vec<Value> = threads.iter().map(|t| thread_json(ctx, t)).collect();
            Ok(Output { value: json!({"threads": list, "has_more": has_more}), note: Some(note) })
        }
        Call::GetThread { id } => {
            let detail = core.thread(id, None).await?;
            let total = detail.messages.len();
            let mut messages = Vec::new();
            for (i, m) in detail.messages.iter().enumerate() {
                let mut v = json!({
                    "id": m.id,
                    "from": m.from.as_ref().map(address).unwrap_or_default(),
                    "to": addresses(&m.to),
                    "date": local_time(m.date),
                    "unread": !m.seen,
                });
                if !m.cc.is_empty() {
                    v["cc"] = json!(addresses(&m.cc));
                }
                if m.draft {
                    v["draft"] = json!(true);
                }
                if i + FULL_MESSAGES >= total {
                    match core.message_body(m.id, false).await {
                        Ok(body) => {
                            v["text"] = json!(cap(&strip_quoted(body.text.as_deref().unwrap_or("")), MAX_MESSAGE_CHARS));
                            let files: Vec<&str> =
                                body.attachments.iter().filter(|a| !a.inline).map(|a| a.filename.as_str()).collect();
                            if !files.is_empty() {
                                v["attachments"] = json!(files);
                            }
                        }
                        Err(e) => {
                            v["snippet"] = json!(m.snippet);
                            v["text_error"] = json!(e.to_string());
                        }
                    }
                } else {
                    v["snippet"] = json!(m.snippet);
                }
                messages.push(v);
            }
            let t = &detail.thread;
            Ok(Output {
                value: json!({
                    "id": t.id,
                    "account": ctx.email(&t.account_id),
                    "subject": t.subject,
                    "pinned": t.flagged,
                    "messages": messages,
                }),
                note: None,
            })
        }
        Call::ListFolders { account } => {
            let folders: Vec<Value> = core
                .folders()
                .await?
                .into_iter()
                .filter(|f| f.selectable && ctx.allowed(&f.account_id))
                .filter(|f| account.as_ref().is_none_or(|a| *a == f.account_id))
                .map(|f| {
                    json!({
                        "id": f.id,
                        "account": ctx.email(&f.account_id),
                        "path": f.path,
                        "role": f.role.map(|r| r.as_str()),
                        "unread": f.unread,
                        "total": f.total,
                    })
                })
                .collect();
            let note = count(folders.len(), "folder");
            Ok(Output { value: json!({"folders": folders}), note: Some(note) })
        }
        Call::ListEvents { start, end } => {
            let events = core.events_between(&start, &end).await?;
            let list = events_json(ctx, events, MAX_LIMIT as usize * 3).await?;
            let note = format!("{start} – {end}, {}", count(list.len(), "event"));
            Ok(Output { value: json!({"events": list}), note: Some(note) })
        }
        Call::SearchEvents { query, limit } => {
            let events = core.search_events(&query).await?;
            let list = events_json(ctx, events, limit as usize).await?;
            let note = format!("“{query}”, {}", count(list.len(), "result"));
            Ok(Output { value: json!({"events": list}), note: Some(note) })
        }
        Call::Action { ids, action } => {
            let r = core.thread_action(ids, action, None).await?;
            Ok(Output { value: json!({"affected": r.affected}), note: None })
        }
        Call::Draft(message) => {
            let draft = core.save_draft(None, message).await?;
            Ok(Output {
                value: json!({"draft_id": draft.id, "saved": "In Snail's Drafts. The user reviews and sends it from there."}),
                note: None,
            })
        }
        Call::Send(message) => {
            core.send_message(message).await?;
            Ok(Output { value: json!({"sent": true}), note: None })
        }
    }
}

/// Up to `limit` conversations of shared accounts (and of `account`, if given), skipping `offset`.
async fn collect_threads(
    ctx: &Ctx,
    mailbox: Mailbox,
    account: Option<&str>,
    offset: i64,
    limit: i64,
) -> Result<(Vec<ThreadSummary>, bool)> {
    const PAGE: i64 = 100;
    let mut out = Vec::new();
    let mut skipped = 0;
    let mut at = 0;
    loop {
        let page = ctx.core.threads(mailbox.clone(), at, PAGE).await?;
        for t in page.threads {
            if !ctx.allowed(&t.account_id) || account.is_some_and(|a| a != t.account_id) {
                continue;
            }
            if skipped < offset {
                skipped += 1;
                continue;
            }
            if out.len() as i64 == limit {
                return Ok((out, true));
            }
            out.push(t);
        }
        if !page.has_more || at >= 50 * PAGE {
            return Ok((out, page.has_more));
        }
        at += PAGE;
    }
}

async fn events_json(ctx: &Ctx, events: Vec<EventInstance>, limit: usize) -> Result<Vec<Value>> {
    let calendars: HashMap<String, (String, String)> = ctx
        .core
        .calendars()
        .await?
        .into_iter()
        .map(|c| (c.id, (c.account_id, c.name)))
        .collect();
    Ok(events
        .into_iter()
        .filter(|e| e.status != "cancelled")
        .filter_map(|e| {
            let (account, name) = calendars.get(&e.calendar_id)?;
            ctx.allowed(account).then(|| (e, name.clone()))
        })
        .take(limit)
        .map(|(e, calendar)| {
            let when = |s: &str| if e.all_day { s.to_string() } else { local_instant(s) };
            let mut v = json!({
                "event_id": e.event_id,
                "calendar_id": e.calendar_id,
                "calendar": calendar,
                "title": if e.title.is_empty() { "(No title)".to_string() } else { e.title.clone() },
                "start": when(&e.start),
                "end": when(&e.end),
                "all_day": e.all_day,
            });
            if let Some(l) = e.location.as_deref().filter(|l| !l.is_empty()) {
                v["location"] = json!(l);
            }
            if let Some(r) = &e.self_response {
                v["my_response"] = json!(r);
            }
            if e.attendee_count > 0 {
                v["attendees"] = json!(e.attendee_count);
            }
            if let Some(u) = &e.conference_url {
                v["video_call"] = json!(u);
            }
            if e.status == "tentative" {
                v["status"] = json!("tentative");
            }
            v
        })
        .collect())
}

fn thread_json(ctx: &Ctx, t: &ThreadSummary) -> Value {
    json!({
        "id": t.id,
        "account": ctx.email(&t.account_id),
        "subject": t.subject,
        "from": senders(&t.participants),
        "date": local_time(t.last_date),
        "messages": t.message_count,
        "unread": t.unread_count > 0,
        "pinned": t.flagged,
        "attachments": t.has_attachments,
        "snippet": t.snippet,
    })
}

// ---------------------------------------------------------------------------------------------
// Helpers

fn str_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

fn int_arg(args: &Value, key: &str) -> Result<Option<i64>> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
            .map(Some)
            .ok_or_else(|| Error::Invalid(format!("{key} must be a whole number."))),
    }
}

fn bool_arg(args: &Value, key: &str) -> Result<Option<bool>> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(Value::String(s)) if s == "true" || s == "false" => Ok(Some(s == "true")),
        Some(_) => Err(Error::Invalid(format!("{key} must be true or false."))),
    }
}

fn limit_arg(args: &Value, default: i64) -> Result<i64> {
    Ok(int_arg(args, "limit")?.unwrap_or(default).clamp(1, MAX_LIMIT))
}

fn ids_arg(args: &Value, key: &str) -> Result<Vec<i64>> {
    let bad = || Error::Invalid(format!("{key} must be a list of conversation ids."));
    let mut ids: Vec<i64> = match args.get(key) {
        Some(Value::Array(a)) => a.iter().map(|v| v.as_i64().ok_or_else(bad)).collect::<Result<_>>()?,
        Some(v) => vec![v.as_i64().ok_or_else(bad)?],
        None => return Err(bad()),
    };
    ids.dedup();
    if ids.is_empty() || ids.len() > MAX_IDS {
        return Err(Error::Invalid(format!("Give 1 to {MAX_IDS} ids in {key}.")));
    }
    Ok(ids)
}

/// Addresses given as a list or one comma-separated string, "Name <a@b>" or "a@b".
fn addr_arg(args: &Value, key: &str) -> Result<Vec<Address>> {
    let items: Vec<String> = match args.get(key) {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::String(s)) => s.split(',').map(str::to_string).collect(),
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        Some(_) => return Err(Error::Invalid(format!("{key} must be a list of addresses."))),
    };
    items.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).map(parse_address).collect()
}

pub fn parse_address(s: &str) -> Result<Address> {
    let (name, email) = match (s.rfind('<'), s.rfind('>')) {
        (Some(l), Some(r)) if l < r => {
            let name = s[..l].trim().trim_matches('"').trim();
            (Some(name).filter(|n| !n.is_empty()).map(str::to_string), s[l + 1..r].trim())
        }
        _ => (None, s.trim()),
    };
    let valid = email.split_once('@').is_some_and(|(u, d)| !u.is_empty() && d.contains('.'))
        && !email.contains(char::is_whitespace);
    if !valid {
        return Err(Error::Invalid(format!("'{s}' is not an email address.")));
    }
    Ok(Address { name, email: email.to_string() })
}

fn address(a: &Address) -> String {
    match a.name.as_deref().filter(|n| !n.is_empty()) {
        Some(n) => format!("{n} <{}>", a.email),
        None => a.email.clone(),
    }
}

fn addresses(list: &[Address]) -> String {
    list.iter().map(address).collect::<Vec<_>>().join(", ")
}

fn senders(list: &[Address]) -> String {
    list.iter()
        .map(|a| a.name.clone().filter(|n| !n.is_empty()).unwrap_or_else(|| a.email.clone()))
        .collect::<Vec<_>>()
        .join(", ")
}

fn subject_or_none(s: &str) -> String {
    if s.trim().is_empty() { "(no subject)".into() } else { s.trim().to_string() }
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

fn count(n: usize, what: &str) -> String {
    if n == 1 { format!("1 {what}") } else { format!("{n} {what}s") }
}

/// Unix seconds as local time with its UTC offset: "2026-12-21 14:02 +01:00".
fn local_time(ts: i64) -> String {
    jiff::Timestamp::from_second(ts)
        .map(|t| t.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%Y-%m-%d %H:%M %:z").to_string())
        .unwrap_or_default()
}

fn local_instant(s: &str) -> String {
    s.parse::<jiff::Timestamp>()
        .map(|t| t.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%Y-%m-%d %H:%M %:z").to_string())
        .unwrap_or_else(|_| s.to_string())
}

/// A message's own text: quoted lines and the quoted original below "On … wrote:" removed.
pub fn strip_quoted(text: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for line in text.lines() {
        let l = line.trim();
        if l.starts_with('>') {
            continue;
        }
        let starts_quote = (l.starts_with("On ") && l.ends_with("wrote:"))
            || l.starts_with("-----Original Message-----")
            || l.starts_with("---------- Forwarded message")
            || l == "________________________________";
        if starts_quote {
            break;
        }
        if l.is_empty() && out.last().is_some_and(|p| p.trim().is_empty()) {
            continue;
        }
        out.push(line.trim_end());
    }
    out.join("\n").trim().to_string()
}

fn cap(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}… [cut]", &s[..i]),
        None => s.to_string(),
    }
}

/// Plain text → the composer's HTML: one paragraph per blank-line-separated block.
fn text_to_compose_html(text: &str) -> String {
    text.split("\n\n")
        .filter(|p| !p.trim().is_empty())
        .map(|p| format!("<p>{}</p>", p.lines().map(mime::escape_html).collect::<Vec<_>>().join("<br>")))
        .collect()
}
