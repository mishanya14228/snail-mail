// Date and size formatting for the mail UI. All functions take `now` so tests can fix it.

export type DateSection = "today" | "yesterday" | "week" | "month" | "earlier";

export const SECTION_LABELS: Record<DateSection, string> = {
  today: "Today",
  yesterday: "Yesterday",
  week: "This week",
  month: "This month",
  earlier: "Earlier",
};

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function daysBetween(a: Date, b: Date): number {
  // Calendar-day difference, robust across DST changes.
  const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((ub - ua) / 86_400_000);
}

/** Which list section a thread dated `ts` (unix seconds) falls into. */
export function dateSection(ts: number, now: Date = new Date()): DateSection {
  const d = new Date(ts * 1000);
  const diff = daysBetween(d, now);
  if (diff <= 0) return "today";
  if (diff === 1) return "yesterday";
  if (diff < 7) return "week";
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return "month";
  return "earlier";
}

const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

/** Compact date for the thread list: "14:05", "Yesterday", "Tue", "Dec 3", "Dec 3, 2024". */
export function formatListDate(ts: number, now: Date = new Date()): string {
  const d = new Date(ts * 1000);
  const diff = daysBetween(d, now);
  if (diff <= 0) return time(d);
  if (diff === 1) return "Yesterday";
  if (diff < 7) return d.toLocaleDateString("en-US", { weekday: "short" });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** Date in a message header: "Today 14:05", "Yesterday 09:12", "Mon, Dec 1, 14:05", "Dec 3, 2024, 14:05". */
export function formatMessageDate(ts: number, now: Date = new Date()): string {
  const d = new Date(ts * 1000);
  const diff = daysBetween(d, now);
  if (diff <= 0) return `Today ${time(d)}`;
  if (diff === 1) return `Yesterday ${time(d)}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}, ${time(d)}`;
  }
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}, ${time(d)}`;
}

/** Long form for quote headers: "Mon, Dec 1, 2026 at 14:05". */
export function formatQuoteDate(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" })} at ${time(d)}`;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export { startOfDay };
