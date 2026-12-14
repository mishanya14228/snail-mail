import { useEffect } from "react";
import { create } from "zustand";
import { isTauri } from "@/lib/ipc";

/** A web page pinned in the Pages section. */
export interface PinnedPage {
  id: string;
  name: string;
  url: string;
}

/** What the page's webview reports while it runs (not saved). */
export interface PageLive {
  loading: boolean;
  url: string | null;
  title: string | null;
}

const STORAGE_KEY = "snail.pages";
export const PAGE_EVENT = "snail://page";

interface Saved {
  pages: PinnedPage[];
  selectedId: string | null;
}

function load(): Saved {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const v = JSON.parse(raw) as Partial<Saved>;
      const pages = Array.isArray(v.pages)
        ? v.pages.filter(
            (p): p is PinnedPage =>
              !!p && typeof p.id === "string" && typeof p.url === "string" && typeof p.name === "string",
          )
        : [];
      const selectedId = pages.some((p) => p.id === v.selectedId) ? (v.selectedId ?? null) : (pages[0]?.id ?? null);
      return { pages, selectedId };
    }
  } catch {
    // A damaged entry starts the list over.
  }
  return { pages: [], selectedId: null };
}

/**
 * Turns what the user typed into a web address: adds https:// when there is no scheme, and
 * rejects anything that is not http(s). Returns null when it is not usable.
 */
export function normalizeUrl(input: string): string | null {
  const s = input.trim();
  if (!s || /\s/.test(s)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname.includes(".") && u.hostname !== "localhost") return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** "claude.ai" for https://claude.ai/artifact/…; the address itself when it does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function newId(): string {
  return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

interface PagesState extends Saved {
  live: Record<string, PageLive>;
  adding: boolean;
  setAdding: (adding: boolean) => void;
  add: (name: string, url: string) => string;
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
  select: (id: string) => void;
  report: (id: string, update: Partial<PageLive>) => void;
}

export const usePages = create<PagesState>((set, get) => ({
  ...load(),
  live: {},
  adding: false,
  setAdding: (adding) => set({ adding }),
  add: (name, url) => {
    const id = newId();
    set((s) => ({ pages: [...s.pages, { id, name: name.trim() || hostOf(url), url }], selectedId: id }));
    return id;
  },
  rename: (id, name) =>
    set((s) => ({ pages: s.pages.map((p) => (p.id === id && name.trim() ? { ...p, name: name.trim() } : p)) })),
  remove: (id) => {
    const { pages, selectedId } = get();
    const at = pages.findIndex((p) => p.id === id);
    const rest = pages.filter((p) => p.id !== id);
    const next = selectedId === id ? (rest[Math.min(at, rest.length - 1)]?.id ?? null) : selectedId;
    set((s) => {
      const live = { ...s.live };
      delete live[id];
      return { pages: rest, selectedId: next, live };
    });
  },
  select: (selectedId) => set({ selectedId }),
  report: (id, update) =>
    set((s) => {
      const before: PageLive = s.live[id] ?? { loading: false, url: null, title: null };
      return { live: { ...s.live, [id]: { ...before, ...update } } };
    }),
}));

usePages.subscribe((s, prev) => {
  if (s.pages === prev.pages && s.selectedId === prev.selectedId) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ pages: s.pages, selectedId: s.selectedId } satisfies Saved));
  } catch {
    // Storage full or unavailable: the list lasts for this session.
  }
});

interface PageEvent {
  id: string;
  loading?: boolean;
  url?: string;
  title?: string;
}

/** Keeps each page's loading state, address and title current while the app runs. */
export function usePageEvents() {
  useEffect(() => {
    if (!isTauri) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<PageEvent>(PAGE_EVENT, ({ payload }) => {
        const update: Partial<PageLive> = {};
        if (payload.loading !== undefined) update.loading = payload.loading;
        if (payload.url !== undefined) update.url = payload.url;
        if (payload.title !== undefined) update.title = payload.title;
        usePages.getState().report(payload.id, update);
      }).then((u) => {
        if (disposed) u();
        else unlisten = u;
      }),
    );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
