// Mirrors crates/snail-core/src/models.rs and events.rs. Keep the two in step.

// ---------------------------------------------------------------------------------------------
// Accounts

export type AccountKind = "google" | "imap";
export type AccountStatus = "ok" | "syncing" | "needsAuth" | "error";
export type Security = "tls" | "starttls" | "none";

export interface ServerSettings {
  host: string;
  port: number;
  security: Security;
  username: string;
}

export interface Account {
  id: string;
  kind: AccountKind;
  email: string;
  name: string;
  color: string;
  position: number;
  status: AccountStatus;
  statusMessage: string | null;
  notifyMail: boolean;
  calendarEnabled: boolean;
  signature: string;
  imap: ServerSettings | null;
  smtp: ServerSettings | null;
  lastSyncAt: number | null;
  /** Keep every message on this Mac, not only the newest of each folder. */
  fullSync: boolean;
  /** How far downloading all mail has got; null when fullSync is off. */
  mailProgress: MailProgress | null;
}

export interface MailProgress {
  /** Folder entries listed locally out of what the server reported (Inbox and All Mail both count). */
  listed: number;
  total: number;
  /** Messages whose text is not downloaded yet. */
  bodiesPending: number;
}

export interface AccountPatch {
  name?: string;
  color?: string;
  signature?: string;
  notifyMail?: boolean;
  calendarEnabled?: boolean;
  fullSync?: boolean;
  position?: number;
}

export interface ImapAccountInput {
  email: string;
  name: string;
  imap: ServerSettings;
  smtp: ServerSettings;
  password: string;
  smtpPassword: string | null;
}

export interface ServerGuess {
  imap: ServerSettings;
  smtp: ServerSettings;
  source: string;
  googleHosted: boolean;
}

export interface ConnectionTest {
  imapOk: boolean;
  imapError: string | null;
  smtpOk: boolean;
  smtpError: string | null;
}

export interface GoogleClientInfo {
  id: string;
  clientId: string;
  hasSecret: boolean;
  label: string;
}

// ---------------------------------------------------------------------------------------------
// Mail

export type FolderRole =
  | "inbox"
  | "sent"
  | "drafts"
  | "archive"
  | "all"
  | "trash"
  | "junk"
  | "flagged"
  | "important";

export interface Folder {
  id: number;
  accountId: string;
  path: string;
  name: string;
  depth: number;
  role: FolderRole | null;
  unread: number;
  total: number;
  selectable: boolean;
}

export type Mailbox =
  | { kind: "unified"; role: FolderRole }
  | { kind: "accountRole"; accountId: string; role: FolderRole }
  | { kind: "folder"; folderId: number }
  | { kind: "pins" }
  | { kind: "search"; query: string; accountId: string | null; scope: SearchScope }
  /** Another mailbox narrowed to conversations with a message from one address. */
  | { kind: "sender"; email: string; name: string | null; within: Mailbox };

/** Where a search looks: the sender, the sender or subject, or the whole message. */
export type SearchScope = "sender" | "senderSubject" | "all";

export interface Address {
  name: string | null;
  email: string;
}

export interface ThreadSummary {
  id: number;
  accountId: string;
  subject: string;
  snippet: string;
  participants: Address[];
  lastDate: number;
  messageCount: number;
  unreadCount: number;
  flagged: boolean;
  hasAttachments: boolean;
}

export interface ThreadPage {
  threads: ThreadSummary[];
  hasMore: boolean;
}

export interface MessageView {
  id: number;
  accountId: string;
  threadId: number;
  from: Address | null;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
  subject: string;
  date: number;
  snippet: string;
  seen: boolean;
  flagged: boolean;
  draft: boolean;
  hasAttachments: boolean;
  roles: FolderRole[];
  messageId: string | null;
  /** The sender offers a way to unsubscribe (a List-Unsubscribe header). */
  canUnsubscribe: boolean;
  /** The user has unsubscribed from this sender. */
  unsubscribed: boolean;
}

