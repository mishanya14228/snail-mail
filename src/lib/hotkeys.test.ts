import { describe, expect, it } from "vitest";
import { eventToCombo, shortcutKey } from "./hotkeys";

const key = (key: string, code: string, mods: Partial<KeyboardEventInit> = {}) =>
  new KeyboardEvent("keydown", { key, code, ...mods });

describe("shortcuts on other keyboard layouts", () => {
  it("match Latin keys by their own letter", () => {
    expect(eventToCombo(key("d", "KeyD"))).toBe("d");
    expect(eventToCombo(key("R", "KeyR", { shiftKey: true }))).toBe("shift+r");
    // AZERTY: the key printed A sits where Q is on US.
    expect(shortcutKey(key("a", "KeyQ"))).toBe("a");
  });

  it("match non-Latin keys by their place on the keyboard", () => {
    expect(eventToCombo(key("в", "KeyD"))).toBe("d");
    expect(eventToCombo(key("з", "KeyP"))).toBe("p");
    expect(eventToCombo(key("К", "KeyR", { shiftKey: true }))).toBe("shift+r");
    expect(eventToCombo(key("л", "KeyK", { metaKey: true }))).toBe("meta+k");
    expect(eventToCombo(key("б", "Comma", { metaKey: true }))).toBe("meta+,");
    expect(eventToCombo(key("№", "Digit3", { shiftKey: true }))).toBe("#");
  });

  it("leave named keys alone", () => {
    expect(eventToCombo(key("Escape", "Escape"))).toBe("escape");
    expect(eventToCombo(key("ArrowDown", "ArrowDown"))).toBe("arrowdown");
  });
});
