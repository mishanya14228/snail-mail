import { useState } from "react";
import clsx from "clsx";
import {
  CalendarDays,
  ChevronDown,
  Copy,
  Download,
  File,
  FileArchive,
  FileImage,
  FileText,
  Forward,
  ImageOff,
  ListFilter,
  Reply,
  ReplyAll,
} from "lucide-react";
import { api, errorMessage, isTauri } from "@/lib/ipc";
import { useSettings } from "@/lib/queries";
import type { Account, Address, AttachmentInfo, MessageView } from "@/lib/types";
import { Avatar, IconButton, Spinner } from "@/components/ui";
import { MessageFrame } from "@/components/MessageFrame";
import { useHoveredLink } from "./LinkPreview";
import { firstName, sameEmail, shortName } from "./address";
import { openReply } from "./compose";
import { formatListDate, formatMessageDate, formatSize } from "./format";
import { filterBySender } from "./navigation";
import { useMessageBody } from "./queries";
import { saveMessageEml } from "./eml";
import { useMail } from "./store";
import { UnsubscribeButton } from "./Unsubscribe";

function recipientLine(m: MessageView, own: string | undefined): string {
  const name = (a: Address) => (own && sameEmail(a.email, own) ? "me" : firstName(a));
  const to = m.to.map(name);
  const parts = [to.length ? `to ${to.join(", ")}` : "to undisclosed recipients"];
  if (m.cc.length) parts.push(`cc ${m.cc.map(name).join(", ")}`);
  if (m.bcc.length) parts.push(`bcc ${m.bcc.map(name).join(", ")}`);
  return parts.join(" · ");
}

function copyAddress(email: string) {
  navigator.clipboard
    .writeText(email)
    .then(() => useMail.getState().pushToast({ message: `Copied ${email}` }))
    .catch((e) => useMail.getState().pushToast({ message: errorMessage(e), tone: "error" }));
}

type DetailRow =
  | { label: string; address: Address; sender?: boolean }
  | { label: string; text: string };

