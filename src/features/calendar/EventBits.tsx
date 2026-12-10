import clsx from "clsx";
import { Briefcase, Building2, Cake, Headphones, House, Plane, Video } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { formatTimeShort } from "./dates";
import { eventLook, type CalEvent } from "./model";
import { rectOf, useCal } from "./store";

export function openFromElement(e: CalEvent, el: Element) {
  useCal.getState().openEvent({
    calendarId: e.ev.calendarId,
    eventId: e.ev.eventId,
    start: e.ev.start,
    anchor: rectOf(el),
  });
}

function onEventClick(e: CalEvent) {
  return (ev: MouseEvent) => {
    ev.stopPropagation();
    openFromElement(e, ev.currentTarget);
  };
}

export function TypeIcon({ e, className }: { e: CalEvent; className?: string }) {
  const cls = clsx("shrink-0", className ?? "size-3");
  switch (e.ev.eventType) {
    case "focusTime":
      return <Headphones className={cls} aria-label="Focus time" />;
    case "outOfOffice":
      return <Plane className={cls} aria-label="Out of office" />;
    case "birthday":
      return <Cake className={cls} aria-label="Birthday" />;
    case "workingLocation":
      return /home/i.test(e.ev.title) ? (
        <House className={cls} aria-label="Working location" />
      ) : /office/i.test(e.ev.title) ? (
        <Building2 className={cls} aria-label="Working location" />
      ) : (
        <Briefcase className={cls} aria-label="Working location" />
      );
    default:
      return null;
  }
}

const title = (e: CalEvent) => e.ev.title || "(No title)";

/** A timed event inside a day column of the time grid. */
export function TimedBlock({
  e,
  heightPx,
  dimPast,
  continuesBefore,
  continuesAfter,
  style,
}: {
  e: CalEvent;
  heightPx: number;
  dimPast: boolean;
  continuesBefore: boolean;
  continuesAfter: boolean;
  style: React.CSSProperties;
}) {
  const look = eventLook(e, dimPast);
  const compact = heightPx < 34;
  const timeText = `${formatTimeShort(e.start)} – ${formatTimeShort(e.end)}`;
  return (
    <button
      type="button"
      data-event-key={e.key}
      onClick={onEventClick(e)}
      onMouseDown={(ev) => ev.stopPropagation()}
      title={`${title(e)}\n${timeText}${e.ev.location ? `\n${e.ev.location}` : ""}`}
      className={clsx(
        "absolute overflow-hidden px-1.5 text-left text-[12px] leading-[15px] shadow-[0_0_0_1px_var(--bg)] transition-[filter] hover:brightness-95",
        continuesBefore ? "rounded-t-none" : "rounded-t-[5px]",
        continuesAfter ? "rounded-b-none" : "rounded-b-[5px]",
        compact ? "py-0" : "py-[3px]",
        look.className,
      )}
      style={{ ...style, ...look.style }}
    >
      {compact ? (
        <div className="flex items-center gap-1 whitespace-nowrap" style={{ lineHeight: `${Math.max(12, heightPx - 2)}px` }}>
          <TypeIcon e={e} />
          <span className="min-w-0 truncate">
            <span className="font-medium">{title(e)}</span>
            <span className="opacity-85">, {formatTimeShort(e.start)}</span>
          </span>
        </div>
      ) : (
        <>
          <div className="flex items-start gap-1">
            <TypeIcon e={e} className="mt-[1.5px] size-3" />
            <span className={clsx("font-medium", heightPx < 52 ? "truncate" : "line-clamp-2")}>{title(e)}</span>
          </div>
          <div className="truncate text-[11.5px] opacity-90">{timeText}</div>
          {heightPx >= 64 && e.ev.location && <div className="truncate text-[11.5px] opacity-85">{e.ev.location}</div>}
          {heightPx >= 64 && !e.ev.location && e.ev.conferenceUrl && (
            <div className="flex items-center gap-1 truncate text-[11.5px] opacity-85">
              <Video className="size-3" /> Video call
            </div>
          )}
        </>
      )}
    </button>
  );
}

/** A bar in the all-day row or a month week row. */
export function RowBar({
  e,
  dimPast,
  continuesBefore,
  continuesAfter,
  style,
  showTime,
}: {
  e: CalEvent;
  dimPast: boolean;
  continuesBefore: boolean;
  continuesAfter: boolean;
  style?: React.CSSProperties;
  /** For timed events drawn as bars (multi-day), prefix the start time. */
  showTime?: boolean;
}) {
  const look = eventLook(e, dimPast);
  const isLocation = e.ev.eventType === "workingLocation";
  return (
    <button
      type="button"
      data-event-key={e.key}
      onClick={onEventClick(e)}
      onMouseDown={(ev) => ev.stopPropagation()}
      title={title(e)}
      className={clsx(
        "flex h-[20px] w-full min-w-0 items-center gap-1 overflow-hidden px-1.5 text-left text-[12px] font-medium leading-[20px] transition-[filter] hover:brightness-95",
        continuesBefore ? "rounded-l-none" : "rounded-l-[4px]",
        continuesAfter ? "rounded-r-none" : "rounded-r-[4px]",
        isLocation && "!h-[18px] !w-auto max-w-full self-start !rounded-full text-[11px] font-normal",
        look.className,
      )}
      style={{ ...style, ...look.style }}
    >
      {continuesBefore && <span className="-ml-0.5 shrink-0 opacity-80">‹</span>}
      <TypeIcon e={e} />
      {showTime && !e.allDay && <span className="shrink-0 opacity-90">{formatTimeShort(e.start)}</span>}
      <span className="truncate">{title(e)}</span>
      {continuesAfter && <span className="ml-auto shrink-0 opacity-80">›</span>}
    </button>
  );
}

/** A single-day timed event in month view: colored dot, time, title. */
export function MonthDotItem({ e, dimPast, style }: { e: CalEvent; dimPast: boolean; style?: React.CSSProperties }) {
  const faded = dimPast && e.past;
  return (
    <button
      type="button"
      data-event-key={e.key}
      onClick={onEventClick(e)}
      onMouseDown={(ev) => ev.stopPropagation()}
      title={`${formatTimeShort(e.start)} ${title(e)}`}
      className={clsx(
        "flex h-[20px] w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-[4px] px-1.5 text-left text-[12px] leading-[20px] hover:bg-hover",
        faded ? "text-faint" : "text-fg",
        e.declined && "line-through opacity-70",
      )}
      style={style}
    >
      <span
        className="size-2 shrink-0 rounded-full"
        style={
          e.pending || e.declined
            ? { border: `1.5px solid ${e.color}`, opacity: faded ? 0.5 : 1 }
            : { background: e.color, opacity: faded ? 0.5 : 1 }
        }
      />
      <span className={clsx("shrink-0", faded ? "text-faint" : "text-muted")}>{formatTimeShort(e.start)}</span>
      <span className={clsx("truncate", !faded && "font-medium")}>{title(e)}</span>
    </button>
  );
}

export function ColorDot({ color, hollow, className }: { color: string; hollow?: boolean; className?: string }) {
  return (
    <span
      className={clsx("inline-block shrink-0 rounded-full", className ?? "size-2.5")}
      style={hollow ? { border: `2px solid ${color}` } : { background: color }}
    />
  );
}

export function Row({ icon, children, className }: { icon: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={clsx("flex gap-4 px-5 py-1.5", className)}>
      <div className="flex w-5 shrink-0 justify-center pt-[2px] text-muted">{icon}</div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
