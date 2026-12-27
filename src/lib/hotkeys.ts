import { useEffect, useRef } from "react";

/**
 * Key map entry. Keys use KeyboardEvent.key plus modifiers, e.g. "e", "shift+r", "#",
 * "meta+k", "meta+enter", "escape", "arrowdown".
 */
export type HotkeyMap = Record<string, (e: KeyboardEvent) => void>;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

// What each key prints on a US layout, plain and with Shift, by its physical position.
const US_KEYS: Record<string, [string, string]> = {
  Digit1: ["1", "!"],
  Digit2: ["2", "@"],
  Digit3: ["3", "#"],
  Digit4: ["4", "$"],
  Digit5: ["5", "%"],
  Digit6: ["6", "^"],
  Digit7: ["7", "&"],
  Digit8: ["8", "*"],
  Digit9: ["9", "("],
  Digit0: ["0", ")"],
  Minus: ["-", "_"],
  Equal: ["=", "+"],
  BracketLeft: ["[", "{"],
  BracketRight: ["]", "}"],
  Backslash: ["\\", "|"],
  Semicolon: [";", ":"],
  Quote: ["'", '"'],
  Comma: [",", "<"],
  Period: [".", ">"],
  Slash: ["/", "?"],
  Backquote: ["`", "~"],
};

/**
 * The key a shortcut should match, lowercased. On a layout that types other letters
 * (Russian, Greek…), a key that prints a non-Latin character counts as the US key in the
 * same place, so "D" is the key labelled D whatever the input language. A Latin layout
 * keeps its own letters (on AZERTY, "A" stays where A is printed).
 */
export function shortcutKey(e: KeyboardEvent): string {
  const key = e.key.toLowerCase();
  if (key.length !== 1 || key.charCodeAt(0) < 128) return key;
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  const us = US_KEYS[e.code];
  return us ? us[e.shiftKey ? 1 : 0] : key;
}

export function eventToCombo(e: KeyboardEvent): string {
  const key = shortcutKey(e);
  const parts: string[] = [];
  if (e.metaKey) parts.push("meta");
  if (e.ctrlKey) parts.push("ctrl");
  if (e.altKey) parts.push("alt");
  // Shift is implied for symbols like "#" or "?", so only add it for letters and named keys.
  if (e.shiftKey && (/^[a-z]$/.test(key) || key.length > 1)) parts.push("shift");
  parts.push(key);
  return parts.join("+");
}

/**
 * Registers single-key shortcuts while `enabled`. Plain keys are ignored while the user types
 * in a field; combinations with ⌘ or Ctrl always fire. Handlers are read from a ref, so the map
 * may be recreated on every render.
 */
export function useHotkeys(map: HotkeyMap, enabled = true) {
  const ref = useRef(map);
  ref.current = map;

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const combo = eventToCombo(e);
      const handler = ref.current[combo];
      if (!handler) return;
      const withModifier = e.metaKey || e.ctrlKey;
      if (!withModifier && combo !== "escape" && isTypingTarget(e.target)) return;
      // Ignore keys while a dialog or popover owns focus, unless it is a modifier combo.
      if (!withModifier && document.querySelector("[data-hotkeys-blocked]")) return;
      e.preventDefault();
      handler(e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
