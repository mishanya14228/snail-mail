import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { useQueryClient } from "@tanstack/react-query";
import { DropdownMenu } from "radix-ui";
import { Check, ChevronDown, ChevronLeft, ChevronRight, RefreshCw, Search } from "lucide-react";
import { Button, DragBar, IconButton, Kbd } from "@/components/ui";
import { usePaletteCommands, type PaletteCommand } from "@/lib/commands";
import { useHotkeys } from "@/lib/hotkeys";
import { api, errorMessage } from "@/lib/ipc";
import { useAccounts, useSettings } from "@/lib/queries";
import { NoAccounts } from "@/features/settings/NoAccounts";
import { todayKey, useUi, type CalendarView as ViewName } from "@/lib/store";
import type { EventInstance } from "@/lib/types";
import { dateKey, monthWeeks, parseDateKey, rangeFor, rangeTitle, stepAnchor, type WeekStart } from "./dates";
import { DayList } from "./DayList";
import { defaultSlot } from "./draft";
import { EventEditor } from "./EventEditor";
import { EventPopover, useDeleteFlow } from "./EventPopover";
import { SearchBar, SearchResults, useSearchResults } from "./EventSearch";
import { useVisibleEvents } from "./model";
import { MonthGrid } from "./MonthGrid";
import { prefetchEvents, useEventDetail } from "./queries";
import { QuickCreate } from "./QuickCreate";
import { ScheduleView } from "./ScheduleView";
import { useScopePrompt } from "./ScopeDialog";
import { closeTransient, useCal } from "./store";
import { TimeGrid } from "./TimeGrid";

const VIEWS: { id: ViewName; label: string; key: string }[] = [
  { id: "day", label: "Day", key: "D" },
  { id: "4day", label: "4 days", key: "X" },
  { id: "week", label: "Week", key: "W" },
  { id: "month", label: "Month", key: "M" },
  { id: "schedule", label: "Schedule", key: "A" },
];

const VIEW_IDS = new Set<string>(VIEWS.map((v) => v.id));

/** The view from settings is applied once per app run; later switches stay for the session. */
let appliedDefaultView = false;

function useNavigation() {
  const setView = useUi((s) => s.setCalendarView);
  const setDate = useUi((s) => s.setCalendarDate);
  return useMemo(
    () => ({
      view: (v: ViewName) => {
        // A choice made before settings load must not be overridden by the default view.
        appliedDefaultView = true;
        closeTransient();
        setView(v);
      },
      today: () => {
        closeTransient();
        useCal.getState().setMiniMonth(null);
        useCal.getState().jumpSchedule();
        setDate(todayKey());
      },
      step: (dir: 1 | -1) => {
        closeTransient();
        useCal.getState().setMiniMonth(null);
        const { calendarView, calendarDate } = useUi.getState();
        setDate(dateKey(stepAnchor(calendarView, parseDateKey(calendarDate), dir)));
      },
      /** Opens event search, keeping the query if it is already open. */
      search: () => {
        closeTransient();
        const s = useCal.getState();
        s.setSearch(s.search ?? "");
      },
      closeSearch: () => {
        closeTransient();
        useCal.getState().setSearch(null);
      },
      create: () => {
        const slot = defaultSlot(parseDateKey(useUi.getState().calendarDate));
        useCal.getState().openEditor({ event: null, draft: { ...slot, allDay: false } });
      },
    }),
    [setView, setDate],
  );
}

