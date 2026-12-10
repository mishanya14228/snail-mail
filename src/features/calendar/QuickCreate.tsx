import { useEffect, useRef, useState } from "react";
import { addDays } from "date-fns";
import { Clock3, X } from "lucide-react";
import { Popover } from "@/components/Popover";
import { Button, IconButton } from "@/components/ui";
import { errorMessage } from "@/lib/ipc";
import { formatEventWhen } from "./dates";
import { newEventInput, wireTimes } from "./draft";
import { CalendarPicker, defaultCalendar, rememberCalendar } from "./Pickers";
import { useCalendars, useCreateEvent } from "./queries";
import { markDismissed, useCal } from "./store";

/** The small "add title" popover shown after clicking or dragging on empty grid space. */
export function QuickCreate() {
  const quick = useCal((s) => s.quick);
  if (!quick) return null;
  // Remount per draft so the title starts empty.
  return <QuickCreateForm key={`${quick.start.getTime()}-${quick.end.getTime()}-${quick.allDay}`} />;
}

function QuickCreateForm() {
  const quick = useCal((s) => s.quick)!;
  const setQuick = useCal((s) => s.setQuick);
  const openEditor = useCal((s) => s.openEditor);
  const showToast = useCal((s) => s.showToast);
  const cals = useCalendars();
  const create = useCreateEvent();
  const [title, setTitle] = useState("");
  const [calendarId, setCalendarId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const calendar = calendarId ?? defaultCalendar(cals.data ?? [])?.id ?? "";

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const close = (reason?: "outside" | "escape") => {
    if (reason === "outside") markDismissed();
    setQuick(null);
  };

  const save = async () => {
    if (!calendar || create.isPending) return;
    try {
      await create.mutateAsync(
        newEventInput({ calendarId: calendar, title, start: quick.start, end: quick.end, allDay: quick.allDay }),
      );
      rememberCalendar(calendar);
      setQuick(null);
      showToast("Event saved");
    } catch (e) {
      showToast(`Could not save: ${errorMessage(e)}`);
    }
  };

  const more = () =>
    openEditor({
      event: null,
      draft: { start: quick.start, end: quick.end, allDay: quick.allDay, title, calendarId: calendar || undefined },
    });

  const when = formatEventWhen({ allDay: quick.allDay, ...wireTimes(quick.start, quick.allDay ? addDays(quick.start, 1) : quick.end, quick.allDay) });

  return (
    <Popover anchor={quick.anchor} onClose={close} width={420} label="New event">
      <form
        data-testid="quick-create"
        className="px-5 pb-4 pt-2"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="-mr-3 flex justify-end">
          <IconButton type="button" label="Close (Esc)" size="sm" onClick={() => close()}>
            <X className="size-4" />
          </IconButton>
        </div>
        <input
          ref={inputRef}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Add title"
          aria-label="Title"
          className="w-full border-b-2 border-line bg-transparent pb-1.5 text-[20px] text-fg outline-none placeholder:text-faint focus:border-accent"
        />
        <div className="mt-4 flex items-start gap-3 text-[13px]">
          <Clock3 className="mt-0.5 size-4 shrink-0 text-muted" />
          <div>
            <div>{when}</div>
            {quick.allDay && <div className="text-[12px] text-muted">All day</div>}
          </div>
        </div>
        <div className="-ml-2.5 mt-2">
          <CalendarPicker calendars={cals.data ?? []} value={calendar} onChange={setCalendarId} />
        </div>
        <div className="mt-4 flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={more}>
            More options
          </Button>
          <Button type="submit" variant="primary" busy={create.isPending} disabled={!calendar}>
            Save
          </Button>
        </div>
      </form>
    </Popover>
  );
}
