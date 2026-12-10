import { useLayoutEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { addDays, isSameDay, isSameMonth, isToday } from "date-fns";
import { useUi } from "@/lib/store";
import { dateKey } from "./dates";
import { fitRow, layoutRow } from "./layout";
import type { CalEvent } from "./model";
import { MonthDotItem, RowBar } from "./EventBits";
import { consumeDismiss, rectOf, useCal } from "./store";

const HEADER_PX = 28;
const LANE_PX = 22;

const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const monthShortFmt = new Intl.DateTimeFormat(undefined, { month: "short" });

/** Bars for all-day and multi-day events; timed single-day events are dot items. */
function isBar(e: CalEvent): boolean {
  return e.spansRow || !isSameDay(e.start, new Date(e.end.getTime() - 1));
}

export function MonthGrid({
  anchor,
  weeks,
  events,
  dimPast,
}: {
  anchor: Date;
  weeks: Date[][];
  events: CalEvent[];
  dimPast: boolean;
}) {
  const setView = useUi((s) => s.setCalendarView);
  const setDate = useUi((s) => s.setCalendarDate);
  const setQuick = useCal((s) => s.setQuick);
  const setDayList = useCal((s) => s.setDayList);
  const quick = useCal((s) => s.quick);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [rowHeight, setRowHeight] = useState(120);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => setRowHeight(el.clientHeight / weeks.length);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [weeks.length]);

  const maxLanes = Math.max(1, Math.floor((rowHeight - HEADER_PX - 4) / LANE_PX));

  const rows = useMemo(
    () =>
      weeks.map((week) => {
        const placements = layoutRow(
          week[0],
          7,
          events.map((e) => ({
            item: e,
            start: e.start,
            end: e.end,
            // All-day and multi-day first, then timed events by start time.
            order: isBar(e) ? -1 : e.start.getHours() * 60 + e.start.getMinutes(),
          })),
        );
        return { week, fit: fitRow(placements, 7, maxLanes) };
      }),
    [weeks, events, maxLanes],
  );

  const openDay = (d: Date) => {
    setDate(dateKey(d));
    setView("day");
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="month-grid">
      <div className="grid shrink-0 grid-cols-7 border-b border-line">
        {weeks[0].map((d) => (
          <div key={d.getDay()} className="py-1.5 text-center text-[11px] font-medium uppercase tracking-wide text-muted">
            {weekdayFmt.format(d)}
          </div>
        ))}
      </div>
      <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col">
        {rows.map(({ week, fit }) => (
          <div key={dateKey(week[0])} className="relative min-h-0 flex-1 border-b border-line last:border-b-0">
            {/* Day cells */}
            <div className="absolute inset-0 grid grid-cols-7">
              {week.map((d, i) => {
                const inMonth = isSameMonth(d, anchor);
                const today = isToday(d);
                const firstOfMonth = d.getDate() === 1;
                return (
                  <div
                    key={dateKey(d)}
                    data-testid={`month-cell-${dateKey(d)}`}
                    className={clsx("flex flex-col items-center pt-1", i > 0 && "border-l border-line", !inMonth && "bg-sunken/60")}
                    onMouseDown={(ev) => {
                      if (ev.button !== 0) return;
                      if (consumeDismiss()) return;
                      setQuick({ start: d, end: addDays(d, 1), allDay: true, anchor: rectOf(ev.currentTarget) });
                    }}
                  >
                    <button
                      type="button"
                      onMouseDown={(ev) => ev.stopPropagation()}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        openDay(d);
                      }}
                      className={clsx(
                        "flex h-[24px] min-w-[24px] items-center justify-center rounded-full px-1.5 text-[12px] font-medium transition-colors",
                        today ? "bg-accent text-accent-fg" : inMonth ? "text-fg hover:bg-hover" : "text-faint hover:bg-hover",
                      )}
                    >
                      {firstOfMonth ? `${monthShortFmt.format(d)} ${d.getDate()}` : d.getDate()}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Events */}
            {fit.visible.map((p) => {
              const e = p.item;
              const style = {
                left: `${(p.col / 7) * 100}%`,
                width: `${(p.span / 7) * 100}%`,
                top: HEADER_PX + p.lane * LANE_PX,
              };
              return (
                <div key={e.key} className="absolute px-[4px]" style={style}>
                  {isBar(e) ? (
                    <RowBar e={e} dimPast={dimPast} continuesBefore={p.continuesBefore} continuesAfter={p.continuesAfter} showTime />
                  ) : (
                    <MonthDotItem e={e} dimPast={dimPast} />
                  )}
                </div>
              );
            })}

            {fit.hidden.map((count, i) =>
              count > 0 ? (
                <button
                  key={i}
                  type="button"
                  onMouseDown={(ev) => ev.stopPropagation()}
                  onClick={(ev) => setDayList({ date: dateKey(week[i]), anchor: rectOf(ev.currentTarget) })}
                  className="absolute rounded-[4px] px-1.5 text-left text-[12px] font-medium leading-[20px] text-muted hover:bg-hover hover:text-fg"
                  style={{
                    left: `calc(${(i / 7) * 100}% + 4px)`,
                    width: `calc(${100 / 7}% - 8px)`,
                    top: HEADER_PX + fit.laneLimit[i] * LANE_PX,
                  }}
                >
                  {count} more
                </button>
              ) : null,
            )}

            {quick?.allDay &&
              week.map((d, i) =>
                isSameDay(d, quick.start) ? (
                  <div
                    key="ghost"
                    className="pointer-events-none absolute rounded-[4px] bg-accent px-1.5 text-[12px] font-medium leading-[20px] text-accent-fg shadow"
                    style={{ left: `calc(${(i / 7) * 100}% + 4px)`, width: `calc(${100 / 7}% - 8px)`, top: HEADER_PX }}
                  >
                    (No title)
                  </div>
                ) : null,
              )}
          </div>
        ))}
      </div>
    </div>
  );
}
