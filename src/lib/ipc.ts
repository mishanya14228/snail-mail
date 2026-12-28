// Typed wrappers over the Rust commands. Outside Tauri (plain browser, tests) every call is
// answered by the in-memory mock backend in ./mock.ts, so the UI can be developed and
// screenshot-tested without accounts.

import type {
  Account,
  AccountPatch,
  ActionResult,
  AppSettings,
  CalendarInfo,
  ColorOption,
  ComposeSeed,
  ConnectionTest,
  Draft,
  EditScope,
  EventDetail,
  EventInput,
  EventInstance,
  Folder,
  GoogleClientInfo,
  ImapAccountInput,
  KeychainCheck,
  MailAction,
  Mailbox,
  McpActivity,
  McpAsk,
  McpDecision,
  McpSettings,
  McpStatus,
  McpTool,
  MessageBody,
  OutgoingMessage,
  PlatformInfo,
  RsvpResponse,
  AddressSuggestion,
  UnsubscribeInfo,
  SearchScope,
  SenderLogo,
  ServerGuess,
  ThreadDetail,
  ThreadPage,
} from "./types";

/** Where a page goes, in CSS pixels of the main window. */
export interface PageBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

type Args = Record<string, unknown>;

let mockModule: Promise<typeof import("./mock")> | null = null;

export async function call<T>(cmd: string, args: Args = {}): Promise<T> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<T>(cmd, args);
  }
  mockModule ??= import("./mock");
  const mock = await mockModule;
  return mock.handle(cmd, args) as Promise<T>;
}

