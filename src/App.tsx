import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useBackendEvents } from "@/lib/events";
import { useUi } from "@/lib/store";
import { Sidebar } from "@/features/shell/Sidebar";
import { SettingsView } from "@/features/settings/SettingsView";
import { MailView } from "@/features/mail/MailView";
import { MailSidebar } from "@/features/mail/MailSidebar";
import { CalendarView } from "@/features/calendar/CalendarView";
import { CalendarSidebar } from "@/features/calendar/CalendarSidebar";
import { CommandPalette } from "@/features/command/CommandPalette";
import { PagesSidebar } from "@/features/pages/PagesSidebar";
import { PagesView } from "@/features/pages/PagesView";
import { AddPageDialog } from "@/features/pages/AddPageDialog";
import { McpAskDialog } from "@/features/mcp/McpAskDialog";
import { usePageEvents } from "@/features/pages/store";
import { openCalendarEvent } from "@/features/calendar/navigation";
import { openMailThread, openUnifiedInbox } from "@/features/mail/navigation";
import { openMailto } from "@/features/mail/compose";
import type { OpenTarget } from "@/lib/types";
import { shortcutKey } from "@/lib/hotkeys";

/** A notification was clicked: show what it was about. */
function openTarget(target: OpenTarget) {
  switch (target.kind) {
    case "thread":
      openMailThread(target);
      break;
    case "inbox":
      openUnifiedInbox();
      break;
    case "event":
      openCalendarEvent(target);
      break;
    case "test":
      useUi.getState().openSettings("diagnostics");
      break;
    case "mcp":
      // The approval prompt is already showing in the window.
      break;
  }
}

export default function App() {
  const qc = useQueryClient();
  const mode = useUi((s) => s.mode);
  const lastMainMode = useUi((s) => s.lastMainMode);
  const setMode = useUi((s) => s.setMode);
  const openSettings = useUi((s) => s.openSettings);
  const closeSettings = useUi((s) => s.closeSettings);

  usePageEvents();
  useBackendEvents(qc, {
    onOpen: openTarget,
    onMailto: (url) => {
      useUi.getState().setMode("mail");
      openMailto(url);
    },
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey) {
        if (e.key === "Escape" && useUi.getState().mode === "settings") closeSettings();
        return;
      }
      const key = shortcutKey(e);
      if (key === ",") {
        e.preventDefault();
        openSettings();
      } else if (key === "1") {
        e.preventDefault();
        setMode("mail");
      } else if (key === "2") {
        e.preventDefault();
        setMode("calendar");
      } else if (key === "3") {
        e.preventDefault();
        setMode("pages");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSettings, closeSettings, setMode]);

  const sidebarMode = mode === "settings" ? lastMainMode : mode;

  return (
    <div className="flex h-full">
      <Sidebar>
        {sidebarMode === "mail" && <MailSidebar />}
        {sidebarMode === "calendar" && <CalendarSidebar />}
        {sidebarMode === "pages" && <PagesSidebar />}
      </Sidebar>
      <main className="flex min-w-0 flex-1 bg-bg">
        {mode === "settings" && <SettingsView />}
        {mode === "mail" && <MailView />}
        {mode === "calendar" && <CalendarView />}
        {mode === "pages" && <PagesView />}
      </main>
      <CommandPalette />
      <AddPageDialog />
      <McpAskDialog />
    </div>
  );
}
