import { useEffect } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { isTauri } from "./ipc";
import type { CoreEvent, OpenTarget } from "./types";

export const CORE_EVENT = "snail://core";
export const OPEN_EVENT = "snail://open";
export const MAILTO_EVENT = "snail://mailto";

type Handlers = {
  onOpen?: (target: OpenTarget) => void;
  onMailto?: (url: string) => void;
  onCoreEvent?: (event: CoreEvent) => void;
};

/** Query keys refreshed by each kind of change. */
export function invalidateFor(qc: QueryClient, event: CoreEvent) {
  if (event.type === "changed") {
    const c = event.payload;
    if (c.accounts) qc.invalidateQueries({ queryKey: ["accounts"] });
    if (c.folders) qc.invalidateQueries({ queryKey: ["folders"] });
    if (c.mail) {
      qc.invalidateQueries({ queryKey: ["threads"] });
      qc.invalidateQueries({ queryKey: ["thread"] });
      qc.invalidateQueries({ queryKey: ["unread"] });
    }
    if (c.logos) qc.invalidateQueries({ queryKey: ["logo"] });
    if (c.calendar) {
      qc.invalidateQueries({ queryKey: ["calendars"] });
      qc.invalidateQueries({ queryKey: ["events"] });
    }
  } else if (event.type === "syncStatus") {
    qc.invalidateQueries({ queryKey: ["accounts"] });
  }
}

/** Subscribes to backend events for the lifetime of the app. */
export function useBackendEvents(qc: QueryClient, handlers: Handlers) {
  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    const unlisten: Array<() => void> = [];

    (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const subs = await Promise.all([
        listen<CoreEvent>(CORE_EVENT, (e) => {
          invalidateFor(qc, e.payload);
          handlers.onCoreEvent?.(e.payload);
        }),
        listen<OpenTarget>(OPEN_EVENT, (e) => handlers.onOpen?.(e.payload)),
        listen<string>(MAILTO_EVENT, (e) => handlers.onMailto?.(e.payload)),
      ]);
      if (disposed) subs.forEach((u) => u());
      else unlisten.push(...subs);
    })();

    return () => {
      disposed = true;
      unlisten.forEach((u) => u());
    };
    // Handlers are read through the ref-like object; subscribe once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc]);
}