/** How unsubscribing from a sender works, for the confirm dialog. */
export interface UnsubscribeInfo {
  kind: "oneClick" | "mailto" | "web";
  /** The sender's name for the list. */
  list: string;
  /** The host a request or page goes to, or the address an email goes to. */
  target: string;
  /** The user's address the message came to. */
  accountEmail: string;
}

export interface ThreadDetail {
  thread: ThreadSummary;
  messages: MessageView[];
}

export interface AttachmentInfo {
  index: number;
  filename: string;
  mimeType: string;
  size: number;
  inline: boolean;
}

export interface MessageBody {
  messageId: number;
  html: string | null;
  text: string | null;
  attachments: AttachmentInfo[];
  hasRemoteContent: boolean;
  remoteContentAllowed: boolean;
}

export type MailAction =
  | { kind: "markRead" }
  | { kind: "markUnread" }
  | { kind: "pin" }
  | { kind: "unpin" }
  | { kind: "done" }
  | { kind: "moveToInbox" }
  | { kind: "trash" }
  | { kind: "spam" }
  | { kind: "move"; folderId: number }
  | { kind: "delete" };

export interface ActionResult {
  undoToken: string | null;
  affected: number;
}

export interface OutgoingAttachment {
  filename: string;
  mimeType: string;
  path: string | null;
  dataBase64: string | null;
}

/** A person to suggest while typing a recipient, from the user's own mail. */
export interface AddressSuggestion {
  name: string | null;
  email: string;
  /** The user has written to this address. */
  sent: boolean;
  /** Unix seconds of the newest message with them. */
  lastDate: number;
}

export interface OutgoingMessage {
  accountId: string;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  html: string;
  text: string;
  replyToMessage: number | null;
  forwardOf: number | null;
  includeQuote: boolean;
  attachments: OutgoingAttachment[];
  draftId: string | null;
}

export interface Draft {
  id: string;
  message: OutgoingMessage;
  updatedAt: number;
}

export interface ComposeSeed {
  accountId: string;
  to: Address[];
  cc: Address[];
  subject: string;
  quoteHtml: string;
  replyToMessage: number | null;
  forwardOf: number | null;
}

// ---------------------------------------------------------------------------------------------
// Calendar

export interface Reminder {
  method: string;
  minutes: number;
}

export interface CalendarInfo {
  id: string;
  accountId: string;
  remoteId: string;
  name: string;
  description: string | null;
  color: string;
  fgColor: string;
  accessRole: string;
  primary: boolean;
  visible: boolean;
  timeZone: string | null;
  defaultReminders: Reminder[];
}

export interface EventInstance {
  calendarId: string;
  eventId: string;
  recurringEventId: string | null;
  title: string;
  location: string | null;
  allDay: boolean;
  /** All-day: "YYYY-MM-DD". Timed: RFC 3339 UTC instant. */
  start: string;
  /** All-day: exclusive end date. Timed: RFC 3339 UTC instant. */
  end: string;
  color: string | null;
  status: string;
  selfResponse: string | null;
  attendeeCount: number;
  organizerSelf: boolean;
  conferenceUrl: string | null;
  htmlLink: string | null;
  eventType: string;
  transparent: boolean;
  canEdit: boolean;
}

export interface Attendee {
  email: string;
  name: string | null;
  response: string;
  organizer: boolean;
  isSelf: boolean;
  optional: boolean;
  resource: boolean;
}

export interface EventDetail {
  instance: EventInstance;
  description: string | null;
  organizer: Address | null;
  attendees: Attendee[];
  guestsCanModify: boolean;
  recurrence: string[];
  useDefaultReminders: boolean;
  reminders: Reminder[];
  colorId: string | null;
  visibility: string | null;
  timeZone: string | null;
}

export interface EventInput {
  calendarId: string;
  title: string;
  description: string | null;
  location: string | null;
  allDay: boolean;
  start: string;
  end: string;
  timeZone: string | null;
  recurrence: string[];
  attendees: string[];
  useDefaultReminders: boolean;
  reminders: Reminder[];
  colorId: string | null;
  addConference: boolean;
  transparent: boolean;
}

export type EditScope = "this" | "all";
export type RsvpResponse = "accepted" | "declined" | "tentative";

