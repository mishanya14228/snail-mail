import { describe, expect, it } from "vitest";
import { agoText } from "./RecipientInput";

describe("agoText", () => {
  const now = 1_800_000_000;
  const days = (n: number) => now - n * 86_400;
  it("reads like the design", () => {
    expect(agoText(days(0.5), now)).toBe("Today");
    expect(agoText(days(1.5), now)).toBe("Yesterday");
    expect(agoText(days(2), now)).toBe("2 days ago");
    expect(agoText(days(9), now)).toBe("Last week");
    expect(agoText(days(20), now)).toBe("2 weeks ago");
    expect(agoText(days(40), now)).toBe("Last month");
    expect(agoText(days(100), now)).toBe("3 months ago");
    expect(agoText(days(400), now)).toBe("Last year");
    expect(agoText(days(800), now)).toBe("2 years ago");
  });
});
