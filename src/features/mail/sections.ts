import type { Draft, ThreadSummary } from "@/lib/types";
import { dateSection, SECTION_LABELS, type DateSection } from "./format";

export type ListRow =
  | { type: "header"; key: string; label: string }
  | { type: "thread"; key: string; thread: ThreadSummary }
  | { type: "draft"; key: string; draft: Draft };

/** Local, not-yet-sent drafts shown above the server's Drafts folder, newest first. */
export function draftRows(drafts: Draft[]): ListRow[] {
  if (drafts.length === 0) return [];
  const sorted = [...drafts].sort((a, b) => b.updatedAt - a.updatedAt);
  return [
    { type: "header", key: "h-local-drafts", label: "In progress" },
    ...sorted.map((d): ListRow => ({
      type: "draft",
      key: `d-${d.id}`,
      draft: d,
    })),
  ];
}

/** The list's quick filter: unread only, and one account in mixed-account views. */
export interface ListFilter {
  unreadOnly: boolean;
  accountId: string | null;
}

export const NO_FILTER: ListFilter = { unreadOnly: false, accountId: null };

/**
 * Splits threads into the pinned shelf (inbox-like mailboxes only) and the list below it.
 * The shelf takes every pinned thread it knows of: `pins` from the Pins mailbox plus any
 * pinned in this list (a pin made a moment ago), newest first. The account filter applies
 * to both; "unread only" to the list alone. The open thread (`keepId`) stays listed after
 * it is read, so it does not vanish while it is shown.
 */
export function splitThreads(
  threads: ThreadSummary[],
  liftPinned: boolean,
  filter: ListFilter = NO_FILTER,
  keepId: number | null = null,
  pins: ThreadSummary[] = [],
): { pinned: ThreadSummary[]; rest: ThreadSummary[] } {
  const inAccount = (t: ThreadSummary) => !filter.accountId || t.accountId === filter.accountId;
  let pinned: ThreadSummary[] = [];
  if (liftPinned) {
    const seen = new Set<number>();
    for (const t of [...threads, ...pins]) {
      if (!t.flagged || !inAccount(t) || seen.has(t.id)) continue;
      seen.add(t.id);
      pinned.push(t);
    }
    pinned = pinned.sort((a, b) => b.lastDate - a.lastDate);
  }
  const listed = threads.filter((t) => inAccount(t) && !(liftPinned && t.flagged));
  const rest = filter.unreadOnly ? listed.filter((t) => t.unreadCount > 0 || t.id === keepId) : listed;
  return { pinned, rest };
}

/** Turns the threads below the pinned shelf into rows with Today / Yesterday / … headers. */
export function buildRows(threads: ThreadSummary[], now: Date = new Date()): ListRow[] {
  const rows: ListRow[] = [];
  let current: DateSection | null = null;
  for (const t of threads) {
    const s = dateSection(t.lastDate, now);
    if (s !== current) {
      current = s;
      rows.push({ type: "header", key: `h-${s}`, label: SECTION_LABELS[s] });
    }
    rows.push({ type: "thread", key: `t-${t.id}`, thread: t });
  }
  return rows;
}

/** Threads in display order (the pinned shelf first), for keyboard navigation and actions. */
export function displayOrder(
  threads: ThreadSummary[],
  liftPinned: boolean,
  filter: ListFilter = NO_FILTER,
  keepId: number | null = null,
  pins: ThreadSummary[] = [],
): ThreadSummary[] {
  const { pinned, rest } = splitThreads(threads, liftPinned, filter, keepId, pins);
  return [...pinned, ...rest];
}