export interface ColorOption {
  id: string;
  background: string;
  foreground: string;
}

// ---------------------------------------------------------------------------------------------
// App

export interface AppSettings {
  pollMinutes: number;
  notifyMail: boolean;
  notifyEvents: boolean;
  /** "default" (the macOS default), "none", or a macOS system sound name such as "Glass". */
  mailSound: string;
  eventSound: string;
  remoteImages: "never" | "always";
  weekStart: 0 | 1;
  calendarView: string;
  showDeclined: boolean;
  dimPastEvents: boolean;
  /** Show the logo a sender's domain publishes in place of initials. */
  senderLogos: boolean;
  /** Seconds a sent message waits, and can be undone, before it leaves: 0, 5, 10 or 20. */
  undoSendSeconds: number;
  /** Show the next meeting's countdown ("Standup · 12 min") next to the menu bar icon. */
  menuBarCountdown: boolean;
}

export interface SenderLogo {
  /** A data: URL. */
  dataUrl: string;
  /** A square that fills the avatar; otherwise an icon shown smaller, on white. */
  fullBleed: boolean;
}

export interface SyncStatus {
  accountId: string;
  status: AccountStatus;
  message: string | null;
  syncing: boolean;
}

export interface ChangeSet {
  mail: boolean;
  folders: boolean;
  calendar: boolean;
  accounts: boolean;
  /** New sender logos were downloaded. */
  logos: boolean;
}

export interface NewMailItem {
  accountId: string;
  accountEmail: string;
  threadId: number;
  messageId: number;
  fromName: string | null;
  fromEmail: string | null;
  subject: string;
  snippet: string;
}

export interface ReminderAlert {
  calendarId: string;
  eventId: string;
  calendarName: string;
  title: string;
  allDay: boolean;
  start: string;
  location: string | null;
  conferenceUrl: string | null;
  minutesBefore: number;
}

export type CoreEvent =
  | { type: "changed"; payload: ChangeSet }
  | { type: "syncStatus"; payload: SyncStatus }
  | { type: "newMail"; payload: NewMailItem[] }
  | { type: "reminder"; payload: ReminderAlert }
  | { type: "unreadCount"; payload: number };

export type OpenTarget =
  | { kind: "thread"; accountId: string; threadId: number }
  | { kind: "inbox" }
  | { kind: "event"; calendarId: string; eventId: string; start: string }
  | { kind: "test"; id: number }
  | { kind: "mcp" };

export interface PlatformInfo {
  version: string;
  dev: boolean;
  dataDir: string;
  secretStore: string;
  os: string;
}

export interface KeychainCheck {
  ok: boolean;
  foundPrevious: boolean;
  previousWrittenAt: string | null;
  error: string | null;
}

export interface CoreError {
  kind: string;
  message: string;
}

// ---------------------------------------------------------------------------------------------
// MCP server

export type McpLevel = "off" | "ask" | "allow";

export interface McpTool {
  id: string;
  group: string;
  name: string;
  description: string;
  defaultLevel: McpLevel;
}

export interface McpSettings {
  enabled: boolean;
  /** Account ids apps must not see. */
  hiddenAccounts: string[];
  levels: Record<string, McpLevel>;
}

export interface McpClient {
  id: number;
  name: string;
  version: string | null;
  connectedAt: number;
  lastCallAt: number | null;
}

export interface McpStatus {
  running: boolean;
  error: string | null;
  socketPath: string;
  clients: McpClient[];
  /** What an MCP client runs to connect: the app's binary and its arguments. */
  command: string;
  args: string[];
}

export type McpResult = "allowed" | "askedAllowed" | "denied" | "blocked" | "failed";

export interface McpActivity {
  id: number;
  at: number;
  client: string;
  tool: string;
  summary: string;
  result: McpResult;
}

export interface McpAsk {
  id: string;
  client: string;
  tool: string;
  toolName: string;
  title: string;
  account: string | null;
  fields: { label: string; value: string }[];
  preview: string | null;
}

export type McpDecision = "allow" | "always" | "deny";
