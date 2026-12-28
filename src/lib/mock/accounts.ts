import type { Account, AppSettings, ConnectionTest, GoogleClientInfo, ImapAccountInput, ServerGuess } from "../types";
import type { Handlers } from "./types";

// Two sample accounts: a Google Workspace account (mail + calendars) and a plain IMAP one.
export const mockAccounts: Account[] = [
  {
    id: "acc-work",
    kind: "google",
    email: "alex@northwind.dev",
    name: "Alex Morgan",
    color: "#1a73e8",
    position: 0,
    status: "ok",
    statusMessage: null,
    notifyMail: true,
    calendarEnabled: true,
    signature: "Alex Morgan\nNorthwind",
    imap: { host: "imap.gmail.com", port: 993, security: "tls", username: "alex@northwind.dev" },
    smtp: { host: "smtp.gmail.com", port: 465, security: "tls", username: "alex@northwind.dev" },
    lastSyncAt: Math.floor(Date.now() / 1000) - 60,
    fullSync: true,
    mailProgress: { listed: 24180, total: 24180, bodiesPending: 0 },
  },
  {
    id: "acc-personal",
    kind: "imap",
    email: "alex.morgan@fastmail.example",
    name: "Alex Morgan",
    color: "#e8710a",
    position: 1,
    status: "ok",
    statusMessage: null,
    notifyMail: true,
    calendarEnabled: false,
    signature: "",
    imap: { host: "imap.fastmail.example", port: 993, security: "tls", username: "alex.morgan@fastmail.example" },
    smtp: { host: "smtp.fastmail.example", port: 465, security: "tls", username: "alex.morgan@fastmail.example" },
    lastSyncAt: Math.floor(Date.now() / 1000) - 120,
    fullSync: false,
    mailProgress: null,
  },
];

/** Same rotation as the backend (crates/snail-core/src/accounts.rs). */
const ACCOUNT_COLORS = ["#1a73e8", "#e8710a", "#188038", "#a142f4", "#d93025", "#12b5cb", "#e52592", "#f9ab00"];

let settings: AppSettings = {
  pollMinutes: 5,
  notifyMail: true,
  notifyEvents: true,
  mailSound: "default",
  eventSound: "default",
  remoteImages: "never",
  weekStart: 1,
  calendarView: "week",
  showDeclined: true,
  dimPastEvents: true,
  senderLogos: true,
  undoSendSeconds: 10,
  menuBarCountdown: true,
};

let googleClient: GoogleClientInfo | null = null;

/** The Google sign-in waiting for its (simulated) browser round trip. */
let pendingAuth: { cancel: () => void } | null = null;

const SIGN_IN_MS = 1500;

function sorted(): Account[] {
  return [...mockAccounts].sort((a, b) => a.position - b.position);
}

function nextPositionAndColor() {
  const count = mockAccounts.length;
  return { position: count, color: ACCOUNT_COLORS[count % ACCOUNT_COLORS.length] };
}

/** Resolves after the simulated browser sign-in, or rejects as cancelled. */
function browserSignIn(): Promise<void> {
  pendingAuth?.cancel();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingAuth = null;
      resolve();
    }, SIGN_IN_MS);
    pendingAuth = {
      cancel: () => {
        clearTimeout(timer);
        pendingAuth = null;
        reject({ kind: "cancelled", message: "cancelled" });
      },
    };
  });
}

function nowSecs() {
  return Math.floor(Date.now() / 1000);
}

function testConnection(input: ImapAccountInput): ConnectionTest {
  const fail = (host: string, password: string): string | null => {
    if (!host.trim()) return "Enter the server name";
    if (/nowhere|invalid/.test(host)) return `Could not connect to ${host}: no such host`;
    if (password === "wrong") return "Authentication failed: invalid user name or password";
    return null;
  };
  const imapError = fail(input.imap.host, input.password);
  const smtpError = fail(input.smtp.host, input.smtpPassword ?? input.password);
  return { imapOk: !imapError, imapError, smtpOk: !smtpError, smtpError };
}

