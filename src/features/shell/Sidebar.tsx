import clsx from "clsx";
import { Calendar, Globe, Mail, Settings } from "lucide-react";
import { useUi } from "@/lib/store";
import { DragBar, IconButton } from "@/components/ui";

/** Left column: window controls area, Mail / Calendar / Pages switch, mode content, settings. */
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
          {/* Icons only: three labels would crowd the traffic lights. Names show in tooltips. */}
          {(
            [
              ["mail", "Mail", Mail],
              ["calendar", "Calendar", Calendar],
              ["pages", "Pages", Globe],
            ] as const
          ).map(([id, label, Icon], i) => (
            <button
              key={id}
              role="tab"
              aria-selected={active === id}
              aria-label={label}
              title={`${label} (⌘${i + 1})`}
              onClick={() => setMode(id)}
              className={clsx(
                "flex h-7 w-[34px] items-center justify-center rounded-md transition-colors",
                active === id ? "bg-elevated text-fg shadow-sm" : "text-muted hover:text-fg",
              )}
            >
              <Icon className="size-4" aria-hidden />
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
