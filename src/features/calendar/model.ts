import { useMemo } from "react";
import type { CSSProperties } from "react";
import { useSettings } from "@/lib/queries";
import type { CalendarInfo, EventInstance } from "@/lib/types";
import { eventColor, textOn } from "./colors";
import { eventBounds } from "./dates";
import { useCalendars, useEvents } from "./queries";

const DAY_MS = 86_400_000;

/** An event instance ready to draw. */
export interface CalEvent {
  key: string;
  ev: EventInstance;
  cal: CalendarInfo | undefined;
  start: Date;
  end: Date;
  allDay: boolean;
  /** Drawn as a bar in the all-day row / month bars (all-day, or timed lasting a day or more). */
  spansRow: boolean;
  color: string;
  past: boolean;
  declined: boolean;
  /** Invitation not answered yet, or answered "maybe". */
  pending: boolean;
}

export const eventKey = (ev: Pick<EventInstance, "calendarId" | "eventId">) => `${ev.calendarId}|${ev.eventId}`;

export function toCalEvent(ev: EventInstance, cal: CalendarInfo | undefined, now = Date.now()): CalEvent {
  const { start, end } = eventBounds(ev);
  return {
    key: eventKey(ev),
    ev,
    cal,
    start,
    end,
    allDay: ev.allDay,
    spansRow: ev.allDay || end.getTime() - start.getTime() >= DAY_MS,
    color: eventColor(ev, cal),
    past: end.getTime() <= now,
    declined: ev.selfResponse === "declined",
    pending: ev.selfResponse === "needsAction" || ev.selfResponse === "tentative" || ev.status === "tentative",
  };
}

export function sortEvents(a: CalEvent, b: CalEvent): number {
  return (
    a.start.getTime() - b.start.getTime() ||
    b.end.getTime() - b.start.getTime() - (a.end.getTime() - a.start.getTime()) ||
    a.ev.title.localeCompare(b.ev.title)
  );
}

/** Events in [start, end) from visible calendars, with display flags. */
export function useVisibleEvents(start: Date, end: Date) {
  const cals = useCalendars();
  const events = useEvents(start, end);
  const settings = useSettings();
  const showDeclined = settings.data?.showDeclined ?? true;

  const list = useMemo(() => {
    const byId = new Map((cals.data ?? []).map((c) => [c.id, c]));
    const now = Date.now();
    return (events.data ?? [])
      .filter((ev) => ev.status !== "cancelled")
      .filter((ev) => byId.get(ev.calendarId)?.visible ?? false)
      .filter((ev) => showDeclined || ev.selfResponse !== "declined")
      .map((ev) => toCalEvent(ev, byId.get(ev.calendarId), now))
      .sort(sortEvents);
  }, [cals.data, events.data, showDeclined]);

  return { events: list, isLoading: events.isLoading || cals.isLoading, isFetching: events.isFetching };
}

/** Colors and decorations of an event block, following Google Calendar's conventions. */
export function eventLook(e: CalEvent, dimPast: boolean): { style: CSSProperties; className: string } {
  const c = e.color;
  const faded = dimPast && e.past;
  if (e.ev.eventType === "workingLocation") {
    return {
      style: { color: "var(--muted)", borderColor: "var(--line-strong)", background: "var(--bg)" },
      className: "border",
    };
  }
  if (e.declined) {
    return {
      style: {
        background: "var(--bg)",
        color: `color-mix(in srgb, ${c} 70%, var(--fg))`,
        borderColor: `color-mix(in srgb, ${c} 55%, var(--bg))`,
        opacity: faded ? 0.55 : 0.8,
      },
      className: "border line-through",
    };
  }
  if (e.pending) {
    return {
      style: {
        background: `repeating-linear-gradient(135deg, var(--bg) 0 6px, color-mix(in srgb, ${c} 12%, var(--bg)) 6px 12px)`,
        color: `color-mix(in srgb, ${c} 75%, var(--fg))`,
        borderColor: c,
        opacity: faded ? 0.6 : 1,
      },
      className: "border",
    };
  }
  if (e.ev.eventType === "outOfOffice") {
    return {
      style: {
        background: `repeating-linear-gradient(135deg, ${c} 0 8px, color-mix(in srgb, ${c} 78%, white) 8px 16px)`,
        color: textOn(c),
        opacity: faded ? 0.55 : 1,
      },
      className: "",
    };
  }
  if (faded) {
    // Pale fill with a darker tint of the same color for text: readable in light and dark themes.
    return {
      style: {
        background: `color-mix(in srgb, ${c} 32%, var(--bg))`,
        color: `color-mix(in srgb, ${c} 50%, var(--fg))`,
      },
      className: "",
    };
  }
  return { style: { background: c, color: e.cal?.fgColor && !e.ev.color ? e.cal.fgColor : textOn(c) }, className: "" };
}
