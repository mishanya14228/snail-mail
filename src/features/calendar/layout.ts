// Pure layout algorithms: overlapping timed events in a day column, and spanning bars in a
// row of days (all-day row of the time grid, week rows of the month grid).

import { addDays, differenceInCalendarDays, startOfDay } from "date-fns";

export const MINUTES_PER_DAY = 24 * 60;

// ---------------------------------------------------------------------------------------------
// Timed events in one day column

export interface TimedInput<T> {
  item: T;
  /** Minutes from the column's midnight (may be negative / beyond 1440 for spill-over). */
  start: number;
  end: number;
}

export interface TimedPlacement<T> {
  item: T;
  /** Clamped minutes within the day. */
  top: number;
  bottom: number;
  /** Fractions of the column width. */
  left: number;
  width: number;
  /** Starts before / ends after this day. */
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/**
 * Packs overlapping events into side-by-side columns. Events that overlap (transitively) form a
 * cluster sharing the column width; each event then widens to the right across columns that are
 * free for its whole duration. `minDuration` gives very short events a usable height and makes
 * them collide like Google Calendar's grid does.
 */
export function layoutDay<T>(inputs: TimedInput<T>[], minDuration = 20): TimedPlacement<T>[] {
  const evs = inputs
    .map((e) => {
      const top = Math.max(0, Math.min(MINUTES_PER_DAY, e.start));
      const bottom = Math.max(0, Math.min(MINUTES_PER_DAY, e.end));
      return {
        item: e.item,
        top,
        bottom,
        visualEnd: Math.min(MINUTES_PER_DAY, Math.max(bottom, top + minDuration)),
        continuesBefore: e.start < 0,
        continuesAfter: e.end > MINUTES_PER_DAY,
      };
    })
    .filter((e) => e.bottom > e.top || (e.bottom === e.top && e.top < MINUTES_PER_DAY))
    .sort((a, b) => a.top - b.top || b.visualEnd - a.visualEnd);

  const out: TimedPlacement<T>[] = [];
  let cluster: typeof evs = [];
  let clusterEnd = -1;

  const flush = () => {
    if (cluster.length === 0) return;
    // Column assignment: first column whose last event ended.
    const columns: (typeof evs)[] = [];
    const colOf = new Map<(typeof evs)[number], number>();
    for (const ev of cluster) {
      let placed = false;
      for (let c = 0; c < columns.length; c++) {
        const last = columns[c][columns[c].length - 1];
        if (last.visualEnd <= ev.top) {
          columns[c].push(ev);
          colOf.set(ev, c);
          placed = true;
          break;
        }
      }
      if (!placed) {
        columns.push([ev]);
        colOf.set(ev, columns.length - 1);
      }
    }
    const n = columns.length;
    for (const ev of cluster) {
      const col = colOf.get(ev)!;
      // Expand right while the next columns have nothing overlapping this event.
      let span = 1;
      for (let c = col + 1; c < n; c++) {
        const blocked = columns[c].some((o) => o.top < ev.visualEnd && o.visualEnd > ev.top);
        if (blocked) break;
        span++;
      }
      out.push({
        item: ev.item,
        top: ev.top,
        bottom: ev.visualEnd,
        left: col / n,
        width: span / n,
        continuesBefore: ev.continuesBefore,
        continuesAfter: ev.continuesAfter,
      });
    }
    cluster = [];
    clusterEnd = -1;
  };

  for (const ev of evs) {
    if (cluster.length > 0 && ev.top >= clusterEnd) flush();
    cluster.push(ev);
    clusterEnd = Math.max(clusterEnd, ev.visualEnd);
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------------------------
// Spanning bars across a row of days

export interface SpanInput<T> {
  item: T;
  /** Inclusive start (any time; only the calendar day counts). */
  start: Date;
  /** Exclusive end. For all-day events this is the midnight after the last day. */
  end: Date;
  /** Secondary sort key inside a day (e.g. start minutes for timed events). */
  order?: number;
}

export interface SpanPlacement<T> {
  item: T;
  /** Column of the first visible day in the row. */
  col: number;
  /** Number of columns covered. */
  span: number;
  lane: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/** Index (0-based) of the last day an event covers, measured from `rowStart`. */
function lastDayIndex(rowStart: Date, end: Date): number {
  // An exclusive end at exactly midnight does not cover that day.
  const e = new Date(end.getTime() - 1);
  return differenceInCalendarDays(e, rowStart);
}

/**
 * Places events on lanes across `days` consecutive days starting at `rowStart`. Longer events
 * and earlier starts get the upper lanes, as in Google Calendar.
 */
export function layoutRow<T>(rowStart: Date, days: number, inputs: SpanInput<T>[]): SpanPlacement<T>[] {
  const row0 = startOfDay(rowStart);
  const prepared = inputs
    .map((e) => {
      const first = differenceInCalendarDays(e.start, row0);
      const last = lastDayIndex(row0, e.end < e.start ? e.start : e.end);
      return { e, first, last: Math.max(first, last) };
    })
    .filter(({ first, last }) => last >= 0 && first < days)
    .map(({ e, first, last }) => {
      const col = Math.max(0, first);
      const endCol = Math.min(days - 1, last);
      return {
        item: e.item,
        col,
        span: endCol - col + 1,
        totalLength: last - first + 1,
        order: e.order ?? 0,
        continuesBefore: first < 0,
        continuesAfter: last > days - 1,
      };
    })
    .sort((a, b) => a.col - b.col || b.totalLength - a.totalLength || a.order - b.order);

  const lanes: boolean[][] = [];
  const out: SpanPlacement<T>[] = [];
  for (const p of prepared) {
    let lane = 0;
    for (;;) {
      lanes[lane] ??= new Array(days).fill(false);
      let free = true;
      for (let c = p.col; c < p.col + p.span; c++) if (lanes[lane][c]) free = false;
      if (free) break;
      lane++;
    }
    for (let c = p.col; c < p.col + p.span; c++) lanes[lane][c] = true;
    out.push({
      item: p.item,
      col: p.col,
      span: p.span,
      lane,
      continuesBefore: p.continuesBefore,
      continuesAfter: p.continuesAfter,
    });
  }
  return out;
}

export interface RowOverflow<T> {
  visible: SpanPlacement<T>[];
  /** Hidden events per column. */
  hidden: number[];
  /** Lanes shown for each column (where "+N more" goes on the next line). */
  laneLimit: number[];
}

/**
 * Decides what fits in a month cell of `maxLanes` lines. Days with more events than lines keep
 * one line for "+N more". A bar is drawn only if it fits on every day it covers; otherwise it is
 * counted in each of those days' "+N more".
 */
export function fitRow<T>(placements: SpanPlacement<T>[], days: number, maxLanes: number): RowOverflow<T> {
  const perDay = new Array(days).fill(0);
  for (const p of placements) for (let c = p.col; c < p.col + p.span; c++) perDay[c]++;
  const laneLimit = perDay.map((n) => (n <= maxLanes ? maxLanes : Math.max(0, maxLanes - 1)));
  const hidden = new Array(days).fill(0);
  const visible: SpanPlacement<T>[] = [];
  for (const p of placements) {
    let fits = true;
    for (let c = p.col; c < p.col + p.span; c++) if (p.lane >= laneLimit[c]) fits = false;
    if (fits) visible.push(p);
    else for (let c = p.col; c < p.col + p.span; c++) hidden[c]++;
  }
  return { visible, hidden, laneLimit };
}

/** Days [start, end) covered by an event, as local midnights (at least one). */
export function coveredDays(start: Date, end: Date): Date[] {
  const first = startOfDay(start);
  const n = Math.max(1, lastDayIndex(first, end < start ? start : end) + 1);
  return Array.from({ length: n }, (_, i) => addDays(first, i));
}
