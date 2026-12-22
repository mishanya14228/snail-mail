import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import clsx from "clsx";
import { addDays, differenceInCalendarDays, isToday, startOfDay } from "date-fns";
import { useVirtualizer } from "@tanstack/react-virtual";
import { MapPin, Video } from "lucide-react";
import { Button, Spinner } from "@/components/ui";
import { dateKey, formatTimeShort } from "./dates";
import { dayAheadText, eventBadges, nowLineIndex, useNow, type Badge } from "./countdown";
import type { CalEvent } from "./model";
import { ColorDot, openFromElement, TypeIcon } from "./EventBits";
import { useCal } from "./store";

const monthWeekdayFmt = new Intl.DateTimeFormat(undefined, { month: "short", weekday: "short" });

function timeText(e: CalEvent, day: Date): string {
  if (e.allDay) return "All day";
  const dayStart = day.getTime();
  const dayEnd = addDays(day, 1).getTime();
  const startsToday = e.start.getTime() >= dayStart;
  const endsToday = e.end.getTime() <= dayEnd;
  if (startsToday && endsToday) return `${formatTimeShort(e.start)} – ${formatTimeShort(e.end)}`;
  if (startsToday) return `${formatTimeShort(e.start)} –`;
  if (endsToday) return `Until ${formatTimeShort(e.end)}`;
  return "All day";
}

/** Days loaded per step when scrolling up. */
const BACK_STEP = 30;
/**
 * Scrolling up keeps loading until a whole year above the first event is empty (before the
 * calendars existed); from there each "Load earlier" adds another year.
 */
const QUIET_DAYS = 365;
/** Rough heights for days not measured yet: padding plus one row per event. */
const DAY_PADDING = 17;
const ROW_HEIGHT = 32;

interface Group {
  key: string;
  day: Date;
  items: CalEvent[];
}

/** Events by day, in list order. Days without events are left out, except today. */
export function groupByDay(days: Date[], events: CalEvent[]): Group[] {
  if (days.length === 0) return [];
  const index = new Map(days.map((d, i) => [dateKey(d), i]));
  const buckets: CalEvent[][] = days.map(() => []);
  const first = days[0];
  const end = addDays(days[days.length - 1], 1).getTime();
  for (const ev of events) {
    // Every day the event overlaps: it starts before the day ends and ends after it starts.
    let d = startOfDay(ev.start < first ? first : ev.start);
    while (d.getTime() < end && d.getTime() < ev.end.getTime()) {
      const i = index.get(dateKey(d));
      if (i !== undefined) buckets[i].push(ev);
      d = addDays(d, 1);
    }
  }
  return days
    .map((day, i) => ({ key: dateKey(day), day, items: buckets[i] }))
    .filter((g) => g.items.length > 0 || isToday(g.day));
}

/**
 * Events grouped by day, from the anchor date forward. Only the days in view are rendered.
 * Scrolling up loads earlier days; the list keeps its place while they are added above
 * (WebKit has no CSS scroll anchoring, so the day at the top is pinned by hand).
 */
