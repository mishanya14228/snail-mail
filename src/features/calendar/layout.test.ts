import { describe, expect, it } from "vitest";
import { coveredDays, fitRow, layoutDay, layoutRow } from "./layout";

const h = (hours: number, minutes = 0) => hours * 60 + minutes;

describe("layoutDay", () => {
  it("gives a lone event the full width", () => {
    const [p] = layoutDay([{ item: "a", start: h(9), end: h(10) }]);
    expect(p).toMatchObject({ item: "a", top: h(9), bottom: h(10), left: 0, width: 1 });
  });

  it("splits a three-way overlap into three columns", () => {
    const out = layoutDay([
      { item: "a", start: h(10), end: h(11, 30) },
      { item: "b", start: h(10, 30), end: h(11, 15) },
      { item: "c", start: h(10, 45), end: h(12) },
    ]);
    const by = Object.fromEntries(out.map((p) => [p.item, p]));
    expect(by.a.left).toBe(0);
    expect(by.b.left).toBeCloseTo(1 / 3);
    expect(by.c.left).toBeCloseTo(2 / 3);
    for (const p of out) expect(p.width).toBeCloseTo(1 / 3);
  });

  it("reuses a column once the earlier event ended and widens events into free columns", () => {
    const out = layoutDay([
      { item: "long", start: h(9), end: h(12) },
      { item: "early", start: h(9), end: h(10) },
      { item: "late", start: h(10), end: h(11) },
    ]);
    const by = Object.fromEntries(out.map((p) => [p.item, p]));
    expect(by.long.left).toBe(0);
    expect(by.early.left).toBe(0.5);
    expect(by.late.left).toBe(0.5);
    expect(by.late.width).toBe(0.5);
  });

  it("keeps separate clusters independent", () => {
    const out = layoutDay([
      { item: "a", start: h(9), end: h(10) },
      { item: "b", start: h(9, 30), end: h(10) },
      { item: "c", start: h(14), end: h(15) },
    ]);
    const c = out.find((p) => p.item === "c")!;
    expect(c.width).toBe(1);
    expect(c.left).toBe(0);
  });

  it("widens an event when the column to its right is free during its time", () => {
    const out = layoutDay([
      { item: "a", start: h(9), end: h(11) },
      { item: "b", start: h(9), end: h(9, 30) },
      { item: "c", start: h(9), end: h(9, 30) },
      { item: "d", start: h(10), end: h(10, 30) },
    ]);
    const d = out.find((p) => p.item === "d")!;
    expect(d.left).toBeCloseTo(1 / 3);
    expect(d.width).toBeCloseTo(2 / 3);
  });

  it("clamps events that spill over midnight and flags the continuation", () => {
    const [p] = layoutDay([{ item: "x", start: h(22), end: h(25) }]);
    expect(p.bottom).toBe(24 * 60);
    expect(p.continuesAfter).toBe(true);
    const [q] = layoutDay([{ item: "y", start: -60, end: h(1) }]);
    expect(q.top).toBe(0);
    expect(q.continuesBefore).toBe(true);
  });

  it("gives very short events a minimum height", () => {
    const [p] = layoutDay([{ item: "s", start: h(9), end: h(9, 5) }], 20);
    expect(p.bottom - p.top).toBe(20);
  });
});

describe("layoutRow", () => {
  const monday = new Date(2026, 11, 7); // Mon Dec 7 2026

  it("places a multi-day all-day event across columns", () => {
    const [p] = layoutRow(monday, 7, [{ item: "trip", start: new Date(2026, 11, 8), end: new Date(2026, 11, 11) }]);
    expect(p).toMatchObject({ col: 1, span: 3, lane: 0, continuesBefore: false, continuesAfter: false });
  });

  it("clips events that start before or end after the row and flags them", () => {
    const [p] = layoutRow(monday, 7, [{ item: "long", start: new Date(2026, 11, 3), end: new Date(2026, 11, 16) }]);
    expect(p).toMatchObject({ col: 0, span: 7, continuesBefore: true, continuesAfter: true });
  });

  it("stacks overlapping bars on separate lanes, longest first", () => {
    const out = layoutRow(monday, 7, [
      { item: "short", start: new Date(2026, 11, 8), end: new Date(2026, 11, 9) },
      { item: "long", start: new Date(2026, 11, 8), end: new Date(2026, 11, 12) },
      { item: "later", start: new Date(2026, 11, 10), end: new Date(2026, 11, 11) },
    ]);
    const by = Object.fromEntries(out.map((p) => [p.item, p]));
    expect(by.long.lane).toBe(0);
    expect(by.short.lane).toBe(1);
    expect(by.later.lane).toBe(1);
  });

  it("treats a timed event ending at midnight as covering one day", () => {
    const [p] = layoutRow(monday, 7, [{ item: "t", start: new Date(2026, 11, 9, 22), end: new Date(2026, 11, 10, 0) }]);
    expect(p).toMatchObject({ col: 2, span: 1 });
  });

  it("drops events outside the row", () => {
    expect(layoutRow(monday, 7, [{ item: "x", start: new Date(2026, 11, 20), end: new Date(2026, 11, 21) }])).toHaveLength(0);
    expect(layoutRow(monday, 7, [{ item: "y", start: new Date(2026, 11, 1), end: new Date(2026, 11, 7) }])).toHaveLength(0);
  });
});

describe("fitRow", () => {
  const monday = new Date(2026, 11, 7);
  it("hides overflow and counts it per day", () => {
    const items = [0, 1, 2, 3].map((i) => ({ item: `e${i}`, start: new Date(2026, 11, 8, 9 + i), end: new Date(2026, 11, 8, 10 + i), order: i }));
    const placements = layoutRow(monday, 7, items);
    const fit = fitRow(placements, 7, 3);
    expect(fit.visible).toHaveLength(2);
    expect(fit.hidden[1]).toBe(2);
    expect(fit.laneLimit[1]).toBe(2);
    expect(fit.laneLimit[0]).toBe(3);
  });

  it("shows everything when it fits", () => {
    const placements = layoutRow(monday, 7, [{ item: "a", start: new Date(2026, 11, 8), end: new Date(2026, 11, 9) }]);
    const fit = fitRow(placements, 7, 3);
    expect(fit.visible).toHaveLength(1);
    expect(fit.hidden.every((n) => n === 0)).toBe(true);
  });
});

describe("coveredDays", () => {
  it("lists the days of a multi-day event, excluding an end at midnight", () => {
    const days = coveredDays(new Date(2026, 11, 8), new Date(2026, 11, 11));
    expect(days.map((d) => d.getDate())).toEqual([8, 9, 10]);
  });
  it("covers both days of an event across midnight", () => {
    const days = coveredDays(new Date(2026, 11, 8, 22), new Date(2026, 11, 9, 1));
    expect(days.map((d) => d.getDate())).toEqual([8, 9]);
  });
});