/** Every address of a message, one per line, plus its date and the account it came to. */
function RecipientDetails({ message, account }: { message: MessageView; account: Account | undefined }) {
  const rows: DetailRow[] = [];
  const add = (label: string, list: Address[]) =>
    list.forEach((address, i) => rows.push({ label: i === 0 ? label : "", address }));
  if (message.from) rows.push({ label: "From", address: message.from, sender: true });
  add("Reply-to", message.replyTo.filter((a) => !message.from || !sameEmail(a.email, message.from.email)));
  if (message.to.length) add("To", message.to);
  else rows.push({ label: "To", text: "Undisclosed recipients" });
  add("Cc", message.cc);
  add("Bcc", message.bcc);
  const date = new Date(message.date * 1000).toLocaleString("en-US", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  rows.push({ label: "Date", text: date });
  if (account) rows.push({ label: "Account", text: account.email });

  return (
    <div
      data-testid="recipient-details"
      className="mx-5 mb-3 ml-[68px] grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg border border-line bg-sunken px-3 py-2 text-[12.5px]"
    >
      {rows.map((r, i) => (
        <div key={i} className="contents">
          <span className="min-w-12 py-1 text-right text-faint">{r.label}</span>
          {"address" in r ? (
            <>
              <span className="flex min-w-0 items-baseline gap-1.5 py-1">
                {r.address.name && <span className="truncate font-medium">{r.address.name}</span>}
                <span className={clsx("selectable truncate", r.address.name ? "text-muted" : "font-medium")}>
                  {r.address.email}
                </span>
                {account && sameEmail(r.address.email, account.email) && (
                  <span className="shrink-0 rounded bg-success/15 px-1.5 text-[10.5px] font-semibold text-success">you</span>
                )}
              </span>
              <span className="flex items-center gap-0.5">
                {r.sender && (
                  <button
                    type="button"
                    onClick={() => filterBySender(r.address)}
                    className="h-6 rounded px-1.5 text-[11.5px] font-medium text-accent hover:bg-accent-soft"
                  >
                    All mail from sender
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => copyAddress(r.address.email)}
                  aria-label={`Copy ${r.address.email}`}
                  title="Copy address"
                  className="flex size-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
                >
                  <Copy className="size-3" />
                </button>
              </span>
            </>
          ) : (
            <span className="col-span-2 py-1 text-fg">{r.text}</span>
          )}
        </div>
      ))}
    </div>
  );
}

function attachmentIcon(a: AttachmentInfo) {
  const t = a.mimeType.toLowerCase();
  if (t.startsWith("image/")) return <FileImage className="size-4" />;
  if (t === "application/pdf" || t.startsWith("text/plain") || t.includes("word")) return <FileText className="size-4" />;
  if (t === "text/calendar") return <CalendarDays className="size-4" />;
  if (t.includes("zip") || t.includes("compressed")) return <FileArchive className="size-4" />;
  return <File className="size-4" />;
}

function Attachments({ messageId, attachments }: { messageId: number; attachments: AttachmentInfo[] }) {
  const visible = attachments.filter((a) => !a.inline);
  if (visible.length === 0) return null;

  const save = async (a: AttachmentInfo) => {
    try {
      if (isTauri) {
        const { save: saveDialog } = await import("@tauri-apps/plugin-dialog");
        const path = await saveDialog({ defaultPath: a.filename });
        if (!path) return;
        await api.mail.saveAttachment(messageId, a.index, path);
      } else {
        await api.mail.saveAttachment(messageId, a.index, a.filename);
      }
      useMail.getState().pushToast({ message: `Saved ${a.filename}` });
    } catch (e) {
      useMail.getState().pushToast({ message: errorMessage(e), tone: "error" });
    }
  };

  return (
    <div className="flex flex-wrap gap-2 px-5 pb-4" data-testid="attachments">
      {visible.map((a) => (
        <div
          key={a.index}
          className="group flex h-10 max-w-[260px] items-center gap-2 rounded-lg border border-line bg-sunken pl-2.5 pr-1 text-[12.5px]"
        >
          <button
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
            title={`Open ${a.filename}`}
            onClick={() =>
              api.mail.openAttachment(messageId, a.index).catch((e) =>
                useMail.getState().pushToast({ message: errorMessage(e), tone: "error" }),
              )
            }
          >
            <span className="text-muted">{attachmentIcon(a)}</span>
            <span className="min-w-0">
              <span className="block truncate font-medium text-fg">{a.filename}</span>
              <span className="block text-[11px] text-faint">{formatSize(a.size)}</span>
            </span>
          </button>
          <IconButton size="sm" label={`Save ${a.filename}`} onClick={() => save(a)} className="opacity-0 group-hover:opacity-100">
            <Download className="size-3.5" />
          </IconButton>
        </div>
      ))}
    </div>
  );
}

function Body({ message }: { message: MessageView }) {
  const settings = useSettings();
  const [allowRemote, setAllowRemote] = useState(settings.data?.remoteImages === "always");
  const body = useMessageBody(message.id, allowRemote);
  const setHoveredLink = useHoveredLink((s) => s.set);

  if (body.isLoading) {
    return (
      <div className="flex items-center gap-2 px-5 pb-5 text-[12.5px] text-faint">
        <Spinner className="size-3.5" /> Loading message…
      </div>
    );
  }
  if (body.isError || !body.data) {
    return <div className="px-5 pb-5 text-[12.5px] text-danger">Couldn't load this message: {errorMessage(body.error)}</div>;
  }
  const b = body.data;
  return (
    <>
      {b.hasRemoteContent && !b.remoteContentAllowed && (
        <div className="mx-5 mb-3 flex items-center gap-2 rounded-md bg-sunken px-3 py-2 text-[12px] text-muted" data-testid="remote-banner">
          <ImageOff className="size-3.5 shrink-0" />
          {allowRemote ? (
            <>
              <span className="flex-1">Loading images…</span>
              <Spinner className="size-3.5" />
            </>
          ) : (
            <>
              <span className="flex-1">Images are hidden to protect your privacy.</span>
              <button className="font-medium text-accent hover:underline" onClick={() => setAllowRemote(true)}>
                Load images
              </button>
            </>
          )}
        </div>
      )}
      <div className="px-5 pb-4" data-testid="message-body">
        {b.html ? (
          // Emails are designed for white paper; in dark mode give the sheet a margin so it reads as one.
          <div className="dark:rounded-lg dark:bg-white dark:p-3">
            <MessageFrame html={b.html} title={message.subject} onLinkHover={setHoveredLink} />
          </div>
        ) : (
          <pre className="selectable whitespace-pre-wrap break-words font-sans text-[14px] leading-[1.55] text-fg">{b.text}</pre>
        )}
      </div>
      <Attachments messageId={message.id} attachments={b.attachments} />
    </>
  );
}

export function CollapsedMessage({ message, onExpand }: { message: MessageView; onExpand: () => void }) {
  return (
    <button
      onClick={onExpand}
      data-testid="message-collapsed"
      className="flex w-full items-center gap-3 rounded-xl border border-line bg-elevated px-4 py-2.5 text-left transition-colors hover:bg-hover"
    >
      <Avatar name={message.from?.name} email={message.from?.email ?? "?"} size={26} />
      <span className={clsx("w-36 shrink-0 truncate text-[13px]", message.seen ? "font-medium" : "font-semibold")}>
        {shortName(message.from)}
      </span>
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted">{message.snippet}</span>
      <span className="shrink-0 text-[11.5px] text-faint">{formatListDate(message.date)}</span>
    </button>
  );
}

export function ExpandedMessage({
  message,
  account,
  collapsible,
  onCollapse,
}: {
  message: MessageView;
  account: Account | undefined;
  collapsible: boolean;
  onCollapse: () => void;
}) {
  const [details, setDetails] = useState(false);
  const from = message.from;
  return (
    <article className="rounded-xl border border-line bg-elevated shadow-[0_1px_2px_rgba(0,0,0,0.03)]" data-testid="message">
      <header
        className={clsx("group flex items-start gap-3 px-5 pb-3 pt-4", collapsible && "cursor-pointer")}
        onClick={collapsible ? onCollapse : undefined}
      >
        <Avatar name={message.from?.name} email={message.from?.email ?? "?"} size={36} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            {from ? (
              <button
                type="button"
                data-testid="sender-name"
                title={`Show all mail from ${shortName(from)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  filterBySender(from);
                }}
                className="peer/sender min-w-0 truncate rounded text-left text-[13.5px] font-semibold underline-offset-2 hover:underline"
              >
                {shortName(from)}
              </button>
            ) : (
              <span className="truncate text-[13.5px] font-semibold">{shortName(from)}</span>
            )}
            {from?.name && <span className="selectable min-w-0 truncate text-[12px] text-faint [flex-shrink:8]">{from.email}</span>}
            <span className="hidden shrink-0 items-center gap-1 rounded bg-accent-soft px-1.5 text-[10.5px] font-medium leading-4 text-accent peer-hover/sender:inline-flex">
              <ListFilter className="size-2.5" />
              Show all mail
            </span>
            <UnsubscribeButton message={message} />
            {message.draft && <span className="rounded bg-warning/15 px-1 text-[10.5px] font-semibold text-warning">Draft</span>}
          </div>
          <button
            type="button"
            data-testid="recipients-toggle"
            aria-expanded={details}
            title={details ? "Hide details" : "Show all recipients"}
            onClick={(e) => {
              e.stopPropagation();
              setDetails((v) => !v);
            }}
            className="-mx-1 flex max-w-full items-center gap-0.5 rounded px-1 text-[12px] text-muted hover:bg-hover hover:text-fg"
          >
            <span className="truncate">{recipientLine(message, account?.email)}</span>
            <ChevronDown className={clsx("size-3 shrink-0 transition-transform", details && "rotate-180")} />
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div className="hidden items-center group-hover:flex" onClick={(e) => e.stopPropagation()}>
            <IconButton size="sm" label="Reply" onClick={() => openReply(message.id, "reply")}>
              <Reply className="size-3.5" />
            </IconButton>
            <IconButton size="sm" label="Reply all" onClick={() => openReply(message.id, "replyAll")}>
              <ReplyAll className="size-3.5" />
            </IconButton>
            <IconButton size="sm" label="Forward" onClick={() => openReply(message.id, "forward")}>
              <Forward className="size-3.5" />
            </IconButton>
            {!message.draft && <SaveEmlButton message={message} />}
          </div>
          <span className="text-[11.5px] text-faint">{formatMessageDate(message.date)}</span>
        </div>
      </header>
      {details && <RecipientDetails message={message} account={account} />}
      <Body message={message} />
    </article>
  );
}

/** Saves the message's original source; spins while a large message is downloaded first. */
function SaveEmlButton({ message }: { message: MessageView }) {
  const [busy, setBusy] = useState(false);
  return (
    <IconButton
      size="sm"
      label="Save as .eml"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await saveMessageEml(message);
        setBusy(false);
      }}
    >
      {busy ? <Spinner className="size-3.5" /> : <Download className="size-3.5" />}
    </IconButton>
  );
}
