import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { IconButton, Kbd } from "@/components/ui";
import { useMail } from "./store";

const GROUPS: { title: string; items: [string[], string][] }[] = [
  {
    title: "Navigate",
    items: [
      [["J"], "Next conversation"],
      [["K"], "Previous conversation"],
      [["↵"], "Open"],
      [["/"], "Search"],
      [["Esc"], "Clear selection"],
      [["⌘", "K"], "Command palette"],
      [["⌘", "1"], "Mail"],
      [["⌘", "2"], "Calendar"],
      [["⌘", "3"], "Pages"],
    ],
  },
  {
    title: "Triage",
    items: [
      [["E"], "Done (archive)"],
      [["D"], "Pin / unpin"],
      [["#"], "Trash"],
      [["U"], "Read / unread"],
      [["!"], "Spam"],
      [["Z"], "Undo"],
      [["⌘", "click"], "Select several"],
    ],
  },
  {
    title: "Write",
    items: [
      [["C"], "Compose"],
      [["R"], "Reply all"],
      [["⇧", "R"], "Reply"],
      [["F"], "Forward"],
      [["⌘", "↵"], "Send"],
      [["Esc"], "Close composer"],
    ],
  },
];

export function ShortcutHelp() {
  const open = useMail((s) => s.helpOpen);
  const setOpen = useMail((s) => s.setHelpOpen);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/25" />
        <Dialog.Content
          data-hotkeys-blocked
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
          tabIndex={-1}
          style={{ outline: "none" }}
          className="fixed left-1/2 top-1/2 z-50 w-[640px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-line bg-elevated p-5 shadow-pop"
        >
          <div className="mb-4 flex items-center justify-between">
            <Dialog.Title className="text-[15px] font-semibold">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label="Close">
                <X className="size-4" />
              </IconButton>
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Mail keyboard shortcuts</Dialog.Description>
          <div className="grid grid-cols-3 gap-6">
            {GROUPS.map((g) => (
              <div key={g.title}>
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-faint">{g.title}</div>
                <ul className="space-y-1.5">
                  {g.items.map(([keys, label]) => (
                    <li key={label} className="flex items-center justify-between gap-2 text-[12.5px]">
                      <span className="text-muted">{label}</span>
                      <span className="flex gap-0.5">
                        {keys.map((k) => (
                          <Kbd key={k}>{k}</Kbd>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
