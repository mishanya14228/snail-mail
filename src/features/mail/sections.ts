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
    ...sorted.map((d): ListRow => ({ type: "draft", key: `d-${d.id}`, draft: d })),
  ];
}

/**
 * Turns a thread list into rows with section headers: "Pinned" first (inbox-like mailboxes
 * only), then Today / Yesterday / This week / This month / Earlier.
 */
export function buildRows(threads: ThreadSummary[], liftPinned: boolean, now: Date = new Date()): ListRow[] {
  const rows: ListRow[] = [];
  const pinned = liftPinned ? threads.filter((t) => t.flagged) : [];
  const rest = liftPinned ? threads.filter((t) => !t.flagged) : threads;

  if (pinned.length) {
    rows.push({ type: "header", key: "h-pinned", label: "Pinned" });
    for (const t of pinned) rows.push({ type: "thread", key: `t-${t.id}`, thread: t });
  }
  let current: DateSection | null = null;
  for (const t of rest) {
    const s = dateSection(t.lastDate, now);
    if (s !== current) {
      current = s;
      rows.push({ type: "header", key: `h-${s}`, label: SECTION_LABELS[s] });
    }
    rows.push({ type: "thread", key: `t-${t.id}`, thread: t });
  }
  return rows;
}

/** Thread ids in display order (pinned lifted first), for keyboard navigation. */
export function displayOrder(threads: ThreadSummary[], liftPinned: boolean): ThreadSummary[] {
  if (!liftPinned) return threads;
  return [...threads.filter((t) => t.flagged), ...threads.filter((t) => !t.flagged)];
}
