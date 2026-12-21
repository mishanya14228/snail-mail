import { create } from "zustand";
import type { Mailbox } from "./types";

export type Mode = "mail" | "calendar" | "pages" | "settings";
export type MainMode = Exclude<Mode, "settings">;
export type SettingsTab = "accounts" | "general" | "mcp" | "diagnostics";
export type CalendarView = "day" | "4day" | "week" | "month" | "schedule";

interface UiState {
  mode: Mode;
  setMode: (mode: Mode) => void;
  /** Where to go back to when settings close. */
  lastMainMode: MainMode;

  settingsTab: SettingsTab;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;

  // Mail
  mailbox: Mailbox;
  setMailbox: (mailbox: Mailbox) => void;
  selectedThreadId: number | null;
  selectThread: (id: number | null) => void;

  // Calendar
  calendarView: CalendarView;
  setCalendarView: (view: CalendarView) => void;
  /** Anchor day of the visible range, "YYYY-MM-DD" (local). */
  calendarDate: string;
  setCalendarDate: (date: string) => void;

  commandOpen: boolean;
  setCommandOpen: (open: boolean) => void;
}

export function todayKey(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export const useUi = create<UiState>((set, get) => ({
  mode: "mail",
  lastMainMode: "mail",
  setMode: (mode) => set(mode === "settings" ? { mode } : { mode, lastMainMode: mode }),

  settingsTab: "accounts",
  openSettings: (tab) => set({ mode: "settings", settingsTab: tab ?? get().settingsTab }),
  closeSettings: () => set({ mode: get().lastMainMode }),

  mailbox: { kind: "unified", role: "inbox" },
  setMailbox: (mailbox) => set({ mailbox, selectedThreadId: null, mode: "mail", lastMainMode: "mail" }),
  selectedThreadId: null,
  selectThread: (id) => set({ selectedThreadId: id }),

  calendarView: "week",
  setCalendarView: (calendarView) => set({ calendarView }),
  calendarDate: todayKey(),
  setCalendarDate: (calendarDate) => set({ calendarDate }),

  commandOpen: false,
  setCommandOpen: (commandOpen) => set({ commandOpen }),
}));