export function ScheduleView({
  anchor,
  days,
  events,
  dimPast,
  loading,
}: {
  anchor: Date;
  days: Date[];
  events: CalEvent[];
  dimPast: boolean;
  loading: boolean;
}) {
  const scheduleDays = useCal((s) => s.scheduleDays);
  const setScheduleDays = useCal((s) => s.setScheduleDays);
  const scheduleBack = useCal((s) => s.scheduleBack);
  const setScheduleBack = useCal((s) => s.setScheduleBack);
  const jump = useCal((s) => s.scheduleJump);
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  /** The day kept in place across renders, and its distance from the top of the view. */
  const pin = useRef<{ key: string; offset: number } | null>(null);
  /** Set while scrolling to a day that is not rendered yet; scrolling does not move the pin. */
  const seeking = useRef(false);
  const now = useNow();
  const anchorKey = dateKey(anchor);

  const groups = useMemo(() => groupByDay(days, events), [days, events]);
  // Nothing in the earliest year loaded: stop loading by itself.
  const quiet =
    scheduleBack >= QUIET_DAYS &&
    days.length > 0 &&
    differenceInCalendarDays(groups[0]?.day ?? anchor, days[0]) >= QUIET_DAYS;
  const badges = useMemo(() => eventBadges(events, now.getTime()), [events, now]);

  const virtualizer = useVirtualizer({
    count: groups.length,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => DAY_PADDING + Math.max(1, groups[i]?.items.length ?? 1) * ROW_HEIGHT,
    getItemKey: (i) => groups[i]?.key ?? i,
    scrollMargin: list.current?.offsetTop ?? 0,
    overscan: 6,
  });
  // The pin keeps the view still as days are measured; the virtualizer must not move it too.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;

  const firstFromAnchor = () => groups.findIndex((g) => g.key >= anchorKey);
  const dayEl = (key: string) => scroller.current?.querySelector<HTMLElement>(`[data-day="${key}"]`);
  const offsetOf = (el: HTMLElement) => el.getBoundingClientRect().top - scroller.current!.getBoundingClientRect().top;

  /** Puts the day at `index` at the top of the view, rendering it first if needed. */
  const showAtTop = (index: number) => {
    const g = groups[index];
    if (!g) return;
    pin.current = { key: g.key, offset: 0 };
    const el = dayEl(g.key);
    if (el && scroller.current) scroller.current.scrollTop += offsetOf(el);
    else {
      seeking.current = true;
      virtualizer.scrollToIndex(index, { align: "start" });
    }
  };

  // Another date (Today, the mini calendar): start again from it, with nothing loaded above.
  const shownAnchor = useRef(anchorKey);
  useEffect(() => {
    if (shownAnchor.current === anchorKey) return;
    shownAnchor.current = anchorKey;
    pin.current = null;
    setScheduleBack(0);
  }, [anchorKey, setScheduleBack]);

  // Today while already on today: scroll back to it, keeping the earlier days loaded.
  const shownJump = useRef(jump);
  useEffect(() => {
    if (shownJump.current === jump) return;
    shownJump.current = jump;
    showAtTop(firstFromAnchor());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  // After every render, put the pinned day back where it was. At first that is the anchor
  // date (or the first day after it with events) at the top.
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    if (!pin.current) {
      const i = firstFromAnchor();
      if (i < 0) return;
      pin.current = { key: groups[i].key, offset: 0 };
    }
    const el = dayEl(pin.current.key);
    if (!el) {
      // Days were added above a pinned day that is not rendered: bring it back into view.
      if (!seeking.current) {
        const i = groups.findIndex((g) => g.key === pin.current!.key);
        if (i >= 0) {
          seeking.current = true;
          virtualizer.scrollToIndex(i, { align: "start" });
        }
      }
      return;
    }
    const delta = offsetOf(el) - pin.current.offset;
    if (Math.abs(delta) >= 1) box.scrollTop += delta;
    seeking.current = false;
  });

  // Scrolling moves the pin to the first day in view.
  const onScroll = () => {
    if (seeking.current || !scroller.current) return;
    for (const el of scroller.current.querySelectorAll<HTMLElement>("[data-day]")) {
      const offset = offsetOf(el);
      if (offset + el.offsetHeight > 0) {
        pin.current = { key: el.dataset.day!, offset };
        return;
      }
    }
  };

  // Load earlier days when the top comes near, and further days when the end scrolls into view.
  useEffect(() => {
    const root = scroller.current;
    const head = top.current;
    const tail = sentinel.current;
    if (!root || !head || !tail) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (loading) return;
        for (const x of entries) {
          if (!x.isIntersecting) continue;
          if (x.target === head && !quiet) setScheduleBack(scheduleBack + BACK_STEP);
          // Auto-load up to a year ahead; beyond that the button stays for explicit loading.
          if (x.target === tail && scheduleDays < 365) setScheduleDays(scheduleDays + 60);
        }
      },
      { root, rootMargin: "600px 0px" },
    );
    io.observe(head);
    io.observe(tail);
    return () => io.disconnect();
  }, [scheduleDays, setScheduleDays, scheduleBack, setScheduleBack, loading, quiet]);

  const items = virtualizer.getVirtualItems();
  const margin = virtualizer.options.scrollMargin;
  return (
    <div ref={scroller} onScroll={onScroll} className="relative h-full overflow-y-auto" data-testid="schedule-view">
      <div className="mx-auto max-w-4xl px-4 py-2">
        <div ref={top} className="flex h-10 items-center justify-center text-[12px] text-muted" data-testid="schedule-top">
          {loading ? (
            <Spinner className="size-4" />
          ) : quiet ? (
            <span className="flex items-center gap-2">
              No events before {groups[0]?.day.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
              <Button size="sm" variant="ghost" onClick={() => setScheduleBack(scheduleBack + QUIET_DAYS)}>
                Load earlier
              </Button>
            </span>
          ) : null}
        </div>
        {groups.length === 0 && !loading && (
          <div className="py-16 text-center text-[13px] text-muted">No upcoming events in visible calendars.</div>
        )}
        <div ref={list} style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {items.map((vi) => {
            const g = groups[vi.index];
            return (
              <div
                key={vi.key}
                ref={virtualizer.measureElement}
                data-index={vi.index}
                data-day={g.key}
                className="absolute inset-x-0 top-0 border-b border-line"
                style={{ transform: `translateY(${vi.start - margin}px)` }}
              >
                <ScheduleDay day={g.day} items={g.items} dimPast={dimPast} now={now} badges={badges} />
              </div>
            );
          })}
        </div>
        <div ref={sentinel} className="flex justify-center py-4">
          {loading ? (
            <Spinner className="size-4 text-muted" />
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setScheduleDays(scheduleDays + 60)}>
              Load more
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

const yearFmt = new Intl.DateTimeFormat(undefined, { year: "numeric" });

/** One day of the schedule: the date on the left, its events on the right. */
export function ScheduleDay({
  day,
  items,
  dimPast,
  highlight,
  now: clock,
  badges,
}: {
  day: Date;
  items: CalEvent[];
  dimPast: boolean;
  /** Text to mark in each title (search results). */
  highlight?: string;
  /** Given, the day shows how far away it is, and today shows the now line. */
  now?: Date;
  badges?: Map<string, Badge>;
}) {
  const today = isToday(day);
  const now = clock?.getTime() ?? Date.now();
  const otherYear = day.getFullYear() !== new Date().getFullYear();
  const ahead = clock ? dayAheadText(day, clock) : null;
  const lineAt = clock && today ? nowLineIndex(items, now) : null;
  return (
    <div className="flex border-b border-line py-2 last:border-b-0" data-testid={`schedule-day-${dateKey(day)}`}>
      <div className="flex w-[120px] shrink-0 items-start gap-2 pt-1">
        <span
          className={clsx(
            "flex size-[30px] shrink-0 items-center justify-center rounded-full text-[20px] leading-none",
            today ? "bg-accent text-accent-fg" : "text-fg",
          )}
        >
          {day.getDate()}
        </span>
        <span className={clsx("pt-[7px] text-[11px] font-medium uppercase leading-tight", today ? "text-accent" : "text-muted")}>
          {monthWeekdayFmt.format(day)}
          {otherYear && <span className="block">{yearFmt.format(day)}</span>}
          {ahead && (
            <span className="mt-[3px] block text-[12px] normal-case text-fg/80" data-testid="day-ahead">
              {ahead}
            </span>
          )}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        {items.length === 0 && <div className="py-2 text-[13px] text-muted">Nothing planned for today</div>}
        {items.map((e, i) => {
          const past = dimPast && e.end.getTime() <= now;
          const badge = badges?.get(e.key);
          return (
            <Fragment key={e.key}>
              {lineAt === i && clock && <NowLine now={clock} />}
            <button
              type="button"
              data-event-key={e.key}
              onClick={(ev) => openFromElement(e, ev.currentTarget)}
              className={clsx(
                "flex w-full items-center gap-4 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-hover",
                past && "opacity-55",
              )}
            >
              <span className="w-[150px] shrink-0 text-muted">{timeText(e, day)}</span>
              <ColorDot color={e.color} hollow={e.pending || e.declined} className="size-3" />
              <span className={clsx("flex min-w-0 flex-1 items-center gap-1.5", e.declined && "line-through text-muted")}>
                <TypeIcon e={e} className="size-3.5 text-muted" />
                <span className="truncate font-medium">
                  <Highlighted text={e.ev.title || "(No title)"} query={highlight} />
                </span>
                {e.ev.location && (
                  <span className="flex min-w-0 items-center gap-1 truncate text-muted">
                    <MapPin className="size-3 shrink-0" />
                    <span className="truncate">{e.ev.location}</span>
                  </span>
                )}
                {e.ev.conferenceUrl && <Video className="size-3.5 shrink-0 text-muted" aria-label="Video call" />}
                {badge && <EventBadge badge={badge} />}
              </span>
              {e.cal && <span className="hidden max-w-[160px] shrink-0 truncate text-[12px] text-faint lg:inline">{e.cal.name}</span>}
            </button>
            </Fragment>
          );
        })}
        {lineAt === items.length && clock && <NowLine now={clock} />}
      </div>
    </div>
  );
}

/** The red line between today's past and coming events, with the time. */
function NowLine({ now }: { now: Date }) {
  return (
    <div className="flex h-3.5 items-center gap-2 px-2" data-testid="now-line" aria-label={`Now, ${formatTimeShort(now)}`}>
      <span className="-ml-[4px] size-[9px] shrink-0 rounded-full bg-now" />
      <span className="h-[2px] flex-1 bg-now" />
      <span className="text-[11px] font-semibold text-danger">{formatTimeShort(now)}</span>
    </div>
  );
}

function EventBadge({ badge }: { badge: Badge }) {
  return (
    <span
      data-testid="event-badge"
      className={clsx(
        "inline-flex h-[22px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold no-underline",
        badge.kind === "now" ? "bg-danger/10 text-danger" : "bg-accent-soft text-accent",
      )}
    >
      <span className={clsx("size-1.5 rounded-full", badge.kind === "now" ? "bg-danger" : "bg-accent")} />
      {badge.text}
    </span>
  );
}

/** `text` with the first case-insensitive match of `query` marked. */
function Highlighted({ text, query }: { text: string; query?: string }) {
  const needle = query?.trim().toLowerCase();
  const i = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (!needle || i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark className="rounded-[3px] bg-selected-strong text-inherit">{text.slice(i, i + needle.length)}</mark>
      {text.slice(i + needle.length)}
    </>
  );
}
