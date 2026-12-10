import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { addDays, isSameDay, isToday } from "date-fns";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useUi } from "@/lib/store";
import { dateKey, formatHourLabel, formatTimeShort, minutesOfDay, setMinutesOfDay, systemTimeZone } from "./dates";
import { fitRow, layoutDay, layoutRow, MINUTES_PER_DAY } from "./layout";
import type { CalEvent } from "./model";
import { RowBar, TimedBlock } from "./EventBits";
import { consumeDismiss, useCal, type AnchorRect } from "./store";

export const HOUR_PX = 48;
const GUTTER_PX = 64;
const LANE_PX = 22;
const COLLAPSED_LANES = 3;
const SNAP = 15;
/** Part of a column kept free on the right so empty time can always be clicked. */
const USABLE = 0.92;

const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short" });

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

function offsetLabel(): string {
  try {
    const parts = new Intl.DateTimeFormat(undefined, { timeZone: systemTimeZone(), timeZoneName: "shortOffset" }).formatToParts(new Date());
    return parts.find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
}

interface DragState {
  day: number;
  from: number;
  to: number;
  moved: boolean;
}

export function TimeGrid({ days, events, dimPast }: { days: Date[]; events: CalEvent[]; dimPast: boolean }) {
  const now = useNow();
  const setView = useUi((s) => s.setCalendarView);
  const setDate = useUi((s) => s.setCalendarDate);
  const quick = useCal((s) => s.quick);
  const setQuick = useCal((s) => s.setQuick);
  const scrollRef = useRef<HTMLDivElement>(null);
  const columnsRef = useRef<HTMLDivElement>(null);
  const [scrollbar, setScrollbar] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [drag, setDrag] = useState<DragState | null>(null);
  const n = days.length;
  const first = days[0];
  const rangeKey = `${dateKey(first)}:${n}`;

  // ---- All-day row
  const rowEvents = useMemo(() => events.filter((e) => e.spansRow), [events]);
  const rowPlacements = useMemo(
    () => layoutRow(first, n, rowEvents.map((e) => ({ item: e, start: e.start, end: e.end }))),
    [rowEvents, first, n],
  );
  const laneCount = rowPlacements.reduce((m, p) => Math.max(m, p.lane + 1), 0);
  const collapsible = laneCount > COLLAPSED_LANES;
  const shownLanes = collapsible && !expanded ? COLLAPSED_LANES : laneCount;
  const rowFit = useMemo(() => fitRow(rowPlacements, n, shownLanes), [rowPlacements, n, shownLanes]);
  const rowLines = collapsible && !expanded ? COLLAPSED_LANES : Math.max(1, laneCount);

  // ---- Timed events per day column
  const columns = useMemo(
    () =>
      days.map((day) => {
        const dayStart = day.getTime();
        const dayEnd = addDays(day, 1).getTime();
        const inputs = events
          .filter((e) => !e.spansRow && e.start.getTime() < dayEnd && e.end.getTime() > dayStart)
          .map((e) => ({ item: e, start: (e.start.getTime() - dayStart) / 60_000, end: (e.end.getTime() - dayStart) / 60_000 }));
        return layoutDay(inputs, 22);
      }),
    [days, events],
  );

  // Keep the header aligned with the scrolling body when a classic scrollbar takes space.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setScrollbar(el.offsetWidth - el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Scroll to an hour before now (today in view) or to the morning.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const todayIn = days.some((d) => isToday(d));
    const target = todayIn ? Math.max(0, (minutesOfDay(new Date()) / 60 - 1.5) * HOUR_PX) : 7.5 * HOUR_PX;
    el.scrollTop = target;
    // Only when the visible range changes, not on every data refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey]);

  // ---- Click / drag to create
  const minuteAt = (clientY: number): number => {
    const col = columnsRef.current;
    if (!col) return 0;
    const y = clientY - col.getBoundingClientRect().top;
    return Math.max(0, Math.min(MINUTES_PER_DAY, (y / HOUR_PX) * 60));
  };

  const anchorFor = (day: number, from: number, to: number): AnchorRect => {
    const col = columnsRef.current!.getBoundingClientRect();
    const w = col.width / n;
    return {
      left: col.left + day * w,
      top: col.top + (from / 60) * HOUR_PX,
      width: w * USABLE,
      height: Math.max(20, ((to - from) / 60) * HOUR_PX),
    };
  };

  const onColumnDown = (day: number) => (ev: React.MouseEvent) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    if (consumeDismiss()) return;
    const m = minuteAt(ev.clientY);
    const start = Math.floor(m / SNAP) * SNAP;
    const state: DragState = { day, from: start, to: start + SNAP, moved: false };
    const startY = ev.clientY;
    setDrag(state);

    const onMove = (e: MouseEvent) => {
      const cur = minuteAt(e.clientY);
      state.moved ||= Math.abs(e.clientY - startY) > 4;
      if (!state.moved) return;
      const snapped = Math.round(cur / SNAP) * SNAP;
      if (snapped >= start) {
        state.from = start;
        state.to = Math.max(start + SNAP, snapped);
      } else {
        state.from = snapped;
        state.to = start + SNAP;
      }
      setDrag({ ...state });
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      let { from, to } = state;
      if (!state.moved) {
        // A click creates a one-hour event starting at the clicked half hour.
        from = Math.floor(m / 30) * 30;
        to = Math.min(MINUTES_PER_DAY, from + 60);
      }
      setDrag(null);
      setQuick({
        start: setMinutesOfDay(days[day], from),
        end: to >= MINUTES_PER_DAY ? addDays(days[day], 1) : setMinutesOfDay(days[day], to),
        allDay: false,
        anchor: anchorFor(day, from, to),
      });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const onAllDayClick = (day: number) => (ev: React.MouseEvent) => {
    if (consumeDismiss()) return;
    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    setQuick({
      start: days[day],
      end: addDays(days[day], 1),
      allDay: true,
      anchor: { left: r.left, top: r.top, width: r.width, height: r.height },
    });
  };

  // Ghost block for the range being created.
  const ghost: { day: number; from: number; to: number } | null = drag
    ? drag
    : quick && !quick.allDay
      ? (() => {
          const day = days.findIndex((d) => isSameDay(d, quick.start));
          if (day < 0) return null;
          const to = isSameDay(quick.end, quick.start) ? minutesOfDay(quick.end) : MINUTES_PER_DAY;
          return { day, from: minutesOfDay(quick.start), to };
        })()
      : null;

  const nowMinutes = minutesOfDay(now);
  const tz = offsetLabel();

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="time-grid">
      {/* Day headers */}
      <div className="flex shrink-0 border-b border-line" style={{ paddingRight: scrollbar }}>
        <div className="shrink-0" style={{ width: GUTTER_PX }} />
        <div className="grid flex-1" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
          {days.map((d) => {
            const today = isToday(d);
            return (
              <div key={d.toISOString()} className={clsx("flex flex-col pb-1.5 pt-2", n === 1 ? "items-start pl-2" : "items-center")}>
                <div className={clsx("text-[11px] font-medium uppercase tracking-wide", today ? "text-accent" : "text-muted")}>
                  {weekdayFmt.format(d)}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDate(dateKey(d));
                    setView("day");
                  }}
                  className={clsx(
                    "mt-0.5 flex size-[42px] items-center justify-center rounded-full text-[24px] leading-none transition-colors",
                    today ? "bg-accent text-accent-fg" : "text-fg hover:bg-hover",
                  )}
                  aria-label={`Show ${dateKey(d)} in day view`}
                >
                  {d.getDate()}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* All-day row */}
      <div className="flex shrink-0 border-b border-line" style={{ paddingRight: scrollbar }} data-testid="all-day-row">
        <div className="flex shrink-0 flex-col items-end justify-between py-1 pr-2 text-[10.5px] text-faint" style={{ width: GUTTER_PX }}>
          <span title={systemTimeZone()}>{tz}</span>
          {collapsible && (
            <button
              type="button"
              onClick={() => setExpanded((x) => !x)}
              className="rounded p-0.5 text-muted hover:bg-hover"
              aria-label={expanded ? "Show fewer all-day events" : "Show all all-day events"}
            >
              {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
            </button>
          )}
        </div>
        <div className="relative flex-1 py-[3px]" style={{ minHeight: rowLines * LANE_PX + 8 }}>
          <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
            {days.map((d, i) => (
              <div
                key={d.toISOString()}
                onClick={onAllDayClick(i)}
                className={clsx("h-full", i > 0 && "border-l border-line")}
                data-testid={`all-day-cell-${dateKey(d)}`}
              />
            ))}
          </div>
          {rowFit.visible.map((p) => (
            <div
              key={p.item.key}
              className="absolute px-[3px]"
              style={{
                left: `${(p.col / n) * 100}%`,
                width: `${(p.span / n) * 100}%`,
                top: 3 + p.lane * LANE_PX,
              }}
            >
              <RowBar e={p.item} dimPast={dimPast} continuesBefore={p.continuesBefore} continuesAfter={p.continuesAfter} />
            </div>
          ))}
          {rowFit.hidden.map((count, i) =>
            count > 0 ? (
              <button
                key={i}
                type="button"
                onClick={() => setExpanded(true)}
                className="absolute rounded px-1.5 text-left text-[11.5px] font-medium text-muted hover:bg-hover"
                style={{ left: `calc(${(i / n) * 100}% + 3px)`, top: 3 + rowFit.laneLimit[i] * LANE_PX, height: 20 }}
              >
                {count} more
              </button>
            ) : null,
          )}
          {quick?.allDay && days.some((d) => isSameDay(d, quick.start)) && (
            <div
              className="pointer-events-none absolute rounded-[4px] bg-accent px-1.5 text-[12px] font-medium leading-[20px] text-accent-fg shadow"
              style={{
                left: `calc(${(days.findIndex((d) => isSameDay(d, quick.start)) / n) * 100}% + 3px)`,
                width: `calc(${100 / n}% - 6px)`,
                top: 3 + laneCount * LANE_PX > rowLines * LANE_PX ? 3 : 3 + laneCount * LANE_PX,
              }}
            >
              (No title)
            </div>
          )}
        </div>
      </div>

      {/* Scrolling hours */}
      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto" data-testid="time-grid-scroll">
        <div className="flex" style={{ height: 24 * HOUR_PX }}>
          {/* Hour gutter */}
          <div className="relative shrink-0" style={{ width: GUTTER_PX }}>
            {Array.from({ length: 23 }, (_, i) => i + 1).map((h) => (
              <div
                key={h}
                className="absolute right-2 -translate-y-1/2 text-[10.5px] text-faint"
                style={{ top: h * HOUR_PX }}
              >
                {formatHourLabel(h)}
              </div>
            ))}
          </div>

          {/* Day columns */}
          <div ref={columnsRef} className="relative grid flex-1" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
            {/* Hour lines */}
            <div className="pointer-events-none absolute inset-0">
              {Array.from({ length: 24 }, (_, h) => (
                <div key={h} className="absolute inset-x-0 border-t border-line" style={{ top: h * HOUR_PX }} />
              ))}
            </div>

            {days.map((d, i) => {
              const today = isToday(d);
              const placements = columns[i];
              return (
                <div
                  key={d.toISOString()}
                  className={clsx("relative h-full", i > 0 && "border-l border-line")}
                  onMouseDown={onColumnDown(i)}
                  data-testid={`day-column-${dateKey(d)}`}
                >
                  {/* Small tick left of the hour line, like Google Calendar */}
                  {i === 0 &&
                    Array.from({ length: 24 }, (_, h) => (
                      <div key={h} className="absolute -left-2 w-2 border-t border-line" style={{ top: h * HOUR_PX }} />
                    ))}
                  {placements.map((p) => {
                    const top = (p.top / 60) * HOUR_PX;
                    const height = Math.max(18, ((p.bottom - p.top) / 60) * HOUR_PX - 1);
                    return (
                      <TimedBlock
                        key={p.item.key}
                        e={p.item}
                        heightPx={height}
                        dimPast={dimPast}
                        continuesBefore={p.continuesBefore}
                        continuesAfter={p.continuesAfter}
                        style={{
                          top,
                          height,
                          left: `calc(${p.left * USABLE * 100}% + 1px)`,
                          width: `calc(${p.width * USABLE * 100}% - 2px)`,
                          zIndex: 1 + Math.round(p.left * 10),
                        }}
                      />
                    );
                  })}

                  {ghost && ghost.day === i && (
                    <div
                      className="pointer-events-none absolute z-20 rounded-[5px] bg-accent px-1.5 py-[3px] text-[12px] leading-[15px] text-accent-fg shadow-lg"
                      style={{
                        top: (ghost.from / 60) * HOUR_PX,
                        height: Math.max(18, ((ghost.to - ghost.from) / 60) * HOUR_PX - 1),
                        left: 1,
                        width: `calc(${USABLE * 100}% - 2px)`,
                      }}
                    >
                      <div className="font-medium">(No title)</div>
                      <div className="opacity-90">
                        {formatTimeShort(setMinutesOfDay(d, ghost.from))} – {formatTimeShort(setMinutesOfDay(d, ghost.to))}
                      </div>
                    </div>
                  )}

                  {today && (
                    <div className="pointer-events-none absolute inset-x-0 z-30" style={{ top: (nowMinutes / 60) * HOUR_PX }} data-testid="now-line">
                      <div className="absolute -left-[6px] -top-[5px] size-[12px] rounded-full bg-now" />
                      <div className="h-[2px] -translate-y-1/2 bg-now" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
