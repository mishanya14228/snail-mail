import { describe, expect, it } from "vitest";
import type { Account, Draft, ThreadSummary } from "@/lib/types";
import { nextSelection, removesFrom } from "./actions";
import { buildRows, displayOrder, draftRows, splitThreads } from "./sections";
import { accountLabel } from "./ThreadList";

const now = new Date(2026, 11, 9, 15, 30);
const ts = (d: Date) => Math.floor(d.getTime() / 1000);

function thread(id: number, date: Date, flagged = false, unread = false, accountId = "a"): ThreadSummary {
  return {
    id,
    accountId,
    subject: `t${id}`,
    snippet: "",
    participants: [],
    lastDate: ts(date),
    messageCount: 1,
    unreadCount: unread ? 1 : 0,
    flagged,
    hasAttachments: false,
  };
}

describe("buildRows", () => {
  const threads = [
    thread(1, new Date(2026, 11, 9, 12)),
    thread(2, new Date(2026, 11, 9, 9), true),
    thread(3, new Date(2026, 11, 8, 18)),
    thread(4, new Date(2025, 5, 1)),
  ];

  it("lifts pinned threads out of the list onto the shelf in inbox-like views", () => {
    const { pinned, rest } = splitThreads(threads, true);
    expect(pinned.map((t) => t.id)).toEqual([2]);
    const rows = buildRows(rest, now);
    expect(rows.map((r) => (r.type === "header" ? `#${r.label}` : r.type === "thread" ? r.thread.id : "d"))).toEqual([
      "#Today",
      1,
      "#Yesterday",
      3,
      "#Earlier",
      4,
    ]);
    expect(displayOrder(threads, true).map((t) => t.id)).toEqual([2, 1, 3, 4]);
  });

  it("keeps pinned threads in date order elsewhere", () => {
    const { pinned, rest } = splitThreads(threads, false);
    expect(pinned).toEqual([]);
    const headers = buildRows(rest, now).flatMap((r) => (r.type === "header" ? [r.label] : []));
    expect(headers).toEqual(["Today", "Yesterday", "Earlier"]);
    expect(displayOrder(threads, false).map((t) => t.id)).toEqual([1, 2, 3, 4]);
  });
});

describe("list filter", () => {
  const threads = [
    thread(1, new Date(2026, 11, 9, 12), false, true, "a"),
    thread(2, new Date(2026, 11, 9, 11), true, false, "b"),
    thread(3, new Date(2026, 11, 9, 10), false, false, "a"),
    thread(4, new Date(2026, 11, 9, 9), false, true, "b"),
    thread(5, new Date(2026, 11, 9, 8), true, false, "a"),
  ];
  const ids = (list: ThreadSummary[]) => list.map((t) => t.id);

  it("unread only narrows the list but leaves the pinned shelf alone", () => {
    const { pinned, rest } = splitThreads(threads, true, {
      unreadOnly: true,
      accountId: null,
    });
    expect(ids(pinned)).toEqual([2, 5]);
    expect(ids(rest)).toEqual([1, 4]);
  });

  it("keeps the open thread listed after it has been read", () => {
    expect(ids(splitThreads(threads, true, { unreadOnly: true, accountId: null }, 3).rest)).toEqual([1, 3, 4]);
  });

  it("the shelf adds pins from the Pins mailbox that the list has not loaded", () => {
    const older = { ...thread(9, new Date(2026, 10, 1), true), accountId: "b" };
    const { pinned } = splitThreads(threads, true, { unreadOnly: false, accountId: null }, null, [older, threads[1]]);
    expect(ids(pinned)).toEqual([2, 5, 9]);
    // An unpinned copy in the list wins over a stale one in Pins.
    const unpinned = { ...threads[1], flagged: false };
    expect(ids(splitThreads([unpinned], true, undefined, null, []).pinned)).toEqual([]);
  });

  it("an account filter narrows both the shelf and the list", () => {
    const { pinned, rest } = splitThreads(threads, true, {
      unreadOnly: false,
      accountId: "b",
    });
    expect(ids(pinned)).toEqual([2]);
    expect(ids(rest)).toEqual([4]);
    expect(ids(displayOrder(threads, true, { unreadOnly: true, accountId: "a" }))).toEqual([5, 1]);
  });
});

describe("draftRows", () => {
  const draft = (id: string, updatedAt: number): Draft => ({
    id,
    updatedAt,
    message: {
      accountId: "a",
      to: [],
      cc: [],
      bcc: [],
      subject: id,
      html: "",
      text: "",
      replyToMessage: null,
      forwardOf: null,
      includeQuote: false,
      attachments: [],
      draftId: null,
    },
  });

  it("is empty without drafts and newest-first with them", () => {
    expect(draftRows([])).toEqual([]);
    const rows = draftRows([draft("old", 10), draft("new", 20)]);
    expect(rows[0].type).toBe("header");
    expect(rows.slice(1).map((r) => (r.type === "draft" ? r.draft.id : ""))).toEqual(["new", "old"]);
  });
});

describe("removesFrom", () => {
  const inbox = { kind: "unified", role: "inbox" } as const;
  const archive = { kind: "unified", role: "archive" } as const;
  const trash = { kind: "accountRole", accountId: "a", role: "trash" } as const;
  const pins = { kind: "pins" } as const;
  const folder = { kind: "folder", folderId: 7 } as const;

  it("drops threads from views they no longer belong to", () => {
    expect(removesFrom({ kind: "done" }, inbox)).toBe(true);
    expect(removesFrom({ kind: "done" }, pins)).toBe(false);
    expect(removesFrom({ kind: "trash" }, archive)).toBe(true);
    expect(removesFrom({ kind: "trash" }, trash)).toBe(false);
    expect(removesFrom({ kind: "moveToInbox" }, trash)).toBe(true);
    expect(removesFrom({ kind: "moveToInbox" }, inbox)).toBe(false);
    expect(removesFrom({ kind: "unpin" }, pins)).toBe(true);
    expect(removesFrom({ kind: "unpin" }, inbox)).toBe(false);
    expect(removesFrom({ kind: "move", folderId: 7 }, folder)).toBe(false);
    expect(removesFrom({ kind: "move", folderId: 8 }, folder)).toBe(true);
    expect(removesFrom({ kind: "markRead" }, inbox)).toBe(false);
  });
});

describe("nextSelection", () => {
  const list = [1, 2, 3, 4].map((id) => thread(id, now));

  it("moves to the next thread below, else the one above", () => {
    expect(nextSelection(list, new Set([2]), 2)).toBe(3);
    expect(nextSelection(list, new Set([2, 3]), 2)).toBe(4);
    expect(nextSelection(list, new Set([4]), 4)).toBe(3);
    expect(nextSelection(list, new Set([1, 2, 3, 4]), 1)).toBeNull();
  });

  it("keeps the selection when it is not affected", () => {
    expect(nextSelection(list, new Set([3]), 1)).toBe(1);
    expect(nextSelection(list, new Set([3]), null)).toBeNull();
  });
});

describe("accountLabel", () => {
  const acc = (id: string, email: string) => ({ id, email }) as Account;
  it("names accounts by domain, or by address when the domain repeats", () => {
    const all = [acc("1", "m.z@gmail.com"), acc("2", "m.z@wstlnk.com"), acc("3", "other@gmail.com")];
    expect(all.map((a) => accountLabel(a, all))).toEqual(["m.z@gmail.com", "wstlnk.com", "other@gmail.com"]);
  });
});
