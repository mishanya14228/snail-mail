import { describe, expect, it } from "vitest";
import { buildRecurrence, describeRecurrence, detectPreset } from "./rrule";

const tue = new Date(2026, 11, 8); // Tuesday, December 8 2026

describe("buildRecurrence", () => {
  it("builds RRULE lines for each preset", () => {
    expect(buildRecurrence("none", tue)).toEqual([]);
    expect(buildRecurrence("daily", tue)).toEqual(["RRULE:FREQ=DAILY"]);
    expect(buildRecurrence("weekly", tue)).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU"]);
    expect(buildRecurrence("monthly", tue)).toEqual(["RRULE:FREQ=MONTHLY;BYMONTHDAY=8"]);
    expect(buildRecurrence("weekdays", tue)).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]);
    expect(buildRecurrence("yearly", tue)).toEqual(["RRULE:FREQ=YEARLY"]);
  });

  it("keeps custom rules untouched", () => {
    const custom = ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU", "EXDATE;VALUE=DATE:20261222"];
    expect(buildRecurrence("custom", tue, custom)).toEqual(custom);
  });
});

describe("detectPreset", () => {
  it("round-trips every preset", () => {
    for (const preset of ["none", "daily", "weekly", "monthly", "weekdays", "yearly"] as const) {
      expect(detectPreset(buildRecurrence(preset, tue), tue)).toBe(preset);
    }
  });

  it("treats intervals, counts and exceptions as custom", () => {
    expect(detectPreset(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU"], tue)).toBe("custom");
    expect(detectPreset(["RRULE:FREQ=DAILY;COUNT=5"], tue)).toBe("custom");
    expect(detectPreset(["RRULE:FREQ=DAILY", "EXDATE:20261210T090000Z"], tue)).toBe("custom");
    expect(detectPreset(["RRULE:FREQ=WEEKLY;BYDAY=WE"], tue)).toBe("custom");
  });

  it("accepts Google's WEEKLY rule without BYDAY", () => {
    expect(detectPreset(["RRULE:FREQ=WEEKLY"], tue)).toBe("weekly");
  });
});

describe("describeRecurrence", () => {
  it("describes intervals and limits", () => {
    expect(describeRecurrence(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU"], tue)).toMatch(/^Every 2 weeks on /);
    expect(describeRecurrence(["RRULE:FREQ=DAILY;COUNT=5"], tue)).toBe("Every day, 5 times");
    expect(describeRecurrence([], tue)).toBeNull();
  });
});
