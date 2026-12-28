// Mail fixtures and handlers for the browser preview. State lives in memory and mutates like
// the real backend would: actions move messages between folders, undo restores them.

import type {
  AddressSuggestion,
  UnsubscribeInfo,
  ActionResult,
  Address,
  AttachmentInfo,
  ComposeSeed,
  Draft,
  Folder,
  FolderRole,
  MailAction,
  Mailbox,
  MessageBody,
  MessageView,
  OutgoingMessage,
  ThreadDetail,
  ThreadPage,
  ThreadSummary,
} from "../types";
import { prefixedSubject, replyRecipients, type ReplyMode } from "@/features/mail/reply";
import { formatQuoteDate } from "@/features/mail/format";
import { mockAccounts } from "./accounts";
import type { Handlers } from "./types";

// ---------------------------------------------------------------------------------------------
// Model

interface MMessage {
  id: number;
  accountId: string;
  threadId: number;
  from: Address;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
  subject: string;
  date: number;
  seen: boolean;
  flagged: boolean;
  draft: boolean;
  folderIds: number[];
  html: string | null;
  text: string;
  attachments: AttachmentInfo[];
  remote: boolean;
  messageId: string;
}

const WORK = "acc-work";
const PERSONAL = "acc-personal";
// Made-up brand marks for the made-up senders, as the backend would find them on their domains.
function mockLogo(bg: string, glyph: string, fullBleed: boolean) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="${bg}"/><path d="${glyph}" fill="#fff" fill-rule="evenodd"/></svg>`;
  return { dataUrl: `data:image/svg+xml;base64,${btoa(svg)}`, fullBleed };
}
const MOCK_LOGOS: Record<string, { dataUrl: string; fullBleed: boolean }> = {
  "harborbank.example": mockLogo("#1b2a4a", "M13.2 4 6.5 13.2h4.8L10.6 20l6.9-9.2h-4.8z", true),
  "skyway-air.example": mockLogo("#0b72e7", "M4 13.5 20 6l-5.5 14-2.2-5.3z", true),
  "staywell.example": mockLogo("#e8590c", "M12 5 5 11v8h5v-5h4v5h5v-8z", true),
  "parcelco.example": mockLogo("#0f766e", "M12 4 4.5 8 12 12l7.5-4zM4.5 11.2 12 15.2l7.5-4v2.6L12 17.8l-7.5-4z", false),
  "weeklybyte.news": mockLogo("#7c3aed", "M7 6h4v12H7zm6 0h4v12h-4z", true),
};

const ME_WORK: Address = { name: "Alex Morgan", email: "alex@northwind.dev" };
const ME_PERSONAL: Address = { name: "Alex Morgan", email: "alex.morgan@fastmail.example" };

const folders: Folder[] = [
  f(1, WORK, "INBOX", "Inbox", 0, "inbox"),
  f(2, WORK, "[Gmail]", "[Gmail]", 0, null, false),
  f(3, WORK, "[Gmail]/Sent Mail", "Sent Mail", 1, "sent"),
  f(4, WORK, "[Gmail]/Drafts", "Drafts", 1, "drafts"),
  f(5, WORK, "[Gmail]/All Mail", "All Mail", 1, "all"),
  f(6, WORK, "[Gmail]/Trash", "Trash", 1, "trash"),
  f(7, WORK, "[Gmail]/Spam", "Spam", 1, "junk"),
  f(8, WORK, "[Gmail]/Starred", "Starred", 1, "flagged"),
  f(9, WORK, "[Gmail]/Important", "Important", 1, "important"),
  f(10, WORK, "Clients", "Clients", 0, null),
  f(11, WORK, "Clients/Acme", "Acme", 1, null),
  f(12, WORK, "Clients/Globex", "Globex", 1, null),
  f(13, WORK, "Receipts", "Receipts", 0, null),
  f(21, PERSONAL, "INBOX", "Inbox", 0, "inbox"),
  f(22, PERSONAL, "Sent", "Sent", 0, "sent"),
  f(23, PERSONAL, "Drafts", "Drafts", 0, "drafts"),
  f(24, PERSONAL, "Archive", "Archive", 0, "archive"),
  f(25, PERSONAL, "Trash", "Trash", 0, "trash"),
  f(26, PERSONAL, "Junk", "Junk", 0, "junk"),
  f(27, PERSONAL, "Receipts", "Receipts", 0, null),
  f(28, PERSONAL, "Travel", "Travel", 0, null),
  f(29, PERSONAL, "Travel/2026", "2026", 1, null),
];

function f(
  id: number,
  accountId: string,
  path: string,
  name: string,
  depth: number,
  role: FolderRole | null,
  selectable = true,
): Folder {
  return { id, accountId, path, name, depth, role, unread: 0, total: 0, selectable };
}

const folderById = (id: number) => folders.find((x) => x.id === id);
const roleFolder = (accountId: string, role: FolderRole) =>
  folders.find((x) => x.accountId === accountId && x.role === role);
const isGmail = (accountId: string) => mockAccounts.find((a) => a.id === accountId)?.kind === "google";
const ownAddress = (accountId: string) => (accountId === WORK ? ME_WORK : ME_PERSONAL);

let messages: MMessage[] = [];
let nextMessageId = 1;
let nextThreadId = 1;
const drafts: Draft[] = [];

// ---------------------------------------------------------------------------------------------
// Fixture helpers

const CSP_BLOCKED = "default-src 'none'; style-src 'unsafe-inline'; img-src data: cid:; font-src data:";
const CSP_ALLOWED = "default-src 'none'; style-src 'unsafe-inline'; img-src data: cid: https: http:; font-src data: https:";

function htmlDoc(inner: string, allowRemote = false): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${allowRemote ? CSP_ALLOWED : CSP_BLOCKED}">
<style>body{margin:0;padding:4px 2px;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;color:#202124;background:#fff;word-wrap:break-word}
a{color:#1a73e8}blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:2px solid #dadce0;color:#5f6368}p{margin:0 0 .8em}</style>
</head><body>${inner}</body></html>`;
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const paras = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");

