import clsx from "clsx";
import { CalendarDays, Mail, Settings } from "lucide-react";
import { useUi } from "@/lib/store";
import { DragBar, IconButton } from "@/components/ui";

/** Left column: window controls area, Mail / Calendar switch, mode content, settings. */
export function Sidebar({ children }: { children?: React.ReactNode }) {
  const mode = useUi((s) => s.mode);
  const lastMainMode = useUi((s) => s.lastMainMode);
  const setMode = useUi((s) => s.setMode);
  const openSettings = useUi((s) => s.openSettings);
  const active = mode === "settings" ? lastMainMode : mode;

  return (
    <aside className="flex w-[248px] shrink-0 flex-col border-r border-line bg-sidebar">
      {/* Leaves room for the macOS traffic lights under the overlay title bar. */}
      <DragBar className="justify-end px-3">
        <div className="flex rounded-lg bg-hover p-0.5" role="tablist" aria-label="Section">
          {(
            [
              ["mail", "Mail", <Mail key="m" className="size-3.5" />],
              ["calendar", "Calendar", <CalendarDays key="c" className="size-3.5" />],
            ] as const
          ).map(([id, label, icon]) => (
            <button
              key={id}
              role="tab"
              aria-selected={active === id}
              title={`${label} (⌘${id === "mail" ? 1 : 2})`}
              onClick={() => setMode(id)}
              className={clsx(
                "flex h-6 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors",
                active === id ? "bg-elevated text-fg shadow-sm" : "text-muted hover:text-fg",
              )}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
      </DragBar>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      <div className="flex items-center justify-between border-t border-line px-2 py-1.5">
        <IconButton label="Settings (⌘,)" active={mode === "settings"} onClick={() => openSettings()}>
          <Settings className="size-4" />
        </IconButton>
      </div>
    </aside>
  );
}
