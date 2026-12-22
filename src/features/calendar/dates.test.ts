import { describe, expect, it } from "vitest";
import { dateKey, eventBounds, monthWeeks, parseDateKey, rangeFor, stepAnchor } from "./dates";

const wed = new Date(2026, 11, 9); // Wednesday, December 9 2026

describe("rangeFor", () => {
  it("day view is one day", () => {
    const r = rangeFor("day", wed, 1);
    expect(dateKey(r.start)).toBe("2026-12-09");
    expect(dateKey(r.end)).toBe("2026-12-10");
    expect(r.days).toHaveLength(1);
  });

  it("4-day view starts at the anchor", () => {
    const r = rangeFor("4day", wed, 1);
    expect(r.days.map(dateKey)).toEqual(["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);
  });

  it("week view honors the week start", () => {
    expect(dateKey(rangeFor("week", wed, 1).start)).toBe("2026-12-07");
    expect(dateKey(rangeFor("week", wed, 0).start)).toBe("2026-12-06");
    expect(rangeFor("week", wed, 1).days).toHaveLength(7);
  });

  it("month view covers whole weeks around the month", () => {
    const r = rangeFor("month", wed, 1);
    expect(dateKey(r.start)).toBe("2026-11-30");
    expect(dateKey(r.end)).toBe("2027-01-04");
    expect(r.days.length % 7).toBe(0);
    const sunday = rangeFor("month", wed, 0);
    expect(dateKey(sunday.start)).toBe("2026-11-29");
    expect(dateKey(sunday.end)).toBe("2027-01-03");
  });

  it("schedule view spans the requested number of days", () => {
    const r = rangeFor("schedule", wed, 1, 60);
    expect(r.days).toHaveLength(60);
    expect(dateKey(r.start)).toBe("2026-12-09");
  });

  it("schedule view can start days before its date", () => {
    const r = rangeFor("schedule", wed, 1, 60, 30);
    expect(r.days).toHaveLength(90);
    expect(dateKey(r.start)).toBe("2026-11-09");
    expect(dateKey(r.end)).toBe("2027-02-07");
  });
});

describe("monthWeeks", () => {
  it("returns rows of seven days", () => {
    const weeks = monthWeeks(new Date(2026, 1, 10), 1); // February 2026 starts on a Sunday
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(dateKey(weeks[0][0])).toBe("2026-01-26");
    expect(weeks).toHaveLength(5);
  });

  it("uses six rows when the month needs them", () => {
    const weeks = monthWeeks(new Date(2026, 7, 15), 1); // August 2026: Sat 1st .. Mon 31st
    expect(weeks).toHaveLength(6);
    expect(dateKey(weeks[5][0])).toBe("2026-08-31");
  });
});

describe("stepAnchor", () => {
  it("moves by the view's period", () => {
    expect(dateKey(stepAnchor("day", wed, 1))).toBe("2026-12-10");
    expect(dateKey(stepAnchor("week", wed, -1))).toBe("2026-12-02");
    expect(dateKey(stepAnchor("4day", wed, 1))).toBe("2026-12-13");
    expect(dateKey(stepAnchor("month", wed, 1))).toBe("2027-01-01");
  });
});

describe("event dates", () => {
  it("parses all-day dates as local midnight", () => {
    const d = parseDateKey("2026-12-07");
    expect(d.getHours()).toBe(0);
    expect(d.getDate()).toBe(7);
  });

  it("reads all-day and timed bounds", () => {
    const allDay = eventBounds({ allDay: true, start: "2026-12-08", end: "2026-12-11" });
    expect(dateKey(allDay.start)).toBe("2026-12-08");
    expect(dateKey(allDay.end)).toBe("2026-12-11");
    const timed = eventBounds({ allDay: false, start: "2026-12-08T09:00:00Z", end: "2026-12-08T10:00:00Z" });
    expect(timed.end.getTime() - timed.start.getTime()).toBe(3600_000);
  });

  it("repairs empty ranges", () => {
    const b = eventBounds({ allDay: true, start: "2026-12-08", end: "2026-12-08" });
    expect(dateKey(b.end)).toBe("2026-12-09");
  });
});