const NOW = Math.floor(Date.now() / 1000);
const H = 3600;
const D = 24 * H;

/** Seconds ago, rounded to a plausible minute. */
const ago = (seconds: number) => NOW - seconds - (seconds % 60);

const people = {
  priya: { name: "Priya Shah", email: "priya@northwind.dev" },
  marcus: { name: "Marcus Chen", email: "marcus@northwind.dev" },
  jonas: { name: "Jonas Weber", email: "jonas@northwind.dev" },
  lena: { name: "Lena Fischer", email: "lena.fischer@acme-corp.com" },
  diego: { name: "Diego Alvarez", email: "diego@globex.io" },
  github: { name: "GitHub", email: "notifications@github.com" },
  linear: { name: "Linear", email: "notifications@linear.app" },
  figma: { name: "Figma", email: "no-reply@figma.com" },
  stripe: { name: "Stripe", email: "receipts@stripe.com" },
  aws: { name: "Amazon Web Services", email: "aws-billing@amazon.example" },
  calendar: { name: "Google Calendar", email: "calendar-notification@google.com" },
  jamie: { name: "Jamie Rivera", email: "jamie.rivera@gmail.example" },
  mom: { name: "Sarah Morgan", email: "sarah.morgan@icloud.example" },
  weekly: { name: "Weekly Byte", email: "hello@weeklybyte.news" },
  airline: { name: "Skyway Air", email: "booking@skyway-air.example" },
  bnb: { name: "Staywell", email: "automated@staywell.example" },
  bank: { name: "Harbor Bank", email: "statements@harborbank.example" },
  shop: { name: "Parcel & Co", email: "orders@parcelco.example" },
  spam: { name: "Prize Center", email: "winner@totally-legit.example" },
  sam: { name: "Sam Okafor", email: "sam.okafor@outlook.example" },
} satisfies Record<string, Address>;

interface MsgSpec {
  from: Address;
  to: Address[];
  cc?: Address[];
  at: number;
  text?: string;
  html?: string;
  remote?: boolean;
  seen?: boolean;
  attachments?: Array<[string, string, number]>;
}

interface ThreadSpec {
  account: string;
  /** Extra folders besides inbox/sent/all bookkeeping, by path. */
  where: "inbox" | "archive" | "trash" | "junk" | "drafts" | string;
  subject: string;
  flagged?: boolean;
  msgs: MsgSpec[];
}

function addThread(spec: ThreadSpec) {
  const threadId = nextThreadId++;
  const acct = spec.account;
  const me = ownAddress(acct);
  const gmail = isGmail(acct);
  const inbox = roleFolder(acct, "inbox")!.id;
  const sent = roleFolder(acct, "sent")!.id;
  const all = roleFolder(acct, "all")?.id;
  const archive = roleFolder(acct, "archive")?.id;

  spec.msgs.forEach((m, i) => {
    const fromMe = m.from.email === me.email;
    const folderIds: number[] = [];
    const last = i === spec.msgs.length - 1;
    if (fromMe) folderIds.push(sent);
    if (!fromMe || spec.where === "drafts") {
      switch (spec.where) {
        case "inbox":
          folderIds.push(inbox);
          break;
        case "archive":
          if (!gmail && archive) folderIds.push(archive);
          break;
        case "trash":
          folderIds.push(roleFolder(acct, "trash")!.id);
          break;
        case "junk":
          folderIds.push(roleFolder(acct, "junk")!.id);
          break;
        case "drafts":
          folderIds.length = 0;
          folderIds.push(roleFolder(acct, "drafts")!.id);
          break;
        default: {
          const label = folders.find((x) => x.accountId === acct && x.path === spec.where);
          if (label) folderIds.push(label.id);
          if (!gmail && !label && archive) folderIds.push(archive);
        }
      }
    }
    if (gmail && all && spec.where !== "trash" && spec.where !== "junk") folderIds.push(all);
    const text = m.text ?? (m.html ? stripHtml(m.html) : "");
    messages.push({
      id: nextMessageId++,
      accountId: acct,
      threadId,
      from: m.from,
      to: m.to,
      cc: m.cc ?? [],
      bcc: [],
      replyTo: [],
      subject: i === 0 ? spec.subject : prefixedSubject(spec.subject, "reply"),
      date: m.at,
      seen: m.seen ?? (fromMe || !last),
      flagged: !!spec.flagged && last,
      draft: spec.where === "drafts",
      folderIds: [...new Set(folderIds)],
      html: m.html ? htmlDoc(m.html) : null,
      text,
      attachments: (m.attachments ?? []).map(([filename, mimeType, size], index) => ({
        index,
        filename,
        mimeType,
        size,
        inline: false,
      })),
      remote: !!m.remote,
      messageId: `${threadId}.${i}@mock.snail`,
    });
  });
}

