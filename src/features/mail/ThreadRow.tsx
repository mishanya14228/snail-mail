import { memo } from "react";
import clsx from "clsx";
import {
  Check,
  Paperclip,
  PencilLine,
  Pin,
  PinOff,
  Reply,
  Trash2,
} from "lucide-react";
import type { Account, Address, Draft, ThreadSummary } from "@/lib/types";
import { Avatar } from "@/components/ui";
import { firstName, sameEmail, shortName } from "./address";
import { formatListDate } from "./format";

/** Heights of the virtualized rows, including the 2 px gap under each. */
export const ROW_HEIGHT = 62;
export const EXPANDED_ROW_HEIGHT = 150;
export const DRAFT_ROW_HEIGHT = 78;

export type RowAction = "done" | "pin" | "unpin" | "trash" | "reply";

export function senders(
  t: ThreadSummary,
  ownEmail: string | undefined,
): string {
  const p = t.participants;
  const own = (a: Address) => !!ownEmail && sameEmail(a.email, ownEmail);
  const first = (a: Address) => (own(a) ? "me" : firstName(a));
  if (p.length === 0) return "(no sender)";
  if (p.length === 1) return own(p[0]) ? "me" : shortName(p[0]);
  if (p.length === 2) return `${first(p[0])}, ${first(p[1])}`;
  return `${first(p[0])} … ${first(p[p.length - 2])}, ${first(p[p.length - 1])}`;
}

/**
 * One conversation: avatar (ringed in the account's color where accounts mix), sender and
 * time, subject. The open conversation unfolds to show its snippet and quick actions.
 */
