import { startOfDay } from "date-fns";
import { dateKey } from "./dates";
import type { CalEvent } from "./model";

export interface SearchDay {
  day: Date;
  items: CalEvent[];
}

/**
 * Splits title-search results into days. An event is listed once, on the day it starts.
 * Upcoming (not yet over) runs forward from the nearest day; past runs backward from the latest.
 */
export function groupSearchResults(events: CalEvent[], now = Date.now()): { upcoming: SearchDay[]; past: SearchDay[] } {
  const byStart = [...events].sort(
    (a, b) => a.start.getTime() - b.start.getTime() || a.ev.title.localeCompare(b.ev.title),
  );
  const upcoming = byDay(byStart.filter((e) => e.end.getTime() > now));
  const past = byDay(byStart.filter((e) => e.end.getTime() <= now)).reverse();
  return { upcoming, past };
}

function byDay(events: CalEvent[]): SearchDay[] {
  const days: SearchDay[] = [];
  let last = "";
  for (const e of events) {
    const day = startOfDay(e.start);
    const key = dateKey(day);
    if (key === last) days[days.length - 1].items.push(e);
    else {
      days.push({ day, items: [e] });
      last = key;
    }
  }
  return days;
}