function seed() {
  messages = [];
  nextMessageId = 1;
  nextThreadId = 1;
  const { priya, marcus, jonas, lena, diego, github, linear, figma, stripe, aws, calendar, jamie, mom, weekly, airline, bnb, bank, shop, spam, sam } =
    people;
  const W = ME_WORK;
  const P = ME_PERSONAL;

  // A long conversation, today.
  addThread({
    account: WORK,
    where: "inbox",
    subject: "Q1 roadmap review — draft for Thursday",
    msgs: [
      { from: priya, to: [W, marcus], at: ago(2 * D + 3 * H), text: "Hi both,\n\nI've put the Q1 roadmap draft in the shared folder. The big themes are calendar sync reliability, the new onboarding, and the billing migration.\n\nCould you each take a pass before Thursday's review? Comments in the doc are fine.\n\nThanks,\nPriya" },
      { from: marcus, to: [priya, W], at: ago(2 * D + H), text: "Thanks Priya. Two quick thoughts:\n\n1. Billing migration feels like it needs a firm date — finance asked about it again.\n2. Can we split onboarding into the self-serve part and the enterprise part? They have very different owners.\n\nMarcus" },
      { from: W, to: [priya, marcus], at: ago(D + 20 * H), text: "Agree on splitting onboarding. I can own the self-serve half.\n\nFor calendar sync I'd like to reserve two weeks for the incremental sync rewrite; the current approach re-downloads too much.\n\nAlex" },
      { from: priya, to: [W, marcus], cc: [jonas], at: ago(D + 6 * H), text: "Great — I've updated the doc. Adding Jonas since the billing work lands on his team.\n\nJonas, does mid-February work for the migration cutover?" },
      { from: jonas, to: [priya], cc: [W, marcus], at: ago(D + 2 * H), text: "Mid-February works if we freeze the pricing changes by the end of January. I'll write up the cutover plan this week." },
      { from: marcus, to: [priya, W, jonas], at: ago(5 * H), text: "Looks good. One more thing for Thursday: let's bring the support ticket numbers for sync issues, they make the case for the rewrite better than anything else." },
      { from: priya, to: [W, marcus, jonas], at: ago(40 * 60), seen: false, html: paras("Perfect, thanks everyone. Final agenda for Thursday:\n\n• Roadmap themes (10 min)\n• Calendar sync rewrite — Alex (15 min)\n• Billing migration plan — Jonas (15 min)\n• Open questions (10 min)\n\nI've attached the slides so far.\n\nPriya") , attachments: [["Q1-roadmap-v3.pdf", "application/pdf", 2_340_000], ["themes.png", "image/png", 412_000]] },
    ],
  });

  addThread({
    account: WORK,
    where: "Clients/Acme",
    subject: "Acme rollout: SSO configuration",
    flagged: true,
    msgs: [
      { from: lena, to: [W], at: ago(3 * H), seen: false, html: paras("Hi Alex,\n\nOur IT team finished the SAML setup on our side. Could you send over the ACS URL and the entity ID for production? We'd like to test on Monday.\n\nBest regards,\nLena Fischer\nIT Operations, Acme Corp") },
    ],
  });
  // Acme label threads also appear in the inbox for the work account.
  messages.filter((m) => m.threadId === nextThreadId - 1).forEach((m) => m.folderIds.push(1));

  addThread({
    account: WORK,
    where: "inbox",
    subject: "[snail/core] Calendar sync drops events after 410 (#482)",
    msgs: [
      { from: github, to: [W], at: ago(80 * 60), seen: false, html: `<p><b>marcus-c</b> opened an issue in <a href="https://github.com/">snail/core</a>:</p><blockquote>When the sync token expires the client wipes the calendar but never refills the window, so the week view stays empty until restart.</blockquote><p style="color:#5f6368;font-size:12px">You are receiving this because you were assigned.</p>` },
    ],
  });

  addThread({
    account: WORK,
    where: "inbox",
    subject: "Design review: new event editor",
    msgs: [
      { from: figma, to: [W], at: ago(6 * H), html: `<p><b>Priya Shah</b> commented on <b>Event editor v2</b>:</p><blockquote>“Can the repeat options be a single dropdown like Google's?”</blockquote><p><a href="https://figma.com/">Open in Figma</a></p>` },
    ],
  });

  addThread({
    account: PERSONAL,
    where: "inbox",
    subject: "Dinner Saturday?",
    msgs: [
      { from: jamie, to: [P], at: ago(9 * H), text: "Hey! Are you free Saturday evening? Thinking that new ramen place on 5th. 7pm?" },
      { from: P, to: [jamie], at: ago(8 * H), text: "Yes! 7 works. Should I book?" },
      { from: jamie, to: [P], at: ago(2 * H), seen: false, text: "Already did 😄 Table for 4, Sam and Noor are coming too." },
    ],
  });

  addThread({
    account: PERSONAL,
    where: "inbox",
    subject: "The Weekly Byte #142: Local-first software is having a moment",
    msgs: [
      {
        from: weekly,
        to: [P],
        at: ago(11 * H),
        seen: false,
        remote: true,
        html: `<table width="100%" cellpadding="0" cellspacing="0" style="background:#f6f8fb"><tr><td align="center" style="padding:24px 8px">
<table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:10px;overflow:hidden;border:1px solid #e6e9ef">
<tr><td><img src="https://images.weeklybyte.news/header-142.png" width="560" height="160" alt="Weekly Byte" style="display:block;width:100%;height:auto;background:#1f2a44"></td></tr>
<tr><td style="padding:24px 28px">
<h1 style="margin:0 0 6px;font-size:22px;color:#111">Local-first software is having a moment</h1>
<p style="color:#5f6368;margin:0 0 18px">Issue #142 · 6 min read</p>
<p>Sync engines, CRDTs and SQLite everywhere: why the next wave of apps keeps your data on your machine first.</p>
<p><img src="https://images.weeklybyte.news/chart-142.png" width="504" height="220" alt="[chart]" style="width:100%;height:auto;border-radius:6px;background:#eef1f6"></p>
<h3 style="margin:18px 0 6px">Also this week</h3>
<ul style="padding-left:18px;margin:0"><li>Rust 1.100 lands with faster incremental builds</li><li>A field guide to IMAP IDLE</li><li>Designing calm notifications</li></ul>
<p style="margin-top:22px"><a href="https://weeklybyte.news/142" style="display:inline-block;background:#3b5bdb;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Read the full issue</a></p>
</td></tr>
<tr><td style="padding:14px 28px;background:#fafbfc;color:#80868b;font-size:12px">You're receiving this because you subscribed at weeklybyte.news · <a href="https://weeklybyte.news/unsubscribe" style="color:#80868b">Unsubscribe</a></td></tr>
</table></td></tr></table>`,
      },
    ],
  });

  addThread({
    account: WORK,
    where: "inbox",
    subject: "Invitation: Q1 roadmap review @ Thu 10:00 – 11:00",
    msgs: [
      { from: calendar, to: [W], at: ago(26 * H), html: `<p><b>Priya Shah</b> has invited you to <b>Q1 roadmap review</b></p><p>Thursday · 10:00 – 11:00<br>Meeting room Atlas / Google Meet</p><p><a href="https://calendar.google.com/">Yes</a> · <a href="https://calendar.google.com/">Maybe</a> · <a href="https://calendar.google.com/">No</a></p>`, attachments: [["invite.ics", "text/calendar", 2_100]] },
    ],
  });

  addThread({
    account: WORK,
    where: "inbox",
    subject: "Linear: 3 issues assigned to you",
    msgs: [
      { from: linear, to: [W], at: ago(28 * H), html: `<p>You have 3 new issues assigned:</p><ul><li>SNA-212 Undo toast disappears too fast</li><li>SNA-215 Month view “+N more” overflow</li><li>SNA-219 Dock badge count off by one</li></ul>` },
    ],
  });

  addThread({
    account: PERSONAL,
    where: "inbox",
    subject: "Your flight to Lisbon is confirmed",
    flagged: true,
    msgs: [
      { from: airline, to: [P], at: ago(30 * H), html: `<h2 style="margin:0 0 8px">Booking confirmed · ABC123</h2><table cellpadding="6" style="border-collapse:collapse;background:#f8f9fa;border-radius:8px"><tr><td><b>SKY 482</b></td><td>Amsterdam → Lisbon</td></tr><tr><td>Fri, Jan 16</td><td>08:45 – 11:05</td></tr><tr><td>Seat</td><td>14A</td></tr></table><p style="margin-top:12px">Check-in opens 24 hours before departure.</p>`, attachments: [["boarding-info.pdf", "application/pdf", 184_000]] },
    ],
  });

  addThread({
    account: PERSONAL,
    where: "inbox",
    subject: "Photos from the weekend",
    msgs: [
      { from: mom, to: [P], at: ago(3 * D), text: "Hi sweetheart, here are the photos from Sunday. The one with the dog is my favourite!\n\nLove, Mom", attachments: [["IMG_2041.jpg", "image/jpeg", 3_400_000], ["IMG_2044.jpg", "image/jpeg", 2_900_000], ["IMG_2050.jpg", "image/jpeg", 3_100_000]] },
      { from: P, to: [mom], at: ago(3 * D - 2 * H), text: "These are lovely, thank you! The dog one is going on the fridge." },
    ],
  });

  addThread({
    account: WORK,
    where: "Clients/Globex",
    subject: "Globex contract renewal",
    msgs: [
      { from: diego, to: [W], cc: [marcus], at: ago(4 * D), text: "Hi Alex,\n\nAttached is the renewal proposal for next year. We'd like to add the calendar module for 40 more seats.\n\nCan we get on a call next week?\n\nDiego", attachments: [["Globex-renewal-2027.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 88_000]] },
      { from: W, to: [diego], cc: [marcus], at: ago(4 * D - 3 * H), text: "Thanks Diego — happy to. How about Tuesday at 15:00 CET?" },
    ],
  });

  addThread({
    account: WORK,
    where: "Receipts",
    subject: "Your receipt from Northwind Cloud #4821-9921",
    msgs: [{ from: stripe, to: [W], at: ago(5 * D), html: `<p>Amount paid: <b>$480.00</b></p><p>Date paid: this week</p><p>Payment method: Visa •••• 4242</p>`, attachments: [["receipt-4821-9921.pdf", "application/pdf", 41_000]] }],
  });

  addThread({
    account: WORK,
    where: "archive",
    subject: "AWS billing statement available",
    msgs: [{ from: aws, to: [W], at: ago(9 * D), html: `<p>Your AWS billing statement for last month is available. Total: <b>$1,284.17</b></p>` }],
  });

  addThread({
    account: PERSONAL,
    where: "Receipts",
    subject: "Order #88213 has shipped",
    msgs: [{ from: shop, to: [P], at: ago(6 * D), html: `<p>Good news — your order is on its way.</p><p><b>Tracking:</b> 1Z 999 AA1 01 2345 6784</p>` }],
  });

  addThread({
    account: PERSONAL,
    where: "Travel/2026",
    subject: "Your stay in Lisbon: check-in details",
    msgs: [{ from: bnb, to: [P], at: ago(12 * D), html: `<p>Check-in from 15:00 on Fri, Jan 16. The lockbox code will be sent 24 hours before arrival.</p>` }],
  });

  addThread({
    account: PERSONAL,
    where: "archive",
    subject: "Your November statement",
    msgs: [{ from: bank, to: [P], at: ago(20 * D), html: `<p>Your statement for November is ready in online banking.</p>` }],
  });

  addThread({
    account: PERSONAL,
    where: "junk",
    subject: "You have WON a $1000 gift card!!!",
    msgs: [{ from: spam, to: [P], at: ago(2 * D), text: "Click here to claim your prize now." }],
  });

  addThread({
    account: WORK,
    where: "trash",
    subject: "Old standup notes",
    msgs: [{ from: jonas, to: [W], at: ago(15 * D), text: "Notes from the old standup format, no longer needed." }],
  });

  addThread({
    account: WORK,
    where: "drafts",
    subject: "Proposal: incremental calendar sync",
    msgs: [{ from: W, to: [priya], at: ago(7 * H), text: "Draft: the idea is to split change detection from storage…" }],
  });

  addThread({
    account: PERSONAL,
    where: "inbox",
    subject: "Book club: next pick?",
    msgs: [
      { from: sam, to: [P, jamie], at: ago(2 * D + 5 * H), text: "Time to choose the January book! Nominations so far: Piranesi, The Overstory, Project Hail Mary." },
      { from: jamie, to: [sam, P], at: ago(2 * D + 2 * H), text: "Project Hail Mary gets my vote." },
    ],
  });

  // Filler: notifications and newsletters spread over weeks and last year.
  const fillers: Array<[string, Address, string, string]> = [
    [WORK, github, "[snail/core] PR #477 merged: faster thread list", "Your pull request was merged into main."],
    [WORK, github, "[snail/core] Release v0.9.0", "A new release is available with calendar reminders and the Dock badge."],
    [WORK, linear, "Linear: SNA-198 moved to Done", "Marcus moved SNA-198 “IMAP IDLE reconnect” to Done."],
    [WORK, figma, "Jonas shared “Billing settings” with you", "You can now edit this file."],
    [WORK, marcus, "Lunch on Friday?", "Team lunch at the Thai place, 12:30. Reply if you're in!"],
    [WORK, priya, "1:1 notes", "Thanks for the chat today — notes are in our doc."],
    [WORK, jonas, "Billing migration: cutover checklist", "First version of the checklist is up for review."],
    [WORK, stripe, "Payout of $12,480.00 is on its way", "Expected to arrive in 2 business days."],
    [PERSONAL, weekly, "The Weekly Byte #141: The quiet return of RSS", "Feeds are back, and they never really left."],
    [PERSONAL, weekly, "The Weekly Byte #140: Keyboard-first design", "Why the best apps reward muscle memory."],
    [PERSONAL, shop, "Order #87110 delivered", "Your package was delivered to the front door."],
    [PERSONAL, bank, "Your October statement", "Your statement for October is ready in online banking."],
    [PERSONAL, jamie, "Hiking trip photos", "Uploaded everything to the shared album!"],
    [PERSONAL, mom, "Grandma's birthday", "Don't forget to call grandma on Sunday ❤️"],
    [PERSONAL, airline, "Earn double points this winter", "Book by the end of the month to earn double points."],
  ];
  fillers.forEach(([account, from, subject, body], i) => {
    const age = (8 + i * 4) * D + (i % 5) * H;
    addThread({
      account,
      where: i % 3 === 0 ? "inbox" : "archive",
      subject,
      msgs: [{ from, to: [ownAddress(account)], at: ago(age), html: paras(body) }],
    });
  });
  // Last year.
  for (let i = 0; i < 18; i++) {
    const account = i % 2 === 0 ? WORK : PERSONAL;
    const from = i % 3 === 0 ? people.github : i % 3 === 1 ? people.weekly : people.priya;
    addThread({
      account,
      where: i < 4 ? "inbox" : "archive",
      subject: `${from.name === "GitHub" ? "[snail/core] Weekly digest" : from.name === "Weekly Byte" ? "The Weekly Byte #" + (100 + i) : "Planning notes"} (${2025} #${i + 1})`,
      msgs: [{ from, to: [ownAddress(account)], at: ago(365 * D + i * 9 * D), html: paras("An older message kept for reference.") }],
    });
  }
}

seed();

// ---------------------------------------------------------------------------------------------
// Queries

function rolesOf(m: MMessage): FolderRole[] {
  return [...new Set(m.folderIds.map((id) => folderById(id)?.role).filter((r): r is FolderRole => !!r))];
}

function inRole(m: MMessage, role: FolderRole): boolean {
  return rolesOf(m).includes(role);
}

const isRemoved = (m: MMessage) => inRole(m, "trash") || inRole(m, "junk");

function threadMessages(threadId: number) {
  return messages.filter((m) => m.threadId === threadId).sort((a, b) => a.date - b.date);
}

function summary(threadId: number): ThreadSummary | null {
  const all = threadMessages(threadId);
  if (all.length === 0) return null;
  const visible = all.filter((m) => !isRemoved(m)).length ? all.filter((m) => !isRemoved(m)) : all;
  const latest = visible[visible.length - 1];
  const participants: Address[] = [];
  for (const m of visible) if (!participants.some((p) => p.email === m.from.email)) participants.push(m.from);
  return {
    id: threadId,
    accountId: latest.accountId,
    subject: visible[0].subject,
    snippet: latest.text.slice(0, 200),
    participants,
    lastDate: latest.date,
    messageCount: visible.length,
    unreadCount: visible.filter((m) => !m.seen).length,
    flagged: visible.some((m) => m.flagged),
    hasAttachments: visible.some((m) => m.attachments.length > 0),
  };
}

function threadMatches(threadId: number, mailbox: Mailbox): boolean {
  const ms = threadMessages(threadId);
  const acct = ms[0]?.accountId;
  const archiveLike = (m: MMessage) => (inRole(m, "archive") || inRole(m, "all")) && !m.draft;
  switch (mailbox.kind) {
    case "unified":
    case "accountRole": {
      if (mailbox.kind === "accountRole" && acct !== mailbox.accountId) return false;
      const role = mailbox.role;
      if (role === "archive" || role === "all") {
        return !ms.some((m) => inRole(m, "inbox")) && ms.some((m) => archiveLike(m) && !inRole(m, "sent")) ;
      }
      return ms.some((m) => inRole(m, role));
    }
    case "folder":
      return ms.some((m) => m.folderIds.includes(mailbox.folderId));
    case "pins":
      return ms.some((m) => m.flagged && !isRemoved(m));
    case "search": {
      const words = mailbox.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length === 0) return false;
      if (mailbox.accountId && acct !== mailbox.accountId) return false;
      const scope = mailbox.scope ?? "all";
      // Every word must appear somewhere in the parts the scope covers.
      return ms.some((m) => {
        if (isRemoved(m)) return false;
        const parts = [m.from.email, m.from.name ?? ""];
        if (scope !== "sender") parts.push(m.subject);
        if (scope === "all") parts.push(m.text, ...m.to.flatMap((a) => [a.email, a.name ?? ""]));
        const hay = parts.join("\n").toLowerCase();
        return words.every((w) => hay.includes(w));
      });
    }
    case "sender": {
      const email = mailbox.email.trim().toLowerCase();
      return threadMatches(threadId, mailbox.within) && ms.some((m) => m.from.email.toLowerCase() === email);
    }
  }
}

function listThreads(mailbox: Mailbox): ThreadSummary[] {
  const ids = [...new Set(messages.map((m) => m.threadId))];
  return ids
    .filter((id) => threadMatches(id, mailbox))
    .map((id) => summary(id))
    .filter((s): s is ThreadSummary => !!s)
    .sort((a, b) => b.lastDate - a.lastDate);
}

/** Mock senders with a List-Unsubscribe header, and how each one unsubscribes. */
const LISTS: Record<string, Omit<UnsubscribeInfo, "list" | "accountEmail">> = {
  "hello@weeklybyte.news": { kind: "oneClick", target: "weeklybyte.news" },
  "booking@skyway-air.example": { kind: "mailto", target: "leave@lists.skyway-air.example" },
  "notifications@github.com": { kind: "web", target: "github.com" },
};
const unsubscribed = new Set<string>();

function unsubscribeInfo(id: number): UnsubscribeInfo {
  const m = messages.find((x) => x.id === id);
  const how = m && LISTS[m.from.email];
  if (!m || !how) throw { kind: "invalid", message: "This sender doesn't offer a way to unsubscribe." };
  return { ...how, list: m.from.name ?? m.from.email, accountEmail: ownAddress(m.accountId).email };
}

function messageView(m: MMessage): MessageView {
  return {
    id: m.id,
    accountId: m.accountId,
    threadId: m.threadId,
    from: m.from,
    to: m.to,
    cc: m.cc,
    bcc: m.bcc,
    replyTo: m.replyTo,
    subject: m.subject,
    date: m.date,
    snippet: m.text.slice(0, 200),
    seen: m.seen,
    flagged: m.flagged,
    draft: m.draft,
    hasAttachments: m.attachments.length > 0,
    roles: rolesOf(m),
    messageId: m.messageId,
    canUnsubscribe: m.from.email in LISTS,
    unsubscribed: unsubscribed.has(`${m.accountId}:${m.from.email}`),
  };
}

function foldersWithCounts(): Folder[] {
  return folders.map((fo) => {
    const inFolder = messages.filter((m) => m.folderIds.includes(fo.id));
    return { ...fo, total: inFolder.length, unread: inFolder.filter((m) => !m.seen).length };
  });
}

// ---------------------------------------------------------------------------------------------
// Actions + undo

type Snapshot = Array<Pick<MMessage, "id" | "folderIds" | "seen" | "flagged">>;
const undoStack = new Map<string, { snapshot: Snapshot; deleted: MMessage[] }>();
let undoCounter = 1;

function applyAction(targets: MMessage[], action: MailAction): ActionResult {
  const snapshot: Snapshot = targets.map((m) => ({ id: m.id, folderIds: [...m.folderIds], seen: m.seen, flagged: m.flagged }));
  let deleted: MMessage[] = [];
  let undoable = true;

  for (const m of targets) {
    const acct = m.accountId;
    const gmail = isGmail(acct);
    const inbox = roleFolder(acct, "inbox")!.id;
    const archive = (roleFolder(acct, "archive") ?? roleFolder(acct, "all"))!.id;
    switch (action.kind) {
      case "markRead":
        m.seen = true;
        undoable = false;
        break;
      case "markUnread":
        m.seen = false;
        undoable = false;
        break;
      case "pin":
        m.flagged = true;
        undoable = false;
        break;
      case "unpin":
        m.flagged = false;
        undoable = false;
        break;
      case "done":
        if (m.folderIds.includes(inbox)) {
          m.folderIds = m.folderIds.filter((id) => id !== inbox);
          if (!m.folderIds.includes(archive)) m.folderIds.push(archive);
        }
        break;
      case "moveToInbox":
        if (!m.folderIds.includes(inbox) && !inRole(m, "sent")) {
          if (!gmail) m.folderIds = m.folderIds.filter((id) => id !== archive);
          m.folderIds = m.folderIds.filter((id) => !["trash", "junk"].includes(folderById(id)?.role ?? ""));
          m.folderIds.push(inbox);
          if (gmail && !m.folderIds.includes(archive)) m.folderIds.push(archive);
        }
        break;
      case "trash":
        m.folderIds = [roleFolder(acct, "trash")!.id];
        break;
      case "spam":
        m.folderIds = [roleFolder(acct, "junk")!.id];
        break;
      case "move": {
        const target = folderById(action.folderId);
        if (!target || target.accountId !== acct) break;
        m.folderIds = m.folderIds.filter((id) => id !== inbox && (gmail || id !== archive));
        if (!m.folderIds.includes(target.id)) m.folderIds.push(target.id);
        break;
      }
      case "delete":
        deleted.push(m);
        break;
    }
  }
  if (deleted.length) {
    const ids = new Set(deleted.map((m) => m.id));
    messages = messages.filter((m) => !ids.has(m.id));
    undoable = false;
    deleted = [];
  }
  if (!undoable) return { undoToken: null, affected: targets.length };
  const token = `undo-${undoCounter++}`;
  undoStack.set(token, { snapshot, deleted });
  return { undoToken: token, affected: targets.length };
}

// ---------------------------------------------------------------------------------------------
// Compose

function quoteFor(m: MMessage, mode: ReplyMode): string {
  const body = m.html ? m.html.replace(/^[\s\S]*<body>/i, "").replace(/<\/body>[\s\S]*$/i, "") : paras(m.text);
  const sender = escapeHtml(m.from.name ? `${m.from.name} <${m.from.email}>` : m.from.email);
  if (mode === "forward") {
    const to = escapeHtml(m.to.map((a) => a.email).join(", "));
    return htmlDoc(
      `<p style="color:#5f6368">---------- Forwarded message ---------<br>From: ${sender}<br>Date: ${escapeHtml(formatQuoteDate(m.date))}<br>Subject: ${escapeHtml(m.subject)}<br>To: ${to}</p>${body}`,
    );
  }
  return htmlDoc(`<p style="color:#5f6368">On ${escapeHtml(formatQuoteDate(m.date))}, ${sender} wrote:</p><blockquote>${body}</blockquote>`);
}

function composeSeed(messageId: number, mode: ReplyMode): ComposeSeed {
  const m = messages.find((x) => x.id === messageId);
  if (!m) throw { kind: "notFound", message: "message not found" };
  const own = [ownAddress(m.accountId).email];
  const { to, cc } = replyRecipients(m, own, mode);
  return {
    accountId: m.accountId,
    to,
    cc,
    subject: prefixedSubject(m.subject, mode),
    quoteHtml: quoteFor(m, mode),
    replyToMessage: mode === "forward" ? null : m.id,
    forwardOf: mode === "forward" ? m.id : null,
  };
}

/** Mirrors the core: people written to first, then senders, newest first. */
function suggestAddresses(query: string, limit: number): AddressSuggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const own = new Set([ME_WORK.email, ME_PERSONAL.email]);
  const found = new Map<string, AddressSuggestion>();
  const add = (a: Address, date: number, sent: boolean) => {
    const email = a.email.toLowerCase();
    const name = a.name?.toLowerCase() ?? "";
    if (own.has(email) || !(email.startsWith(q) || name.startsWith(q) || name.includes(` ${q}`))) return;
    if (!sent && (email in LISTS || /^(no-?reply|notifications?|mailer-daemon)/.test(email))) return;
    const prev = found.get(email);
    if (!prev) found.set(email, { name: a.name, email: a.email, sent, lastDate: date });
    else {
      prev.sent ||= sent;
      if (date > prev.lastDate) prev.lastDate = date;
      prev.name ??= a.name;
    }
  };
  for (const m of messages) {
    if (own.has(m.from.email)) for (const a of [...m.to, ...m.cc, ...m.bcc]) add(a, m.date, true);
    else add(m.from, m.date, false);
  }
  return [...found.values()]
    .sort((a, b) => Number(b.sent) - Number(a.sent) || b.lastDate - a.lastDate)
    .slice(0, limit);
}

function send(out: OutgoingMessage) {
  const acct = out.accountId;
  const me = ownAddress(acct);
  if (out.to.length + out.cc.length + out.bcc.length === 0) throw { kind: "invalid", message: "Add at least one recipient." };
  const replied = out.replyToMessage ? messages.find((m) => m.id === out.replyToMessage) : undefined;
  const threadId = replied?.threadId ?? nextThreadId++;
  const sent = roleFolder(acct, "sent")!.id;
  const all = roleFolder(acct, "all")?.id;
  messages.push({
    id: nextMessageId++,
    accountId: acct,
    threadId,
    from: me,
    to: out.to,
    cc: out.cc,
    bcc: out.bcc,
    replyTo: [],
    subject: out.subject,
    date: Math.floor(Date.now() / 1000),
    seen: true,
    flagged: false,
    draft: false,
    folderIds: all ? [sent, all] : [sent],
    html: htmlDoc(out.html),
    text: out.text,
    attachments: out.attachments.map((a, index) => ({ index, filename: a.filename, mimeType: a.mimeType, size: 1000, inline: false })),
    remote: false,
    messageId: `sent.${Date.now()}@mock.snail`,
  });
  if (out.draftId) {
    const i = drafts.findIndex((d) => d.id === out.draftId);
    if (i >= 0) drafts.splice(i, 1);
  }
}

// ---------------------------------------------------------------------------------------------
// Handlers

export const mailHandlers: Handlers = {
  mail_folders: () => foldersWithCounts(),

  mail_threads: ({ mailbox, offset, limit }): ThreadPage => {
    const all = listThreads(mailbox as Mailbox);
    const o = Number(offset ?? 0);
    const l = Number(limit ?? 50);
    return { threads: all.slice(o, o + l), hasMore: o + l < all.length };
  },

  mail_thread: ({ threadId, mailbox }): ThreadDetail => {
    const s = summary(Number(threadId));
    if (!s) throw { kind: "notFound", message: "This conversation no longer exists." };
    let mb = mailbox as Mailbox | null;
    while (mb?.kind === "sender") mb = mb.within;
    const showRemoved =
      !!mb && (mb.kind === "unified" || mb.kind === "accountRole") && (mb.role === "trash" || mb.role === "junk");
    const ms = threadMessages(Number(threadId));
    const visible = showRemoved ? ms : ms.filter((m) => !isRemoved(m));
    return { thread: s, messages: (visible.length ? visible : ms).map(messageView) };
  },

  mail_body: ({ messageId, allowRemote }): MessageBody => {
    const m = messages.find((x) => x.id === Number(messageId));
    if (!m) throw { kind: "notFound", message: "message not found" };
    const allowed = !!allowRemote && m.remote;
    let html = m.html;
    if (html && allowed) html = html.replace(CSP_BLOCKED, CSP_ALLOWED);
    return {
      messageId: m.id,
      html,
      text: m.text,
      attachments: m.attachments,
      hasRemoteContent: m.remote,
      remoteContentAllowed: allowed,
    };
  },

  mail_action: ({ threadIds, action }) => {
    const ids = new Set((threadIds as number[]).map(Number));
    const a = action as MailAction;
    let targets = messages.filter((m) => ids.has(m.threadId));
    // Pin flags the newest message, like flagging a thread in other clients.
    if (a.kind === "pin") {
      targets = [...ids].map((id) => threadMessages(id).filter((m) => !isRemoved(m)).pop()).filter((m): m is MMessage => !!m);
    }
    return applyAction(targets, a);
  },

  mail_message_action: ({ messageIds, action }) => {
    const ids = new Set((messageIds as number[]).map(Number));
    return applyAction(messages.filter((m) => ids.has(m.id)), action as MailAction);
  },

  mail_undo: ({ token }) => {
    const entry = undoStack.get(String(token));
    if (!entry) throw { kind: "invalid", message: "Too late to undo." };
    undoStack.delete(String(token));
    for (const snap of entry.snapshot) {
      const m = messages.find((x) => x.id === snap.id);
      if (m) Object.assign(m, { folderIds: snap.folderIds, seen: snap.seen, flagged: snap.flagged });
    }
  },

  mail_load_older: () => 0,
  mail_open_folder: () => undefined,
  mail_search_server: () => 0,

  mail_compose_seed: ({ messageId, mode }) => composeSeed(Number(messageId), mode as ReplyMode),

  mail_suggest_addresses: ({ query, limit }) => suggestAddresses(String(query), Number(limit)),
  mail_unsubscribe_info: ({ messageId }) => unsubscribeInfo(Number(messageId)),
  mail_unsubscribe: ({ messageId }) => {
    unsubscribeInfo(Number(messageId)); // throws for a sender without the header
    const m = messages.find((x) => x.id === Number(messageId))!;
    unsubscribed.add(`${m.accountId}:${m.from.email}`);
    return null;
  },

  mail_send: ({ message }) => {
    send(message as OutgoingMessage);
  },

  mail_drafts: () => [...drafts].sort((a, b) => b.updatedAt - a.updatedAt),

  mail_draft_save: ({ id, message }): Draft => {
    const now = Math.floor(Date.now() / 1000);
    const existing = id ? drafts.find((d) => d.id === id) : undefined;
    if (existing) {
      existing.message = message as OutgoingMessage;
      existing.updatedAt = now;
      return existing;
    }
    const d: Draft = { id: `draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, message: message as OutgoingMessage, updatedAt: now };
    drafts.push(d);
    return d;
  },

  mail_draft_delete: ({ id }) => {
    const i = drafts.findIndex((d) => d.id === id);
    if (i >= 0) drafts.splice(i, 1);
  },

  mail_attachment_open: () => undefined,
  mail_attachment_save: () => undefined,
  mail_save_eml: () => undefined,
  mail_save_emls: ({ items, dir }) =>
    (items as { name: string }[]).map((i) => `${String(dir)}/${i.name}.eml`),
  reveal_in_finder: () => undefined,
  mail_sender_logo: ({ email }) => MOCK_LOGOS[String(email).split("@")[1] ?? ""] ?? null,

  mail_unread_count: () => {
    const inboxIds = new Set(folders.filter((x) => x.role === "inbox").map((x) => x.id));
    return messages.filter((m) => !m.seen && m.folderIds.some((id) => inboxIds.has(id))).length;
  },
};

/** For tests: restore the initial fixtures. */
export function resetMockMail() {
  seed();
  drafts.length = 0;
  undoStack.clear();
}
