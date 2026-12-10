import { describe, expect, it } from "vitest";
import { formatAddress, parseAddress, parseAddressList, isValidEmail } from "./address";
import { dateSection, formatListDate, formatSize } from "./format";
import { prefixedSubject, replyRecipients } from "./reply";
import { parseMailto } from "./mailto";

const ts = (d: Date) => Math.floor(d.getTime() / 1000);

describe("address parsing", () => {
  it("parses names, quotes and bare addresses", () => {
    expect(parseAddress("Anna Lee <anna@x.com>")).toEqual({ name: "Anna Lee", email: "anna@x.com" });
    expect(parseAddress('"Lee, Anna" <anna@x.com>')).toEqual({ name: "Lee, Anna", email: "anna@x.com" });
    expect(parseAddress("<bob@y.org>")).toEqual({ name: null, email: "bob@y.org" });
    expect(parseAddress("bob@y.org")).toEqual({ name: null, email: "bob@y.org" });
  });

  it("splits lists on commas and semicolons outside quotes", () => {
    const list = parseAddressList('"Lee, Anna" <anna@x.com>, bob@y.org; Carl <c@z.io>');
    expect(list.map((a) => a.email)).toEqual(["anna@x.com", "bob@y.org", "c@z.io"]);
    expect(list[0].name).toBe("Lee, Anna");
  });

  it("formats addresses with quoting when needed", () => {
    expect(formatAddress({ name: "Lee, Anna", email: "a@x.com" })).toBe('"Lee, Anna" <a@x.com>');
    expect(formatAddress({ name: "Bob", email: "b@x.com" })).toBe("Bob <b@x.com>");
    expect(formatAddress({ name: null, email: "b@x.com" })).toBe("b@x.com");
  });

  it("validates emails", () => {
    expect(isValidEmail("a@b.co")).toBe(true);
    expect(isValidEmail("nope")).toBe(false);
    expect(isValidEmail("a@b")).toBe(false);
  });
});

describe("dates", () => {
  const now = new Date(2026, 11, 9, 15, 30); // Wed Dec 9 2026

  it("buckets into sections", () => {
    expect(dateSection(ts(new Date(2026, 11, 9, 8, 0)), now)).toBe("today");
    expect(dateSection(ts(new Date(2026, 11, 8, 23, 0)), now)).toBe("yesterday");
    expect(dateSection(ts(new Date(2026, 11, 4, 12, 0)), now)).toBe("week");
    expect(dateSection(ts(new Date(2026, 11, 1, 12, 0)), now)).toBe("month");
    expect(dateSection(ts(new Date(2026, 10, 20, 12, 0)), now)).toBe("earlier");
  });

  it("formats list dates", () => {
    expect(formatListDate(ts(new Date(2026, 11, 9, 9, 5)), now)).toBe("09:05");
    expect(formatListDate(ts(new Date(2026, 11, 8, 9, 5)), now)).toBe("Yesterday");
    expect(formatListDate(ts(new Date(2026, 11, 7, 9, 5)), now)).toBe("Mon");
    expect(formatListDate(ts(new Date(2026, 10, 3, 9, 5)), now)).toBe("Nov 3");
    expect(formatListDate(ts(new Date(2025, 10, 3, 9, 5)), now)).toBe("Nov 3, 2025");
  });

  it("formats sizes", () => {
    expect(formatSize(500)).toBe("500 B");
    expect(formatSize(2048)).toBe("2 KB");
    expect(formatSize(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });
});

describe("reply recipients", () => {
  const me = "me@work.dev";
  const msg = {
    from: { name: "Anna", email: "anna@x.com" },
    to: [{ name: "Me", email: "ME@work.dev" }, { name: "Bob", email: "bob@x.com" }],
    cc: [{ name: null, email: "carl@x.com" }, { name: null, email: "anna@x.com" }],
    replyTo: [],
  };

  it("reply goes to the sender only", () => {
    const r = replyRecipients(msg, [me], "reply");
    expect(r.to.map((a) => a.email)).toEqual(["anna@x.com"]);
    expect(r.cc).toEqual([]);
  });

  it("reply all excludes my own address and duplicates", () => {
    const r = replyRecipients(msg, [me], "replyAll");
    expect(r.to.map((a) => a.email)).toEqual(["anna@x.com", "bob@x.com"]);
    expect(r.cc.map((a) => a.email)).toEqual(["carl@x.com"]);
  });

  it("honours Reply-To", () => {
    const r = replyRecipients({ ...msg, replyTo: [{ name: null, email: "list@x.com" }] }, [me], "reply");
    expect(r.to.map((a) => a.email)).toEqual(["list@x.com"]);
  });

  it("replying to my own sent message goes to its recipients", () => {
    const sent = { from: { name: "Me", email: me }, to: [{ name: "Bob", email: "bob@x.com" }], cc: [], replyTo: [] };
    expect(replyRecipients(sent, [me], "reply").to.map((a) => a.email)).toEqual(["bob@x.com"]);
    expect(replyRecipients(sent, [me], "replyAll").to.map((a) => a.email)).toEqual(["bob@x.com"]);
  });

  it("forward starts empty", () => {
    expect(replyRecipients(msg, [me], "forward")).toEqual({ to: [], cc: [] });
  });

  it("prefixes subjects once", () => {
    expect(prefixedSubject("Hello", "reply")).toBe("Re: Hello");
    expect(prefixedSubject("RE: Hello", "replyAll")).toBe("RE: Hello");
    expect(prefixedSubject("Hello", "forward")).toBe("Fwd: Hello");
    expect(prefixedSubject("Fwd: Hello", "forward")).toBe("Fwd: Hello");
  });
});

describe("mailto", () => {
  it("parses recipients and fields", () => {
    const s = parseMailto("mailto:a@x.com,b@y.org?cc=c%40z.io&subject=Hello%20there&body=Line%201%0ALine%202");
    expect(s.to.map((a) => a.email)).toEqual(["a@x.com", "b@y.org"]);
    expect(s.cc.map((a) => a.email)).toEqual(["c@z.io"]);
    expect(s.subject).toBe("Hello there");
    expect(s.body).toBe("Line 1\nLine 2");
  });

  it("handles a bare mailto", () => {
    expect(parseMailto("mailto:someone@example.com").to).toEqual([{ name: null, email: "someone@example.com" }]);
  });
});
