import { addDays, addHours, startOfHour } from "date-fns";
import type { EventInput } from "@/lib/types";
import { dateKey, systemTimeZone } from "./dates";

/** Start/end of a new event as sent to the backend: date keys (exclusive end) or UTC instants. */
export function wireTimes(start: Date, end: Date, allDay: boolean): { start: string; end: string } {
  if (allDay) {
    const endKey = end > start ? dateKey(end) : dateKey(addDays(start, 1));
    return { start: dateKey(start), end: endKey };
  }
  return { start: start.toISOString(), end: end.toISOString() };
}

export function newEventInput(p: {
  calendarId: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
}): EventInput {
  return {
    calendarId: p.calendarId,
    title: p.title.trim(),
    description: null,
    location: null,
    allDay: p.allDay,
    ...wireTimes(p.start, p.end, p.allDay),
    timeZone: systemTimeZone(),
    recurrence: [],
    attendees: [],
    useDefaultReminders: true,
    reminders: [],
    colorId: null,
    addConference: false,
    // Google marks new all-day events as free and timed ones as busy.
    transparent: p.allDay,
  };
}

/** The next whole hour on `day` (today: after now; other days: 9:00), lasting an hour. */
export function defaultSlot(day: Date): { start: Date; end: Date } {
  const now = new Date();
  let start: Date;
  if (dateKey(day) === dateKey(now)) start = addHours(startOfHour(now), 1);
  else {
    start = new Date(day);
    start.setHours(9, 0, 0, 0);
  }
  return { start, end: addHours(start, 1) };
}
