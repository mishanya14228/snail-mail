import { describe, expect, it } from "vitest";
import type { EventInstance } from "@/lib/types";
import { toCalEvent } from "./model";
import { groupSearchResults } from "./search";

const now = new Date(2026, 11, 14, 12, 0).getTime();

function ev(title: string, start: Date, minutes: number): ReturnType<typeof toCalEvent> {
  const inst = {
    calendarId: "c",
    eventId: title,
    title,
    allDay: false,
    start: start.toISOString(),
    end: new Date(start.getTime() + minutes * 60_000).toISOString(),
    status: "confirmed",
  } as EventInstance;
  return toCalEvent(inst, undefined, now);
}

const titles = (days: { items: { ev: { title: string } }[] }[]) => days.map((d) => d.items.map((e) => e.ev.title));

describe("groupSearchResults", () => {
  it("puts upcoming days forward and past days backward, one entry per event", () => {
    const list = [
      ev("Review C", new Date(2026, 11, 20, 9), 60),
      ev("Review A", new Date(2026, 11, 1, 10), 60),
      ev("Review B", new Date(2026, 11, 10, 10), 60),
      ev("Review D", new Date(2026, 11, 20, 8), 30),
      // Started this morning, still running: upcoming.
      ev("Review now", new Date(2026, 11, 14, 11), 120),
      // Ended an hour ago today: past.
      ev("Review done", new Date(2026, 11, 14, 10), 60),
      // A three-day event is listed once, on its first day.
      ev("Review trip", new Date(2026, 11, 22, 9), 3 * 24 * 60),
    ];
    const { upcoming, past } = groupSearchResults(list, now);
    expect(titles(upcoming)).toEqual([["Review now"], ["Review D", "Review C"], ["Review trip"]]);
    expect(titles(past)).toEqual([["Review done"], ["Review B"], ["Review A"]]);
    expect(upcoming[0].day).toEqual(new Date(2026, 11, 14));
  });

  it("returns nothing for no events", () => {
    expect(groupSearchResults([], now)).toEqual({ upcoming: [], past: [] });
  });
});
