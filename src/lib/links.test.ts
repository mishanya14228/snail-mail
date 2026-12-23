import { describe, expect, it } from "vitest";
import { cutMiddle, describeLink } from "./links";

describe("describeLink", () => {
  it("splits web links into scheme, host and the rest", () => {
    expect(describeLink("https://help.northwind.example/articles/billing?x=1", "billing help")).toEqual({
      kind: "web",
      scheme: "https://",
      host: "help.northwind.example",
      rest: "/articles/billing?x=1",
      full: "https://help.northwind.example/articles/billing?x=1",
      warn: false,
    });
    expect(describeLink("http://northwind.example/", "Home")).toMatchObject({ host: "northwind.example", rest: "" });
  });

  it("cuts long addresses in the middle", () => {
    const info = describeLink(`https://links.example/c?${"a".repeat(200)}end`, "Unsubscribe", 30);
    expect(info).toMatchObject({ kind: "web" });
    const rest = (info as { rest: string }).rest;
    expect(rest).toHaveLength(30);
    expect(rest.startsWith("/c?a")).toBe(true);
    expect(rest.endsWith("aend")).toBe(true);
  });

  it("warns when the text shows another domain", () => {
    expect(describeLink("https://northwind-verify.example/login", "www.northwind.example/account")).toMatchObject({
      warn: true,
    });
    expect(describeLink("https://northwind-verify.example/login", "https://northwind.example")).toMatchObject({
      warn: true,
    });
  });

  it("does not warn for the same site, subdomains or plain words", () => {
    expect(describeLink("https://www.northwind.example/a", "northwind.example")).toMatchObject({ warn: false });
    expect(describeLink("https://billing.northwind.example/a", "northwind.example/billing")).toMatchObject({
      warn: false,
    });
    expect(describeLink("https://elsewhere.example/a", "View invoice")).toMatchObject({ warn: false });
    expect(describeLink("https://elsewhere.example/a", "e.g. see this")).toMatchObject({ warn: false });
  });

  it("shows the address of mailto links", () => {
    expect(describeLink("mailto:billing@northwind.example?subject=Hi", "write to us")).toEqual({
      kind: "mail",
      address: "billing@northwind.example",
      warn: false,
    });
    expect(describeLink("mailto:a%2Bb@x.example", "a+b@x.example")).toMatchObject({
      address: "a+b@x.example",
      warn: false,
    });
    expect(describeLink("mailto:other@x.example", "support@northwind.example")).toMatchObject({ warn: true });
  });

  it("ignores anchors and keeps other schemes as written", () => {
    expect(describeLink("#top", "Top")).toBeNull();
    expect(describeLink("", "x")).toBeNull();
    expect(describeLink("tel:+15550100", "Call us")).toEqual({ kind: "other", full: "tel:+15550100" });
  });
});

describe("cutMiddle", () => {
  it("leaves short strings alone", () => {
    expect(cutMiddle("abc", 10)).toBe("abc");
    expect(cutMiddle("abcdefghij", 5)).toBe("abc…j");
  });
});
