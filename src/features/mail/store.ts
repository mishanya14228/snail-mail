import { create } from "zustand";
import type { Mailbox, SearchScope } from "@/lib/types";
import { NO_FILTER, type ListFilter } from "./sections";

export interface Toast {
  id: number;
  message: string;
  undoToken?: string | null;
  tone?: "default" | "error";
  /** A second button, e.g. "Show in Finder". */
  action?: { label: string; run: () => void };
}

interface MailState {
  /** Threads checked for bulk actions (⌘-click / ⇧-click). */
  checked: number[];
  anchor: number | null;
  setChecked: (ids: number[], anchor?: number | null) => void;
  clearChecked: () => void;

  /** All / Unread and the account chips above the thread list; reset when the mailbox changes. */
  listFilter: ListFilter;
  setListFilter: (patch: Partial<ListFilter>) => void;

  /** Mailbox to return to when a search is cleared. */
  beforeSearch: Mailbox | null;
  setBeforeSearch: (m: Mailbox | null) => void;

  /** The last chosen search scope; new searches start with it. */
  searchScope: SearchScope;
  setSearchScope: (scope: SearchScope) => void;

  /** Accounts whose folders are shown in the sidebar; the rest stay collapsed. Remembered across launches. */
  openAccounts: string[];
  toggleAccount: (id: string) => void;

  toasts: Toast[];
  pushToast: (t: Omit<Toast, "id">) => number;
  dismissToast: (id: number) => void;

  helpOpen: boolean;
  setHelpOpen: (open: boolean) => void;

  /** Bumped to ask the search field to take focus. */
  focusSearchTick: number;
  focusSearch: () => void;
}

let toastId = 1;

const OPEN_ACCOUNTS_KEY = "snail.openAccounts";

function savedOpenAccounts(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(OPEN_ACCOUNTS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const SCOPE_KEY = "snail.searchScope";
const SCOPES: SearchScope[] = ["sender", "senderSubject", "all"];

function savedScope(): SearchScope {
  try {
    const v = localStorage.getItem(SCOPE_KEY) as SearchScope | null;
    return v && SCOPES.includes(v) ? v : "all";
  } catch {
    return "all";
  }
}

export const useMail = create<MailState>((set) => ({
  checked: [],
  anchor: null,
  setChecked: (ids, anchor) =>
    set((s) => ({
      checked: ids,
      anchor: anchor === undefined ? s.anchor : anchor,
    })),
  clearChecked: () => set({ checked: [], anchor: null }),

  listFilter: NO_FILTER,
  setListFilter: (patch) => set((s) => ({ listFilter: { ...s.listFilter, ...patch } })),

  beforeSearch: null,
  setBeforeSearch: (beforeSearch) => set({ beforeSearch }),

  searchScope: savedScope(),
  setSearchScope: (searchScope) => {
    try {
      localStorage.setItem(SCOPE_KEY, searchScope);
    } catch {
      // Private mode or no storage: the choice lasts until the app closes.
    }
    set({ searchScope });
  },

  openAccounts: savedOpenAccounts(),
  toggleAccount: (id) =>
    set((s) => {
      const openAccounts = s.openAccounts.includes(id)
        ? s.openAccounts.filter((a) => a !== id)
        : [...s.openAccounts, id];
      try {
        localStorage.setItem(OPEN_ACCOUNTS_KEY, JSON.stringify(openAccounts));
      } catch {
        // No storage: the choice lasts until the app closes.
      }
      return { openAccounts };
    }),

  toasts: [],
  pushToast: (t) => {
    const id = toastId++;
    // One toast at a time keeps the undo target unambiguous.
    set({ toasts: [{ ...t, id }] });
    return id;
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  helpOpen: false,
  setHelpOpen: (helpOpen) => set({ helpOpen }),

  focusSearchTick: 0,
  focusSearch: () => set((s) => ({ focusSearchTick: s.focusSearchTick + 1 })),
}));
