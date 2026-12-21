import clsx from "clsx";
import { Activity, Plug, Settings2, Users, X } from "lucide-react";
import { useUi, type SettingsTab } from "@/lib/store";
import { DragBar, IconButton } from "@/components/ui";
import { AccountsSettings } from "./AccountsSettings";
import { Diagnostics } from "./Diagnostics";
import { GeneralSettings } from "./GeneralSettings";
import { McpSettings } from "./McpSettings";

const TABS: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
  { id: "accounts", label: "Accounts", icon: <Users className="size-4" /> },
  { id: "general", label: "General", icon: <Settings2 className="size-4" /> },
  { id: "mcp", label: "MCP", icon: <Plug className="size-4" /> },
  { id: "diagnostics", label: "Diagnostics", icon: <Activity className="size-4" /> },
];

export function SettingsView() {
  const tab = useUi((s) => s.settingsTab);
  const openSettings = useUi((s) => s.openSettings);
  const close = useUi((s) => s.closeSettings);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <DragBar className="justify-between border-b border-line px-5">
        <div data-tauri-drag-region className="flex items-center gap-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => openSettings(t.id)}
              className={clsx(
                "flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px]",
                tab === t.id ? "bg-selected font-medium text-accent" : "text-muted hover:bg-hover hover:text-fg",
              )}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>
        <IconButton label="Close settings (Esc)" onClick={close}>
          <X className="size-4" />
        </IconButton>
      </DragBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-6 py-6">
          {tab === "diagnostics" && <Diagnostics />}
          {tab === "accounts" && <AccountsSettings />}
          {tab === "general" && <GeneralSettings />}
          {tab === "mcp" && <McpSettings />}
        </div>
      </div>
    </div>
  );
}
