// Date helpers for the calendar: local date keys, visible ranges per view, labels.

import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  endOfMonth,
  isSameMonth,
  isSameYear,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import type { CalendarView } from "@/lib/store";
import type { EventInstance } from "@/lib/types";

export type WeekStart = 0 | 1;

/** "YYYY-MM-DD" for a local date. */
export function dateKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** Local midnight of a "YYYY-MM-DD" key. */
export function parseDateKey(key: string): Date {
  const [y, m, d] = key.slice(0, 10).split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

/** Start and (exclusive) end of an event instance as local Dates. */
export function eventBounds(ev: Pick<EventInstance, "allDay" | "start" | "end">): { start: Date; end: Date } {
  if (ev.allDay) {
    const start = parseDateKey(ev.start);
    let end = parseDateKey(ev.end);
    if (end <= start) end = addDays(start, 1);
    return { start, end };
  }
  const start = new Date(ev.start);
  let end = new Date(ev.end);
  if (!(end > start)) end = new Date(start.getTime() + 15 * 60_000);
  return { start, end };
}

export interface VisibleRange {
  /** Inclusive local midnight. */
  start: Date;
  /** Exclusive local midnight. */
  end: Date;
  /** Days shown as columns (time grid) or cells (month). */
  days: Date[];
}

export const SCHEDULE_DAYS = 60;

export function rangeFor(
  view: CalendarView,
  anchor: Date,
  weekStart: WeekStart,
  scheduleDays = SCHEDULE_DAYS,
  scheduleBack = 0,
): VisibleRange {
  const a = startOfDay(anchor);
  let start: Date;
  let count: number;
  switch (view) {
    case "day":
      start = a;
      count = 1;
      break;
    case "4day":
      start = a;
      count = 4;
      break;
    case "week":
      start = startOfWeek(a, { weekStartsOn: weekStart });
      count = 7;
      break;
    case "month": {
      start = startOfWeek(startOfMonth(a), { weekStartsOn: weekStart });
      const last = startOfWeek(endOfMonth(a), { weekStartsOn: weekStart });
      count = differenceInCalendarDays(last, start) + 7;
      break;
    }
    case "schedule":
      start = addDays(a, -scheduleBack);
      count = scheduleBack + scheduleDays;
      break;
  }
  const days = Array.from({ length: count }, (_, i) => addDays(start, i));
  return { start, end: addDays(start, count), days };
}

/** Anchor date after pressing "next" (dir 1) or "previous" (dir -1). */
export function stepAnchor(view: CalendarView, anchor: Date, dir: 1 | -1): Date {
  switch (view) {
    case "day":
      return addDays(anchor, dir);
    case "4day":
      return addDays(anchor, 4 * dir);
    case "week":
      return addDays(anchor, 7 * dir);
    case "month":
      return addMonths(startOfMonth(anchor), dir);
    case "schedule":
      return addDays(anchor, 30 * dir);
  }
}

/** Weeks (rows of 7 days) of a month grid. */
export function monthWeeks(anchor: Date, weekStart: WeekStart): Date[][] {
  const { days } = rangeFor("month", anchor, weekStart);
  const weeks: Date[][] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return weeks;
}

const monthLong = new Intl.DateTimeFormat(undefined, { month: "long" });
const monthShort = new Intl.DateTimeFormat(undefined, { month: "short" });

export function rangeTitle(view: CalendarView, anchor: Date, range: VisibleRange): string {
  if (view === "day") {
    return new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" }).format(anchor);
  }
  if (view === "month" || view === "schedule") {
    return `${monthLong.format(anchor)} ${anchor.getFullYear()}`;
  }
  const first = range.days[0];
  const last = range.days[range.days.length - 1];
  if (isSameMonth(first, last)) {
    return `${monthShort.format(first)} ${first.getDate()} – ${last.getDate()}, ${last.getFullYear()}`;
  }
  if (isSameYear(first, last)) {
    return `${monthShort.format(first)} ${first.getDate()} – ${monthShort.format(last)} ${last.getDate()}, ${last.getFullYear()}`;
  }
  return `${monthShort.format(first)} ${first.getDate()}, ${first.getFullYear()} – ${monthShort.format(last)} ${last.getDate()}, ${last.getFullYear()}`;
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const hourFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric" });

export function formatTime(d: Date): string {
  return timeFmt.format(d);
}

/** "10:00" style but drops ":00" in 12-hour locales ("10am"), like Google Calendar. */
export function formatTimeShort(d: Date): string {
  const parts = timeFmt.formatToParts(d);
  const hasDayPeriod = parts.some((p) => p.type === "dayPeriod");
  if (hasDayPeriod && d.getMinutes() === 0) {
    return hourFmt.format(d).replace(/\s/g, "").toLowerCase();
  }
  if (hasDayPeriod) {
    return timeFmt.format(d).replace(/\s/g, "").toLowerCase();
  }
  return timeFmt.format(d);
}

export function formatHourLabel(hour: number): string {
  const d = new Date(2000, 0, 1, hour);
  return hourFmt.format(d);
}

/** "Monday, December 7" */
export function formatDayLong(d: Date): string {
  return new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(d);
}

/** Human time range for an event, e.g. "Monday, December 7 · 10:00 – 11:30". */
export function formatEventWhen(ev: Pick<EventInstance, "allDay" | "start" | "end">): string {
  const { start, end } = eventBounds(ev);
  if (ev.allDay) {
    const lastDay = addDays(end, -1);
    if (differenceInCalendarDays(lastDay, start) <= 0) return formatDayLong(start);
    return `${formatDayLong(start)} – ${formatDayLong(lastDay)}`;
  }
  if (dateKey(start) === dateKey(end) || (end.getHours() === 0 && end.getMinutes() === 0 && differenceInCalendarDays(end, start) === 1)) {
    return `${formatDayLong(start)} · ${formatTime(start)} – ${formatTime(end)}`;
  }
  return `${formatDayLong(start)}, ${formatTime(start)} – ${formatDayLong(end)}, ${formatTime(end)}`;
}

export function minutesOfDay(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

export function setMinutesOfDay(day: Date, minutes: number): Date {
  const d = startOfDay(day);
  d.setHours(0, minutes, 0, 0);
  return d;
}

export function systemTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** "GMT+01:00 Central European Time"-like label for the editor. */
export function timeZoneLabel(tz = systemTimeZone()): string {
  try {
    const parts = new Intl.DateTimeFormat(undefined, { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(new Date());
    const offset = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    return `(${offset}) ${tz.replace(/_/g, " ")}`;
  } catch {
    return tz;
  }
}
