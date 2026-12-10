import { useMemo, useState } from "react";
import clsx from "clsx";
import { addMonths, isSameMonth, isToday, startOfMonth } from "date-fns";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { ColorCheck, IconButton } from "@/components/ui";
import { useAccounts, useSettings } from "@/lib/queries";
import { useUi } from "@/lib/store";
import type { CalendarInfo } from "@/lib/types";
import { dateKey, monthWeeks, parseDateKey, rangeFor, type WeekStart } from "./dates";
import { defaultSlot } from "./draft";
import { useCalendars, useSetAccountVisible, useSetCalendarVisible } from "./queries";
import { useCal } from "./store";

const monthTitleFmt = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const weekdayNarrowFmt = new Intl.DateTimeFormat(undefined, { weekday: "narrow" });

/** Calendar section of the left sidebar: Create button, mini month, calendar list with toggles. */
export function CalendarSidebar() {
  const calendarDate = useUi((s) => s.calendarDate);
  const openEditor = useCal((s) => s.openEditor);

  const create = () => {
    const slot = defaultSlot(parseDateKey(calendarDate));
    openEditor({ event: null, draft: { ...slot, allDay: false } });
  };

  return (
    <div className="px-2 pb-4" data-testid="calendar-sidebar">
      <button
        type="button"
        onClick={create}
        title="Create event (C)"
        className="mb-3 mt-1 flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-accent text-[13px] font-semibold text-accent-fg shadow-sm transition hover:brightness-110 active:brightness-95"
      >
        <Plus className="size-4" strokeWidth={2.5} />
        Create
      </button>
      <MiniMonth />
      <CalendarList />
    </div>
  );
}