export const api = {
  platform: {
    info: () => call<PlatformInfo>("platform_info"),
    testNotification: (sound?: string) => call<number>("platform_test_notification", { sound }),
    testKeychain: () => call<KeychainCheck>("platform_test_keychain"),
    setBadge: (count: number) => call<void>("platform_set_badge", { count }),
  },

  accounts: {
    list: () => call<Account[]>("accounts_list"),
    update: (accountId: string, patch: AccountPatch) => call<Account>("account_update", { accountId, patch }),
    remove: (accountId: string) => call<void>("account_remove", { accountId }),
    reorder: (accountIds: string[]) => call<void>("account_reorder", { accountIds }),
    googleClient: () => call<GoogleClientInfo | null>("google_client_get"),
    setGoogleClient: (clientId: string, clientSecret: string | null) =>
      call<GoogleClientInfo>("google_client_set", { clientId, clientSecret }),
    /** Opens the browser for Google sign-in and resolves once the account is added. */
    addGoogle: () => call<Account>("account_add_google"),
    reauth: (accountId: string) => call<Account>("account_reauth", { accountId }),
    cancelAuth: () => call<void>("account_cancel_auth"),
    detectImap: (email: string) => call<ServerGuess>("imap_detect", { email }),
    testImap: (input: ImapAccountInput) => call<ConnectionTest>("imap_test", { input }),
    addImap: (input: ImapAccountInput) => call<Account>("account_add_imap", { input }),
  },

  mail: {
    folders: () => call<Folder[]>("mail_folders"),
    threads: (mailbox: Mailbox, offset: number, limit: number) =>
      call<ThreadPage>("mail_threads", { mailbox, offset, limit }),
    thread: (threadId: number, mailbox: Mailbox | null) => call<ThreadDetail>("mail_thread", { threadId, mailbox }),
    body: (messageId: number, allowRemote: boolean) => call<MessageBody>("mail_body", { messageId, allowRemote }),
    action: (threadIds: number[], action: MailAction, mailbox: Mailbox | null) =>
      call<ActionResult>("mail_action", { threadIds, action, mailbox }),
    messageAction: (messageIds: number[], action: MailAction) =>
      call<ActionResult>("mail_message_action", { messageIds, action }),
    undo: (token: string) => call<void>("mail_undo", { token }),
    loadOlder: (mailbox: Mailbox) => call<number>("mail_load_older", { mailbox }),
    openFolder: (folderId: number) => call<void>("mail_open_folder", { folderId }),
    searchServer: (query: string, accountId: string | null, scope: SearchScope) =>
      call<number>("mail_search_server", { query, accountId, scope }),
    composeSeed: (messageId: number, mode: "reply" | "replyAll" | "forward") =>
      call<ComposeSeed>("mail_compose_seed", { messageId, mode }),
    send: (message: OutgoingMessage) => call<void>("mail_send", { message }),
    suggestAddresses: (query: string, limit = 6) =>
      call<AddressSuggestion[]>("mail_suggest_addresses", { query, limit }),
    unsubscribeInfo: (messageId: number) => call<UnsubscribeInfo>("mail_unsubscribe_info", { messageId }),
    unsubscribe: (messageId: number) => call<void>("mail_unsubscribe", { messageId }),
    drafts: () => call<Draft[]>("mail_drafts"),
    saveDraft: (id: string | null, message: OutgoingMessage) => call<Draft>("mail_draft_save", { id, message }),
    deleteDraft: (id: string) => call<void>("mail_draft_delete", { id }),
    openAttachment: (messageId: number, index: number) => call<void>("mail_attachment_open", { messageId, index }),
    saveAttachment: (messageId: number, index: number, path: string) =>
      call<void>("mail_attachment_save", { messageId, index, path }),
    /** Saves the message's original source (.eml) to `path`. */
    senderLogo: (email: string) => call<SenderLogo | null>("mail_sender_logo", { email }),
    saveEml: (messageId: number, path: string) => call<void>("mail_save_eml", { messageId, path }),
    /** Saves each message into `dir` as `<name>.eml`; returns the paths written. */
    saveEmls: (items: { messageId: number; name: string }[], dir: string) =>
      call<string[]>("mail_save_emls", { items, dir }),
    revealInFinder: (path: string) => call<void>("reveal_in_finder", { path }),
    unreadCount: () => call<number>("mail_unread_count"),
  },

  calendar: {
    calendars: () => call<CalendarInfo[]>("cal_calendars"),
    setVisible: (calendarId: string, visible: boolean) => call<void>("cal_set_visible", { calendarId, visible }),
    setAccountVisible: (accountId: string, visible: boolean) =>
      call<void>("cal_set_account_visible", { accountId, visible }),
    /** Instances overlapping [start, end); ISO dates or instants. Loads the range if needed. */
    events: (start: string, end: string) => call<EventInstance[]>("cal_events", { start, end }),
    /** Synced events in visible calendars whose title contains `query`, any case, by start. */
    search: (query: string) => call<EventInstance[]>("cal_search", { query }),
    detail: (calendarId: string, eventId: string) => call<EventDetail>("cal_event_detail", { calendarId, eventId }),
    create: (input: EventInput) => call<EventInstance>("cal_event_create", { input }),
    update: (calendarId: string, eventId: string, input: EventInput, scope: EditScope) =>
      call<void>("cal_event_update", { calendarId, eventId, input, scope }),
    remove: (calendarId: string, eventId: string, scope: EditScope) =>
      call<void>("cal_event_delete", { calendarId, eventId, scope }),
    rsvp: (calendarId: string, eventId: string, response: RsvpResponse, scope: EditScope) =>
      call<void>("cal_rsvp", { calendarId, eventId, response, scope }),
    colors: () => call<ColorOption[]>("cal_colors"),
  },

  /** Pinned pages: native webviews laid over the content area (see src-tauri/src/commands/pages.rs). */
  pages: {
    show: (id: string, url: string, bounds: PageBounds) => call<void>("page_show", { id, url, bounds }),
    hideAll: () => call<void>("page_hide_all"),
    reload: (id: string) => call<void>("page_reload", { id }),
    back: (id: string) => call<void>("page_back", { id }),
    openInBrowser: (id: string, url: string) => call<void>("page_open_in_browser", { id, url }),
    close: (id: string) => call<void>("page_close", { id }),
  },

  mcp: {
    tools: () => call<McpTool[]>("mcp_tools"),
    settings: () => call<McpSettings>("mcp_settings_get"),
    /** Saves and applies: starts or stops the server. */
    saveSettings: (settings: McpSettings) => call<McpSettings>("mcp_settings_set", { settings }),
    status: () => call<McpStatus>("mcp_status"),
    activity: () => call<McpActivity[]>("mcp_activity"),
    clearActivity: () => call<void>("mcp_activity_clear"),
    /** Requests waiting for the user's answer. */
    asks: () => call<McpAsk[]>("mcp_asks"),
    answer: (id: string, decision: McpDecision) => call<boolean>("mcp_answer", { id, decision }),
  },

  app: {
    syncNow: () => call<void>("sync_now"),
    settings: () => call<AppSettings>("settings_get"),
    saveSettings: (settings: AppSettings) => call<void>("settings_set", { settings }),
  },
};

/** Turns any thrown value from `call` into a readable message. */
export function errorMessage(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

export function errorKind(e: unknown): string | null {
  if (e && typeof e === "object" && "kind" in e) return String((e as { kind: unknown }).kind);
  return null;
}
