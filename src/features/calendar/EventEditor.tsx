import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { addDays, addMinutes, differenceInMinutes, startOfDay } from "date-fns";
import { Bell, Briefcase, CalendarDays, ChevronDown, Clock3, Globe, MapPin, Plus, Repeat, Text, Users, Video, X } from "lucide-react";
import { Avatar, Button, IconButton, Spinner, Toggle } from "@/components/ui";
import { errorMessage } from "@/lib/ipc";
import { useSettings } from "@/lib/queries";
import { useUi } from "@/lib/store";
import type { EditScope, EventDetail, EventInput, EventInstance, Reminder } from "@/lib/types";
import { dateKey, eventBounds, formatTime, minutesOfDay, parseDateKey, rangeFor, setMinutesOfDay, systemTimeZone, timeZoneLabel } from "./dates";
import { defaultSlot, wireTimes } from "./draft";
import { CalendarPicker, ColorPicker, defaultCalendar, isWritable, rememberCalendar } from "./Pickers";
import { useCalendars, useColors, useCreateEvent, useEventDetail, useUpdateEvent } from "./queries";
import { buildRecurrence, detectPreset, presetLabel, REPEAT_PRESETS, type RepeatPreset } from "./rrule";
import type { AskFn } from "./ScopeDialog";
import { useCal, type EditorState } from "./store";
import { descriptionToText, reminderText } from "./text";
import { shortcutKey } from "@/lib/hotkeys";

interface FormState {
  title: string;
  allDay: boolean;
  /** Timed: exact instants. All-day: local midnights, end exclusive. */
  start: Date;
  end: Date;
  preset: RepeatPreset;
  guests: string[];
  location: string;
  description: string;
  addConference: boolean;
  useDefaultReminders: boolean;
  reminders: Reminder[];
  calendarId: string;
  colorId: string | null;
  transparent: boolean;
}

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const UNITS = [
  { label: "minutes", factor: 1 },
  { label: "hours", factor: 60 },
  { label: "days", factor: 1440 },
  { label: "weeks", factor: 10080 },
];

function splitMinutes(minutes: number): { value: number; factor: number } {
  for (const u of [...UNITS].reverse()) if (minutes > 0 && minutes % u.factor === 0) return { value: minutes / u.factor, factor: u.factor };
  return { value: minutes, factor: 1 };
}

const timeOptions = Array.from({ length: 96 }, (_, i) => i * 15);

function durationText(min: number): string {
  if (min < 60) return `${min} mins`;
  const h = min / 60;
  return Number.isInteger(h) ? `${h} hr${h === 1 ? "" : "s"}` : `${+h.toFixed(2)} hrs`;
}

const fieldCls =
  "h-9 rounded-md border border-transparent bg-sunken px-2.5 text-[13px] text-fg outline-none hover:border-line focus:border-accent focus:ring-2 focus:ring-accent/25";

/** Native select styled like the other fields. */
function Select({
  value,
  onChange,
  children,
  label,
  className,
}: {
  value: string | number;
  onChange: (v: string) => void;
  children: React.ReactNode;
  label: string;
  className?: string;
}) {
  return (
    <span className={clsx("relative inline-flex", className)}>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={clsx(fieldCls, "w-full appearance-none pr-7")}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
    </span>
  );
}

