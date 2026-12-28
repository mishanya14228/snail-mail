import { describe, expect, it } from "vitest";
import type { CalEvent } from "./model";
import { dayAheadText, eventBadges, meetingProvider, meetingWhen, nowLineIndex, spanText } from "./countdown";

const now = new Date(2026, 11, 18, 16, 40).getTime();
const at = (h: number, m = 0, day = 18) => new Date(2026, 11, day, h, m);

function ev(key: string, start: Date, end: Date, more: Partial<CalEvent> = {}): CalEvent {
  return { key, start, end, allDay: false, declined: false, ...more } as CalEvent;
}

describe("spanText", () => {
  it("counts minutes, then hours", () => {
    expect(spanText(19.5 * 60_000)).toBe("20 min");
    expect(spanText(10_000)).toBe("1 min");
    expect(spanText(80 * 60_000)).toBe("1 h 20 min");
    expect(spanText(120 * 60_000)).toBe("2 h");
    expect(spanText((16 * 60 + 20) * 60_000)).toBe("16 h");
  });
});

describe("dayAheadText", () => {
  it("names later days by calendar day", () => {
    const n = new Date(now);
    expect(dayAheadText(at(0, 0, 18), n)).toBeNull();
    expect(dayAheadText(at(0, 0, 19), n)).toBe("Tomorrow");
    expect(dayAheadText(at(0, 0, 21), n)).toBe("in 3 days");
    expect(dayAheadText(new Date(2027, 0, 1), n)).toBe("in 2 weeks");
  });
});

describe("eventBadges", () => {
  it("marks running events and the next start within a day", () => {
    const events = [
      ev("past", at(14), at(15, 30)),
      ev("running", at(16, 15), at(17)),
      ev("next", at(17), at(17, 15)),
      ev("same-time", at(17), at(18)),
      ev("later", at(18), at(19)),
      ev("declined", at(16), at(17), { declined: true }),
      ev("all-day", at(0), at(0, 0, 19), { allDay: true }),
    ];
    const b = eventBadges(events, now);
    expect(b.get("running")).toEqual({ kind: "now", text: "Now · 20 min left" });
    expect(b.get("next")).toEqual({ kind: "next", text: "Next · in 20 min" });
    expect(b.get("same-time")?.kind).toBe("next");
    expect([...b.keys()].sort()).toEqual(["next", "running", "same-time"]);
  });

  it("leaves out a next event more than a day away", () => {
    expect(eventBadges([ev("far", at(17, 0, 20), at(18, 0, 20))], now).size).toBe(0);
  });
});

describe("nowLineIndex", () => {
  it("goes before the first timed event that hasn't ended", () => {
    const allDay = ev("a", at(0), at(0, 0, 19), { allDay: true });
    expect(nowLineIndex([allDay, ev("p", at(9), at(10)), ev("r", at(16), at(17))], now)).toBe(2);
    expect(nowLineIndex([allDay, ev("p", at(9), at(10))], now)).toBe(2);
    expect(nowLineIndex([allDay, ev("u", at(18), at(19))], now)).toBe(1);
    expect(nowLineIndex([allDay], now)).toBeNull();
  });
});

describe("meetings", () => {
  it("names the video call service", () => {
    expect(meetingProvider("https://meet.google.com/abc-defg-hij")).toBe("Google Meet");
    expect(meetingProvider("https://acme.zoom.us/j/123")).toBe("Zoom");
    expect(meetingProvider("https://teams.microsoft.com/l/meetup-join/x")).toBe("Teams");
    expect(meetingProvider("https://notzoom.us/j/1")).toBeNull();
    expect(meetingProvider("not a url")).toBeNull();
  });

  it("says when it starts", () => {
    const t = new Date(2026, 11, 27, 10, 0).getTime();
    const start = new Date(t);
    const end = new Date(t + 30 * 60_000);
    expect(meetingWhen(start, end, t - 12 * 60_000)).toBe("Starts in 12 min");
    expect(meetingWhen(start, end, t - 30_000)).toBe("Starts in 1 min");
    expect(meetingWhen(start, end, t + 20_000)).toBe("Starting now");
    expect(meetingWhen(start, end, t + 5 * 60_000)).toBe("Started 5 min ago");
    expect(meetingWhen(start, end, t + 30 * 60_000)).toBe("Ended");
    expect(meetingWhen(start, end, t - 2 * 24 * 3600_000)).toBeNull();
  });
});
