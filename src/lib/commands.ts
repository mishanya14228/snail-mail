import { useEffect, useSyncExternalStore } from "react";

/** An entry in the ⌘K command palette. */
export interface PaletteCommand {
  id: string;
  title: string;
  /** Section heading in the palette, e.g. "Mail", "Calendar", "Go to". */
  group: string;
  /** Shortcut shown next to the title, e.g. "E" or "⌘N". */
  shortcut?: string;
  keywords?: string[];
  run: () => void;
}

const sources = new Map<string, PaletteCommand[]>();
const listeners = new Set<() => void>();
let snapshot: PaletteCommand[] = [];

function publish() {
  snapshot = [...sources.values()].flat();
  listeners.forEach((l) => l());
}

/**
 * Makes `commands` available in the palette while the calling component is mounted.
 * `source` identifies the caller; registering again replaces its previous commands.
 */
export function usePaletteCommands(source: string, commands: PaletteCommand[]) {
  useEffect(() => {
    sources.set(source, commands);
    publish();
    return () => {
      sources.delete(source);
      publish();
    };
  }, [source, commands]);
}

export function usePaletteRegistry(): PaletteCommand[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}
