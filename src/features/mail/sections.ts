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
 * The account filter applies to both; "unread only" applies to the list alone. The open
 * thread (`keepId`) stays listed after it is read, so it does not vanish while it is shown.
 */
export function splitThreads(
  threads: ThreadSummary[],
  liftPinned: boolean,
  filter: ListFilter = NO_FILTER,
  keepId: number | null = null,
): { pinned: ThreadSummary[]; rest: ThreadSummary[] } {
  const inAccount = filter.accountId
    ? threads.filter((t) => t.accountId === filter.accountId)
    : threads;
  const pinned = liftPinned ? inAccount.filter((t) => t.flagged) : [];
  const listed = liftPinned ? inAccount.filter((t) => !t.flagged) : inAccount;
  const rest = filter.unreadOnly
    ? listed.filter((t) => t.unreadCount > 0 || t.id === keepId)
    : listed;
  return { pinned, rest };
}

/** Turns the threads below the pinned shelf into rows with Today / Yesterday / … headers. */
export function buildRows(
  threads: ThreadSummary[],
  now: Date = new Date(),
): ListRow[] {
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
): ThreadSummary[] {
  const { pinned, rest } = splitThreads(threads, liftPinned, filter, keepId);
  return [...pinned, ...rest];
}
