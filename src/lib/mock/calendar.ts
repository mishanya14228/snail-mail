// Calendar fixtures and handlers for the browser preview. Everything is generated relative to
// today, so the week view always has something to show: a daily stand-up, a three-way overlap,
// a multi-day trip, holidays, an event across midnight, a declined meeting, an open invitation,
// focus time and working-location chips, spread over two accounts and six calendars.

import type {
  Attendee,
  CalendarInfo,
  ColorOption,
  EditScope,
  EventDetail,
  EventInput,
  EventInstance,
  Reminder,
  RsvpResponse,
} from "../types";
import { MOCK_NOW, type Handlers } from "./types";

// ---------------------------------------------------------------------------------------------
// Helpers

const DAY = 86_400_000;

function startOfToday(): Date {
  const d = new Date(MOCK_NOW);
  d.setHours(0, 0, 0, 0);
  return d;
}

const TODAY = startOfToday();

function day(offset: number): Date {
  const d = new Date(TODAY);
  d.setDate(d.getDate() + offset);
  return d;
}

function key(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function parseKey(k: string): Date {
  const [y, m, d] = k.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function compact(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

let idCounter = 1;
const newId = (prefix = "evt") => `${prefix}${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// ---------------------------------------------------------------------------------------------
// Calendars

const WORK = "acc-work";
const PERSONAL = "acc-personal";

function cal(
  accountId: string,
  remoteId: string,
  name: string,
  color: string,
  accessRole: string,
  extra: Partial<CalendarInfo> = {},
): CalendarInfo {
  return {
    id: `${accountId}:${remoteId}`,
    accountId,
    remoteId,
    name,
    description: null,
    color,
    fgColor: "#ffffff",
    accessRole,
    primary: false,
    visible: true,
    timeZone: "Europe/Berlin",
    defaultReminders: accessRole === "owner" || accessRole === "writer" ? [{ method: "popup", minutes: 10 }] : [],
    ...extra,
  };
}

const calendars: CalendarInfo[] = [
  cal(WORK, "alex@northwind.dev", "Alex Morgan", "#039be5", "owner", { primary: true }),
  cal(WORK, "team.northwind@group.calendar.google.com", "Team Northwind", "#33b679", "writer"),
  cal(WORK, "en.usa#holiday@group.v.calendar.google.com", "Holidays in United States", "#0b8043", "reader"),
  cal(WORK, "addressbook#contacts@group.v.calendar.google.com", "Birthdays", "#7986cb", "reader"),
  cal(PERSONAL, "alex.morgan@fastmail.example", "Personal", "#8e24aa", "owner", { primary: true }),
  cal(PERSONAL, "family.morgan@group.calendar.example", "Family", "#f4511e", "writer"),
];

const [PRIMARY, TEAM, HOLIDAYS, BIRTHDAYS, PERSONAL_CAL, FAMILY] = calendars.map((c) => c.id);

const COLORS: ColorOption[] = [
  { id: "1", background: "#7986cb", foreground: "#ffffff" },
  { id: "2", background: "#33b679", foreground: "#ffffff" },
  { id: "3", background: "#8e24aa", foreground: "#ffffff" },
  { id: "4", background: "#e67c73", foreground: "#ffffff" },
  { id: "5", background: "#f6bf26", foreground: "#1d1d1d" },
  { id: "6", background: "#f4511e", foreground: "#ffffff" },
  { id: "7", background: "#039be5", foreground: "#ffffff" },
  { id: "8", background: "#616161", foreground: "#ffffff" },
  { id: "9", background: "#3f51b5", foreground: "#ffffff" },
  { id: "10", background: "#0b8043", foreground: "#ffffff" },
  { id: "11", background: "#d50000", foreground: "#ffffff" },
];

const colorById = (id: string | null | undefined) => COLORS.find((c) => c.id === id)?.background ?? null;

// ---------------------------------------------------------------------------------------------
// People

const PEOPLE = {
  me: { email: "alex@northwind.dev", name: "Alex Morgan" },
  priya: { email: "priya.shah@northwind.dev", name: "Priya Shah" },
  marcus: { email: "marcus.chen@northwind.dev", name: "Marcus Chen" },
  lena: { email: "lena.fischer@northwind.dev", name: "Lena Fischer" },
  diego: { email: "diego.ramos@contoso.example", name: "Diego Ramos" },
  sam: { email: "sam.lee@fastmail.example", name: "Sam Lee" },
};

type Person = (typeof PEOPLE)[keyof typeof PEOPLE];

function attendees(organizer: Person, others: [Person, string][], selfResponse: string): Attendee[] {
  const list: Attendee[] = [
    { email: organizer.email, name: organizer.name, response: "accepted", organizer: true, isSelf: organizer === PEOPLE.me, optional: false, resource: false },
  ];
  for (const [p, response] of others) {
    list.push({ email: p.email, name: p.name, response, organizer: false, isSelf: false, optional: false, resource: false });
  }
  if (organizer !== PEOPLE.me) {
    list.push({ email: PEOPLE.me.email, name: PEOPLE.me.name, response: selfResponse, organizer: false, isSelf: true, optional: false, resource: false });
  }
  return list;
}

// ---------------------------------------------------------------------------------------------
// Events

interface Extra {
  description?: string | null;
  attendees?: Attendee[];
  organizer?: Person;
  recurrence?: string[];
  reminders?: Reminder[] | null;
  colorId?: string | null;
}

let events: EventInstance[] = [];
const extras = new Map<string, Extra>();
/** Recurrence lines per series, keyed by `${calendarId}|${seriesId}`. */
const seriesRules = new Map<string, string[]>();

const ekey = (calendarId: string, eventId: string) => `${calendarId}|${eventId}`;

function writable(calendarId: string): boolean {
  const c = calendars.find((x) => x.id === calendarId);
  return !!c && (c.accessRole === "owner" || c.accessRole === "writer");
}

function base(calendarId: string, eventId: string, title: string): EventInstance {
  return {
    calendarId,
    eventId,
    recurringEventId: null,
    title,
    location: null,
    allDay: false,
    start: "",
    end: "",
    color: null,
    status: "confirmed",
    selfResponse: null,
    attendeeCount: 0,
    organizerSelf: true,
    conferenceUrl: null,
    htmlLink: `https://calendar.google.com/calendar/event?eid=${eventId}`,
    eventType: "default",
    transparent: false,
    canEdit: writable(calendarId),
  };
}

function timed(
  calendarId: string,
  title: string,
  offset: number,
  startHour: number,
  startMinute: number,
  durationMinutes: number,
  props: Partial<EventInstance> = {},
  extra: Extra = {},
): EventInstance {
  const start = day(offset);
  start.setHours(startHour, startMinute, 0, 0);
  const end = new Date(start.getTime() + durationMinutes * 60_000);
  const ev: EventInstance = { ...base(calendarId, props.eventId ?? newId(), title), ...props, start: start.toISOString(), end: end.toISOString() };
  finalize(ev, extra);
  return ev;
}

function allDay(calendarId: string, title: string, offset: number, days: number, props: Partial<EventInstance> = {}, extra: Extra = {}): EventInstance {
  const ev: EventInstance = {
    ...base(calendarId, props.eventId ?? newId(), title),
    ...props,
    allDay: true,
    start: key(day(offset)),
    end: key(day(offset + days)),
  };
  finalize(ev, extra);
  return ev;
}

function finalize(ev: EventInstance, extra: Extra) {
  if (extra.attendees) {
    ev.attendeeCount = extra.attendees.length;
    const self = extra.attendees.find((a) => a.isSelf);
    ev.selfResponse = self?.response ?? null;
    ev.organizerSelf = (extra.organizer ?? PEOPLE.me) === PEOPLE.me;
  }
  ev.canEdit = writable(ev.calendarId) && ev.organizerSelf;
  if (extra.colorId) ev.color = colorById(extra.colorId);
  extras.set(ekey(ev.calendarId, ev.eventId), extra);
}

function series(
  calendarId: string,
  seriesId: string,
  rule: string,
  offsets: number[],
  make: (offset: number, eventId: string) => EventInstance,
) {
  seriesRules.set(ekey(calendarId, seriesId), [rule]);
  for (const offset of offsets) {
    const ev = make(offset, `${seriesId}_${compact(day(offset)).slice(0, 8)}`);
    ev.recurringEventId = seriesId;
    events.push(ev);
  }
}

function range(from: number, to: number, keep: (d: Date) => boolean): number[] {
  const out: number[] = [];
  for (let i = from; i <= to; i++) if (keep(day(i))) out.push(i);
  return out;
}

const isWeekday = (d: Date) => d.getDay() >= 1 && d.getDay() <= 5;

function nthWeekday(year: number, month: number, weekday: number, n: number): Date {
  if (n > 0) {
    const d = new Date(year, month, 1);
    const shift = (weekday - d.getDay() + 7) % 7;
    return new Date(year, month, 1 + shift + (n - 1) * 7);
  }
  const last = new Date(year, month + 1, 0);
  const shift = (last.getDay() - weekday + 7) % 7;
  return new Date(year, month, last.getDate() - shift);
}

function holidays(year: number): [string, Date][] {
  return [
    ["New Year's Day", new Date(year, 0, 1)],
    ["Martin Luther King Jr. Day", nthWeekday(year, 0, 1, 3)],
    ["Presidents' Day", nthWeekday(year, 1, 1, 3)],
    ["Memorial Day", nthWeekday(year, 4, 1, -1)],
    ["Juneteenth", new Date(year, 5, 19)],
    ["Independence Day", new Date(year, 6, 4)],
    ["Labor Day", nthWeekday(year, 8, 1, 1)],
    ["Columbus Day", nthWeekday(year, 9, 1, 2)],
    ["Veterans Day", new Date(year, 10, 11)],
    ["Thanksgiving Day", nthWeekday(year, 10, 4, 4)],
    ["Christmas Eve", new Date(year, 11, 24)],
    ["Christmas Day", new Date(year, 11, 25)],
    ["New Year's Eve", new Date(year, 11, 31)],
  ];
}

function build() {
  events = [];
  const meet = (code: string) => `https://meet.google.com/${code}`;

  // Daily stand-up on weekdays.
  series(TEAM, "standup", "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", range(-42, 56, isWeekday), (o, id) =>
    timed(TEAM, "Daily stand-up", o, 9, 30, 15, { eventId: id, conferenceUrl: meet("stn-dupx-qwe") }, {
      organizer: PEOPLE.priya,
      attendees: attendees(PEOPLE.priya, [[PEOPLE.marcus, "accepted"], [PEOPLE.lena, "accepted"]], "accepted"),
      description: "Yesterday, today, blockers. 15 minutes, hard stop.",
    }),
  );

  // Weekly 1:1 on Tuesdays.
  series(PRIMARY, "oneonone", "RRULE:FREQ=WEEKLY;BYDAY=TU", range(-42, 56, (d) => d.getDay() === 2), (o, id) =>
    timed(PRIMARY, "1:1 Alex / Priya", o, 16, 0, 30, { eventId: id, conferenceUrl: meet("one-onon-epr") }, {
      attendees: attendees(PEOPLE.me, [[PEOPLE.priya, "accepted"]], "accepted"),
    }),
  );

  // Gym on Monday, Wednesday, Friday.
  series(PERSONAL_CAL, "gym", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR", range(-42, 56, (d) => [1, 3, 5].includes(d.getDay())), (o, id) =>
    timed(PERSONAL_CAL, "Gym", o, 7, 0, 60, { eventId: id, location: "Urban Fitness, Torstraße 12", transparent: true }),
  );

  // Family dinner on Sundays.
  series(FAMILY, "dinner", "RRULE:FREQ=WEEKLY;BYDAY=SU", range(-42, 56, (d) => d.getDay() === 0), (o, id) =>
    timed(FAMILY, "Family dinner", o, 18, 30, 90, { eventId: id, location: "Mom's place" }),
  );

  // Working location chips on weekdays around today.
  for (const o of range(-14, 14, isWeekday)) {
    const home = [3, 5].includes(day(o).getDay());
    events.push(allDay(PRIMARY, home ? "Home" : "Office", o, 1, { eventType: "workingLocation", transparent: true }));
  }

  // Today: a three-way overlap, a focus block and a few singles.
  events.push(
    timed(PRIMARY, "Design review: onboarding flow", 0, 10, 0, 90, { conferenceUrl: meet("des-ignr-evw"), location: "Room 4.2 Atlas" }, {
      attendees: attendees(PEOPLE.me, [[PEOPLE.lena, "accepted"], [PEOPLE.marcus, "tentative"], [PEOPLE.priya, "needsAction"]], "accepted"),
      description:
        "Walk through the new onboarding screens.\n\nFigma: https://www.figma.com/file/onboarding-v3\nNotes doc: https://docs.google.com/document/d/onboarding-notes",
    }),
    timed(TEAM, "Customer call — Contoso", 0, 10, 30, 45, { conferenceUrl: meet("con-toso-cal") }, {
      organizer: PEOPLE.diego,
      attendees: attendees(PEOPLE.diego, [[PEOPLE.priya, "accepted"]], "accepted"),
      description: "Quarterly check-in with Contoso.",
    }),
    timed(PRIMARY, "Hiring sync", 0, 10, 45, 75, {}, { attendees: attendees(PEOPLE.me, [[PEOPLE.lena, "accepted"]], "accepted") }),
    timed(PERSONAL_CAL, "Lunch with Sam", 0, 12, 30, 60, { location: "Café Fleury" }),
    timed(PRIMARY, "Write Q1 plan", 0, 14, 0, 90, { eventType: "focusTime", transparent: false }),
    timed(PRIMARY, "Quick check-in", 0, 17, 0, 15, {}),
  );

  // Tomorrow: focus, a tentative coffee, an open invitation with Meet and guests, an offsite.
  events.push(
    timed(PRIMARY, "Focus time", 1, 9, 0, 120, { eventType: "focusTime" }),
    timed(PRIMARY, "Coffee chat with Marcus", 1, 11, 0, 30, { status: "tentative" }, {
      organizer: PEOPLE.marcus,
      attendees: attendees(PEOPLE.marcus, [], "tentative"),
    }),
    timed(TEAM, "Product sync", 1, 15, 0, 60, { conferenceUrl: meet("pro-dsyn-cxx"), location: "Room 2.1 Orion" }, {
      organizer: PEOPLE.priya,
      attendees: attendees(PEOPLE.priya, [[PEOPLE.marcus, "accepted"], [PEOPLE.lena, "declined"], [PEOPLE.diego, "needsAction"]], "needsAction"),
      description: "Roadmap review and Q1 priorities.\nAgenda: https://docs.google.com/document/d/product-sync",
    }),
    allDay(TEAM, "Team offsite", 1, 2, { location: "Lake house, Potsdam" }),
  );

  // Later this week and beyond.
  events.push(
    timed(TEAM, "Vendor demo", 2, 13, 0, 60, {}, {
      organizer: PEOPLE.diego,
      attendees: attendees(PEOPLE.diego, [[PEOPLE.marcus, "accepted"]], "declined"),
    }),
    timed(TEAM, "Release window", 2, 22, 0, 180, { location: "#release-war-room" }),
    timed(PERSONAL_CAL, "Dentist", 5, 16, 0, 60, { location: "Dr. Weber, Kastanienallee 3" }, { colorId: "11" }),
    allDay(PERSONAL_CAL, "Trip to Lisbon", 9, 5, { location: "Lisbon, Portugal" }),
    timed(PRIMARY, "Out of office", 16, 9, 0, 33 * 60, { eventType: "outOfOffice" }),
    timed(PRIMARY, "Board prep", 7, 13, 0, 120, {}, { attendees: attendees(PEOPLE.me, [[PEOPLE.priya, "accepted"]], "accepted") }),
    timed(FAMILY, "Parent–teacher meeting", 4, 17, 30, 45, { location: "Grundschule am Park" }),
  );

  // Yesterday and earlier (dimmed as past).
  events.push(
    timed(PRIMARY, "Quarterly review", -1, 14, 0, 90, { conferenceUrl: meet("qua-rter-lyr") }, {
      attendees: attendees(PEOPLE.me, [[PEOPLE.priya, "accepted"], [PEOPLE.marcus, "accepted"]], "accepted"),
    }),
    timed(PERSONAL_CAL, "Haircut", -2, 11, 0, 45, {}),
    timed(TEAM, "Retro", -3, 15, 0, 60, {}),
  );

  // Birthday (yearly series) and holidays.
  series(BIRTHDAYS, "bday-jordan", "RRULE:FREQ=YEARLY", [3], (o, id) =>
    allDay(BIRTHDAYS, "Jordan Lee's birthday", o, 1, { eventId: id, eventType: "birthday", transparent: true }),
  );
  for (const year of [TODAY.getFullYear() - 1, TODAY.getFullYear(), TODAY.getFullYear() + 1]) {
    for (const [name, date] of holidays(year)) {
      const offset = Math.round((date.getTime() - TODAY.getTime()) / DAY);
      events.push(allDay(HOLIDAYS, name, offset, 1, { eventId: `hol_${key(date)}`, transparent: true }));
    }
  }
}

build();

// ---------------------------------------------------------------------------------------------
// Queries and edits

function bounds(ev: EventInstance): [number, number] {
  if (ev.allDay) return [parseKey(ev.start).getTime(), parseKey(ev.end).getTime()];
  return [new Date(ev.start).getTime(), new Date(ev.end).getTime()];
}

function parseRangeArg(v: unknown): number {
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? parseKey(s).getTime() : new Date(s).getTime();
}

function find(calendarId: unknown, eventId: unknown): EventInstance {
  const ev = events.find((e) => e.calendarId === calendarId && e.eventId === eventId);
  if (!ev) throw { kind: "notFound", message: "event not found" };
  return ev;
}

function seriesOf(ev: EventInstance): EventInstance[] {
  if (!ev.recurringEventId) return [ev];
  return events.filter((e) => e.calendarId === ev.calendarId && e.recurringEventId === ev.recurringEventId);
}

function detailOf(ev: EventInstance): EventDetail {
  const extra = extras.get(ekey(ev.calendarId, ev.eventId)) ?? {};
  const calendar = calendars.find((c) => c.id === ev.calendarId);
  const organizer = extra.organizer ?? (ev.organizerSelf ? PEOPLE.me : null);
  const rule = ev.recurringEventId ? seriesRules.get(ekey(ev.calendarId, ev.recurringEventId)) : undefined;
  return {
    instance: ev,
    description: extra.description ?? null,
    organizer: organizer ? { name: organizer.name, email: organizer.email } : calendar ? { name: calendar.name, email: calendar.remoteId } : null,
    attendees: extra.attendees ?? [],
    guestsCanModify: false,
    recurrence: rule ?? extra.recurrence ?? [],
    useDefaultReminders: !extra.reminders,
    reminders: extra.reminders ?? calendar?.defaultReminders ?? [],
    colorId: extra.colorId ?? null,
    visibility: null,
    timeZone: calendar?.timeZone ?? null,
  };
}

/** Very small RRULE expander for presets created in the preview. */
function expand(input: EventInput, rule: string[]): { start: Date; end: Date }[] {
  const first = input.allDay ? parseKey(input.start) : new Date(input.start);
  const last = input.allDay ? parseKey(input.end) : new Date(input.end);
  const duration = last.getTime() - first.getTime();
  const r = rule.find((l) => l.startsWith("RRULE:"));
  if (!r) return [{ start: first, end: last }];
  const parts = Object.fromEntries(r.slice(6).split(";").map((kv) => kv.split("=")));
  const count = parts.COUNT ? Number(parts.COUNT) : Infinity;
  const limit = day(120).getTime();
  const byDay: number[] = parts.BYDAY
    ? String(parts.BYDAY).split(",").map((c: string) => ["SU", "MO", "TU", "WE", "TH", "FR", "SA"].indexOf(c.slice(-2)))
    : [first.getDay()];
  const out: { start: Date; end: Date }[] = [];
  const cursor = new Date(first);
  for (let i = 0; i < 800 && out.length < count && cursor.getTime() <= limit; i++) {
    const d = new Date(cursor);
    let take = false;
    switch (parts.FREQ) {
      case "DAILY":
        take = true;
        break;
      case "WEEKLY":
        take = byDay.includes(d.getDay());
        break;
      case "MONTHLY":
        take = d.getDate() === first.getDate();
        break;
      case "YEARLY":
        take = d.getDate() === first.getDate() && d.getMonth() === first.getMonth();
        break;
    }
    if (take) out.push({ start: d, end: new Date(d.getTime() + duration) });
    cursor.setDate(cursor.getDate() + 1);
  }
  return out;
}

function instanceFrom(input: EventInput, eventId: string, at?: { start: Date; end: Date }): EventInstance {
  const start = at?.start ?? (input.allDay ? parseKey(input.start) : new Date(input.start));
  const end = at?.end ?? (input.allDay ? parseKey(input.end) : new Date(input.end));
  const ev: EventInstance = {
    ...base(input.calendarId, eventId, input.title.trim() || "(No title)"),
    location: input.location || null,
    allDay: input.allDay,
    start: input.allDay ? key(start) : start.toISOString(),
    end: input.allDay ? key(end) : end.toISOString(),
    color: colorById(input.colorId),
    conferenceUrl: input.addConference ? "https://meet.google.com/new-meet-ing" : null,
    transparent: input.transparent,
  };
  const guests: Attendee[] = input.attendees.map((email) => ({
    email,
    name: null,
    response: "needsAction",
    organizer: false,
    isSelf: false,
    optional: false,
    resource: false,
  }));
  const extra: Extra = {
    description: input.description,
    attendees: guests.length ? [{ email: PEOPLE.me.email, name: PEOPLE.me.name, response: "accepted", organizer: true, isSelf: true, optional: false, resource: false }, ...guests] : undefined,
    reminders: input.useDefaultReminders ? null : input.reminders,
    colorId: input.colorId,
  };
  finalize(ev, extra);
  if (!extra.attendees) {
    ev.selfResponse = null;
    ev.attendeeCount = 0;
  }
  return ev;
}

function create(input: EventInput): EventInstance {
  if (!writable(input.calendarId)) throw { kind: "invalid", message: "This calendar is read-only." };
  if (input.recurrence.length === 0) {
    const ev = instanceFrom(input, newId());
    events.push(ev);
    return ev;
  }
  const seriesId = newId("ser");
  seriesRules.set(ekey(input.calendarId, seriesId), input.recurrence);
  const created = expand(input, input.recurrence).map((at) => {
    const ev = instanceFrom(input, `${seriesId}_${compact(at.start).slice(0, 8)}`, at);
    ev.recurringEventId = seriesId;
    return ev;
  });
  events.push(...created);
  return created[0];
}

function update(calendarId: string, eventId: string, input: EventInput, scope: EditScope) {
  const ev = find(calendarId, eventId);
  const moveCalendar = input.calendarId !== ev.calendarId;
  if (scope === "this" || !ev.recurringEventId) {
    events = events.filter((e) => e !== ev);
    const replacement = instanceFrom(input, ev.eventId);
    replacement.recurringEventId = moveCalendar ? null : ev.recurringEventId;
    events.push(replacement);
    return;
  }
  // Whole series: rebuild it from the edited occurrence.
  const old = seriesOf(ev);
  events = events.filter((e) => !old.includes(e));
  seriesRules.delete(ekey(ev.calendarId, ev.recurringEventId));
  const rule = input.recurrence.length ? input.recurrence : [];
  if (rule.length === 0) {
    events.push(instanceFrom(input, ev.recurringEventId));
    return;
  }
  seriesRules.set(ekey(input.calendarId, ev.recurringEventId), rule);
  const seriesId = ev.recurringEventId;
  events.push(
    ...expand(input, rule).map((at) => {
      const e = instanceFrom(input, `${seriesId}_${compact(at.start).slice(0, 8)}`, at);
      e.recurringEventId = seriesId;
      return e;
    }),
  );
}

function remove(calendarId: string, eventId: string, scope: EditScope) {
  const ev = find(calendarId, eventId);
  const doomed = scope === "all" ? seriesOf(ev) : [ev];
  events = events.filter((e) => !doomed.includes(e));
}

function rsvp(calendarId: string, eventId: string, response: RsvpResponse, scope: EditScope) {
  const ev = find(calendarId, eventId);
  for (const e of scope === "all" ? seriesOf(ev) : [ev]) {
    e.selfResponse = response;
    const extra = extras.get(ekey(e.calendarId, e.eventId));
    const self = extra?.attendees?.find((a) => a.isSelf);
    if (self) self.response = response;
  }
}

export const calendarHandlers: Handlers = {
  cal_calendars: () => calendars,
  cal_set_visible: ({ calendarId, visible }) => {
    const c = calendars.find((x) => x.id === calendarId);
    if (c) c.visible = Boolean(visible);
  },
  cal_set_account_visible: ({ accountId, visible }) => {
    for (const c of calendars) if (c.accountId === accountId) c.visible = Boolean(visible);
  },
  cal_events: ({ start, end }) => {
    const from = parseRangeArg(start);
    const to = parseRangeArg(end);
    return events.filter((e) => {
      if (e.status === "cancelled") return false;
      const [s, en] = bounds(e);
      return s < to && en > from;
    });
  },
  cal_search: ({ query }) => {
    const needle = String(query).trim().toLowerCase();
    if (!needle) return [];
    const visible = new Set(calendars.filter((c) => c.visible).map((c) => c.id));
    return events
      .filter((e) => e.status !== "cancelled" && visible.has(e.calendarId) && e.title.toLowerCase().includes(needle))
      .sort((a, b) => bounds(a)[0] - bounds(b)[0]);
  },
  cal_event_detail: ({ calendarId, eventId }) => detailOf(find(calendarId, eventId)),
  cal_event_create: ({ input }) => create(input as EventInput),
  cal_event_update: ({ calendarId, eventId, input, scope }) =>
    update(String(calendarId), String(eventId), input as EventInput, scope as EditScope),
  cal_event_delete: ({ calendarId, eventId, scope }) => remove(String(calendarId), String(eventId), scope as EditScope),
  cal_rsvp: ({ calendarId, eventId, response, scope }) =>
    rsvp(String(calendarId), String(eventId), response as RsvpResponse, scope as EditScope),
  cal_colors: () => COLORS,
};
