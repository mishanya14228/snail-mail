import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Search, X } from "lucide-react";
import { Kbd, Spinner } from "@/components/ui";
import { useSettings } from "@/lib/queries";
import { toCalEvent, type CalEvent } from "./model";
import { useCalendars, useEventSearch } from "./queries";
import { ScheduleDay } from "./ScheduleView";
import { groupSearchResults, type SearchDay } from "./search";
import { useCal } from "./store";

/** Waits for typing to pause before searching. */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Search results as display events, filtered like the grid (visible calendars, declined setting). */
export function useSearchResults() {
  const query = useCal((s) => s.search) ?? "";
  const debounced = useDebounced(query, 150);
  const found = useEventSearch(debounced);
  const cals = useCalendars();
  const settings = useSettings();
  const showDeclined = settings.data?.showDeclined ?? true;

  const events = useMemo(() => {
    if (!debounced.trim()) return [];
    const byId = new Map((cals.data ?? []).map((c) => [c.id, c]));
    const now = Date.now();
    return (found.data ?? [])
      .filter((ev) => byId.get(ev.calendarId)?.visible ?? false)
      .filter((ev) => showDeclined || ev.selfResponse !== "declined")
      .map((ev) => toCalEvent(ev, byId.get(ev.calendarId), now));
  }, [debounced, found.data, cals.data, showDeclined]);

  // Results shown belong to `debounced`; until it catches up, the previous ones stay.
  return { query: debounced.trim(), events, loading: found.isFetching || debounced !== query };
}

/** Toolbar contents while search is open. */
export function SearchBar({ onClose }: { onClose: () => void }) {
  const query = useCal((s) => s.search) ?? "";
  const setSearch = useCal((s) => s.setSearch);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  return (
    <>
      <button
        type="button"
        onClick={onClose}
        title="Back (Esc)"
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-muted hover:bg-hover hover:text-fg"
      >
        <ArrowLeft className="size-4" />
        Back
      </button>
      <h1 className="ml-2 mr-3 text-[19px] font-normal text-fg">Search</h1>
      <div className="relative w-[340px] min-w-0">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
        <input
          ref={input}
          value={query}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
          placeholder="Search event titles"
          aria-label="Search event titles"
          data-testid="event-search-input"
          className="h-8 w-full rounded-md border border-line bg-elevated pl-8 pr-14 text-[13px] text-fg placeholder:text-faint focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft"
        />
        <span className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-1">
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setSearch("");
                input.current?.focus();
              }}
              className="flex size-5 items-center justify-center rounded text-faint hover:text-fg"
            >
              <X className="size-3.5" />
            </button>
          )}
          <Kbd>esc</Kbd>
        </span>
      </div>
    </>
  );
}

/** Results of a title search, laid out like the Schedule view: upcoming first, then past. */
export function SearchResults({
  query,
  events,
  loading,
  dimPast,
}: {
  query: string;
  events: CalEvent[];
  loading: boolean;
  dimPast: boolean;
}) {
  const { upcoming, past } = useMemo(() => groupSearchResults(events), [events]);

  let body;
  if (!query) body = <Empty>Type to search event titles.</Empty>;
  else if (events.length === 0)
    body = loading ? (
      <div className="flex justify-center py-16">
        <Spinner className="size-4 text-muted" />
      </div>
    ) : (
      <Empty>
        <div className="text-[14px] text-fg">No events with “{query}” in the title</div>
        <div className="mt-1 text-[12px]">Snail searches the events it has synced to this Mac.</div>
      </Empty>
    );
  else
    body = (
      <>
        <div className="flex items-center gap-2 px-2 pb-1 pt-2 text-[12px] text-muted" data-testid="event-search-count">
          {events.length} {events.length === 1 ? "event" : "events"} with “{query}” in the title
          {loading && <Spinner className="size-3 text-faint" />}
        </div>
        <Section title="Upcoming" days={upcoming} query={query} dimPast={dimPast} />
        <Section title="Past" days={past} query={query} dimPast={dimPast} />
      </>
    );

  return (
    <div className="h-full overflow-y-auto" data-testid="event-search">
      <div className="mx-auto max-w-4xl px-4 py-2">{body}</div>
    </div>
  );
}

function Section({
  title,
  days,
  query,
  dimPast,
}: {
  title: string;
  days: SearchDay[];
  query: string;
  dimPast: boolean;
}) {
  if (days.length === 0) return null;
  return (
    <section aria-label={title} data-testid={`event-search-${title.toLowerCase()}`}>
      <h2 className="px-2 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wide text-faint">{title}</h2>
      {days.map(({ day, items }) => (
        <ScheduleDay key={day.getTime()} day={day} items={items} dimPast={dimPast} highlight={query} />
      ))}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="py-16 text-center text-[13px] text-muted">{children}</div>;
}