function useRefresh() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async () => {
    setBusy(true);
    try {
      await api.app.syncNow();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["events"] }),
        qc.invalidateQueries({ queryKey: ["calendars"] }),
      ]);
    } catch (e) {
      useCal.getState().showToast(`Could not refresh: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  }, [qc]);
  return { busy, run };
}

/** Main calendar area: toolbar + day / 4-day / week / month / schedule views. */
export function CalendarView() {
  const qc = useQueryClient();
  const view = useUi((s) => s.calendarView);
  const calendarDate = useUi((s) => s.calendarDate);
  const mode = useUi((s) => s.mode);
  const accounts = useAccounts();
  const noCalendarAccounts = !!accounts.data && !accounts.data.some((a) => a.kind === "google");
  const settings = useSettings();
  const weekStart = (settings.data?.weekStart ?? 1) as WeekStart;
  const dimPast = settings.data?.dimPastEvents ?? true;
  const scheduleDays = useCal((s) => s.scheduleDays);
  const scheduleBack = useCal((s) => s.scheduleBack);
  const editorOpen = useCal((s) => !!s.editor);
  const nav = useNavigation();
  const refresh = useRefresh();
  const [scopeNode, ask] = useScopePrompt();
  const deleteFlow = useDeleteFlow(ask);

  // Default view from settings, once, unless the view was already changed while they loaded.
  const viewAtMount = useRef(view);
  useEffect(() => {
    const v = settings.data?.calendarView;
    if (appliedDefaultView || !v) return;
    appliedDefaultView = true;
    if (useUi.getState().calendarView !== viewAtMount.current) return;
    if (VIEW_IDS.has(v)) useUi.getState().setCalendarView(v as ViewName);
  }, [settings.data?.calendarView]);

  const anchor = useMemo(() => parseDateKey(calendarDate), [calendarDate]);
  const range = useMemo(
    () => rangeFor(view, anchor, weekStart, scheduleDays, scheduleBack),
    [view, anchor, weekStart, scheduleDays, scheduleBack],
  );
  const { events: rangeEvents, isLoading, isFetching } = useVisibleEvents(range.start, range.end);
  const searching = useCal((s) => s.search !== null);
  const found = useSearchResults();
  // Popovers and shortcuts act on what is on screen.
  const events = searching ? found.events : rangeEvents;

  // Going to another date or view (toolbar, mini calendar, notification) leaves search.
  const shownAt = useRef({ calendarDate, view });
  useEffect(() => {
    if (shownAt.current.calendarDate === calendarDate && shownAt.current.view === view) return;
    shownAt.current = { calendarDate, view };
    useCal.getState().setSearch(null);
  }, [calendarDate, view]);
  const weeks = useMemo(() => (view === "month" ? monthWeeks(anchor, weekStart) : []), [view, anchor, weekStart]);

  // Load the neighbouring ranges so prev / next is instant.
  useEffect(() => {
    if (view === "schedule") return;
    const t = window.setTimeout(() => {
      for (const dir of [1, -1] as const) {
        const r = rangeFor(view, stepAnchor(view, anchor, dir), weekStart);
        prefetchEvents(qc, r.start, r.end);
      }
    }, 150);
    return () => window.clearTimeout(t);
  }, [qc, view, anchor, weekStart]);

  // The event whose popover is open, for the Delete shortcut.
  const open = useCal((s) => s.open);
  const openDetail = useEventDetail(open?.calendarId ?? null, open?.eventId ?? null);
  const openInstance: EventInstance | undefined =
    events.find((e) => open && e.ev.calendarId === open.calendarId && e.ev.eventId === open.eventId)?.ev ??
    openDetail.data?.instance;

  const deleteOpen = async () => {
    if (!openInstance?.canEdit) return;
    if (await deleteFlow(openInstance, true)) useCal.getState().closeEvent();
  };

  useHotkeys(
    {
      d: () => nav.view("day"),
      x: () => nav.view("4day"),
      w: () => nav.view("week"),
      m: () => nav.view("month"),
      a: () => nav.view("schedule"),
      t: nav.today,
      j: () => nav.step(1),
      n: () => nav.step(1),
      k: () => nav.step(-1),
      p: () => nav.step(-1),
      c: nav.create,
      e: () => {
        if (openInstance?.canEdit) useCal.getState().openEditor({ event: openInstance, draft: null });
      },
      "/": nav.search,
      "meta+f": nav.search,
      escape: () => {
        const s = useCal.getState();
        if (s.open || s.quick || s.dayList) closeTransient();
        else if (s.search !== null) nav.closeSearch();
      },
      delete: deleteOpen,
      backspace: deleteOpen,
    },
    mode === "calendar" && !editorOpen && !noCalendarAccounts,
  );

  const commands = useMemo<PaletteCommand[]>(
    () => [
      { id: "cal-new", group: "Calendar", title: "New event", shortcut: "C", keywords: ["create", "add", "meeting"], run: nav.create },
      { id: "cal-today", group: "Calendar", title: "Go to today", shortcut: "T", run: nav.today },
      { id: "cal-search", group: "Calendar", title: "Search events", shortcut: "/", keywords: ["find", "title"], run: nav.search },
      ...VIEWS.map((v) => ({
        id: `cal-view-${v.id}`,
        group: "Calendar",
        title: `${v.label} view`,
        shortcut: v.key,
        keywords: ["calendar", "view", v.id],
        run: () => nav.view(v.id),
      })),
      { id: "cal-next", group: "Calendar", title: "Next period", shortcut: "J", run: () => nav.step(1) },
      { id: "cal-prev", group: "Calendar", title: "Previous period", shortcut: "K", run: () => nav.step(-1) },
      { id: "cal-refresh", group: "Calendar", title: "Refresh calendars", keywords: ["sync"], run: refresh.run },
    ],
    [nav, refresh.run],
  );
  usePaletteCommands("calendar", commands);

  const title = rangeTitle(view, anchor, range);
  const viewLabel = VIEWS.find((v) => v.id === view)?.label ?? "Week";

  if (noCalendarAccounts) return <NoAccounts area="calendar" />;

  return (
    <div className="flex min-w-0 flex-1 flex-col" data-testid="calendar-view" data-view={view}>
      <DragBar className="gap-1 border-b border-line pl-4 pr-3">
        {searching ? (
          <>
            <SearchBar onClose={nav.closeSearch} />
            <div className="flex-1" data-tauri-drag-region />
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={nav.today} title="Today (T)" className="mr-2">
              Today
            </Button>
            <IconButton label="Previous (K)" onClick={() => nav.step(-1)}>
              <ChevronLeft className="size-5" />
            </IconButton>
            <IconButton label="Next (J)" onClick={() => nav.step(1)}>
              <ChevronRight className="size-5" />
            </IconButton>
            <h1 className="ml-2 min-w-0 truncate text-[19px] font-normal text-fg" data-testid="range-title" aria-live="polite">
              {title}
            </h1>
            <div className="flex-1" data-tauri-drag-region />
            <IconButton label="Search events (/)" onClick={nav.search}>
              <Search className="size-4" />
            </IconButton>
            <IconButton label="Refresh" onClick={refresh.run} disabled={refresh.busy}>
              <RefreshCw className={clsx("size-4", (refresh.busy || (isFetching && !isLoading)) && "animate-spin")} />
            </IconButton>
            <ViewMenu view={view} label={viewLabel} onChange={nav.view} />
          </>
        )}
      </DragBar>

      <div className="relative min-h-0 flex-1">
        {searching ? (
          <SearchResults query={found.query} events={found.events} loading={found.loading} dimPast={dimPast} />
        ) : (
          <>
            {(view === "day" || view === "4day" || view === "week") && (
              <TimeGrid days={range.days} events={events} dimPast={dimPast} />
            )}
            {view === "month" && weeks.length > 0 && <MonthGrid anchor={anchor} weeks={weeks} events={events} dimPast={dimPast} />}
            {view === "schedule" && <ScheduleView anchor={anchor} days={range.days} events={events} dimPast={dimPast} loading={isFetching} />}
          </>
        )}
      </div>

      <EventPopover events={events} ask={ask} />
      <QuickCreate />
      <DayList events={events} dimPast={dimPast} />
      <EventEditor ask={ask} />
      {scopeNode}
      <Toast />
    </div>
  );
}

function ViewMenu({ view, label, onChange }: { view: ViewName; label: string; onChange: (v: ViewName) => void }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        data-testid="view-switcher"
        className="ml-1 inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-elevated px-3 text-[13px] font-medium text-fg hover:bg-hover data-[state=open]:bg-hover"
      >
        {label}
        <ChevronDown className="size-3.5 text-muted" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          data-floating-layer
          align="end"
          sideOffset={4}
          className="z-[80] min-w-[190px] rounded-lg border border-line bg-elevated p-1 text-[13px] text-fg shadow-pop"
        >
          {VIEWS.map((v) => (
            <DropdownMenu.Item
              key={v.id}
              onSelect={() => onChange(v.id)}
              className="flex h-8 cursor-default select-none items-center gap-2 rounded-md px-2.5 outline-none data-[highlighted]:bg-hover"
            >
              <span className="w-4">{v.id === view && <Check className="size-3.5 text-accent" />}</span>
              <span className="flex-1">{v.label}</span>
              <Kbd>{v.key}</Kbd>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Toast() {
  const toast = useCal((s) => s.toast);
  const clear = useCal((s) => s.clearToast);
  const timer = useRef(0);
  useEffect(() => {
    if (!toast) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(clear, 4000);
    return () => window.clearTimeout(timer.current);
  }, [toast, clear]);
  if (!toast) return null;
  return (
    <div
      role="status"
      className="pointer-events-auto fixed bottom-5 left-1/2 z-[90] flex -translate-x-1/2 items-center gap-3 rounded-lg bg-[#323232] px-4 py-2.5 text-[13px] text-white shadow-pop"
    >
      {toast.text}
      <button type="button" onClick={clear} className="text-[12px] font-medium text-[#8ab4f8] hover:underline">
        Dismiss
      </button>
    </div>
  );
}