function MiniMonth() {
  const calendarDate = useUi((s) => s.calendarDate);
  const view = useUi((s) => s.calendarView);
  const setDate = useUi((s) => s.setCalendarDate);
  const miniMonth = useCal((s) => s.miniMonth);
  const setMiniMonth = useCal((s) => s.setMiniMonth);
  const settings = useSettings();
  const weekStart = (settings.data?.weekStart ?? 1) as WeekStart;

  const anchor = parseDateKey(calendarDate);
  const shown = miniMonth ? parseDateKey(miniMonth) : startOfMonth(anchor);
  const weeks = useMemo(() => {
    const w = monthWeeks(shown, weekStart);
    // Always six rows so the sidebar does not jump between months.
    while (w.length < 6) {
      const last = w[w.length - 1];
      w.push(last.map((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7)));
    }
    return w;
  }, [shown.getTime(), weekStart]); // eslint-disable-line react-hooks/exhaustive-deps

  const range = rangeFor(view === "schedule" ? "day" : view, anchor, weekStart);
  const inRange = (d: Date) => d >= range.start && d < range.end;

  const step = (dir: 1 | -1) => setMiniMonth(dateKey(addMonths(shown, dir)));

  return (
    <div className="mb-3 select-none px-1" data-testid="mini-month">
      <div className="mb-1 flex items-center justify-between pl-1.5">
        <span className="text-[13px] font-medium">{monthTitleFmt.format(shown)}</span>
        <div className="flex">
          <IconButton label="Previous month" size="sm" onClick={() => step(-1)}>
            <ChevronLeft className="size-4" />
          </IconButton>
          <IconButton label="Next month" size="sm" onClick={() => step(1)}>
            <ChevronRight className="size-4" />
          </IconButton>
        </div>
      </div>
      <div className="grid grid-cols-7 text-center text-[10.5px] font-medium text-faint">
        {weeks[0].map((d) => (
          <div key={d.getDay()} className="py-1">
            {weekdayNarrowFmt.format(d)}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-y-px">
        {weeks.flat().map((d, i) => {
          const today = isToday(d);
          const selected = dateKey(d) === calendarDate;
          const highlighted = view !== "month" && view !== "schedule" && inRange(d);
          const col = i % 7;
          const prevIn = col > 0 && inRange(weeks.flat()[i - 1]);
          const nextIn = col < 6 && inRange(weeks.flat()[i + 1]);
          return (
            <div
              key={dateKey(d)}
              className={clsx(
                "flex h-[28px] items-center justify-center",
                highlighted && "bg-selected",
                highlighted && !prevIn && "rounded-l-full",
                highlighted && !nextIn && "rounded-r-full",
              )}
            >
              <button
                type="button"
                onClick={() => {
                  setDate(dateKey(d));
                  setMiniMonth(null);
                }}
                aria-label={dateKey(d)}
                aria-current={today ? "date" : undefined}
                className={clsx(
                  "flex size-[26px] items-center justify-center rounded-full text-[11.5px] tabular-nums transition-colors",
                  today
                    ? "bg-accent font-semibold text-accent-fg"
                    : selected
                      ? "bg-accent-soft font-semibold text-accent"
                      : isSameMonth(d, shown)
                        ? "text-fg hover:bg-hover"
                        : "text-faint hover:bg-hover",
                )}
              >
                {d.getDate()}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CalendarList() {
  const { data: calendars } = useCalendars();
  const { data: accounts } = useAccounts();
  const setVisible = useSetCalendarVisible();
  const setAccountVisible = useSetAccountVisible();

  const groups = useMemo(() => {
    const byAccount = new Map<string, CalendarInfo[]>();
    for (const c of calendars ?? []) byAccount.set(c.accountId, [...(byAccount.get(c.accountId) ?? []), c]);
    const order = (accounts ?? []).map((a) => a.id);
    return [...byAccount.entries()]
      .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
      .map(([accountId, cals]) => ({
        accountId,
        account: accounts?.find((a) => a.id === accountId),
        cals: [...cals].sort(
          (a, b) =>
            Number(b.primary) - Number(a.primary) ||
            Number(isOwned(b)) - Number(isOwned(a)) ||
            a.name.localeCompare(b.name),
        ),
      }));
  }, [calendars, accounts]);

  if (!calendars) return null;
  if (calendars.length === 0) {
    return <div className="px-2.5 py-2 text-[12px] text-muted">No calendars yet. Add a Google account in Settings.</div>;
  }

  return (
    <div data-testid="calendar-list">
      {groups.map((g) => (
        <AccountCalendars
          key={g.accountId}
          email={g.account?.email ?? g.accountId}
          color={g.account?.color ?? "#9aa0a6"}
          calendars={g.cals}
          onToggleAll={(visible) => setAccountVisible.mutate({ accountId: g.accountId, visible })}
          onToggle={(calendarId, visible) => setVisible.mutate({ calendarId, visible })}
        />
      ))}
    </div>
  );
}

const isOwned = (c: CalendarInfo) => c.accessRole === "owner" || c.accessRole === "writer";

function AccountCalendars({
  email,
  color,
  calendars,
  onToggleAll,
  onToggle,
}: {
  email: string;
  color: string;
  calendars: CalendarInfo[];
  onToggleAll: (visible: boolean) => void;
  onToggle: (calendarId: string, visible: boolean) => void;
}) {
  const [open, setOpen] = useState(true);
  const visibleCount = calendars.filter((c) => c.visible).length;
  const all = visibleCount === calendars.length;
  const mine = calendars.filter(isOwned);
  const other = calendars.filter((c) => !isOwned(c));

  return (
    <div className="mt-1" data-testid={`calendar-account-${email}`}>
      <div className="group flex h-[28px] items-center gap-1 rounded-md pr-1 hover:bg-hover">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 text-left text-[12px] font-medium text-muted"
          title={email}
          aria-expanded={open}
        >
          <ChevronRight className={clsx("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
          <span className="size-2 shrink-0 rounded-full" style={{ background: color }} />
          <span className="min-w-0 flex-1 truncate">{email}</span>
        </button>
        <button
          type="button"
          onClick={() => onToggleAll(!all)}
          className={clsx(
            "shrink-0 rounded px-1.5 text-[11px] font-medium text-muted hover:bg-selected hover:text-fg",
            all && "opacity-0 group-hover:opacity-100 focus:opacity-100",
          )}
          title={all ? "Hide all calendars of this account" : "Show all calendars of this account"}
        >
          {all ? "Hide all" : "Show all"}
        </button>
      </div>
      {open && (
        <div className="pb-1">
          <CalendarRows calendars={mine} onToggle={onToggle} />
          {other.length > 0 && (
            <>
              <div className="mb-0.5 mt-1.5 pl-[30px] text-[10.5px] font-semibold uppercase tracking-wider text-faint">Other</div>
              <CalendarRows calendars={other} onToggle={onToggle} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function CalendarRows({ calendars, onToggle }: { calendars: CalendarInfo[]; onToggle: (id: string, visible: boolean) => void }) {
  return (
    <div className="space-y-px">
      {calendars.map((c) => (
        <div
          key={c.id}
          onClick={() => onToggle(c.id, !c.visible)}
          className="flex h-[28px] cursor-default items-center gap-2.5 rounded-md pl-[26px] pr-2 hover:bg-hover"
          data-testid={`calendar-row-${c.name}`}
        >
          <span onClick={(e) => e.stopPropagation()} className="flex">
            <ColorCheck checked={c.visible} color={c.color} onChange={(v) => onToggle(c.id, v)} label={`Show ${c.name}`} />
          </span>
          <span className={clsx("min-w-0 flex-1 truncate text-[13px]", !c.visible && "text-muted")} title={c.description ?? c.name}>
            {c.name}
          </span>
        </div>
      ))}
    </div>
  );
}
