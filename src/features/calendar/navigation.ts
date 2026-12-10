import { useUi } from "@/lib/store";
import { dateKey } from "./dates";
import { useCal } from "./store";

/**
 * Shows an event from outside the calendar (e.g. a reminder notification click): switches to
 * the calendar, jumps to the event's day and opens its details popover.
 */
export function openCalendarEvent(target: { calendarId: string; eventId: string; start: string }) {
  const ui = useUi.getState();
  ui.setMode("calendar");
  const day = /^\d{4}-\d{2}-\d{2}$/.test(target.start) ? target.start : dateKey(new Date(target.start));
  ui.setCalendarDate(day);
  // Schedule lists start at the anchor; month and time grids include it.
  useCal.getState().openEvent({ calendarId: target.calendarId, eventId: target.eventId, start: target.start, anchor: null });
}
