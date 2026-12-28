import { useEffect, useState } from "react";
import { differenceInCalendarDays } from "date-fns";
import type { CalEvent } from "./model";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The current time, refreshed every `intervalMs`. */
export function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** A span as "20 min", "1 h 20 min" or "16 h", rounded up to the minute. */
export function spanText(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h < 3 && m > 0 ? `${h} h ${m} min` : `${h} h`;
}

/** How far a later day is: "Tomorrow", "in 3 days", "in 2 weeks"; null for today and before. */
export function dayAheadText(day: Date, now: Date): string | null {
  const n = differenceInCalendarDays(day, now);
  if (n <= 0) return null;
  if (n === 1) return "Tomorrow";
  if (n < 14) return `in ${n} days`;
  return `in ${Math.floor(n / 7)} weeks`;
}

export interface Badge {
  kind: "now" | "next";
  text: string;
}

/**
 * Badges by event key: timed events running now ("Now · 20 min left") and the next ones
 * to start, if that is within a day ("Next · in 20 min"). Declined events get none.
 */
export function eventBadges(events: CalEvent[], now: number): Map<string, Badge> {
  const out = new Map<string, Badge>();
  const timed = events.filter((e) => !e.allDay && !e.declined);
  let next = Infinity;
  for (const e of timed) {
    const start = e.start.getTime();
    const end = e.end.getTime();
    if (start <= now && end > now) out.set(e.key, { kind: "now", text: `Now · ${spanText(end - now)} left` });
    else if (start > now) next = Math.min(next, start);
  }
  if (next - now < DAY_MS) {
    for (const e of timed) {
      if (e.start.getTime() === next) out.set(e.key, { kind: "next", text: `Next · in ${spanText(next - now)}` });
    }
  }
  return out;
}

/**
 * Where the now line goes in one day's list: before its first timed event that hasn't
 * ended, or after the last one; null when the day has no timed events.
 */
export function nowLineIndex(items: CalEvent[], now: number): number | null {
  let lastTimed = -1;
  for (let i = 0; i < items.length; i++) {
    if (items[i].allDay) continue;
    if (items[i].end.getTime() > now) return i;
    lastTimed = i;
  }
  return lastTimed < 0 ? null : lastTimed + 1;
}

/** "Google Meet", "Zoom", ... from a video call link; null for an unknown service. */
export function meetingProvider(url: string): string | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const is = (d: string) => host === d || host.endsWith(`.${d}`);
  if (is("meet.google.com")) return "Google Meet";
  if (is("zoom.us") || is("zoom.com")) return "Zoom";
  if (is("teams.microsoft.com") || is("teams.live.com")) return "Teams";
  if (is("webex.com")) return "Webex";
  return null;
}

/** "Starts in 12 min", "Started 5 min ago", "Ended"; null more than a day ahead or for all-day events. */
export function meetingWhen(start: Date, end: Date, now: number): string | null {
  const s = start.getTime();
  if (end.getTime() <= now) return "Ended";
  if (s > now) return s - now < DAY_MS ? `Starts in ${spanText(s - now)}` : null;
  const ago = Math.floor((now - s) / 60_000);
  return ago < 1 ? "Starting now" : `Started ${spanText(now - s)} ago`;
}
