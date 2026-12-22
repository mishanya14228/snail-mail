import { describe, expect, it } from "vitest";
import { addDays } from "date-fns";
import type { CalEvent } from "./model";
import { groupByDay } from "./ScheduleView";

const day = (d: number) => new Date(2030, 0, d);
const ev = (key: string, start: Date, end: Date): CalEvent => ({ key, start, end }) as CalEvent;

describe("groupByDay", () => {
  const days = Array.from({ length: 5 }, (_, i) => addDays(day(10), i)); // Jan 10–14, 2030

  it("puts each event on every day it overlaps, keeping order", () => {
    const a = ev("a", new Date(2030, 0, 11, 9), new Date(2030, 0, 11, 10));
    const b = ev("b", new Date(2030, 0, 11, 22), new Date(2030, 0, 12, 2));
    const c = ev("c", day(12), day(14)); // all day, Jan 12–13
    const groups = groupByDay(days, [a, b, c]);
    expect(groups.map((g) => [g.key, g.items.map((e) => e.key).join("")])).toEqual([
      ["2030-01-11", "ab"],
      ["2030-01-12", "bc"],
      ["2030-01-13", "c"],
    ]);
  });

  it("clips events that start before or end after the range", () => {
    const long = ev("x", day(1), day(30));
    expect(groupByDay(days, [long]).map((g) => g.key)).toEqual([
      "2030-01-10",
      "2030-01-11",
      "2030-01-12",
      "2030-01-13",
      "2030-01-14",
    ]);
  });

  it("ends an event at midnight on the day before", () => {
    const e = ev("m", new Date(2030, 0, 10, 23), day(11));
    expect(groupByDay(days, [e]).map((g) => g.key)).toEqual(["2030-01-10"]);
  });
});
