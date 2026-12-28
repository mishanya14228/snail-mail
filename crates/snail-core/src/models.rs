//! Types exchanged with the frontend. Field names are camelCase on the wire; keep
//! `src/lib/types.ts` in step with this file.

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------------------------
// Accounts

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccountKind {
    Google,
    Imap,
}

impl AccountKind {
    pub fn as_str(self) -> &'static str {
        match self {
            AccountKind::Google => "google",
            AccountKind::Imap => "imap",
        }
    }
    pub fn parse(s: &str) -> Self {
        if s == "google" { AccountKind::Google } else { AccountKind::Imap }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccountStatus {
    Ok,
    Syncing,
    NeedsAuth,
    Error,
}

impl AccountStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            AccountStatus::Ok => "ok",
            AccountStatus::Syncing => "syncing",
            AccountStatus::NeedsAuth => "needsAuth",
            AccountStatus::Error => "error",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "syncing" => AccountStatus::Syncing,
            "needsAuth" => AccountStatus::NeedsAuth,
            "error" => AccountStatus::Error,
            _ => AccountStatus::Ok,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Security {
    /// Implicit TLS (IMAPS 993, SMTPS 465).
    Tls,
    /// Plain connection upgraded with STARTTLS (IMAP 143, SMTP 587).
    Starttls,
    /// No encryption. Only for local test servers.
    None,
}

impl Security {
    pub fn as_str(self) -> &'static str {
        match self {
            Security::Tls => "tls",
            Security::Starttls => "starttls",
            Security::None => "none",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "starttls" => Security::Starttls,
            "none" => Security::None,
            _ => Security::Tls,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerSettings {
    pub host: String,
    pub port: u16,
    pub security: Security,
    pub username: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub kind: AccountKind,
    pub email: String,
    /// Display name used in the From header.
    pub name: String,
    pub color: String,
    pub position: i64,
    pub status: AccountStatus,
    pub status_message: Option<String>,
    pub notify_mail: bool,
    pub calendar_enabled: bool,
    pub signature: String,
    pub imap: Option<ServerSettings>,
    pub smtp: Option<ServerSettings>,
    pub last_sync_at: Option<i64>,
    /// Download every message in the background, not only the newest of each folder.
    pub full_sync: bool,
    /// How far the full download has got; `None` when `full_sync` is off.
    pub mail_progress: Option<MailProgress>,
}

/// Progress of downloading all of an account's mail.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailProgress {
    /// Folder entries known locally, over what the server reported, across downloaded folders.
    /// A message in several folders (Inbox and All Mail) counts once per folder.
    pub listed: i64,
    pub total: i64,
    /// Messages whose text is not downloaded yet.
    pub bodies_pending: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPatch {
    pub name: Option<String>,
    pub color: Option<String>,
    pub signature: Option<String>,
    pub notify_mail: Option<bool>,
    pub calendar_enabled: Option<bool>,
    pub full_sync: Option<bool>,
    pub position: Option<i64>,
}

/// Everything needed to add a password-based IMAP/SMTP account.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapAccountInput {
    pub email: String,
    pub name: String,
    pub imap: ServerSettings,
    pub smtp: ServerSettings,
    pub password: String,
    /// Only when the SMTP password differs from the IMAP one.
    pub smtp_password: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerGuess {
    pub imap: ServerSettings,
    pub smtp: ServerSettings,
    /// Where the guess came from: "ispdb", "guess", or "google".
    pub source: String,
    /// The domain's mail is hosted by Google; suggest "Sign in with Google" instead.
    pub google_hosted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTest {
    pub imap_ok: bool,
    pub imap_error: Option<String>,
    pub smtp_ok: bool,
    pub smtp_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleClientInfo {
    pub id: String,
    pub client_id: String,
    pub has_secret: bool,
    pub label: String,
}

// ---------------------------------------------------------------------------------------------
// Mail

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FolderRole {
    Inbox,
    Sent,
    Drafts,
    Archive,
    /// Gmail "All Mail".
    All,
    Trash,
    Junk,
    /// Gmail "Starred" / generic \Flagged virtual folder. Not synced; pins come from flags.
    Flagged,
    /// Gmail "Important". Not synced.
    Important,
}

impl FolderRole {
    pub fn as_str(self) -> &'static str {
        match self {
            FolderRole::Inbox => "inbox",
            FolderRole::Sent => "sent",
            FolderRole::Drafts => "drafts",
            FolderRole::Archive => "archive",
            FolderRole::All => "all",
            FolderRole::Trash => "trash",
            FolderRole::Junk => "junk",
            FolderRole::Flagged => "flagged",
            FolderRole::Important => "important",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "inbox" => FolderRole::Inbox,
            "sent" => FolderRole::Sent,
            "drafts" => FolderRole::Drafts,
            "archive" => FolderRole::Archive,
            "all" => FolderRole::All,
            "trash" => FolderRole::Trash,
            "junk" => FolderRole::Junk,
            "flagged" => FolderRole::Flagged,
            "important" => FolderRole::Important,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: i64,
    pub account_id: String,
    /// Full IMAP path, e.g. "[Gmail]/Sent Mail" or "Work/Clients".
    pub path: String,
    /// Last path segment, for display.
    pub name: String,
    pub depth: i64,
    pub role: Option<FolderRole>,
    pub unread: i64,
    pub total: i64,
    pub selectable: bool,
}

/// Which list of threads to show.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Mailbox {
    /// The same role across all accounts (unified Inbox, Sent, ...). `role` is one of
    /// inbox, sent, drafts, archive, trash, junk.
    #[serde(rename_all = "camelCase")]
    Unified { role: FolderRole },
    /// One account's folder with this role.
    #[serde(rename_all = "camelCase")]
    AccountRole { account_id: String, role: FolderRole },
    #[serde(rename_all = "camelCase")]
    Folder { folder_id: i64 },
    /// Pinned (flagged) threads across all accounts.
    Pins,
    #[serde(rename_all = "camelCase")]
    Search {
        query: String,
        account_id: Option<String>,
        #[serde(default)]
        scope: SearchScope,
    },
    /// Another mailbox narrowed to conversations with a message from one address.
    #[serde(rename_all = "camelCase")]
    Sender {
        email: String,
        /// The sender's display name, for the UI only.
        #[serde(default)]
        name: Option<String>,
        within: Box<Mailbox>,
    },
}

impl Mailbox {
    /// The mailbox under any sender filter.
    pub fn base(&self) -> &Mailbox {
        match self {
            Mailbox::Sender { within, .. } => within.base(),
            m => m,
        }
    }

    /// Whether this view lists trashed and spam messages (Trash or Spam, filtered or not).
    pub fn shows_removed(&self) -> bool {
        matches!(
            self.base(),
            Mailbox::Unified { role: FolderRole::Trash | FolderRole::Junk }
                | Mailbox::AccountRole { role: FolderRole::Trash | FolderRole::Junk, .. }
        )
    }
}

/// Which parts of a message a search looks at.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SearchScope {
    /// The sender's name and address.
    Sender,
    /// Each word in the sender or the subject.
    SenderSubject,
    /// Sender, recipients, subject and body text.
    #[default]
    All,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Address {
    pub name: Option<String>,
    pub email: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    pub id: i64,
    pub account_id: String,
    pub subject: String,
    pub snippet: String,
    /// Senders in the thread, oldest first, de-duplicated.
    pub participants: Vec<Address>,
    /// Unix seconds of the newest message.
    pub last_date: i64,
    pub message_count: i64,
    pub unread_count: i64,
    pub flagged: bool,
    pub has_attachments: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadPage {
    pub threads: Vec<ThreadSummary>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    pub id: i64,
    pub account_id: String,
    pub thread_id: i64,
    pub from: Option<Address>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    pub reply_to: Vec<Address>,
    pub subject: String,
    pub date: i64,
    pub snippet: String,
    pub seen: bool,
    pub flagged: bool,
    pub draft: bool,
    pub has_attachments: bool,
    /// Roles of the folders this message is in (inbox, sent, trash, ...).
    pub roles: Vec<FolderRole>,
    /// The Message-ID header, without angle brackets.
    pub message_id: Option<String>,
    /// The sender offers a way to unsubscribe (a List-Unsubscribe header).
    #[serde(default)]
    pub can_unsubscribe: bool,
    /// The user has unsubscribed from this sender.
    #[serde(default)]
    pub unsubscribed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadDetail {
    pub thread: ThreadSummary,
    pub messages: Vec<MessageView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInfo {
    /// Position among the message's attachments; used to open or save it.
    pub index: usize,
    pub filename: String,
    pub mime_type: String,
    pub size: usize,
    pub inline: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageBody {
    pub message_id: i64,
    /// Complete sanitized HTML document for a sandboxed iframe, with its own CSP.
    pub html: Option<String>,
    pub text: Option<String>,
    pub attachments: Vec<AttachmentInfo>,
    /// The HTML references remote images that are currently blocked.
    pub has_remote_content: bool,
    /// Remote images were allowed for this render.
    pub remote_content_allowed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MailAction {
    MarkRead,
    MarkUnread,
    Pin,
    Unpin,
    /// Archive: remove from the inbox.
    Done,
    /// Move back to the inbox.
    MoveToInbox,
    Trash,
    Spam,
    #[serde(rename_all = "camelCase")]
    Move { folder_id: i64 },
    /// Permanently delete (from Trash or Spam).
    Delete,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    /// Present when the action can be undone for a few seconds.
    pub undo_token: Option<String>,
    pub affected: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingAttachment {
    pub filename: String,
    pub mime_type: String,
    /// Absolute path of a file chosen by the user.
    pub path: Option<String>,
    /// Or inline base64 data (forwarded attachments are resolved by the core instead).
    pub data_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingMessage {
    pub account_id: String,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    pub subject: String,
    /// The user's part of the message as HTML.
    pub html: String,
    /// The user's part as plain text.
    pub text: String,
    /// Local message id being replied to; sets In-Reply-To / References and quotes it.
    pub reply_to_message: Option<i64>,
    /// Local message id being forwarded; quotes it and attaches its attachments.
    pub forward_of: Option<i64>,
    /// Include the quoted original below the user's text.
    pub include_quote: bool,
    pub attachments: Vec<OutgoingAttachment>,
    /// Local draft to delete once sent.
    pub draft_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub id: String,
    pub message: OutgoingMessage,
    pub updated_at: i64,
}

/// A prefilled composer for reply / reply all / forward.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeSeed {
    pub account_id: String,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub subject: String,
    /// Sanitized HTML of the quoted original, shown read-only under the editor.
    pub quote_html: String,
    pub reply_to_message: Option<i64>,
    pub forward_of: Option<i64>,
}

// ---------------------------------------------------------------------------------------------
// Calendar

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarInfo {
    pub id: String,
    pub account_id: String,
    pub remote_id: String,
    pub name: String,
    pub description: Option<String>,
    pub color: String,
    pub fg_color: String,
    /// owner, writer, reader or freeBusyReader.
    pub access_role: String,
    pub primary: bool,
    pub visible: bool,
    pub time_zone: Option<String>,
    pub default_reminders: Vec<Reminder>,
}

impl CalendarInfo {
    pub fn writable(&self) -> bool {
        self.access_role == "owner" || self.access_role == "writer"
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    /// popup or email.
    pub method: String,
    pub minutes: i64,
}

/// One occurrence of an event, as drawn on the grid.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventInstance {
    pub calendar_id: String,
    pub event_id: String,
    pub recurring_event_id: Option<String>,
    pub title: String,
    pub location: Option<String>,
    pub all_day: bool,
    /// All-day: "YYYY-MM-DD". Timed: RFC 3339 instant in UTC.
    pub start: String,
    /// All-day: exclusive end date. Timed: RFC 3339 instant in UTC.
    pub end: String,
    /// Event-specific color overriding the calendar color.
    pub color: Option<String>,
    /// confirmed, tentative or cancelled.
    pub status: String,
    /// The user's RSVP: accepted, declined, tentative, needsAction; None when not invited.
    pub self_response: Option<String>,
    pub attendee_count: i64,
    pub organizer_self: bool,
    pub conference_url: Option<String>,
    pub html_link: Option<String>,
    /// default, focusTime, outOfOffice, workingLocation, birthday, fromGmail.
    pub event_type: String,
    pub transparent: bool,
    pub can_edit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attendee {
    pub email: String,
    pub name: Option<String>,
    pub response: String,
    pub organizer: bool,
    pub is_self: bool,
    pub optional: bool,
    pub resource: bool,
}

/// Full event details for the popover and editor, read live from Google.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventDetail {
    pub instance: EventInstance,
    pub description: Option<String>,
    pub organizer: Option<Address>,
    pub attendees: Vec<Attendee>,
    pub guests_can_modify: bool,
    /// RRULE/EXRULE/RDATE lines of the series (from the recurring master), if recurring.
    pub recurrence: Vec<String>,
    pub use_default_reminders: bool,
    pub reminders: Vec<Reminder>,
    pub color_id: Option<String>,
    pub visibility: Option<String>,
    pub time_zone: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EventInput {
    pub calendar_id: String,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub all_day: bool,
    /// All-day: "YYYY-MM-DD". Timed: RFC 3339 instant.
    pub start: String,
    /// All-day: exclusive end date. Timed: RFC 3339 instant.
    pub end: String,
    /// IANA zone for timed events (defaults to the system zone).
    pub time_zone: Option<String>,
    /// RRULE lines; empty for a single event.
    pub recurrence: Vec<String>,
    pub attendees: Vec<String>,
    pub use_default_reminders: bool,
    pub reminders: Vec<Reminder>,
    pub color_id: Option<String>,
    pub add_conference: bool,
    pub transparent: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditScope {
    /// Only this occurrence.
    This,
    /// The whole series.
    All,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorOption {
    pub id: String,
    pub background: String,
    pub foreground: String,
}

// ---------------------------------------------------------------------------------------------
// App

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub poll_minutes: u32,
    pub notify_mail: bool,
    pub notify_events: bool,
    /// Notification sounds: "default" (the macOS default), "none", or a macOS system sound
    /// such as "Glass" (see `/System/Library/Sounds`).
    pub mail_sound: String,
    pub event_sound: String,
    /// "never" or "always"; per-message "Load images" works regardless.
    pub remote_images: String,
    /// Start of week: 0 Sunday, 1 Monday.
    pub week_start: u8,
    pub calendar_view: String,
    pub show_declined: bool,
    pub dim_past_events: bool,
    /// Show the logo a sender's domain publishes in place of initials.
    pub sender_logos: bool,
    /// Seconds a sent message waits, and can be undone, before it leaves: 0, 5, 10 or 20.
    pub undo_send_seconds: u32,
    /// Show the next meeting's countdown ("Standup · 12 min") next to the menu bar icon.
    pub menu_bar_countdown: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            poll_minutes: 5,
            notify_mail: true,
            notify_events: true,
            mail_sound: "default".into(),
            event_sound: "default".into(),
            remote_images: "never".into(),
            week_start: 1,
            calendar_view: "week".into(),
            show_declined: true,
            dim_past_events: true,
            sender_logos: true,
            undo_send_seconds: 10,
            menu_bar_countdown: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub account_id: String,
    pub status: AccountStatus,
    pub message: Option<String>,
    pub syncing: bool,
}