function Section({ icon, children, className }: { icon: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={clsx("flex gap-3", className)}>
      <div className="flex h-9 w-6 shrink-0 items-center justify-center text-muted">{icon}</div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function EventEditor({ ask }: { ask: AskFn }) {
  const editor = useCal((s) => s.editor);
  if (!editor) return null;
  const key = editor.event ? `${editor.event.calendarId}|${editor.event.eventId}` : `new-${editor.draft?.start.getTime()}`;
  return <EditorLoader key={key} editor={editor} ask={ask} />;
}

function EditorLoader({ editor, ask }: { editor: EditorState; ask: AskFn }) {
  const detail = useEventDetail(editor.event?.calendarId ?? null, editor.event?.eventId ?? null);
  const cals = useCalendars();
  const closeEditor = useCal((s) => s.closeEditor);
  const ready = cals.data && (!editor.event || detail.data);

  if (!ready) {
    return (
      <Shell onEscape={closeEditor}>
        <div className="flex h-64 items-center justify-center">
          {detail.isError ? (
            <div className="text-center text-[13px] text-muted">
              Could not load this event: {errorMessage(detail.error)}
              <div className="mt-3">
                <Button onClick={closeEditor}>Close</Button>
              </div>
            </div>
          ) : (
            <Spinner />
          )}
        </div>
      </Shell>
    );
  }
  return <EditorForm editor={editor} detail={detail.data ?? null} ask={ask} />;
}

function Shell({ children, onEscape, onSave }: { children: React.ReactNode; onEscape: () => void; onSave?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onEscape, onSave });
  handlers.current = { onEscape, onSave };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const root = ref.current;
      if (!root) return;
      // Menus and confirmation dialogs opened from the editor handle their own keys.
      const layers = document.querySelectorAll("[data-modal-layer]");
      if (layers[layers.length - 1] !== root) return;
      const active = document.activeElement;
      if (active && !root.contains(active) && active.closest("[data-floating-layer]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        handlers.current.onEscape();
      } else if ((e.metaKey || e.ctrlKey) && (e.key === "Enter" || shortcutKey(e) === "s")) {
        e.preventDefault();
        e.stopPropagation();
        handlers.current.onSave?.();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return createPortal(
    <div
      ref={ref}
      data-floating-layer
      data-modal-layer
      data-hotkeys-blocked
      className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/30 px-6 pb-6 pt-10"
      onMouseDown={(e) => e.target === e.currentTarget && onEscape()}
    >
      <div
        role="dialog"
        aria-label="Edit event"
        data-testid="event-editor"
        className="w-full max-w-[920px] rounded-2xl border border-line bg-elevated text-fg shadow-pop"
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

function initialState(editor: EditorState, detail: EventDetail | null, calendars: ReturnType<typeof useCalendars>["data"]): FormState {
  const cals = calendars ?? [];
  if (editor.event && detail) {
    const inst: EventInstance = { ...detail.instance, ...editor.event };
    const { start, end } = eventBounds(inst);
    return {
      title: inst.title,
      allDay: inst.allDay,
      start,
      end,
      preset: detectPreset(detail.recurrence, start),
      guests: detail.attendees.filter((a) => !a.resource).map((a) => a.email),
      location: inst.location ?? "",
      description: detail.description ? descriptionToText(detail.description) : "",
      addConference: !!inst.conferenceUrl,
      useDefaultReminders: detail.useDefaultReminders,
      reminders: detail.reminders.filter((r) => r.method === "popup"),
      calendarId: inst.calendarId,
      colorId: detail.colorId,
      transparent: inst.transparent,
    };
  }
  const d = editor.draft;
  const slot = d ?? { ...defaultSlot(startOfDay(new Date())), allDay: false };
  const cal = (d?.calendarId && cals.find((c) => c.id === d.calendarId && isWritable(c))) || defaultCalendar(cals);
  return {
    title: d?.title ?? "",
    allDay: slot.allDay,
    start: slot.start,
    end: slot.end,
    preset: "none",
    guests: [],
    location: "",
    description: "",
    addConference: false,
    useDefaultReminders: true,
    reminders: [],
    calendarId: cal?.id ?? "",
    colorId: null,
    transparent: slot.allDay,
  };
}

function EditorForm({ editor, detail, ask }: { editor: EditorState; detail: EventDetail | null; ask: AskFn }) {
  const cals = useCalendars();
  const colors = useColors();
  const settings = useSettings();
  const closeEditor = useCal((s) => s.closeEditor);
  const showToast = useCal((s) => s.showToast);
  const create = useCreateEvent();
  const update = useUpdateEvent();
  const initial = useMemo(() => initialState(editor, detail, cals.data), [editor, detail, cals.data]);
  const [f, setF] = useState<FormState>(initial);
  const [guestInput, setGuestInput] = useState("");
  const [descTouched, setDescTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const existing = editor.event;
  const calendar = cals.data?.find((c) => c.id === f.calendarId);
  const busy = create.isPending || update.isPending;
  const hadConference = !!existing?.conferenceUrl;

  useEffect(() => {
    titleRef.current?.focus();
    if (existing) titleRef.current?.select();
  }, [existing]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));
  const dirty = JSON.stringify(f) !== JSON.stringify(initial) || guestInput.trim() !== "";
  const invalid = f.end.getTime() <= f.start.getTime();
  const originalRecurrence = detail?.recurrence ?? [];

  // ---- Time editing
  const setStartDay = (key: string) => {
    if (!key) return;
    const day = parseDateKey(key);
    const shift = differenceInMinutes(day, startOfDay(f.start));
    setF((s) => ({ ...s, start: addMinutes(s.start, shift), end: addMinutes(s.end, shift) }));
  };
  const setStartTime = (min: number) => {
    const start = setMinutesOfDay(f.start, min);
    const shift = differenceInMinutes(start, f.start);
    setF((s) => ({ ...s, start, end: addMinutes(s.end, shift) }));
  };
  const setEndDay = (key: string) => {
    if (!key) return;
    const day = parseDateKey(key);
    setF((s) => ({ ...s, end: s.allDay ? addDays(day, 1) : setMinutesOfDay(day, minutesOfDay(s.end)) }));
  };
  const setEndTime = (min: number) => {
    // An end at or before the start (on the start's day) means the next day.
    setF((s) => {
      let end = setMinutesOfDay(s.end, min);
      if (end <= s.start) end = setMinutesOfDay(addDays(s.start, 1), min);
      return { ...s, end };
    });
  };
  const toggleAllDay = (allDay: boolean) => {
    setF((s) => {
      if (allDay) {
        const start = startOfDay(s.start);
        const lastDay = startOfDay(new Date(Math.max(s.start.getTime(), s.end.getTime() - 1)));
        return { ...s, allDay, start, end: addDays(lastDay, 1), transparent: true };
      }
      const slot = defaultSlot(s.start);
      return { ...s, allDay, start: slot.start, end: slot.end, transparent: false };
    });
  };

  // ---- Guests
  const addGuests = (raw: string) => {
    const emails = raw
      .split(/[\s,;]+/)
      .map((x) => x.replace(/^<|>$/g, "").trim())
      .filter(Boolean);
    const valid = emails.filter((x) => EMAIL_RE.test(x));
    if (valid.length) setF((s) => ({ ...s, guests: [...s.guests, ...valid.filter((v) => !s.guests.includes(v.toLowerCase()) && !s.guests.includes(v))] }));
    setGuestInput(emails.filter((x) => !EMAIL_RE.test(x)).join(" "));
  };

  // ---- Save
  const buildInput = (): EventInput => ({
    calendarId: f.calendarId,
    title: f.title.trim(),
    description: descTouched ? f.description || null : (detail?.description ?? (f.description || null)),
    location: f.location.trim() || null,
    allDay: f.allDay,
    ...wireTimes(f.start, f.end, f.allDay),
    timeZone: detail?.timeZone ?? systemTimeZone(),
    recurrence: buildRecurrence(f.preset, f.start, originalRecurrence),
    attendees: f.guests,
    useDefaultReminders: f.useDefaultReminders,
    reminders: f.useDefaultReminders ? [] : f.reminders,
    colorId: f.colorId,
    addConference: f.addConference && !hadConference,
    transparent: f.transparent,
  });

  const reveal = (d: Date) => {
    const ui = useUi.getState();
    const range = rangeFor(ui.calendarView, parseDateKey(ui.calendarDate), settings.data?.weekStart ?? 1);
    if (d < range.start || d >= range.end) ui.setCalendarDate(dateKey(d));
  };

  const save = async () => {
    if (busy) return;
    if (guestInput.trim()) addGuests(guestInput);
    if (invalid) {
      setError("The end must be after the start.");
      return;
    }
    if (!f.calendarId) {
      setError("Choose a calendar.");
      return;
    }
    const input = buildInput();
    if (guestInput.trim()) {
      const extra = guestInput.split(/[\s,;]+/).filter((x) => EMAIL_RE.test(x));
      input.attendees = [...new Set([...input.attendees, ...extra])];
    }
    try {
      if (existing) {
        let scope: EditScope = "this";
        if (existing.recurringEventId || originalRecurrence.length > 0) {
          const s = await ask({ title: "Edit recurring event", confirm: "OK" });
          if (!s) return;
          scope = s;
        }
        await update.mutateAsync({ calendarId: existing.calendarId, eventId: existing.eventId, input, scope });
        showToast("Event saved");
      } else {
        await create.mutateAsync(input);
        rememberCalendar(f.calendarId);
        showToast("Event created");
      }
      reveal(f.start);
      closeEditor();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const close = async () => {
    if (dirty) {
      const ok = await ask({ title: "Discard unsaved changes?", plain: true, confirm: "Discard", danger: true });
      if (!ok) return;
    }
    closeEditor();
  };

  const tz = detail?.timeZone ?? systemTimeZone();
  const startMin = minutesOfDay(f.start);
  const endMin = minutesOfDay(f.end);
  const lastDay = f.allDay ? addDays(f.end, -1) : f.end;
  const sameDay = dateKey(f.start) === dateKey(f.end) || (!f.allDay && endMin === 0 && differenceInMinutes(f.end, f.start) <= 1440);
  const calendarDefaults = calendar?.defaultReminders.filter((r) => r.method === "popup") ?? [];

  return (
    <Shell onEscape={close} onSave={save}>
      {/* Header: close, title, save */}
      <div className="flex items-center gap-3 border-b border-line px-4 py-3">
        <IconButton label="Close (Esc)" onClick={close}>
          <X className="size-5" />
        </IconButton>
        <input
          ref={titleRef}
          value={f.title}
          onChange={(e) => set("title", e.target.value)}
          placeholder="Add title"
          aria-label="Title"
          className="min-w-0 flex-1 rounded-md border-b-2 border-transparent bg-sunken px-3 py-2 text-[20px] text-fg outline-none placeholder:text-faint focus:border-accent"
        />
        <Button variant="primary" onClick={save} busy={busy} disabled={invalid} className="px-5" title="Save (⌘↩)">
          Save
        </Button>
      </div>

      <div className="space-y-2 px-6 py-4">
        {/* When */}
        <Section icon={<Clock3 className="size-4" />}>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              aria-label="Start date"
              value={dateKey(f.start)}
              onChange={(e) => setStartDay(e.target.value)}
              className={fieldCls}
            />
            {!f.allDay && (
              <Select label="Start time" value={startMin} onChange={(v) => setStartTime(Number(v))} className="w-[116px]">
                {!timeOptions.includes(startMin) && <option value={startMin}>{formatTime(f.start)}</option>}
                {timeOptions.map((m) => (
                  <option key={m} value={m}>
                    {formatTime(setMinutesOfDay(f.start, m))}
                  </option>
                ))}
              </Select>
            )}
            <span className="text-muted">–</span>
            {!f.allDay && (
              <Select label="End time" value={endMin} onChange={(v) => setEndTime(Number(v))} className="w-[150px]">
                {!timeOptions.includes(endMin) && <option value={endMin}>{formatTime(f.end)}</option>}
                {timeOptions.map((m) => {
                  const d = differenceInMinutes(setMinutesOfDay(f.end, m), f.start);
                  return (
                    <option key={m} value={m}>
                      {formatTime(setMinutesOfDay(f.end, m))}
                      {sameDay && d > 0 ? ` (${durationText(d)})` : ""}
                    </option>
                  );
                })}
              </Select>
            )}
            <input
              type="date"
              aria-label="End date"
              value={dateKey(lastDay)}
              min={dateKey(f.start)}
              onChange={(e) => setEndDay(e.target.value)}
              className={fieldCls}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px]">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={f.allDay}
                onChange={(e) => toggleAllDay(e.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
              All day
            </label>
            {!f.allDay && (
              <span className="flex items-center gap-1.5 text-muted" title={tz}>
                <Globe className="size-3.5" />
                {timeZoneLabel(tz)}
              </span>
            )}
          </div>
          {invalid && <div className="mt-1.5 text-[12px] text-danger">The end must be after the start.</div>}
        </Section>

        <Section icon={<Repeat className="size-4" />}>
          <Select label="Repeat" value={f.preset} onChange={(v) => set("preset", v as RepeatPreset)} className="w-[300px] max-w-full">
            {REPEAT_PRESETS.map((p) => (
              <option key={p} value={p}>
                {presetLabel(p, f.start)}
              </option>
            ))}
            {detectPreset(originalRecurrence, f.start) === "custom" && <option value="custom">{presetLabel("custom", f.start)}</option>}
          </Select>
        </Section>
      </div>

      <div className="grid gap-x-10 gap-y-4 border-t border-line px-6 py-5 md:grid-cols-[minmax(0,1fr)_300px]">
        {/* Details */}
        <div className="space-y-3">
          <Section icon={<Video className="size-4" />}>
            {hadConference ? (
              <div className="flex h-9 items-center gap-3 text-[13px]">
                <a href={existing!.conferenceUrl!} target="_blank" rel="noreferrer" className="font-medium text-accent hover:underline">
                  Join video call
                </a>
                <span className="truncate text-muted">{existing!.conferenceUrl!.replace(/^https?:\/\//, "")}</span>
              </div>
            ) : (
              <label className="flex h-9 items-center gap-3 text-[13px]">
                <Toggle checked={f.addConference} onChange={(v) => set("addConference", v)} label="Add Google Meet video conferencing" />
                Add Google Meet video conferencing
              </label>
            )}
          </Section>

          <Section icon={<MapPin className="size-4" />}>
            <input
              value={f.location}
              onChange={(e) => set("location", e.target.value)}
              placeholder="Add location"
              aria-label="Location"
              className={clsx(fieldCls, "w-full")}
            />
          </Section>

          <Section icon={<Bell className="size-4" />}>
            <div className="space-y-2">
              <label className="flex h-9 items-center gap-3 text-[13px]">
                <Toggle checked={f.useDefaultReminders} onChange={(v) => set("useDefaultReminders", v)} label="Use default notifications" />
                <span>
                  Default notifications
                  {calendarDefaults.length > 0 && (
                    <span className="text-muted"> · {calendarDefaults.map((r) => reminderText(r.minutes)).join(", ")}</span>
                  )}
                </span>
              </label>
              {!f.useDefaultReminders && (
                <>
                  {f.reminders.map((r, i) => {
                    const { value, factor } = splitMinutes(r.minutes);
                    const change = (v: number, fac: number) =>
                      set(
                        "reminders",
                        f.reminders.map((x, j) => (j === i ? { ...x, minutes: Math.max(0, Math.round(v * fac)) } : x)),
                      );
                    return (
                      <div key={i} className="flex items-center gap-2 text-[13px]" data-testid="reminder-row">
                        <span className="w-[72px] text-muted">Notification</span>
                        <input
                          type="number"
                          min={0}
                          value={value}
                          onChange={(e) => change(Number(e.target.value), factor)}
                          aria-label="Notify before"
                          className={clsx(fieldCls, "w-[72px]")}
                        />
                        <Select label="Unit" value={factor} onChange={(v) => change(value, Number(v))} className="w-[110px]">
                          {UNITS.map((u) => (
                            <option key={u.factor} value={u.factor}>
                              {u.label}
                            </option>
                          ))}
                        </Select>
                        <IconButton
                          label="Remove notification"
                          size="sm"
                          onClick={() => set("reminders", f.reminders.filter((_, j) => j !== i))}
                        >
                          <X className="size-4" />
                        </IconButton>
                      </div>
                    );
                  })}
                  {f.reminders.length < 5 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="-ml-2 text-accent"
                      onClick={() =>
                        set("reminders", [...f.reminders, { method: "popup", minutes: f.allDay ? 1440 : 10 }])
                      }
                    >
                      <Plus className="size-3.5" /> Add notification
                    </Button>
                  )}
                </>
              )}
            </div>
          </Section>

          <Section icon={<CalendarDays className="size-4" />}>
            <div className="flex flex-wrap items-center gap-1">
              <CalendarPicker
                calendars={cals.data ?? []}
                value={f.calendarId}
                onChange={(id) => set("calendarId", id)}
                disabled={!!existing}
              />
              <ColorPicker
                colors={colors.data}
                value={f.colorId}
                calendarColor={calendar?.color ?? "#039be5"}
                onChange={(id) => set("colorId", id)}
              />
            </div>
          </Section>

          <Section icon={<Briefcase className="size-4" />}>
            <Select
              label="Show as"
              value={f.transparent ? "free" : "busy"}
              onChange={(v) => set("transparent", v === "free")}
              className="w-[140px]"
            >
              <option value="busy">Busy</option>
              <option value="free">Free</option>
            </Select>
          </Section>

          <Section icon={<Text className="size-4" />}>
            <textarea
              value={f.description}
              onChange={(e) => {
                setDescTouched(true);
                set("description", e.target.value);
              }}
              placeholder="Add description"
              aria-label="Description"
              rows={6}
              className={clsx(fieldCls, "h-auto w-full resize-y py-2 leading-relaxed")}
            />
          </Section>
        </div>

        {/* Guests */}
        <div>
          <div className="mb-2 flex items-center gap-2 text-[13px] font-medium">
            <Users className="size-4 text-muted" /> Guests
          </div>
          <input
            value={guestInput}
            onChange={(e) => setGuestInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === "Tab" && guestInput.trim())) {
                if (!guestInput.trim()) return;
                e.preventDefault();
                addGuests(guestInput);
              } else if (e.key === "Backspace" && !guestInput && f.guests.length) {
                set("guests", f.guests.slice(0, -1));
              }
            }}
            onBlur={() => guestInput.trim() && addGuests(guestInput)}
            placeholder="Add guests by email"
            aria-label="Add guests"
            className={clsx(fieldCls, "w-full")}
          />
          <div className="mt-2 space-y-1" data-testid="guest-list">
            {f.guests.map((email) => {
              const att = detail?.attendees.find((a) => a.email === email);
              return (
                <div key={email} className="group flex items-center gap-2.5 rounded-md py-1 pl-1 pr-1 hover:bg-hover">
                  <Avatar name={att?.name} email={email} size={26} />
                  <div className="min-w-0 flex-1 leading-tight">
                    <div className="truncate text-[12.5px]">
                      {att?.name || email}
                      {att?.isSelf && <span className="text-muted"> (you)</span>}
                    </div>
                    {(att?.organizer || att?.name) && (
                      <div className="truncate text-[11px] text-muted">{att?.organizer ? "Organizer" : email}</div>
                    )}
                  </div>
                  {!att?.isSelf && !att?.organizer && (
                    <IconButton
                      label={`Remove ${email}`}
                      size="sm"
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100"
                      onClick={() => set("guests", f.guests.filter((g) => g !== email))}
                    >
                      <X className="size-3.5" />
                    </IconButton>
                  )}
                </div>
              );
            })}
            {f.guests.length === 0 && <div className="px-1 text-[12px] text-faint">No guests yet.</div>}
          </div>
        </div>
      </div>

      {error && <div className="border-t border-line px-6 py-3 text-[13px] text-danger">{error}</div>}
    </Shell>
  );
}
