import { describe, expect, it } from "vitest";
import { emlName } from "./eml";

const date = new Date(2026, 11, 14, 9, 5).getTime() / 1000;
const from = { name: "Priya Shah", email: "priya@contoso.com" };

describe("emlName", () => {
  it("starts with the local date and keeps the subject", () => {
    expect(emlName({ date, subject: "Offer letter", from })).toBe("2026-12-14 Offer letter");
  });

  it("adds time and sender for files saved together", () => {
    expect(emlName({ date, subject: "Offer letter", from }, { time: true, sender: true })).toBe(
      "2026-12-14 09.05 Offer letter — Priya Shah",
    );
    expect(emlName({ date, subject: "Hi", from: { name: null, email: "a@b.c" } }, { sender: true })).toBe(
      "2026-12-14 Hi — a@b.c",
    );
  });

  it("removes characters a file name cannot hold", () => {
    expect(emlName({ date, subject: "Re: Q1 / Q2\tplan", from: null })).toBe("2026-12-14 Re Q1 Q2 plan");
    expect(emlName({ date, subject: "   ", from: null })).toBe("2026-12-14 (no subject)");
  });
});
