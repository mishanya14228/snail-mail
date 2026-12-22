import { create } from "zustand";
import type { EventInstance } from "@/lib/types";

/** Plain rectangle of the element a popover points at (DOMRect is not cloneable). */
export interface AnchorRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function rectOf(el: Element): AnchorRect {
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

export interface OpenEvent {
  calendarId: string;
  eventId: string;
  start: string;
  /** Null when opened from outside the grid (notification): the popover finds the element. */
  anchor: AnchorRect | null;
}

export interface Draft {
  start: Date;
  end: Date;
  allDay: boolean;
  anchor: AnchorRect | null;
}

export interface EditorState {
  /** Existing event being edited, or null when creating. */
  event: EventInstance | null;
  /** Prefill for a new event (from quick-create or the Create button). */
  draft: { start: Date; end: Date; allDay: boolean; title?: string; calendarId?: string } | null;
}

interface CalendarUiState {
  open: OpenEvent | null;
  openEvent: (o: OpenEvent) => void;
  closeEvent: () => void;

  quick: Draft | null;
  setQuick: (d: Draft | null) => void;

  editor: EditorState | null;
  openEditor: (e: EditorState) => void;
  closeEditor: () => void;

  /** Month "+N more" day list. */
  dayList: { date: string; anchor: AnchorRect } | null;
  setDayList: (d: { date: string; anchor: AnchorRect } | null) => void;

  /** Month shown by the sidebar's mini calendar ("YYYY-MM-01"); null follows the main view. */
  miniMonth: string | null;
  setMiniMonth: (m: string | null) => void;

  /** Event search: the query while search is open, null while it is closed. */
  search: string | null;
  setSearch: (q: string | null) => void;

  /** Days loaded by the schedule view, from its date forward. */
  scheduleDays: number;
  setScheduleDays: (n: number) => void;
  /** Days loaded by the schedule view before its date, as you scroll up. */
  scheduleBack: number;
  setScheduleBack: (n: number) => void;
  /** Bumped by Today, so the schedule scrolls back to its date even when it did not change. */
  scheduleJump: number;
  jumpSchedule: () => void;

  toast: { text: string; id: number } | null;
  showToast: (text: string) => void;
  clearToast: () => void;
}

let toastId = 0;

export const useCal = create<CalendarUiState>((set) => ({
  open: null,
  openEvent: (open) => set({ open, quick: null, dayList: null }),
  closeEvent: () => set({ open: null }),

  quick: null,
  setQuick: (quick) => set({ quick, open: null, dayList: null }),

  editor: null,
  openEditor: (editor) => set({ editor, open: null, quick: null, dayList: null }),
  closeEditor: () => set({ editor: null }),

  dayList: null,
  setDayList: (dayList) => set({ dayList, open: null, quick: null }),

  miniMonth: null,
  setMiniMonth: (miniMonth) => set({ miniMonth }),

  search: null,
  setSearch: (search) => set({ search }),

  scheduleDays: 60,
  setScheduleDays: (scheduleDays) => set({ scheduleDays }),
  scheduleBack: 0,
  setScheduleBack: (scheduleBack) => set({ scheduleBack }),
  scheduleJump: 0,
  jumpSchedule: () => set((s) => ({ scheduleJump: s.scheduleJump + 1 })),

  toast: null,
  showToast: (text) => set({ toast: { text, id: ++toastId } }),
  clearToast: () => set({ toast: null }),
}));

/** Closes every transient surface (popovers, quick-create, day list). */
export function closeTransient() {
  useCal.setState({ open: null, quick: null, dayList: null });
}

let dismissedAt = 0;

/** Called when a popover closes because the user clicked outside it. */
export function markDismissed() {
  dismissedAt = Date.now();
}

/**
 * Like Google Calendar, a click on empty grid space while a popover is open only closes the
 * popover. Returns true (and closes what is open) when that click should not create an event.
 */
export function consumeDismiss(): boolean {
  const s = useCal.getState();
  if (s.open || s.quick || s.dayList) {
    closeTransient();
    markDismissed();
    return true;
  }
  return Date.now() - dismissedAt < 350;
}