export const ThreadRow = memo(function ThreadRow({
  thread,
  account,
  showAccount,
  selected,
  checked,
  expanded,
  onClick,
  onAction,
}: {
  thread: ThreadSummary;
  account: Account | undefined;
  showAccount: boolean;
  selected: boolean;
  checked: boolean;
  expanded: boolean;
  onClick: (e: React.MouseEvent) => void;
  onAction: (kind: RowAction) => void;
}) {
  const unread = thread.unreadCount > 0;
  const lastSender = thread.participants[thread.participants.length - 1];

  return (
    <div
      role="option"
      aria-selected={selected}
      aria-expanded={expanded}
      data-testid="thread-row"
      data-thread-id={thread.id}
      onMouseDown={(e) => {
        // Keep text selection from flashing on shift-click ranges.
        if (e.shiftKey) e.preventDefault();
      }}
      onClick={onClick}
      className={clsx(
        "group relative mx-2 h-full rounded-[10px] transition-colors",
        checked
          ? "bg-selected-strong"
          : selected
            ? "bg-selected"
            : "hover:bg-hover",
      )}
    >
      <div className="flex h-[60px] items-center gap-3 px-3">
        <div className="relative shrink-0">
          <span
            className="block rounded-full"
            style={
              showAccount && account
                ? { outline: `2px solid ${account.color}`, outlineOffset: 2 }
                : undefined
            }
            title={showAccount ? account?.email : undefined}
          >
            <Avatar
              name={lastSender?.name}
              email={lastSender?.email ?? "?"}
              size={30}
            />
          </span>
          {checked && (
            <span className="absolute inset-0 flex items-center justify-center rounded-full bg-accent text-white">
              <Check className="size-4" strokeWidth={3} />
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className={clsx(
                "min-w-0 truncate text-[13.5px] leading-5 text-fg",
                unread ? "font-semibold" : "font-medium",
              )}
            >
              {senders(thread, account?.email)}
            </span>
            {thread.messageCount > 1 && (
              <span className="shrink-0 rounded bg-hover px-1 text-[10.5px] font-medium leading-4 text-muted">
                {thread.messageCount}
              </span>
            )}
            <span className="flex-1" />
            <span
              className={clsx(
                "flex shrink-0 items-center gap-1.5",
                !expanded && "group-hover:invisible",
              )}
            >
              {thread.hasAttachments && (
                <Paperclip
                  className="size-3.5 text-faint"
                  aria-label="Has attachments"
                />
              )}
              {thread.flagged && (
                <Pin
                  className="size-3.5 fill-current text-accent"
                  aria-label="Pinned"
                />
              )}
              {unread && (
                <span
                  className="size-[7px] rounded-full bg-accent"
                  aria-label="Unread"
                />
              )}
              <span
                className={clsx(
                  "text-[11.5px] tabular-nums",
                  unread ? "font-semibold text-accent" : "text-faint",
                )}
              >
                {formatListDate(thread.lastDate)}
              </span>
            </span>
          </div>
          <div
            className={clsx(
              "truncate text-[13px] leading-[19px]",
              unread ? "font-semibold text-fg" : "text-fg/85",
            )}
          >
            {thread.subject || "(no subject)"}
          </div>
        </div>
      </div>

      {expanded && (
        <div
          className="flex flex-col gap-2.5 pb-3 pl-[54px] pr-3"
          data-testid="thread-row-details"
        >
          <p className="line-clamp-2 h-[38px] text-[13px] leading-[19px] text-muted">
            {thread.snippet || "No preview"}
          </p>
          <div className="flex gap-1.5">
            <ActionChip label="Done" keys="E" onClick={() => onAction("done")}>
              <Check className="size-3.5" />
            </ActionChip>
            <ActionChip
              label={thread.flagged ? "Unpin" : "Pin"}
              keys="D"
              onClick={() => onAction(thread.flagged ? "unpin" : "pin")}
            >
              {thread.flagged ? (
                <PinOff className="size-3.5" />
              ) : (
                <Pin className="size-3.5" />
              )}
            </ActionChip>
            <ActionChip
              label="Reply"
              keys="⇧R"
              onClick={() => onAction("reply")}
            >
              <Reply className="size-3.5" />
            </ActionChip>
          </div>
        </div>
      )}

      {/* Quick actions on hover, in place of the date; the open row has its own. */}
      {!expanded && (
        <div className="absolute right-2 top-1.5 hidden items-center gap-0.5 rounded-md bg-elevated/95 p-0.5 shadow-sm ring-1 ring-line group-hover:flex">
          <RowButton label="Done (E)" onClick={() => onAction("done")}>
            <Check className="size-3.5" />
          </RowButton>
          <RowButton
            label={thread.flagged ? "Unpin (D)" : "Pin (D)"}
            onClick={() => onAction(thread.flagged ? "unpin" : "pin")}
          >
            {thread.flagged ? (
              <PinOff className="size-3.5" />
            ) : (
              <Pin className="size-3.5" />
            )}
          </RowButton>
          <RowButton label="Trash (#)" onClick={() => onAction("trash")}>
            <Trash2 className="size-3.5" />
          </RowButton>
        </div>
      )}
    </div>
  );
});

function ActionChip({
  label,
  keys,
  onClick,
  children,
}: {
  label: string;
  keys: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-elevated px-2 text-[12px] font-medium text-fg hover:border-line-strong hover:bg-hover"
    >
      {children}
      {label}
      <kbd className="rounded bg-hover px-1 font-sans text-[10.5px] text-muted">
        {keys}
      </kbd>
    </button>
  );
}

/** A local draft in the Drafts mailbox: click to keep writing. */
export function DraftRow({
  draft,
  onOpen,
  onDelete,
}: {
  draft: Draft;
  onOpen: () => void;
  onDelete: () => void;
}) {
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
            {to.length
              ? `To ${to.map((a) => firstName(a)).join(", ")}`
              : "No recipients"}
          </span>
          <span className="flex-1" />
          <span className="shrink-0 text-[11.5px] text-faint group-hover:invisible">
            {formatListDate(draft.updatedAt)}
          </span>
        </div>
        <div className="truncate text-[13px] leading-[19px] text-fg/90">
          {m.subject || "(no subject)"}
        </div>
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

function RowButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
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
