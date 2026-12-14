import { describe, expect, it } from "vitest";
import { hostOf, normalizeUrl } from "./store";

describe("normalizeUrl", () => {
  it("adds https:// to a bare address", () => {
    expect(normalizeUrl(" claude.ai/artifact/abc ")).toBe("https://claude.ai/artifact/abc");
  });
  it("keeps http and https addresses", () => {
    expect(normalizeUrl("http://localhost:3000/x")).toBe("http://localhost:3000/x");
    expect(normalizeUrl("https://example.com")).toBe("https://example.com/");
  });
  it("rejects what is not a web page", () => {
    for (const bad of ["", "not a url", "javascript:alert(1)", "file:///etc/passwd", "intranet"]) {
      expect(normalizeUrl(bad)).toBeNull();
    }
  });
});

describe("hostOf", () => {
  it("shows the site without www", () => {
    expect(hostOf("https://www.claude.ai/artifact/abc")).toBe("claude.ai");
    expect(hostOf("nonsense")).toBe("nonsense");
  });
});
