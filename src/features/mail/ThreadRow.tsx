import { memo } from "react";
import clsx from "clsx";
import { Check, Paperclip, PencilLine, Pin, PinOff, Trash2 } from "lucide-react";
import type { Account, Address, Draft, ThreadSummary } from "@/lib/types";
import { Avatar } from "@/components/ui";
import { firstName, sameEmail, shortName } from "./address";
import { formatListDate } from "./format";

export const ROW_HEIGHT = 78;

function senders(t: ThreadSummary, ownEmail: string | undefined): string {
  const p = t.participants;
  const own = (a: Address) => !!ownEmail && sameEmail(a.email, ownEmail);
  const first = (a: Address) => (own(a) ? "me" : firstName(a));
  if (p.length === 0) return "(no sender)";
  if (p.length === 1) return own(p[0]) ? "me" : shortName(p[0]);
  if (p.length === 2) return `${first(p[0])}, ${first(p[1])}`;
  return `${first(p[0])} … ${first(p[p.length - 2])}, ${first(p[p.length - 1])}`;
}

export const ThreadRow = memo(function ThreadRow({
  thread,
  account,
  showAccount,
  selected,
  checked,
  onClick,
  onAction,
}: {
  thread: ThreadSummary;
  account: Account | undefined;
  showAccount: boolean;
  selected: boolean;
  checked: boolean;
  onClick: (e: React.MouseEvent) => void;
  onAction: (kind: "done" | "pin" | "unpin" | "trash") => void;
}) {
  const unread = thread.unreadCount > 0;
  const lastSender = thread.participants[thread.participants.length - 1];

  return (
    <div
      role="option"
      aria-selected={selected}
      data-testid="thread-row"
      data-thread-id={thread.id}
      onMouseDown={(e) => {
        // Keep text selection from flashing on shift-click ranges.
        if (e.shiftKey) e.preventDefault();
      }}
      onClick={onClick}
      className={clsx(
        "group relative mx-2 flex h-[74px] items-start gap-3 rounded-lg py-2.5 pl-4 pr-3 transition-colors",
        checked ? "bg-selected-strong" : selected ? "bg-selected" : "hover:bg-hover",
      )}
    >
      {showAccount && account && (
        <span
          className="absolute bottom-4 left-0 top-4 w-[3px] rounded-full"
          style={{ backgroundColor: account.color }}
          title={account.email}
        />
      )}
      {unread && <span className="absolute left-[6px] top-[29px] size-[6px] rounded-full bg-accent" aria-label="Unread" />}

      <div className="relative mt-0.5">
        <Avatar name={lastSender?.name} email={lastSender?.email ?? "?"} size={34} />
        {checked && (
          <span className="absolute inset-0 flex items-center justify-center rounded-full bg-accent text-white">
            <Check className="size-4" strokeWidth={3} />
          </span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5">
          <span className={clsx("min-w-0 truncate text-[13.5px]", unread ? "font-semibold text-fg" : "font-medium text-fg")}>
            {senders(thread, account?.email)}
          </span>
          {thread.messageCount > 1 && (
            <span className="shrink-0 rounded bg-hover px-1 text-[10.5px] font-medium leading-4 text-muted">{thread.messageCount}</span>
          )}
          <span className="flex-1" />
          <span className="flex shrink-0 items-center gap-1 text-faint group-hover:invisible">
            {thread.hasAttachments && <Paperclip className="size-3.5" aria-label="Has attachments" />}
            {thread.flagged && <Pin className="size-3.5 fill-current text-accent" aria-label="Pinned" />}
          </span>
          <span
            className={clsx(
              "shrink-0 text-[11.5px] tabular-nums group-hover:invisible",
              unread ? "font-semibold text-accent" : "text-faint",
            )}
          >
            {formatListDate(thread.lastDate)}
          </span>
        </div>
        <div className={clsx("truncate text-[13px] leading-[19px]", unread ? "font-semibold text-fg" : "text-fg/90")}>
          {thread.subject || "(no subject)"}
        </div>
        <div className="truncate text-[12.5px] leading-[18px] text-muted">{thread.snippet || " "}</div>
      </div>

      {/* Quick actions, shown on hover in place of the date. */}
      <div className="absolute right-2 top-1.5 hidden items-center gap-0.5 rounded-md bg-elevated/95 p-0.5 shadow-sm ring-1 ring-line group-hover:flex">
        <RowButton label="Done (E)" onClick={() => onAction("done")}>
          <Check className="size-3.5" />
        </RowButton>
        <RowButton label={thread.flagged ? "Unpin (D)" : "Pin (D)"} onClick={() => onAction(thread.flagged ? "unpin" : "pin")}>
          {thread.flagged ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        </RowButton>
        <RowButton label="Trash (#)" onClick={() => onAction("trash")}>
          <Trash2 className="size-3.5" />
        </RowButton>
      </div>
    </div>
  );
});

/** A local draft in the Drafts mailbox: click to keep writing. */
export function DraftRow({ draft, onOpen, onDelete }: { draft: Draft; onOpen: () => void; onDelete: () => void }) {
  const m = draft.message;
  const to = [...m.to, ...m.cc, ...m.bcc];
  return (
    <div
      role="option"
      aria-selected={false}
      data-testid="draft-row"
      onClick={onOpen}
      className="group relative mx-2 flex h-[74px] items-start gap-3 rounded-lg py-2.5 pl-4 pr-3 transition-colors hover:bg-hover"
    >
      <span className="mt-0.5 flex size-[34px] shrink-0 items-center justify-center rounded-full bg-warning/15 text-warning">
        <PencilLine className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5">
          <span className="min-w-0 truncate text-[13.5px] font-medium text-fg">
            {to.length ? `To ${to.map((a) => firstName(a)).join(", ")}` : "No recipients"}
          </span>
          <span className="flex-1" />
          <span className="shrink-0 text-[11.5px] text-faint group-hover:invisible">{formatListDate(draft.updatedAt)}</span>
        </div>
        <div className="truncate text-[13px] leading-[19px] text-fg/90">{m.subject || "(no subject)"}</div>
        <div className="truncate text-[12.5px] leading-[18px] text-muted">
          {m.text.replace(/\s+/g, " ").trim() || " "}
        </div>
      </div>
      <div className="absolute right-2 top-1.5 hidden items-center gap-0.5 rounded-md bg-elevated/95 p-0.5 shadow-sm ring-1 ring-line group-hover:flex">
        <RowButton label="Discard draft" onClick={onDelete}>
          <Trash2 className="size-3.5" />
        </RowButton>
      </div>
    </div>
  );
}

function RowButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="flex size-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
    >
      {children}
    </button>
  );
}
