import { useMemo } from "react";
import { addDays, isSameDay } from "date-fns";
import { X } from "lucide-react";
import { Popover } from "@/components/Popover";
import { IconButton } from "@/components/ui";
import { parseDateKey } from "./dates";
import type { CalEvent } from "./model";
import { MonthDotItem, RowBar } from "./EventBits";
import { markDismissed, useCal } from "./store";

const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short" });

/** Month view "+N more": every event of one day. */
export function DayList({ events, dimPast }: { events: CalEvent[]; dimPast: boolean }) {
  const dayList = useCal((s) => s.dayList);
  const close = useCal((s) => s.setDayList);
  const day = dayList ? parseDateKey(dayList.date) : null;

  const items = useMemo(() => {
    if (!day) return [];
    const start = day.getTime();
    const end = addDays(day, 1).getTime();
    return events.filter((e) => e.start.getTime() < end && e.end.getTime() > start);
  }, [day, events]);

  if (!dayList || !day) return null;

  return (
    <Popover
      anchor={dayList.anchor}
      onClose={(reason) => {
        if (reason === "outside") markDismissed();
        close(null);
      }} width={240} side="vertical" label="Events on this day">
      <div className="relative px-3 pb-3 pt-2">
        <IconButton label="Close" size="sm" className="absolute right-1.5 top-1.5" onClick={() => close(null)}>
          <X className="size-4" />
        </IconButton>
        <div className="mb-2 flex flex-col items-center">
          <div className="text-[11px] font-medium uppercase text-muted">{weekdayFmt.format(day)}</div>
          <div className="text-[26px] leading-tight">{day.getDate()}</div>
        </div>
        <div className="flex flex-col gap-[2px]">
          {items.map((e) =>
            e.spansRow || !isSameDay(e.start, new Date(e.end.getTime() - 1)) ? (
              <RowBar
                key={e.key}
                e={e}
                dimPast={dimPast}
                continuesBefore={e.start < day}
                continuesAfter={e.end > addDays(day, 1)}
                showTime
              />
            ) : (
              <MonthDotItem key={e.key} e={e} dimPast={dimPast} />
            ),
          )}
        </div>
      </div>
    </Popover>
  );
}
