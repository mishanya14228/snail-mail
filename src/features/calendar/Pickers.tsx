import type { ReactNode } from "react";
import clsx from "clsx";
import { DropdownMenu } from "radix-ui";
import { Check, ChevronDown } from "lucide-react";
import { useAccountMap } from "@/lib/queries";
import type { CalendarInfo, ColorOption } from "@/lib/types";
import { GOOGLE_EVENT_COLORS } from "./colors";
import { ColorDot } from "./EventBits";

export const isWritable = (c: CalendarInfo) => c.accessRole === "owner" || c.accessRole === "writer";

const LAST_CAL_KEY = "snail.calendar.lastCalendar";

/** Calendar new events go to: the last one used, else the first account's primary calendar. */
export function defaultCalendar(cals: CalendarInfo[]): CalendarInfo | undefined {
  const writable = cals.filter(isWritable);
  const last = localStorage.getItem(LAST_CAL_KEY);
  return (
    writable.find((c) => c.id === last) ??
    writable.find((c) => c.primary && c.visible) ??
    writable.find((c) => c.primary) ??
    writable[0]
  );
}

export function rememberCalendar(id: string) {
  localStorage.setItem(LAST_CAL_KEY, id);
}

const triggerCls =
  "inline-flex h-8 min-w-0 items-center gap-2 rounded-md px-2.5 text-left text-[13px] text-fg hover:bg-hover data-[state=open]:bg-hover disabled:pointer-events-none disabled:opacity-60";
const contentCls =
  "z-[80] max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] min-w-[220px] overflow-y-auto rounded-lg border border-line bg-elevated p-1 text-[13px] text-fg shadow-pop";
const itemCls =
  "flex h-8 cursor-default select-none items-center gap-2.5 rounded-md px-2.5 outline-none data-[highlighted]:bg-hover";

export function Menu({
  trigger,
  children,
  disabled,
  label,
  className,
  align = "start",
}: {
  trigger: ReactNode;
  children: ReactNode;
  disabled?: boolean;
  label: string;
  className?: string;
  align?: "start" | "end";
}) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger disabled={disabled} aria-label={label} className={clsx(triggerCls, className)}>
        {trigger}
        {!disabled && <ChevronDown className="size-3.5 shrink-0 text-muted" />}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content data-floating-layer align={align} sideOffset={4} className={contentCls}>
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function MenuItem({
  children,
  selected,
  onSelect,
}: {
  children: ReactNode;
  selected?: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenu.Item className={itemCls} onSelect={onSelect}>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {selected && <Check className="size-4 shrink-0 text-accent" />}
    </DropdownMenu.Item>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <DropdownMenu.Label className="px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted">{children}</DropdownMenu.Label>;
}

/** Choice of a writable calendar, grouped by account. */
export function CalendarPicker({
  calendars,
  value,
  onChange,
  disabled,
}: {
  calendars: CalendarInfo[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const accounts = useAccountMap();
  const current = calendars.find((c) => c.id === value);
  const writable = calendars.filter(isWritable);
  const groups = [...new Set(writable.map((c) => c.accountId))];
  return (
    <Menu
      label="Calendar"
      disabled={disabled}
      trigger={
        <>
          {current && <ColorDot color={current.color} className="size-3" />}
          <span className="min-w-0 truncate">{current?.name ?? "Choose calendar"}</span>
          {current && groups.length > 1 && (
            <span className="hidden min-w-0 truncate text-[12px] text-muted sm:inline">
              {accounts.get(current.accountId)?.email}
            </span>
          )}
        </>
      }
    >
      {groups.map((accountId, i) => (
        <div key={accountId}>
          {i > 0 && <DropdownMenu.Separator className="my-1 h-px bg-line" />}
          {groups.length > 1 && <MenuLabel>{accounts.get(accountId)?.email ?? accountId}</MenuLabel>}
          {writable
            .filter((c) => c.accountId === accountId)
            .map((c) => (
              <MenuItem key={c.id} selected={c.id === value} onSelect={() => onChange(c.id)}>
                <span className="flex items-center gap-2.5">
                  <ColorDot color={c.color} className="size-3" />
                  <span className="truncate">{c.name}</span>
                </span>
              </MenuItem>
            ))}
        </div>
      ))}
    </Menu>
  );
}

/** Event color: the calendar's own color or one of Google's event colors. */
export function ColorPicker({
  colors,
  value,
  calendarColor,
  onChange,
}: {
  colors: ColorOption[] | undefined;
  value: string | null;
  calendarColor: string;
  onChange: (id: string | null) => void;
}) {
  const options =
    colors && colors.length > 0
      ? colors.map((c) => ({ id: c.id, background: c.background, name: GOOGLE_EVENT_COLORS.find((g) => g.id === c.id)?.name ?? `Color ${c.id}` }))
      : GOOGLE_EVENT_COLORS;
  const current = options.find((o) => o.id === value);
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger aria-label="Event color" className={clsx(triggerCls, "px-2")}>
        <ColorDot color={current?.background ?? calendarColor} className="size-4" />
        <ChevronDown className="size-3.5 text-muted" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content data-floating-layer align="start" sideOffset={4} className={clsx(contentCls, "min-w-0 p-2")}>
          <div className="grid grid-cols-4 gap-1.5">
            {options.map((o) => (
              <DropdownMenu.Item
                key={o.id}
                onSelect={() => onChange(o.id)}
                title={o.name}
                aria-label={o.name}
                className="flex size-7 items-center justify-center rounded-full outline-none data-[highlighted]:ring-2 data-[highlighted]:ring-line-strong"
              >
                <span className="flex size-5 items-center justify-center rounded-full" style={{ background: o.background }}>
                  {o.id === value && <Check className="size-3.5 text-white" strokeWidth={3} />}
                </span>
              </DropdownMenu.Item>
            ))}
          </div>
          <DropdownMenu.Item
            onSelect={() => onChange(null)}
            className="mt-2 flex h-7 cursor-default items-center gap-2 rounded-md px-1.5 text-[12px] outline-none data-[highlighted]:bg-hover"
          >
            <span className="flex size-4 items-center justify-center rounded-full" style={{ background: calendarColor }}>
              {value === null && <Check className="size-3 text-white" strokeWidth={3} />}
            </span>
            Calendar color
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