export const accountHandlers: Handlers = {
  accounts_list: () => sorted(),
  account_update: ({ accountId, patch }) => {
    const a = mockAccounts.find((x) => x.id === accountId);
    if (!a) throw { kind: "notFound", message: "account not found" };
    for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
      if (v !== undefined && v !== null) (a as unknown as Record<string, unknown>)[k] = v;
    }
    if (a.fullSync && !a.mailProgress) a.mailProgress = { listed: 0, total: 0, bodiesPending: 0 };
    if (!a.fullSync) a.mailProgress = null;
    return a;
  },
  account_remove: ({ accountId }) => {
    const i = mockAccounts.findIndex((x) => x.id === accountId);
    if (i >= 0) mockAccounts.splice(i, 1);
  },
  account_reorder: ({ accountIds }) => {
    (accountIds as string[]).forEach((id, i) => {
      const a = mockAccounts.find((x) => x.id === id);
      if (a) a.position = i;
    });
  },
  google_client_get: () => googleClient,
  google_client_set: ({ clientId, clientSecret }) => {
    const id = String(clientId ?? "").trim();
    if (!id.endsWith(".apps.googleusercontent.com")) {
      throw {
        kind: "invalid",
        message: "That doesn't look like a Google OAuth client ID (it should end in .apps.googleusercontent.com)",
      };
    }
    const secret = typeof clientSecret === "string" ? clientSecret.trim() : "";
    googleClient = { id: `gc-${Date.now()}`, clientId: id, hasSecret: !!secret, label: "" };
    return googleClient;
  },
  account_add_google: async () => {
    if (!googleClient) throw { kind: "invalid", message: "Set up your Google OAuth client first" };
    await browserSignIn();
    // The mock "Google account" the browser signs in as.
    const email = "sam.lee@example-workspace.dev";
    const existing = mockAccounts.find((a) => a.kind === "google" && a.email === email);
    if (existing) {
      existing.status = "ok";
      existing.statusMessage = null;
      return existing;
    }
    const account: Account = {
      id: `acc-google-${Date.now()}`,
      kind: "google",
      email,
      name: "Sam Lee",
      ...nextPositionAndColor(),
      status: "ok",
      statusMessage: null,
      notifyMail: true,
      calendarEnabled: true,
      signature: "",
      imap: { host: "imap.gmail.com", port: 993, security: "tls", username: email },
      smtp: { host: "smtp.gmail.com", port: 465, security: "tls", username: email },
      lastSyncAt: nowSecs(),
      fullSync: true,
      mailProgress: { listed: 500, total: 3200, bodiesPending: 500 },
    };
    mockAccounts.push(account);
    return account;
  },
  account_reauth: async ({ accountId }) => {
    const a = mockAccounts.find((x) => x.id === accountId);
    if (!a) throw { kind: "notFound", message: "account not found" };
    await browserSignIn();
    a.status = "ok";
    a.statusMessage = null;
    a.lastSyncAt = nowSecs();
    return a;
  },
  account_cancel_auth: () => {
    pendingAuth?.cancel();
  },
  imap_detect: ({ email }) => {
    const address = String(email ?? "").trim();
    const [local, domain] = address.split("@");
    if (!local || !domain || !domain.includes(".")) throw { kind: "invalid", message: "Enter a valid email address" };
    const d = domain.toLowerCase();
    if (d === "gmail.com" || d === "googlemail.com") {
      return {
        imap: { host: "imap.gmail.com", port: 993, security: "tls", username: address },
        smtp: { host: "smtp.gmail.com", port: 465, security: "tls", username: address },
        source: "ispdb",
        googleHosted: true,
      } satisfies ServerGuess;
    }
    if (d === "fastmail.com") {
      return {
        imap: { host: "imap.fastmail.com", port: 993, security: "tls", username: address },
        smtp: { host: "smtp.fastmail.com", port: 587, security: "starttls", username: address },
        source: "ispdb",
        googleHosted: false,
      } satisfies ServerGuess;
    }
    return {
      imap: { host: `imap.${d}`, port: 993, security: "tls", username: address },
      smtp: { host: `smtp.${d}`, port: 465, security: "tls", username: address },
      source: "guess",
      googleHosted: false,
    } satisfies ServerGuess;
  },
  imap_test: ({ input }) => testConnection(input as ImapAccountInput),
  account_add_imap: ({ input }) => {
    const i = input as ImapAccountInput;
    const email = i.email.trim();
    if (!email.includes("@")) throw { kind: "invalid", message: "Enter a valid email address" };
    const test = testConnection(i);
    if (test.imapError) throw { kind: "authFailed", message: `IMAP: ${test.imapError}` };
    if (test.smtpError) throw { kind: "authFailed", message: `SMTP: ${test.smtpError}` };
    const existing = mockAccounts.find((a) => a.kind === "imap" && a.email.toLowerCase() === email.toLowerCase());
    if (existing) {
      Object.assign(existing, { name: i.name.trim(), imap: i.imap, smtp: i.smtp, status: "ok", statusMessage: null });
      return existing;
    }
    const account: Account = {
      id: `acc-imap-${Date.now()}`,
      kind: "imap",
      email,
      name: i.name.trim(),
      ...nextPositionAndColor(),
      status: "ok",
      statusMessage: null,
      notifyMail: true,
      calendarEnabled: false,
      signature: "",
      imap: i.imap,
      smtp: i.smtp,
      lastSyncAt: nowSecs(),
      fullSync: true,
      mailProgress: { listed: 500, total: 3200, bodiesPending: 500 },
    };
    mockAccounts.push(account);
    return account;
  },
  settings_get: () => settings,
  settings_set: ({ settings: s }) => {
    settings = s as AppSettings;
  },
  sync_now: () => undefined,
};
