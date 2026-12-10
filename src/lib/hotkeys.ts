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

export function eventToCombo(e: KeyboardEvent): string {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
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
