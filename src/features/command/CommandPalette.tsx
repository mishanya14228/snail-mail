import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Command } from "cmdk";
import { Search } from "lucide-react";
import { api } from "@/lib/ipc";
import { usePaletteCommands, usePaletteRegistry, type PaletteCommand } from "@/lib/commands";
import { useHotkeys } from "@/lib/hotkeys";
import { useUi } from "@/lib/store";
import type { FolderRole, Mailbox } from "@/lib/types";
import { Kbd } from "@/components/ui";
import { openComposer } from "@/features/mail/compose";
import { useMail } from "@/features/mail/store";

const GROUP_ORDER = ["Conversation", "Mail", "Calendar", "Go to", "App"];
const GROUP_CLASS =
  "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-faint";

function goMailbox(mailbox: Mailbox) {
  useUi.getState().setMailbox(mailbox);
  useMail.getState().clearChecked();
}

/** Commands that are always available: navigation, compose, sync, settings. */
function useGlobalCommands() {
  const commands = useMemo<PaletteCommand[]>(() => {
    const go = (role: FolderRole | "pins", title: string, keywords: string[] = []): PaletteCommand => ({
      id: `go-${role}`,
      group: "Go to",
      title: `Go to ${title}`,
      keywords: ["mailbox", ...keywords],
      run: () => goMailbox(role === "pins" ? { kind: "pins" } : { kind: "unified", role }),
    });
    return [
      { id: "compose", group: "Mail", title: "Compose new message", shortcut: "C", keywords: ["new", "write", "email"], run: () => openComposer() },
      go("inbox", "Inbox"),
      go("pins", "Pins", ["pinned", "flagged", "starred"]),
      go("sent", "Sent"),
      go("drafts", "Drafts"),
      go("archive", "Archive", ["done", "all mail"]),
      go("trash", "Trash", ["deleted", "bin"]),
      go("junk", "Spam", ["junk"]),
      { id: "go-mail", group: "Go to", title: "Go to Mail", shortcut: "⌘1", run: () => useUi.getState().setMode("mail") },
      { id: "go-calendar", group: "Go to", title: "Go to Calendar", shortcut: "⌘2", run: () => useUi.getState().setMode("calendar") },
      { id: "go-pages", group: "Go to", title: "Go to Pages", shortcut: "⌘3", keywords: ["web", "pinned"], run: () => useUi.getState().setMode("pages") },
      { id: "settings", group: "App", title: "Settings", shortcut: "⌘,", keywords: ["preferences", "accounts"], run: () => useUi.getState().openSettings() },
      { id: "sync", group: "App", title: "Sync now", keywords: ["refresh", "fetch", "check mail"], run: () => void api.app.syncNow() },
      {
        id: "shortcuts",
        group: "App",
        title: "Keyboard shortcuts",
        shortcut: "?",
        keywords: ["help", "keys"],
        run: () => {
          useUi.getState().setMode("mail");
          useMail.getState().setHelpOpen(true);
        },
      },
    ];
  }, []);
  usePaletteCommands("global", commands);
}

// Only one mounted <CommandPalette/> is live, so it can be mounted both in App and as a fallback.
let owner: symbol | null = null;
const ownerListeners = new Set<() => void>();
const notifyOwner = () => ownerListeners.forEach((l) => l());
const subscribeOwner = (l: () => void) => {
  ownerListeners.add(l);
  return () => ownerListeners.delete(l);
};

function useIsLiveInstance(): boolean {
  const [id] = useState(() => Symbol("palette"));
  const current = useSyncExternalStore(subscribeOwner, () => owner);
  useEffect(() => {
    if (owner === null) {
      owner = id;
      notifyOwner();
    }
  }, [current, id]);
  useEffect(
    () => () => {
      if (owner === id) {
        owner = null;
        notifyOwner();
      }
    },
    [id],
  );
  return current === id;
}

/** ⌘K command palette listing every registered command, plus "Search mail for …". */
export function CommandPalette() {
  return useIsLiveInstance() ? <Palette /> : null;
}

function Palette() {
  useGlobalCommands();
  const open = useUi((s) => s.commandOpen);
  const setOpen = useUi((s) => s.setCommandOpen);
  const registry = usePaletteRegistry();
  const [query, setQuery] = useState("");

  useHotkeys({ "meta+k": () => setOpen(!useUi.getState().commandOpen) });

  const groups = useMemo(() => {
    const map = new Map<string, PaletteCommand[]>();
    for (const c of registry) map.set(c.group, [...(map.get(c.group) ?? []), c]);
    return [...map.entries()].sort(
      ([a], [b]) => (GROUP_ORDER.indexOf(a) + 1 || 99) - (GROUP_ORDER.indexOf(b) + 1 || 99),
    );
  }, [registry]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const run = (c: () => void) => {
    close();
    // Let the dialog unmount before the command moves focus.
    setTimeout(c, 0);
  };

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(o) => (o ? setOpen(true) : close())}
      label="Command palette"
      loop
      overlayClassName="fixed inset-0 z-50 bg-black/20"
      contentClassName="fixed left-1/2 top-[14vh] z-50 w-[580px] max-w-[92vw] -translate-x-1/2 overflow-hidden rounded-xl border border-line bg-elevated shadow-pop"
    >
      <div className="flex items-center gap-2.5 border-b border-line px-4" data-hotkeys-blocked>
        <Search className="size-4 shrink-0 text-faint" />
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder="Type a command or search mail…"
          style={{ outline: "none" }}
          className="h-12 flex-1 bg-transparent text-[14px] text-fg placeholder:text-faint"
        />
        <Kbd>Esc</Kbd>
      </div>
      <Command.List className="max-h-[52vh] overflow-y-auto p-1.5">
        {groups.map(([group, items]) => (
          <Command.Group
            key={group}
            heading={group}
            className={GROUP_CLASS}
          >
            {items.map((c) => (
              <Command.Item
                key={c.id}
                value={`${c.group} ${c.title}`}
                keywords={c.keywords}
                onSelect={() => run(c.run)}
                className="flex h-9 cursor-default items-center justify-between gap-2 rounded-md px-2.5 text-[13px] text-fg data-[selected=true]:bg-selected"
              >
                <span className="truncate">{c.title}</span>
                {c.shortcut && <Kbd>{c.shortcut}</Kbd>}
              </Command.Item>
            ))}
          </Command.Group>
        ))}
        {query.trim() && (
          <Command.Group heading="Search" forceMount className={GROUP_CLASS}>
            <Command.Item
              forceMount
              // A value no query matches: it stays last, so Enter runs the best command first.
              value={"\u0001"}
              onSelect={() =>
                run(() => {
                  const { mailbox } = useUi.getState();
                  if (mailbox.kind !== "search") useMail.getState().setBeforeSearch(mailbox);
                  goMailbox({ kind: "search", query: query.trim(), accountId: null, scope: useMail.getState().searchScope });
                })
              }
              className="flex h-9 cursor-default items-center gap-2.5 rounded-md px-2.5 text-[13px] text-fg data-[selected=true]:bg-selected"
            >
              <Search className="size-3.5 text-muted" />
              Search mail for “{query.trim()}”
            </Command.Item>
          </Command.Group>
        )}
      </Command.List>
    </Command.Dialog>
  );
}
