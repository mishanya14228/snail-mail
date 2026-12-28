import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { Bell, CalendarDays, Check, CircleHelp, Clock3, MapPin, Pencil, Repeat, Text, Trash2, Users, Video, X } from "lucide-react";
import { Popover } from "@/components/Popover";
import { Avatar, Button, IconButton, Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/ipc";
import { useAccountMap } from "@/lib/queries";
import type { EditScope, EventInstance, RsvpResponse } from "@/lib/types";
import { formatEventWhen } from "./dates";
import { eventKey, toCalEvent, type CalEvent } from "./model";
import { useCalendarMap, useDeleteEvent, useEventDetail, useRsvp } from "./queries";
import { describeRecurrence } from "./rrule";
import { markDismissed, rectOf, useCal, type AnchorRect } from "./store";
import { descriptionToText, Linkified, reminderText } from "./text";
import { ColorDot, Row, TypeIcon } from "./EventBits";
import { meetingProvider, meetingWhen, useNow } from "./countdown";

type Ask = (a: { title: string; confirm: string; plain?: boolean; body?: string; danger?: boolean }) => Promise<EditScope | null>;

/** Deletes an event, asking "This / All" for recurring ones. Returns true when deleted. */
export function useDeleteFlow(ask: Ask) {
  const del = useDeleteEvent();
  const showToast = useCal((s) => s.showToast);
  return async (inst: EventInstance, confirmSingle: boolean): Promise<boolean> => {
    let scope: EditScope = "this";
    if (inst.recurringEventId) {
      const s = await ask({ title: "Delete recurring event", confirm: "Delete", danger: true });
      if (!s) return false;
      scope = s;
    } else if (confirmSingle) {
      const s = await ask({ title: "Delete this event?", body: inst.title || "(No title)", plain: true, confirm: "Delete", danger: true });
      if (!s) return false;
    }
    try {
      await del.mutateAsync({ calendarId: inst.calendarId, eventId: inst.eventId, scope });
      showToast("Event deleted");
      return true;
    } catch (e) {
      showToast(`Could not delete: ${errorMessage(e)}`);
      return false;
    }
  };
}

function ResponseBadge({ response }: { response: string }) {
  if (response === "accepted")
    return (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-[13px] items-center justify-center rounded-full bg-success text-white ring-2 ring-elevated">
        <Check className="size-[9px]" strokeWidth={3} />
      </span>
    );
  if (response === "declined")
    return (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-[13px] items-center justify-center rounded-full bg-danger text-white ring-2 ring-elevated">
        <X className="size-[9px]" strokeWidth={3} />
      </span>
    );
  if (response === "tentative")
    return (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-[13px] items-center justify-center rounded-full bg-muted text-white ring-2 ring-elevated">
        <CircleHelp className="size-[9px]" strokeWidth={3} />
      </span>
    );
  return null;
}

const RSVP: { value: RsvpResponse; label: string }[] = [
  { value: "accepted", label: "Yes" },
  { value: "declined", label: "No" },
  { value: "tentative", label: "Maybe" },
];

export function EventPopover({ events, ask }: { events: CalEvent[]; ask: Ask }) {
  const open = useCal((s) => s.open);
  const closeEvent = useCal((s) => s.closeEvent);
  const openEditor = useCal((s) => s.openEditor);
  const showToast = useCal((s) => s.showToast);
  const calendars = useCalendarMap();
  const accounts = useAccountMap();
  const detail = useEventDetail(open?.calendarId ?? null, open?.eventId ?? null);
  const rsvp = useRsvp();
  const deleteFlow = useDeleteFlow(ask);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const [anchorReady, setAnchorReady] = useState(false);

  const key = open ? eventKey(open) : null;
  const fromList = useMemo(() => events.find((e) => e.key === key), [events, key]);
  const inst: EventInstance | undefined = fromList?.ev ?? detail.data?.instance;
  const cal = inst ? calendars.get(inst.calendarId) : undefined;
  const e: CalEvent | undefined = fromList ?? (inst ? toCalEvent(inst, cal) : undefined);

  // Opened from outside the grid: find the event on screen, scroll to it, point at it.
  useEffect(() => {
    if (!open) return;
    if (open.anchor) {
      setAnchor(open.anchor);
      setAnchorReady(true);
      return;
    }
    setAnchor(null);
    setAnchorReady(false);
    let tries = 0;
    let raf = 0;
    const look = () => {
      const el = document.querySelector(`[data-event-key="${CSS.escape(`${open.calendarId}|${open.eventId}`)}"]`);
      if (el) {
        el.scrollIntoView({ block: "center" });
        requestAnimationFrame(() => {
          setAnchor(rectOf(el));
          setAnchorReady(true);
        });
        return;
      }
      if (++tries < 60) raf = requestAnimationFrame(look);
      else setAnchorReady(true);
    };
    raf = requestAnimationFrame(look);
    return () => cancelAnimationFrame(raf);
  }, [open]);

  if (!open || !anchorReady) return null;

  const close = (reason?: "outside" | "escape") => {
    if (reason === "outside") markDismissed();
    closeEvent();
  };

  if (!e || !inst) {
    return (
      <Popover anchor={anchor} onClose={close} width={420} label="Event details">
        <div className="flex h-24 items-center justify-center">
          {detail.isError ? <span className="text-[13px] text-muted">This event is no longer available.</span> : <Spinner />}
        </div>
      </Popover>
    );
  }

  const d = detail.data;
  const recurrence = d ? describeRecurrence(d.recurrence, e.start) : inst.recurringEventId ? "Repeats" : null;
  const description = d?.description ? descriptionToText(d.description) : null;
  const attendees = d?.attendees ?? [];
  const counts = {
    yes: attendees.filter((a) => a.response === "accepted").length,
    no: attendees.filter((a) => a.response === "declined").length,
    maybe: attendees.filter((a) => a.response === "tentative").length,
    awaiting: attendees.filter((a) => a.response === "needsAction").length,
  };
  const canRsvp = inst.selfResponse != null && !inst.organizerSelf;
  const account = cal ? accounts.get(cal.accountId) : undefined;

  const answer = async (response: RsvpResponse) => {
    let scope: EditScope = "this";
    if (inst.recurringEventId) {
      const s = await ask({ title: "RSVP to recurring event", confirm: "OK" });
      if (!s) return;
      scope = s;
    }
    try {
      await rsvp.mutateAsync({ ev: inst, response, scope });
    } catch (err) {
      showToast(`Could not send your reply: ${errorMessage(err)}`);
    }
  };

  return (
    <Popover anchor={anchor} onClose={close} width={440} label="Event details">
      <div data-testid="event-popover" className="max-h-[80vh] overflow-y-auto pb-3">
        <div className="flex justify-end gap-0.5 px-2 pt-2">
          {inst.canEdit && (
            <IconButton label="Edit event" onClick={() => openEditor({ event: inst, draft: null })}>
              <Pencil className="size-4" />
            </IconButton>
          )}
          {inst.canEdit && (
            <IconButton
              label="Delete event"
              onClick={async () => {
                if (await deleteFlow(inst, false)) closeEvent();
              }}
            >
              <Trash2 className="size-4" />
            </IconButton>
          )}
          <IconButton label="Close (Esc)" onClick={() => close()}>
            <X className="size-4" />
          </IconButton>
        </div>

        <Row icon={<span className="mt-[3px] block size-[14px] rounded-[4px]" style={{ background: e.color }} />}>
          <h2 className={clsx("selectable text-[20px] leading-snug", e.declined && "line-through")}>
            {inst.title || "(No title)"}
          </h2>
          <div className="mt-0.5 text-[13px] text-muted">{formatEventWhen(inst)}</div>
          {recurrence && (
            <div className="mt-0.5 flex items-center gap-1 text-[12.5px] text-muted">
              <Repeat className="size-3.5" /> {recurrence}
            </div>
          )}
          {inst.eventType !== "default" && (
            <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-hover px-2 py-0.5 text-[11.5px] text-muted">
              <TypeIcon e={e} />
              {{ focusTime: "Focus time", outOfOffice: "Out of office", workingLocation: "Working location", birthday: "Birthday", fromGmail: "From Gmail" }[inst.eventType] ?? inst.eventType}
            </div>
          )}
        </Row>

        {inst.conferenceUrl && <JoinRow url={inst.conferenceUrl} event={e} />}

        {inst.location && (
          <Row icon={<MapPin className="size-4" />}>
            <div className="selectable text-[13px]">
              {/^https?:\/\//.test(inst.location) ? <Linkified text={inst.location} /> : inst.location}
            </div>
          </Row>
        )}

        {attendees.length > 0 && (
          <Row icon={<Users className="size-4" />}>
            <div className="text-[13px] font-medium">{attendees.length} guests</div>
            <div className="mb-1.5 text-[12px] text-muted">
              {[
                counts.yes && `${counts.yes} yes`,
                counts.no && `${counts.no} no`,
                counts.maybe && `${counts.maybe} maybe`,
                counts.awaiting && `${counts.awaiting} awaiting`,
              ]
                .filter(Boolean)
                .join(", ")}
            </div>
            <div className="space-y-1.5">
              {attendees.map((a) => (
                <div key={a.email} className="flex items-center gap-2.5">
                  <span className="relative">
                    <Avatar name={a.name} email={a.email} size={26} />
                    <ResponseBadge response={a.response} />
                  </span>
                  <div className="min-w-0 text-[12.5px] leading-tight">
                    <div className={clsx("truncate", a.response === "declined" && "text-muted")}>
                      {a.name || a.email}
                      {a.isSelf && <span className="text-muted"> (you)</span>}
                    </div>
                    {(a.organizer || a.optional) && (
                      <div className="text-[11px] text-muted">{a.organizer ? "Organizer" : "Optional"}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Row>
        )}

        {detail.isLoading && (
          <Row icon={<Clock3 className="size-4" />}>
            <Spinner className="size-3.5 text-muted" />
          </Row>
        )}

        {description && (
          <Row icon={<Text className="size-4" />}>
            <div className="selectable max-h-48 overflow-y-auto whitespace-pre-wrap text-[13px] leading-relaxed">
              <Linkified text={description} />
            </div>
          </Row>
        )}

        {d && d.reminders.filter((r) => r.method === "popup").length > 0 && (
          <Row icon={<Bell className="size-4" />}>
            <div className="text-[13px]">
              {d.reminders
                .filter((r) => r.method === "popup")
                .map((r) => reminderText(r.minutes))
                .join(", ")}
            </div>
          </Row>
        )}

        <Row icon={<CalendarDays className="size-4" />}>
          <div className="flex items-center gap-1.5 text-[13px]">
            {cal && <ColorDot color={cal.color} className="size-2" />}
            <span>{cal?.name ?? "Calendar"}</span>
          </div>
          {(d?.organizer || account) && (
            <div className="text-[12px] text-muted">
              {d?.organizer && !inst.organizerSelf ? `Created by ${d.organizer.name || d.organizer.email}` : account?.email}
            </div>
          )}
        </Row>

        {canRsvp && (
          <div className="mt-2 flex items-center gap-2 border-t border-line px-5 pt-3" data-testid="rsvp">
            <span className="mr-1 text-[13px] text-muted">Going?</span>
            {RSVP.map((r) => {
              const selected = inst.selfResponse === r.value;
              return (
                <Button
                  key={r.value}
                  size="sm"
                  variant={selected ? "primary" : "secondary"}
                  className="rounded-full px-3.5"
                  aria-pressed={selected}
                  busy={rsvp.isPending && rsvp.variables?.response === r.value}
                  onClick={() => answer(r.value)}
                >
                  {selected && <Check className="size-3.5" />}
                  {r.label}
                </Button>
              );
            })}
          </div>
        )}
      </div>
    </Popover>
  );
}

/** "Join Google Meet", when it starts, the link and Copy link. */
function JoinRow({ url, event }: { url: string; event: CalEvent }) {
  const now = useNow(15_000).getTime();
  const [copied, setCopied] = useState(false);
  const provider = meetingProvider(url);
  const when = event.allDay ? null : meetingWhen(event.start, event.end, now);
  const soon = !event.allDay && event.start.getTime() - now < 10 * 60_000 && event.end.getTime() > now;
  return (
    <Row icon={<Video className="size-4" />} className="py-2">
      <div className="flex items-center gap-2.5">
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-9 items-center rounded-md bg-accent px-4 text-[13px] font-medium text-accent-fg hover:brightness-110"
        >
          Join {provider ?? "video call"}
        </a>
        {when && (
          <span className={clsx("text-[12px]", soon ? "font-medium text-accent" : "text-muted")}>{when}</span>
        )}
      </div>
      <div className="mt-1 flex min-w-0 items-center gap-2 text-[12px] text-muted">
        <span className="selectable min-w-0 truncate">{url.replace(/^https?:\/\//, "")}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(url).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="shrink-0 font-medium text-accent hover:underline"
        >
          {copied ? "Copied" : "Copy link"}
        </button>
      </div>
    </Row>
  );
}
